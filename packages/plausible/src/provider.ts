import { AdportError, type AdProvider, type Account, type AnalyticsGoal, type AcquisitionQuery, type AcquisitionReport,
  type NormalizedQuery, type Report, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import type { PlausibleClient } from './client.js';
import { readAcquisition } from './acquisition.js';

/** Plausible identifies a site by the domain it was added with. */
export function plausibleSiteId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 253 || !/^[^\s/?#][^\s?#]*$/.test(id) || /[\u0000-\u001f\u007f]/.test(id))
    throw new AdportError('INVALID_INPUT', 'Plausible requires the site domain as the site ID, e.g. example.com.');
  return id;
}

export interface PlausibleGoal extends AnalyticsGoal { displayName: string }
const notFound = (error: unknown) => error instanceof AdportError && (error.details as { reason?: string } | undefined)?.reason === 'not_found';

export class PlausibleProvider implements AdProvider {
  readonly id = 'plausible';
  get acquisitionAnalytics() { return this; }
  constructor(private readonly client: PlausibleClient) {}
  capabilities() { return { serverDryRun: false, reporting: false }; }
  async report(_query: NormalizedQuery): Promise<Report> { throw new AdportError('INVALID_INPUT', 'Use analytics_acquisition_report for this website.'); }
  async previewWrite(_op: WriteOperation): Promise<WritePreview> { throw new AdportError('POLICY_VIOLATION', 'Website analytics is read-only.'); }
  async applyWrite(_op: WriteOperation): Promise<WriteResult> { throw new AdportError('POLICY_VIOLATION', 'Website analytics is read-only.'); }

  async listAccounts(): Promise<Account[]> {
    let sites;
    try { sites = await this.client.list('/api/v1/sites', 'sites'); }
    catch (error) {
      // Community Edition has no Sites API. Use the configured domains instead.
      if (!notFound(error)) throw error;
      const configured = this.client.configuredSiteIds;
      if (!configured.length) throw new AdportError('PROVIDER_ERROR', 'This Plausible instance cannot list sites. Set PLAUSIBLE_SITE_IDS to the site domains to report on.', { reason: 'sites_api_unavailable' });
      return configured.map(id => ({ provider: this.id, id: plausibleSiteId(id), name: id }));
    }
    return sites.map(site => {
      let id: string;
      try { id = plausibleSiteId(site.domain); } catch { throw new AdportError('PROVIDER_ERROR', 'Plausible returned an invalid site domain.'); }
      return { provider: this.id, id, name: id, ...(typeof site.timezone === 'string' ? { timezone: site.timezone } : {}) };
    });
  }

  /** Site timezone from the Sites API; null when the instance has no Sites API. */
  async timezone(siteId: string): Promise<string | null> {
    try {
      const site = await this.client.site(siteId);
      if (site.domain !== undefined && site.domain !== siteId) throw new AdportError('PROVIDER_ERROR', 'Plausible returned settings for another site.');
      return typeof site.timezone === 'string' ? site.timezone : null;
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  }

  async goals(siteId: string): Promise<PlausibleGoal[]> {
    let raw;
    try { raw = await this.client.list('/api/v1/sites/goals', 'goals', { site_id: siteId }); }
    catch (error) {
      if (!notFound(error)) throw error;
      return this.recordedGoals(siteId);
    }
    const seen = new Set<string>();
    return raw.map(goal => {
      const id = typeof goal.id === 'number' || typeof goal.id === 'string' ? String(goal.id) : '';
      if (!/^\d{1,19}$/.test(id) || typeof goal.display_name !== 'string' || !goal.display_name || seen.has(id))
        throw new AdportError('PROVIDER_ERROR', 'Plausible returned an invalid goal for this site.');
      seen.add(id);
      const counting_method = goal.goal_type === 'page' ? 'every_matching_pageview' : 'every_matching_event';
      return { id, name: goal.display_name, displayName: goal.display_name, counting_method };
    });
  }

  /** Without a Sites API, goals are discovered from recorded completions and keyed by display name. */
  private async recordedGoals(siteId: string): Promise<PlausibleGoal[]> {
    const { results } = await this.client.query({ site_id: siteId, metrics: ['events'], date_range: 'all', dimensions: ['event:goal'], pagination: { limit: 10_000, offset: 0 } });
    return results.flatMap(({ dimensions: [name] }) => typeof name === 'string' && name
      ? [{ id: name, name, displayName: name, counting_method: 'every_completion' }] : []);
  }

  async listGoals(accountId: string): Promise<AnalyticsGoal[]> {
    return (await this.goals(plausibleSiteId(accountId))).map(({ displayName: _, ...goal }) => goal);
  }

  async acquisitionReport(query: AcquisitionQuery): Promise<AcquisitionReport> {
    const siteId = plausibleSiteId(query.account_id);
    let selected: PlausibleGoal[] = [];
    if (query.goal_ids) {
      const goals = await this.goals(siteId);
      selected = query.goal_ids.map(id => {
        const goal = goals.find(g => g.id === id);
        if (!goal) throw new AdportError('INVALID_INPUT', 'A selected goal is missing from this site. Refresh analytics_goals.');
        return goal;
      });
    }
    return readAcquisition(this.client, siteId, query, selected, () => this.timezone(siteId));
  }
}
