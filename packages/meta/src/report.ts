import {
  addRatios, pickMetrics, providerFailure, reportAccounts, resolveDateRange, roundMetrics,
  type Account, type NormalizedQuery, type Report, type ReportGap, type ReportRow,
} from '@adport/core';
import { type MetaGraphClient, normalizeAccountId } from './client.js';

const INSIGHTS_LEVEL = {
  account: 'account',
  campaign: 'campaign',
  ad_group: 'adset',
  ad: 'ad',
} as const;

interface ActionStat {
  action_type: string;
  value: string;
}

interface InsightsRow {
  account_id?: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
  spend?: string;
  impressions?: string;
  clicks?: string;
  actions?: ActionStat[];
  action_values?: ActionStat[];
}

export async function metaReport(client: MetaGraphClient, listAccounts: () => Promise<Account[]>, query: NormalizedQuery): Promise<Report> {
  const range = resolveDateRange(query.dateRange);
  const level = INSIGHTS_LEVEL[query.level];
  const accountIds = (query.accountIds ?? (await listAccounts()).map((a) => a.id)).map(normalizeAccountId);

  const idFields = {
    account: ['account_id'],
    campaign: ['campaign_id', 'campaign_name'],
    adset: ['adset_id', 'adset_name'],
    ad: ['ad_id', 'ad_name'],
  }[level];
  const params = {
    level,
    fields: [...idFields, 'spend', 'impressions', 'clicks', 'actions', 'action_values'].join(','),
    time_range: JSON.stringify({ since: range.start, until: range.end }),
    limit: '100',
  };
  const limit = query.limit ?? 1000;

  return reportAccounts(accountIds, limit, async (act, room) => {
    const refused: string[] = [];
    const insights = (filter: Record<string, string> = {}) => client.getPaged<InsightsRow>(`act_${act}/insights`, { ...params, ...filter }, room + 1);
    // Meta leaves archived and deleted objects out of a list unless a filter asks for them.
    const ended = async (status: string): Promise<ReportRow[]> => {
      if (level === 'account') return [];
      try {
        const filtering = JSON.stringify([{ field: `${level}.effective_status`, operator: 'IN', value: [status] }]);
        return (await insights({ filtering })).map((row) => toReportRow(row, act, query, status));
      } catch (error) {
        if (!['unknown', 'permission'].includes(providerFailure(error))) throw error;
        refused.push(status.toLowerCase());
        return [];
      }
    };
    const [live, statuses, archived, deleted] = await Promise.all([
      insights(), level === 'campaign' ? campaignStatuses(client, act) : undefined, ended('ARCHIVED'), ended('DELETED'),
    ]);
    const found = [...live.map((row) => toReportRow(row, act, query, statuses?.get(row.campaign_id ?? ''))), ...archived, ...deleted];
    const errors: ReportGap[] = refused.length ? [{ missing: `Meta did not return the results of ${refused.sort().join(' and ')} ${{ account: 'accounts', campaign: 'campaigns', adset: 'ad sets', ad: 'ads' }[level]} in account ${act}. The totals can be too low.` }] : [];
    return { rows: [...new Map(found.map((row) => [row.entity.id, row])).values()], errors };
  });
}

async function campaignStatuses(client: MetaGraphClient, account: string): Promise<Map<string, string>> {
  const campaigns = await client.getPaged<{ id: string; effective_status: string }>(`act_${account}/campaigns`, { fields: 'id,effective_status', limit: '500' }, 5000);
  return new Map(campaigns.map((campaign) => [campaign.id, campaign.effective_status]));
}

function toReportRow(row: InsightsRow, accountId: string, query: NormalizedQuery, status?: string): ReportRow {
  // Insights values are strings; spend is whole currency units (not cents).
  const spend = Number(row.spend ?? 0);
  const impressions = Number(row.impressions ?? 0);
  const clicks = Number(row.clicks ?? 0);
  // omni_purchase is Meta's canonical cross-channel purchase action.
  const conversions = actionValue(row.actions, 'omni_purchase');
  const conversionValue = actionValue(row.action_values, 'omni_purchase');
  const base = { spend, impressions, clicks, conversions, conversion_value: conversionValue };
  const all = { ...roundMetrics(addRatios(base)), conversions };

  const entity: ReportRow['entity'] =
    query.level === 'account'
      ? { level: 'account', id: accountId, name: accountId }
      : query.level === 'campaign'
        ? { level: 'campaign', id: row.campaign_id ?? '', name: row.campaign_name ?? '', status }
        : query.level === 'ad_group'
          ? { level: 'ad_group', id: row.adset_id ?? '', name: row.adset_name ?? '', status }
          : { level: 'ad', id: row.ad_id ?? '', name: row.ad_name ?? `ad ${row.ad_id ?? '?'}`, status };

  return {
    provider: 'meta',
    accountId,
    entity,
    metrics: pickMetrics(all, query.metrics),
  };
}

function actionValue(stats: ActionStat[] | undefined, actionType: string): number {
  const stat = stats?.find((s) => s.action_type === actionType);
  return stat ? Number(stat.value) : 0;
}
