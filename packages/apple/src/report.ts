import { addRatios, reportAccounts, pickMetrics, roundMetrics, type MetricName, type ReportRow, type NormalizedQuery, type Report, type resolveDateRange } from '@adport/core';
import type { AppleAdsClient } from './client.js';
import type { AppleCampaign, Money } from './provider.js';

type ListCampaigns = (account: string, limit: number, offset: number) => Promise<AppleCampaign[]>;

interface SpendRow {
  impressions?: number;
  taps?: number;
  ttr?: number;
  totalInstalls?: number;
  localSpend?: Money;
  tapInstallCPI?: Money;
  tapInstallRate?: number;
}

interface ReportingRow {
  totalMetrics?: SpendRow;
  metadata?: { id?: number; name?: string; status?: string; campaignId?: number; adGroupId?: number };
}

const APP_REPORTS = 'reports/apps', MAPS_REPORTS = 'reports/business-brands';
const REPORT_ENTITY = { account: 'campaigns', campaign: 'campaigns', ad_group: 'adgroups', ad: 'ads' } as const;
const MAX_CAMPAIGNS = 10_000, MAX_REPORT_PAGE = 5000;
const reportRoot = (campaign: AppleCampaign): string => campaign.promotedObjectType === 'BUSINESS_BRAND' ? MAPS_REPORTS : APP_REPORTS;

export function appleReport(
  client: AppleAdsClient,
  listCampaigns: ListCampaigns,
  query: NormalizedQuery,
  range: ReturnType<typeof resolveDateRange>,
  accountIds: string[],
): Promise<Report> {
  return reportAccounts(accountIds, query.limit ?? 200, async (adAccountId, room) => {
    const campaigns = await reportedCampaigns(listCampaigns, adAccountId);
    let truncated = campaigns.length >= MAX_CAMPAIGNS;
    const reports = query.level === 'ad_group' || query.level === 'ad'
      // Apple requires a campaignId filter for every child report.
      ? campaigns.map(campaign => ({ root: reportRoot(campaign), campaignId: String(campaign.id) }))
      // App Store and Apple Maps results come from separate reports.
      : [...new Set([APP_REPORTS, ...campaigns.map(reportRoot)])].map(root => ({ root, campaignId: undefined }));
    const providerRows: ReportRow[] = [];
    // An account row adds up all campaigns, whatever the limit.
    const limit = query.level === 'account' ? MAX_CAMPAIGNS : room;
    const rowQuery = query.level === 'account' ? { ...query, metrics: ['spend', 'impressions', 'clicks', 'conversions', ...query.metrics] satisfies MetricName[] } : query;
    for (const { root, campaignId } of reports) {
      if (providerRows.length >= limit) { truncated = true; break; }
      const page = await reportRows(client, adAccountId, `${root}/${REPORT_ENTITY[query.level]}/query`, limit - providerRows.length, {
        sorting: [{ field: 'id', order: 'ASC' }],
        ...(campaignId ? { filters: [{ field: 'campaignId', operator: 'EQUALS', value: [campaignId] }] } : {}),
        // ORTZ is the reporting time zone of the ad account.
        timeRange: { start: range.start, end: range.end, timeZone: 'ORTZ' },
        options: { includeRows: ['GRAND_TOTAL'] },
      });
      truncated ||= page.truncated;
      providerRows.push(...page.rows.map(row => toReportRow(row, adAccountId, rowQuery)));
    }
    if (query.level !== 'account' || !providerRows.length) return { rows: providerRows, truncated };
    const row = aggregateAccountRows(providerRows, 'apple', adAccountId);
    return { rows: [{ ...row, metrics: pickMetrics(row.metrics, query.metrics) }], truncated };
  });
}

async function reportedCampaigns(listCampaigns: ListCampaigns, adAccountId: string): Promise<AppleCampaign[]> {
  const campaigns: AppleCampaign[] = [];
  while (campaigns.length < MAX_CAMPAIGNS) {
    const page = await listCampaigns(adAccountId, 1000, campaigns.length);
    campaigns.push(...page);
    if (page.length < 1000) break;
  }
  return campaigns;
}

async function reportRows(client: AppleAdsClient, adAccountId: string, path: string, limit: number, body: Record<string, unknown>): Promise<{ rows: ReportingRow[]; truncated: boolean }> {
  const rows: ReportingRow[] = [];
  while (true) {
    const pageSize = Math.min(limit - rows.length, MAX_REPORT_PAGE);
    const envelope = await client.request<{ rows?: ReportingRow[] }>('POST', path, {
      adAccountId, body: { pagination: { offset: rows.length, pageSize }, ...body },
    });
    const page = envelope.result?.rows ?? [], total = envelope.pagination?.totalCount;
    rows.push(...page);
    const more = total === undefined ? page.length >= pageSize : total > rows.length;
    if (!more || !page.length || rows.length >= limit) return { rows: rows.slice(0, limit), truncated: more };
  }
}

function toReportRow(row: ReportingRow, adAccountId: string, query: NormalizedQuery): ReportRow {
  const total = row.totalMetrics ?? {};
  const spend = total.localSpend?.amount === undefined ? undefined : Number(total.localSpend.amount);
  const impressions = total.impressions;
  // Apple has taps, not clicks; installs are the conversion event, which Maps reports lack. No revenue metric exists.
  const clicks = total.taps;
  const conversions = total.totalInstalls;
  const all = availableMetrics({ spend, impressions, clicks, conversions });
  return {
    provider: 'apple',
    accountId: adAccountId,
    ...(total.localSpend?.currency ? { currency: total.localSpend.currency } : {}),
    entity: {
      level: query.level === 'account' ? 'campaign' : query.level,
      id: String(row.metadata?.id ?? ''),
      name: row.metadata?.name ?? '',
      status: row.metadata?.status,
    },
    metrics: pickMetrics(all, query.metrics),
  };
}

function aggregateAccountRows(rows: ReportRow[], provider: string, accountId: string): ReportRow {
  const sum = (metric: MetricName) => rows.every(row => row.metrics[metric] !== undefined)
    ? rows.reduce((value, row) => value + row.metrics[metric]!, 0) : undefined;
  const metrics = availableMetrics({ spend: sum('spend'), impressions: sum('impressions'), clicks: sum('clicks'), conversions: sum('conversions') });
  return { provider, accountId, ...(rows[0]?.currency ? { currency: rows[0].currency } : {}), entity: { level: 'account', id: accountId, name: accountId }, metrics };
}

function availableMetrics(values: Partial<Record<MetricName, number>>): Partial<Record<MetricName, number>> {
  const known = Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number' && Number.isFinite(value)));
  return roundMetrics(addRatios(roundMetrics(known)));
}
