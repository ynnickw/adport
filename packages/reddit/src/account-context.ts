import { AdportError } from '@adport/core';
import { z } from 'zod';
import type { RedditAdsClient } from './client.js';
import { redditBusinessId } from './catalog-access.js';
import { redditId } from './schemas.js';

const accountMetadata = z.object({
  id: redditId,
  name: z.string().min(1).optional(),
  business_id: redditBusinessId.optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  admin_approval: z.string().min(1).optional(),
});

/** Native fields of GET ad_accounts/{id}/funding_instruments (Ads API v3 docs, 2026-12). */
const fundingInstrument = z.looseObject({
  id: redditId, name: z.string().nullish(), currency: z.string().optional(),
  credit_limit: z.number().optional(), billable_amount: z.number().optional(),
  start_time: z.string().nullish(), end_time: z.string().nullish(),
  is_servable: z.boolean().optional(), reasons_not_servable: z.array(z.string()).optional(),
});
export const redditFundingInstruments = z.object({ funding_instruments: z.array(fundingInstrument) });

export async function readFundingInstruments(client: RedditAdsClient, accountId: string): Promise<z.infer<typeof redditFundingInstruments>> {
  const rows = await client.getPaged<unknown>(`ad_accounts/${encodeURIComponent(redditId.parse(accountId))}/funding_instruments`, { mode: 'SELECTABLE' });
  const parsed = z.array(fundingInstrument).safeParse(rows);
  if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'reddit: malformed funding instrument list');
  return { funding_instruments: parsed.data };
}

export const redditAccountContext = accountMetadata.extend({
  catalog_access: z.literal('EXPLICIT_PROJECT_GRANT_REQUIRED'),
});

export async function readAccountContext(client: RedditAdsClient, accountId: string): Promise<z.infer<typeof redditAccountContext>> {
  redditId.parse(accountId);
  const response = await client.get<unknown>(`ad_accounts/${encodeURIComponent(accountId)}`);
  const parsed = accountMetadata.safeParse(response.data);
  if (!parsed.success || parsed.data.id !== accountId) {
    throw new AdportError('PROVIDER_ERROR', 'reddit: account context did not return valid metadata for the selected account');
  }
  return { ...parsed.data, catalog_access: 'EXPLICIT_PROJECT_GRANT_REQUIRED' };
}
