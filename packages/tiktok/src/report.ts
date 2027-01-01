import {
  addRatios, pickMetrics, reportAccounts, resolveDateRange, roundMetrics,
  type NormalizedQuery, type Report, type ReportRow,
} from '@adport/core';
import type { TikTokClient } from './client.js';
import { truncated, type PageInfo } from './creatives.js';

const DATA_LEVEL = {
  account: 'AUCTION_ADVERTISER',
  campaign: 'AUCTION_CAMPAIGN',
  ad_group: 'AUCTION_ADGROUP',
  ad: 'AUCTION_AD',
} as const;

const ID_DIMENSION = {
  account: 'advertiser_id',
  campaign: 'campaign_id',
  ad_group: 'adgroup_id',
  ad: 'ad_id',
} as const;

const RESULTS = ['spend', 'impressions', 'clicks', 'conversion', 'total_complete_payment_rate'];
interface IntegratedRow { dimensions: Record<string, string>; metrics: Record<string, string> }

/** Without this filter TikTok leaves out the results of deleted items. The account level always has them. */
const STATUS_FILTER: Record<string, string> = { AUCTION_CAMPAIGN: 'campaign_status', AUCTION_ADGROUP: 'adgroup_status', AUCTION_AD: 'ad_status' };
const withDeleted = (level: string) => STATUS_FILTER[level] ? [{ field_name: STATUS_FILTER[level], filter_type: 'IN', filter_value: '["STATUS_ALL"]' }] : undefined;

export async function report(
  client: TikTokClient,
  query: NormalizedQuery,
  accountIds: string[],
  campaignStatuses: (accountId: string, ids: string[]) => Promise<Map<string, string | undefined>>,
): Promise<Report> {
  const range = resolveDateRange(query.dateRange);
  const level = DATA_LEVEL[query.level];
  const idDim = ID_DIMENSION[query.level];
  const nameMetric = { campaign: 'campaign_name', ad_group: 'adgroup_name', ad: 'ad_name' }[
    query.level as string
  ];

  return reportAccounts(accountIds, query.limit ?? 1000, async (accountId, room) => {
    const read = (metrics: string[], filtering: ReturnType<typeof withDeleted>, page: number, page_size: number) =>
      client.get<{ list?: IntegratedRow[]; page_info?: PageInfo }>('report/integrated/get', {
        advertiser_id: accountId,
        report_type: 'BASIC',
        data_level: level,
        dimensions: [idDim],
        metrics,
        filtering,
        start_date: range.start,
        end_date: range.end,
        // Items without results come last, so a limit never drops results for them.
        order_field: 'spend',
        order_type: 'DESC',
        page,
        page_size,
      });
    const page_size = Math.min(room, 1000);
    const list: IntegratedRow[] = [];
    let more = true;
    for (let page = 1; more && list.length < room; page++) {
      const data = await read([...(nameMetric ? [nameMetric] : []), ...RESULTS], withDeleted(level), page, page_size);
      list.push(...(data.list ?? []));
      more = truncated(data, { page, page_size });
    }
    let statuses: Map<string, string | undefined> | undefined;
    if (query.level === 'campaign') statuses = await campaignStatuses(accountId, list.map((row) => row.dimensions[idDim]!));
    else if (query.level !== 'account') {
      const active = (row: IntegratedRow) => RESULTS.some((metric) => Number(row.metrics[metric] ?? 0));
      const idle = list.filter((row) => !active(row)).map((row) => row.dimensions[idDim]!);
      statuses = new Map(list.filter(active).map((row) => [row.dimensions[idDim]!, undefined]));
      for (let start = 0; start < idle.length; start += 100) {
        // Without a status filter TikTok only answers for items that still exist.
        const data = await read(['spend'], [{ field_name: `${idDim}s`, filter_type: 'IN', filter_value: JSON.stringify(idle.slice(start, start + 100)) }], 1, 100);
        for (const row of data.list ?? []) statuses.set(row.dimensions[idDim]!, undefined);
      }
    }
    return { rows: list.map((row) => toReportRow(row, accountId, query, idDim, nameMetric, statuses)), truncated: more };
  });
}

function toReportRow(
  row: IntegratedRow,
  accountId: string,
  query: NormalizedQuery,
  idDim: string,
  nameMetric?: string,
  statuses?: Map<string, string | undefined>,
): ReportRow {
  // All TikTok metric values are strings ("14.68"); spend is whole currency units.
  const num = (key: string) => Number(row.metrics[key] ?? 0);
  const spend = num('spend');
  const impressions = num('impressions');
  const clicks = num('clicks');
  const conversions = num('conversion');
  // total_complete_payment_rate is (despite the name) total purchase VALUE.
  const conversionValue = num('total_complete_payment_rate');
  const base = { spend, impressions, clicks, conversions, conversion_value: conversionValue };
  const all = { ...roundMetrics(addRatios(base)), conversions };
  const entityId = row.dimensions[idDim] ?? '';
  return {
    provider: 'tiktok',
    accountId,
    entity: {
      level: query.level,
      id: entityId,
      name: (nameMetric ? row.metrics[nameMetric] : undefined) ?? entityId,
      status: statuses && (statuses.has(entityId) ? statuses.get(entityId) : 'DELETED'),
    },
    metrics: pickMetrics(all, query.metrics),
  };
}

export interface RawReportQuery {
  account_id: string;
  data_level: string;
  dimensions: string[];
  metrics: string[];
  start_date: string;
  end_date: string;
  page: number;
  page_size: number;
}

export async function rawReport(client: TikTokClient, input: RawReportQuery): Promise<{ rows: Array<Record<string, unknown>>; page_info?: PageInfo; truncated: boolean }> {
  const data = await client.get<{ list?: Array<Record<string, unknown>>; page_info?: PageInfo }>('report/integrated/get', {
    advertiser_id: input.account_id,
    report_type: 'BASIC',
    data_level: input.data_level,
    dimensions: input.dimensions,
    metrics: input.metrics,
    filtering: withDeleted(input.data_level),
    start_date: input.start_date,
    end_date: input.end_date,
    page: input.page,
    page_size: input.page_size,
  });
  return { rows: data.list ?? [], page_info: data.page_info, truncated: truncated(data, input) };
}
