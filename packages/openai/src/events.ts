import { AdportError, BROWSER_DATA, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionNames, conversionPreview, conversionText, guardedWriteTool, knownTimeZone, sendConversions, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type ResourceSecretStore, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { OpenAIAdsClient } from './client.js';
import { sourceSchema } from './conversions.js';
import type { OpenAIAccount } from './schemas.js';

type Plan = Omit<WritePreview, 'serverValidated'> & { execute(): Promise<WriteResult>; validate?(): Promise<void> };
/** The event names OpenAI knows and the shape of their data. App events are left out, because they need a mobile measurement setup. */
const SHAPES: Record<string, 'contents' | 'customer_action' | 'plan_enrollment'> = {
  appointment_scheduled: 'customer_action', checkout_started: 'contents', contents_viewed: 'contents', items_added: 'contents', lead_created: 'customer_action', order_created: 'contents',
  page_viewed: 'contents', registration_completed: 'customer_action', subscription_created: 'plan_enrollment', trial_started: 'plan_enrollment',
};
const platform: ConversionPlatform = {
  id: 'openai', label: 'OpenAI', batch: 1000, hashed: ['email', 'phone', 'external_id'],
  plain: { ...BROWSER_DATA, oppref: conversionText('ad click', 'oppref', 'Click ID from the page address'), obref: conversionText('browser ID', 'obref', 'Value of the __obref cookie') },
  names: conversionNames(Object.keys(SHAPES), {
    purchase: 'order_created', order: 'order_created', lead: 'lead_created', completeregistration: 'registration_completed', signup: 'registration_completed', initiatecheckout: 'checkout_started', startcheckout: 'checkout_started',
    addtocart: 'items_added', addcart: 'items_added', viewcontent: 'contents_viewed', pageview: 'page_viewed', pagevisit: 'page_viewed', subscribe: 'subscription_created', starttrial: 'trial_started', schedule: 'appointment_scheduled',
  }),
  namesHelp: 'Standard name such as order_created, lead_created or registration_completed. Purchase and Lead work too. Other names become custom events',
};
const WHERE = { web: 'Website', physical_store: 'Store', phone_call: 'Phone', email: 'Email', offline: 'Offline', other: 'Other' } as const;
const input = conversionInput(platform, {
  event_source_id: z.string().min(1).max(256).describe('pixel_id from openai_conversion_sources'),
  event_source: z.enum(['web', 'physical_store', 'phone_call', 'email', 'offline', 'other']).describe('Where the events happened. web needs event_source_url'),
});
type Input = ConversionPayload & { event_source_id: string; event_source: keyof typeof WHERE };

const DAY_MS = 86_400_000, CURRENCIES = new Set(Intl.supportedValuesOf('currency')), CUSTOM = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/i;
// ISO 4217. Intl follows everyday use instead and rounds some of these currencies differently.
const NO_DECIMALS = new Set('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'.split(' ')), THREE_DECIMALS = new Set('BHD IQD JOD KWD LYD OMR TND'.split(' '));
const minorUnits = (value: number, currency: string) => Math.round(value * 10 ** (NO_DECIMALS.has(currency) ? 0 : THREE_DECIMALS.has(currency) ? 3 : 2));

/** OpenAI refuses all events of a request for one like these, so they do not leave Adport. */
function problem(source: Input['event_source'], now: number, { name, at, value, currency, url, customer }: Conversion): string | undefined {
  if (at > now + 60_000) return 'in the future';
  if (at < now - 7 * DAY_MS) return 'older than 7 days, which OpenAI does not take';
  if (!SHAPES[name] && (!CUSTOM.test(name) || ['custom', 'app_installed', 'app_opened'].includes(name.toLowerCase()))) return 'with an event name OpenAI does not take. Own names can have letters, digits, _ and -';
  if (!Object.keys(customer).length) return 'without an email, phone, click ID or other data to match a person';
  if (source === 'web' && !url) return 'without event_source_url, which OpenAI needs for websites';
  if (value !== undefined && !currency) return 'with a value but no currency';
  if (currency && !CURRENCIES.has(currency)) return `in a currency that does not exist (${currency})`;
  return undefined;
}

function wire({ name, at, value, currency, content_ids, content_type, url, customer: { email, phone, external_id, oppref, ...browser } }: Conversion, id: string, source: Input['event_source']): Record<string, unknown> {
  const shape = SHAPES[name] ?? 'custom', user = { ...(email ? { emails_sha256: [email] } : {}), ...(phone ? { phone_numbers_sha256: [phone] } : {}), ...(external_id ? { external_ids_sha256: [external_id] } : {}), ...browser };
  return {
    id, type: SHAPES[name] ? name : 'custom', ...(SHAPES[name] ? {} : { custom_event_name: name.toLowerCase() }), timestamp_ms: at, action_source: source, ...(url ? { source_url: url } : {}), ...(oppref ? { oppref } : {}), ...(Object.keys(user).length ? { user } : {}),
    data: { type: shape, ...(value !== undefined && currency ? { amount: minorUnits(value, currency), currency } : {}), ...(content_ids && shape !== 'customer_action' ? { contents: content_ids.map(item => ({ id: item, ...(content_type ? { content_type } : {}) })) } : {}) },
  };
}

const KEY_NAME = 'Adport conversions';
const createdKey = z.object({ api_key: z.string().min(1).max(4096), name: z.string(), api_key_id: z.string().min(1).nullish() });

/** Requests and limits follow OpenAI's Conversions API guide, supported events and conversion setup reference, read on 2026-12-25. */
export class OpenAIEventService {
  constructor(private readonly client: OpenAIAdsClient, private readonly media: MediaResolver, private readonly secrets?: ResourceSecretStore) {}
  private keyScope(accountId: string) { return { provider: 'openai', accountId, businessId: accountId, resourceId: 'conversions', credentialId: 'conversions-api-key' }; }
  private vault(): ResourceSecretStore { if (!this.secrets) throw new AdportError('INVALID_INPUT', 'This Adport installation has no private place for a conversions key.'); return this.secrets; }

  plan(op: WriteOperation, account: OpenAIAccount): Promise<Plan> { return op.tool === 'openai_create_conversions_key' ? this.createKey(account) : this.send(account, op.payload as unknown as Input); }

  private async createKey(account: OpenAIAccount): Promise<Plan> {
    const vault = this.vault(), scope = this.keyScope(account.id), replaces = await vault.has(scope);
    return {
      summary: `${replaces ? 'Replace' : 'Create'} the OpenAI conversions key of "${account.name}"`, changes: [`+ conversions key "${KEY_NAME}"${replaces ? '; replaces the one Adport uses now' : ''}`], coercions: [], budgetDeltas: [],
      review: { provider: 'openai', accountId: account.id, kind: 'create', title: replaces ? 'Replace conversions key' : 'Create conversions key', subject: account.name, fields: [{ label: 'Name at OpenAI', after: KEY_NAME }, { label: 'Used for', after: 'Sending conversions you approve' }], notices: [
        'OpenAI needs a separate key for sending conversions. Adport stores it privately and never shows it.', 'The key works until you revoke it in OpenAI Ads Manager.', ...(replaces ? ['The old key stays valid at OpenAI. Revoke it there if nothing else uses it.'] : []),
      ] },
      execute: async () => {
        const created = await this.client.post('conversions/api_keys', createdKey, { name: KEY_NAME });
        try {
          if (replaces) await vault.delete(scope);
          if (!await vault.putIfAbsent(scope, created.api_key)) throw new Error('taken');
        } catch {
          // The cause could contain the key.
          throw new AdportError('PROVIDER_ERROR', `OpenAI created the key, but Adport could not store it. Revoke "${KEY_NAME}" in OpenAI Ads Manager, then try again.`, created.api_key_id ? { resourceIds: [created.api_key_id] } : undefined);
        }
        return { applied: true, resourceIds: [created.api_key_id ?? account.id], details: { stored_in_adport: true, next_tool: 'openai_send_conversion_events' } };
      },
    };
  }

  private async send(account: OpenAIAccount, payload: Input): Promise<Plan> {
    const { event_source: where, event_source_id: pixel } = payload, now = Date.now(), timeZone = knownTimeZone(account.timezone), key = await this.vault().get(this.keyScope(account.id));
    if (!key) throw new AdportError('INVALID_INPUT', 'OpenAI needs a separate key for sending conversions. openai_create_conversions_key creates it once, after your approval.');
    const source = (await this.client.list('conversions/pixels', sourceSchema, { limit: '500' })).items.find(row => row.pixel_id === pixel);
    if (!source) throw new AdportError('INVALID_INPUT', 'This account has no conversion source with this pixel_id. openai_conversion_sources shows them.');
    const collected = await collectConversions(platform, payload, { media: this.media, timeZone, now, problem: event => problem(where, now, event) }), { found } = collected;
    const ids = conversionIds(found, conversionIdentity), events = found.map((event, index) => wire(event, ids[index]!, where));
    const post = async (validateOnly: boolean, part: unknown[]) => { await this.client.events(pixel, key, { validate_only: validateOnly, integration_source: 'adport', events: part }); return part.length; };
    return {
      ...conversionPreview(platform, { account: account.id, sourceId: pixel, source: source.name, timeZone, collected, settings: `; ${where}`, fields: [{ label: 'Where', after: WHERE[where] }] }),
      validate: async () => { for (let start = 0; start < events.length; start += platform.batch) await post(true, events.slice(start, start + platform.batch)); },
      execute: async () => {
        const received = await sendConversions('OpenAI', pixel, events, platform.batch, part => post(false, part), () => 'Correct the problem and send the same events again. Each one has an ID, so OpenAI counts it once. It only takes events from the last 7 days.');
        return { applied: true, resourceIds: [pixel], details: { event_source_id: pixel, events_sent: events.length, events_received: received } };
      },
    };
  }
}

export function openaiEventTools(): AnyToolDefinition[] {
  const catalog = { category: 'measurement', exposure: 'standard' } as const, common = { namespace: 'openai', provider: 'openai', kind: 'create', catalog } as const;
  return [
    guardedWriteTool({ ...common, name: 'openai_send_conversion_events', destructive: true, sensitiveInputs: ['events'], payload: input,
      description: 'Send conversions such as website purchases, store sales, phone orders or leads of the last 7 days to OpenAI Ads (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. OpenAI checks the events during the preview without saving them.' }),
    guardedWriteTool({ ...common, name: 'openai_create_conversions_key', destructive: false, payload: z.object({}),
      description: 'Create the key OpenAI needs for sending conversions and store it privately in Adport. Needed once per ad account, or after the key was revoked. The key is never shown.' }),
  ];
}
