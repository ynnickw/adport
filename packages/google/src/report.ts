import { addRatios, metricInputs, pickMetrics, reportAccounts, roundMetrics, type ReportRow, type NormalizedQuery, type Report, type resolveDateRange } from '@adport/core';
import type { GoogleAdsRestClient } from './client.js';

const LEVEL_RESOURCE = {
  account: 'customer',
  campaign: 'campaign',
  ad_group: 'ad_group',
  ad: 'ad_group_ad',
} as const;

/** Base metrics fetched from the API; ratio metrics are derived client-side for consistency. */
const BASE_METRIC_FIELDS = {
  spend: 'metrics.cost_micros',
  impressions: 'metrics.impressions',
  clicks: 'metrics.clicks',
  conversions: 'metrics.conversions',
  conversion_value: 'metrics.conversions_value',
};

export function googleReport(
  client: GoogleAdsRestClient,
  query: NormalizedQuery,
  range: ReturnType<typeof resolveDateRange>,
  accountIds: string[],
): Promise<Report> {
  const resource = LEVEL_RESOURCE[query.level];
  const limit = query.limit ?? 1000;

  const baseMetrics = new Set(metricInputs(query.metrics).map((metric) => BASE_METRIC_FIELDS[metric]));

  const entityFields = {
    account: ['customer.id', 'customer.descriptive_name', 'customer.status'],
    campaign: ['campaign.id', 'campaign.name', 'campaign.status'],
    ad_group: ['ad_group.id', 'ad_group.name', 'ad_group.status', 'campaign.name'],
    ad: ['ad_group_ad.ad.id', 'ad_group_ad.status', 'ad_group.name'],
  }[query.level];

  const gaql =
    `SELECT ${[...entityFields, ...baseMetrics].join(', ')} FROM ${resource} ` +
    `WHERE segments.date BETWEEN '${range.start}' AND '${range.end}' ` +
    `PARAMETERS omit_unselected_resource_names=true`;

  return reportAccounts(accountIds, limit, async (accountId, room) => {
    const results = await client.search(accountId, gaql, { maxRows: room + 1 });
    return { rows: results.map((row) => toReportRow(row, accountId, query)) };
  });
}

function toReportRow(row: Record<string, unknown>, accountId: string, query: NormalizedQuery): ReportRow {
  const metricsRaw = (row.metrics ?? {}) as Record<string, string | number>;
  const num = (key: string) => Number(metricsRaw[key] ?? 0);
  const spend = num('costMicros') / 1_000_000;
  const impressions = num('impressions');
  const clicks = num('clicks');
  const conversions = num('conversions');
  const conversionValue = num('conversionsValue');
  const base = { spend, impressions, clicks, conversions, conversion_value: conversionValue };
  const all = { ...roundMetrics(addRatios(base)), conversions };

  let entity: ReportRow['entity'];
  switch (query.level) {
    case 'account': {
      const customer = (row.customer ?? {}) as { id?: string; descriptiveName?: string; status?: string };
      entity = { level: 'account', id: String(customer.id ?? accountId), name: customer.descriptiveName ?? accountId, status: customer.status };
      break;
    }
    case 'campaign': {
      const campaign = (row.campaign ?? {}) as { id?: string; name?: string; status?: string };
      entity = { level: 'campaign', id: String(campaign.id ?? ''), name: campaign.name ?? '', status: campaign.status };
      break;
    }
    case 'ad_group': {
      const adGroup = (row.adGroup ?? {}) as { id?: string; name?: string; status?: string };
      entity = { level: 'ad_group', id: String(adGroup.id ?? ''), name: adGroup.name ?? '', status: adGroup.status };
      break;
    }
    case 'ad': {
      const adGroupAd = (row.adGroupAd ?? {}) as { ad?: { id?: string }; status?: string };
      entity = { level: 'ad', id: String(adGroupAd.ad?.id ?? ''), name: `ad ${adGroupAd.ad?.id ?? '?'}`, status: adGroupAd.status };
      break;
    }
  }
  return {
    provider: 'google',
    accountId,
    entity,
    metrics: pickMetrics(all, query.metrics),
  };
}
