import { AdportError, type WritePreview } from '@adport/core';
import { z } from 'zod';
import { MicrosoftAdsClient, type MicrosoftService, type RequestScope } from './client.js';

export type MicrosoftRow = Record<string, unknown>;
export type MicrosoftPlan = Omit<WritePreview, 'serverValidated'> & { execute: () => Promise<string[]>; resultDetails?: () => unknown; resultWarnings?: () => string[] };
export const microsoftId = z.string().regex(/^[1-9]\d*$/);
export const microsoftHash = z.string().regex(/^[a-f0-9]{64}$/);
export const microsoftRows = (value: unknown): MicrosoftRow[] => z.array(z.record(z.string(), z.unknown())).parse(value ?? []);
export const microsoftRow = (value: unknown): MicrosoftRow => z.record(z.string(), z.unknown()).parse(value);
export function microsoftNativeId(value: unknown): string {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) throw new AdportError('PROVIDER_ERROR', 'microsoft: unsafe native resource ID');
  const parsed = microsoftId.safeParse(typeof value === 'number' ? String(value) : value);
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'microsoft: invalid native resource ID');
  return parsed.data;
}

/** Compares the value itself: the product is not exact for amounts such as 16384.28. */
export function microsoftFitsMicros(value: number): boolean {
  const micros = Math.round(value * 1_000_000);
  return Number.isSafeInteger(micros) && micros / 1_000_000 === value;
}

/** Microsoft adds and ends its own pause when a budget runs out or is raised. What somebody chose stays the same (CampaignStatus, read on 2026-12-28). */
export const microsoftChosenStatus = (status: unknown): unknown => ({ BudgetPaused: 'Active', BudgetAndManualPaused: 'Paused' })[String(status)] ?? status;
export const microsoftWireDate = (value: string) => { const [Year, Month, Day] = value.split('-').map(Number); return { Day, Month, Year }; };
/** Microsoft answers with an object or a string, and writes "no end date" as a day in 2050. */
export function microsoftReadDate(value: unknown): string | undefined {
  if (typeof value === 'string') return Number(value.slice(0, 4)) < 2050 ? value.slice(0, 10) : undefined;
  const { Day, Month, Year } = (value ?? {}) as MicrosoftRow;
  return Day && Month && Year && Number(Year) < 2050 ? `${Year}-${String(Month).padStart(2, '0')}-${String(Day).padStart(2, '0')}` : undefined;
}

function compactErrors(errors: unknown[]): MicrosoftRow[] {
  const grouped = new Map<string, MicrosoftRow>();
  for (const value of errors) {
    const error = microsoftRow(value), { PublisherCountry, ...base } = error;
    if (typeof PublisherCountry !== 'string') { grouped.set(`item:${grouped.size}`, error); continue; }
    const key = JSON.stringify(base), previous = grouped.get(key);
    if (previous) previous.PublisherCountries = [...new Set([...(previous.PublisherCountries as string[]), PublisherCountry])];
    else grouped.set(key, { ...base, PublisherCountries: [PublisherCountry] });
  }
  return [...grouped.values()];
}

/** Shared scoped REST access. NestedPartialErrors are not interchangeable with PartialErrors. */
export class MicrosoftNativeService {
  constructor(protected readonly client: MicrosoftAdsClient, private readonly scope: (account: string, refresh?: boolean) => Promise<RequestScope>, private readonly lookupCampaign: (account: string, campaign: string) => Promise<unknown>) {}

  protected async accountScope(account: string, refresh = false): Promise<RequestScope> {
    microsoftId.parse(account);
    const scope = await this.scope(account, refresh);
    if (!scope.customerId || scope.customerAccountId !== account) throw new AdportError('INVALID_INPUT', 'microsoft: selected account ownership could not be verified');
    return scope;
  }

  protected async request(account: string, path: string, body: MicrosoftRow, method: 'POST' | 'PUT' | 'DELETE' = 'POST', service: MicrosoftService = 'campaign'): Promise<MicrosoftRow> {
    const scope = await this.accountScope(account);
    const result = await this.client.request<MicrosoftRow>(service, method, path, body, scope);
    const errors = ['PartialErrors', 'NestedPartialErrors'].flatMap(key => {
      if (result[key] === undefined || result[key] === null) return [];
      if (!Array.isArray(result[key])) throw new AdportError('PROVIDER_ERROR', 'microsoft: malformed native error receipt');
      return result[key].filter(value => value !== null);
    });
    if (errors.length) {
      const negativeIds = Array.isArray(result.NegativeKeywordIds) ? result.NegativeKeywordIds.flatMap(group => group && typeof group === 'object' && Array.isArray(microsoftRow(group).Ids) ? [microsoftRow(group).Ids] : []) : [];
      const ids = [result.CampaignIds, result.AdGroupIds, result.AdIds, result.KeywordIds, result.CampaignCriterionIds, result.AdGroupCriterionIds, result.AdExtensionIdentities, result.BudgetIds, result.ConversionGoalIds, result.UetTags, result.AudienceIds, result.ExperimentIds, result.MediaIds, ...negativeIds].flatMap(value => Array.isArray(value) ? value.flatMap(item => {
        const id = item && typeof item === 'object' ? microsoftRow(item).Id : item;
        return id === null || id === undefined ? [] : [microsoftNativeId(id)];
      }) : []);
      const compact = compactErrors(errors), summary = [...new Set(compact.map(value => `${value.Code ?? '?'} ${value.ErrorCode ?? ''}: ${value.Message ?? 'nested native error'}`))].slice(0, 5).join('; ');
      throw new AdportError('PROVIDER_ERROR', `microsoft: ${path} returned partial errors (${summary}); reconcile successful resource IDs before retrying`, { resourceIds: ids, errors: compact, nativeErrorCount: errors.length });
    }
    return result;
  }

  protected async campaign(account: string, campaign: string): Promise<MicrosoftRow> {
    microsoftId.parse(account);
    microsoftId.parse(campaign);
    const result = microsoftRow(await this.lookupCampaign(account, campaign));
    if (microsoftNativeId(result.Id) !== campaign) throw new AdportError('INVALID_INPUT', 'microsoft: campaign ownership mismatch');
    return result;
  }
}
