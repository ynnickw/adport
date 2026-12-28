import { AdportError, fromLocalTime, resolveDateRange, type DateRange } from '@adport/core';
import type { EbayClient } from './client.js';
import { EBAY_MARKETPLACES, reportTaskSchema, type EbayMarketplace } from './schemas.js';
import { z } from 'zod';

// Promoted Listings reporting contract verified 2026-12 against
// https://developer.ebay.com/api-docs/sell/static/marketing/pl-reports.html and the createReportTask,
// getReportTask and getReport entries of the Marketing API OpenAPI contract (v1.23.2).

export type FundingModel = 'COST_PER_SALE' | 'COST_PER_CLICK';
type EbayMetric = 'impressions' | 'clicks' | 'ad_fees' | 'sales' | 'sale_amount';
/** Native metric keys per funding model; monetary CPC values use the listing-site (marketplace) currency. */
export const REPORT_METRICS: Record<FundingModel, Record<EbayMetric, string>> = {
  COST_PER_SALE: { impressions: 'impressions', clicks: 'clicks', ad_fees: 'ad_fees', sales: 'sales', sale_amount: 'sale_amount' },
  COST_PER_CLICK: {
    impressions: 'cpc_impressions', clicks: 'cpc_clicks', ad_fees: 'cpc_ad_fees_listingsite_currency',
    sales: 'cpc_attributed_sales', sale_amount: 'cpc_sale_amount_listingsite_currency',
  },
};
export type CampaignTotals = Partial<Record<EbayMetric, number>>;

/** Each poll counts against eBay's 200 report calls per hour per seller, so polling backs off. */
const POLL_DELAYS_MS = [1_000, 2_000, 3_000, 5_000, 5_000, 10_000, 10_000, 15_000, 15_000, 20_000];

/** Format a marketplace-local wall time as ISO 8601 with the zone offset eBay honors for report windows. */
export function localTimestamp(date: string, time: string, timeZone: string): string {
  const offset = Math.round((Date.parse(`${date}T${time}Z`) - fromLocalTime(`${date}T${time}`, timeZone)) / 60_000);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${date}T${time}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Undefined while the first day has no full minute yet. Presets follow UTC, so their day can start before the one of the marketplace. */
export function reportWindow(range: DateRange, marketplace: EbayMarketplace, now = new Date()): { dateFrom: string; dateTo: string } | undefined {
  const zone = EBAY_MARKETPLACES[marketplace].timezone;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(range.start) || !/^\d{4}-\d{2}-\d{2}$/.test(range.end) || range.start > range.end) {
    throw new AdportError('INVALID_INPUT', 'ebay: report dates must be an ordered YYYY-MM-DD range');
  }
  const dateFrom = localTimestamp(range.start, '00:00:00', zone);
  if (Date.parse(dateFrom) >= now.getTime() && range.start > resolveDateRange('today', now).end) throw new AdportError('INVALID_INPUT', 'ebay: the report start date is in the future for this marketplace');
  let dateTo = localTimestamp(range.end, '23:59:59', zone);
  // eBay rejects future timestamps (error 35103); clamp a window that ends today to the last full minute.
  if (Date.parse(dateTo) > now.getTime()) {
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(now.getTime() - 60_000));
    const part = (type: string) => local.find(entry => entry.type === type)!.value;
    dateTo = localTimestamp(`${part('year')}-${part('month')}-${part('day')}`, `${part('hour')}:${part('minute')}:00`, zone);
  }
  return Date.parse(dateTo) > Date.parse(dateFrom) ? { dateFrom, dateTo } : undefined;
}

/** Request body for the campaign-level report of one funding model. */
export function campaignReportTask(model: FundingModel, marketplace: EbayMarketplace, window: { dateFrom: string; dateTo: string }, campaignIds: string[]) {
  const metricKeys = Object.values(REPORT_METRICS[model]);
  const common = { reportFormat: 'TSV_GZIP', marketplaceId: marketplace, fundingModels: [model], metricKeys, ...window };
  // General campaigns require campaignIds and the campaign_id + day dimensions on the summary report.
  // Priority campaigns have a per-campaign summary across the whole account without a day dimension.
  return model === 'COST_PER_SALE'
    ? { ...common, reportType: 'CAMPAIGN_PERFORMANCE_SUMMARY_REPORT', campaignIds,
      dimensions: [{ dimensionKey: 'campaign_id', annotationKeys: ['campaign_name'] }, { dimensionKey: 'day' }] }
    : { ...common, reportType: 'ALL_CAMPAIGN_PERFORMANCE_SUMMARY_REPORT',
      dimensions: [{ dimensionKey: 'campaign_id', annotationKeys: ['campaign_name'] }] };
}

