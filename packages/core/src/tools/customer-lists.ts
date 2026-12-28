import { writePlanFor } from '../provider.js';
import { z } from 'zod';
import { planCustomerList, protectPeople, type CustomerListTarget, type ListedPerson } from '../customer-lists.js';
import { AdportError } from '../errors.js';
import { LocalMediaResolver } from '../media.js';
import { LIST_KEYS, countryCodeField, fileFields, fromFile, type ListKey } from '../people.js';
import type { AdProvider } from '../provider.js';
import type { ToolProvider } from './catalog.js';
import type { AnyToolDefinition, ToolContext } from './registry.js';
import { guardedWriteTool } from './write.js';

/** Platforms whose customer lists Adport can fill. */
export const CUSTOMER_LIST_PROVIDERS = ['google', 'linkedin', 'meta', 'microsoft', 'pinterest', 'reddit', 'snapchat', 'tiktok', 'x'] as const satisfies readonly ToolProvider[];
export type CustomerListProvider = typeof CUSTOMER_LIST_PROVIDERS[number];

const HINTS: Partial<Record<ListKey, string>> = { phone: 'With country code', state: 'Two letters for the US', country: 'Two letters', external_id: 'Your own customer ID', mobile_ad_id: 'ID a phone uses for ads (IDFA or GAID)', company: 'Employer. LinkedIn only', job_title: 'LinkedIn only' };
const person = z.strictObject(Object.fromEntries(LIST_KEYS.map(key => [key, HINTS[key] ? z.string().min(1).max(320).optional().describe(HINTS[key]) : z.string().min(1).max(320).optional()])) as Record<ListKey, z.ZodOptional<z.ZodString>>);

const googleAnswers = z.strictObject({
  customer_match_terms: z.literal('accepted').describe("The user accepts Google's Customer Match policy for this ad account: https://support.google.com/adspolicy/answer/6299717"),
  consent: z.enum(['granted', 'not_required']).describe('granted: everyone in the list agreed to the use of their data for ads and personalization. not_required: nobody in it lives in the EEA, the UK or Switzerland'),
});
const microsoftAnswers = z.strictObject({ customer_match_terms: z.literal('accepted').describe("The user accepts Microsoft's Customer Match terms for this ad account: https://go.microsoft.com/fwlink/?linkid=2106709") });

const payload = (providers: readonly CustomerListProvider[]) => z.strictObject({
  provider: z.enum(providers), account_id: z.string().min(1).max(200),
  audience_id: z.string().min(1).max(100).optional().describe('An existing customer list'),
  new_audience: z.strictObject({
    name: z.string().trim().min(1).max(128),
    customer_file_source: z.enum(['USER_PROVIDED_ONLY', 'PARTNER_PROVIDED_ONLY', 'BOTH_USER_AND_PARTNER_PROVIDED']).optional().describe('Required for Meta only: who collected the data'),
  }).optional().describe('Creates a new customer list first'),
  action: z.enum(['add', 'remove', 'replace']).default('add').describe('replace removes everyone else from the audience. Google, Meta, Microsoft and TikTok only'),
  ...fileFields,
  columns: z.partialRecord(z.enum(LIST_KEYS), z.string().min(1).max(200)).optional().describe('Header of a column with an unusual name'),
  phone_country_code: countryCodeField,
  people: z.array(person).min(1).max(1000).optional().describe('Only for short lists. Prefer a file'),
  limited_data_use: z.boolean().optional().describe('Meta only: Limited Data Use for people in US states with privacy laws'),
  google: googleAnswers.optional().describe('Google only, to add or replace people. Ask the user both questions. Never assume an answer'),
  microsoft: microsoftAnswers.optional().describe('Microsoft only, to add or replace people. Ask the user first. Never assume the answer'),
}).superRefine((value, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Boolean(value.audience_id) === Boolean(value.new_audience)) issue('Pass either audience_id or new_audience');
  if (value.new_audience && value.action !== 'add') issue('A new audience is empty. Use action add');
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.people)) !== 1) issue('Pass one of media_id, file_path or people');
  if (value.google && value.provider !== 'google') issue('google is for Google only');
  if (value.microsoft && value.provider !== 'microsoft') issue('microsoft is for Microsoft only');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
});

function targetOf(ctx: ToolContext, provider: string, accountId: string): { native: AdProvider; target: CustomerListTarget } {
  const native = ctx.providers.get(provider), target = native.customerLists?.(accountId);
  if (!target) throw new AdportError('INVALID_INPUT', `Customer lists are not available on this ${provider} connection.`);
  return { native, target };
}

export function customerListTools(providers: readonly CustomerListProvider[]): AnyToolDefinition[] {
  if (!providers.length) return [];
  return [guardedWriteTool({
    name: 'customer_list_upload', namespace: 'audiences', sourceProviders: providers, catalog: { category: 'audiences', exposure: 'standard' },
    description: 'Add people to a customer list of an ad platform, remove them or replace the list, from a CSV with emails, phone numbers or other customer data. Creates the audience if needed. Pass the file itself: Adport reads it, brings it into the form the platform wants and hashes it, so do not open it or copy its contents. Values may be plain or already SHA-256.',
    provider: 'audiences', kind: 'update', destructive: true, openWorld: true, sensitiveInputs: ['people'], payload: payload(providers),
    contextTarget(ctx, input) {
      const { native, target } = targetOf(ctx, input.provider, input.account_id), plan = (op: Parameters<AdProvider['previewWrite']>[0]) => planCustomerList(target, op, ctx.media ?? new LocalMediaResolver());
      return { accountId: input.account_id, provider: {
        id: native.id, capabilities: () => native.capabilities(), listAccounts: () => native.listAccounts(), report: query => native.report(query),
        previewWrite: async (op, guard) => { const { execute: _execute, ...preview } = await writePlanFor(guard, () => plan(op)); return preview; },
        applyWrite: async (op, guard) => (await writePlanFor(guard, () => plan(op))).execute(),
      } };
    },
    protect: (ctx, input) => input.people ? { ...input, people: protectPeople(targetOf(ctx, input.provider, input.account_id).target, input.people as ListedPerson[], input.phone_country_code) } : input,
  })];
}