const locationSchema = /\/sell\/marketing\/v1\/ad_report_task\/([A-Za-z0-9_-]{1,128})\/?$/;

/** Create a report task, poll until it succeeds, then download the report text. */
export async function runReportTask(client: Pick<EbayClient, 'post' | 'get' | 'download' | 'wait'>, body: object): Promise<string> {
  const created = await client.post('marketing', 'ad_report_task', z.unknown(), body);
  const taskId = created.location && URL.canParse(created.location) ? locationSchema.exec(new URL(created.location).pathname)?.[1] : undefined;
  if (!taskId) throw new AdportError('PROVIDER_ERROR', 'ebay: the report task was accepted without a usable Location header');
  for (const delay of POLL_DELAYS_MS) {
    await client.wait(delay);
    const task = await client.get('marketing', `ad_report_task/${taskId}`, reportTaskSchema);
    if (task.reportTaskStatus === 'SUCCESS') {
      if (!task.reportId || !/^[A-Za-z0-9_-]{1,128}$/.test(task.reportId)) throw new AdportError('PROVIDER_ERROR', 'ebay: the finished report task has no report ID');
      return client.download(`ad_report/${task.reportId}`);
    }
    if (task.reportTaskStatus === 'FAILED') {
      throw new AdportError('PROVIDER_ERROR', `ebay: the report task failed${task.reportTaskStatusMessage ? `: ${task.reportTaskStatusMessage.slice(0, 300)}` : ''}. Shorten the date range or retry later.`, { report_task_id: taskId });
    }
  }
  throw new AdportError('PROVIDER_ERROR', 'ebay: the report is still being generated. Retry the report in a minute; eBay keeps generated reports for 30 days.', { report_task_id: taskId });
}

const column = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Parse a decimal cell. Empty and placeholder cells are missing, never zero. */
function cell(value: string | undefined, label: string): number | undefined {
  const text = (value ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  if (text === '' || text === '-' || text === '--' || /^n\/?a$/i.test(text) || /^null$/i.test(text)) return undefined;
  const normalized = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(',', '') : text;
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) throw new AdportError('PROVIDER_ERROR', `ebay: unrecognized ${label} value in the report`);
  return Number(normalized);
}

/**
 * Sum a campaign-level report into per-campaign totals. The header row is located by its column keys, so
 * leading metadata lines are skipped. A report without rows yields no campaigns (missing, not zero).
 */
export function parseCampaignReport(text: string, model: FundingModel): Map<string, { name?: string; totals: CampaignTotals }> {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(line => line.trim() !== '');
  const result = new Map<string, { name?: string; totals: CampaignTotals }>();
  if (!lines.length) return result;
  const metrics = Object.entries(REPORT_METRICS[model]) as Array<[EbayMetric, string]>;
  const headerIndex = lines.findIndex(line => {
    const names = line.split('\t').map(column);
    return names.includes('campaign_id') && metrics.every(([, key]) => names.includes(key));
  });
  if (headerIndex < 0) {
    throw new AdportError('PROVIDER_ERROR', 'ebay: the report has no recognizable header row', { columns: lines[0]!.split('\t').map(column).slice(0, 40) });
  }
  const header = lines[headerIndex]!.split('\t').map(column);
  const at = (name: string) => header.indexOf(name);
  const idIndex = at('campaign_id'), nameIndex = at('campaign_name');
  for (const line of lines.slice(headerIndex + 1)) {
    const cells = line.split('\t');
    const id = cells[idIndex]?.trim().replace(/^"(.*)"$/, '$1');
    if (!id) continue;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new AdportError('PROVIDER_ERROR', 'ebay: the report contains an invalid campaign ID');
    const previous = result.get(id), entry = previous ?? { totals: {} };
    const name = nameIndex >= 0 ? cells[nameIndex]?.trim() : undefined;
    if (name && !entry.name) entry.name = name;
    const values: CampaignTotals = Object.fromEntries(metrics.map(([metric, key]) => [metric, cell(cells[at(key)], key)]));
    // eBay charges General fees only for attributed sales, so a day with 0 sales has none.
    if (model === 'COST_PER_SALE' && values.sales === 0) {
      values.ad_fees ??= 0;
      values.sale_amount ??= 0;
    }
    for (const [metric] of metrics) {
      const total = previous ? entry.totals[metric] : 0, value = values[metric];
      // A metric that one day lacks stays missing, because a partial sum would look complete.
      entry.totals[metric] = total === undefined || value === undefined ? undefined : total + value;
    }
    result.set(id, entry);
  }
  return result;
}
