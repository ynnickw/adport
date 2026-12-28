import { createMockContext } from '../../core/test/fixtures/mock-provider.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fullCampaignReplacement, withProjectRouting, type PolicyEngine } from '@adport/core';
import { expect, it } from 'vitest';
import { createMcpServer } from '../src/index.js';
import { ADPORT_UI_URI, showsCard, viewForTool } from '../src/ui/index.js';
import { PROVIDER_LOGOS } from '../src/ui/provider-logos.js';
import { providerModules } from './provider-fixtures.js';
import { connect } from './widget-harness.js';
import connectedCatalog from './fixtures/connected-tool-catalog.json';

it('gives every change and decision aid a card, leaves lookups without one, and supplies a structured review for every guarded preview and apply', async () => {
  const home = mkdtempSync(join(tmpdir(), 'adport-widget-coverage-'));
  const previous = process.env.ADPORT_HOME; process.env.ADPORT_HOME = home;
  const runtime = withProjectRouting(await createMockContext({ providerModules: providerModules(), mediaTools: true }), {
    list: async () => [], resolve: async () => { throw new Error('No provider access in this test'); },
  });
  try {
    const client = await connect(createMcpServer({ runtime, includeRawTools: true }));
    const scanned = (await client.listTools()).tools;
    const exposed = runtime.registry.list().filter(source => !fullCampaignReplacement(source.name));
    expect(scanned).toHaveLength(exposed.length);
    // Names originate in the 2026-11-04 connected catalog; view expectations
    // include intentional widget upgrades. Also verify newer registered tools.
    for (const entry of connectedCatalog) {
      const source = runtime.registry.get(entry.name);
      const view = source.presentation ?? viewForTool(source.name, source.annotations.readOnly ?? false);
      if (entry.view) expect(view, entry.name).toBe(entry.view);
      if (entry.guarded) expect(source.input.shape.pending_operation_id, entry.name).toBeDefined();
    }
    for (const source of exposed) {
      const tool = scanned.find(item => item.name === source.name)!;
      const view = source.presentation ?? viewForTool(source.name, source.annotations.readOnly ?? false);
      const card = showsCard(source.name, view);
      expect(tool._meta?.['openai/outputTemplate'], source.name).toBe(card ? ADPORT_UI_URI : undefined);
      if (card) expect(tool._meta, source.name).toMatchObject({ ui: { resourceUri: ADPORT_UI_URI } });
      else expect(tool._meta, source.name).not.toHaveProperty('ui');
      if (!source.annotations.readOnly) expect(card, source.name).toBe(true);
      if (source.name === 'projects_list') expect(view).toBe('data');
      if (!source.presentation && source.annotations.readOnly && !/^(accounts_list|report|audit_|recommendations_)/.test(source.name)) expect(['data','receipt']).toContain(view);
      if (source.sourceProviders) {
        for (const platform of source.sourceProviders) expect(PROVIDER_LOGOS[platform], source.name).toContain('<svg');
      } else if (source.namespace !== 'core' && source.namespace !== 'audit' && source.namespace !== 'mock') expect(PROVIDER_LOGOS[source.namespace], source.name).toContain('<svg');
    }
    const carded = (name: string) => scanned.find(tool => tool.name === name)?._meta?.ui !== undefined;
    for (const name of ['projects_list', 'accounts_list', 'campaigns_list', 'google_gaql', 'meta_insights', 'google_conversion_actions', 'google_conversion_request_status']) {
      expect(carded(name), name).toBe(false);
    }
    for (const name of ['report', 'recommendations_list', 'meta_list_ads', 'media_distribution_plan', 'apple_recommendations',
      'google_keyword_ideas', 'microsoft_keyword_ideas', 'pinterest_keyword_metrics', 'apple_suggestions', 'apple_search_suggestions',
      'linkedin_budget_pricing', 'linkedin_supply_forecast', 'meta_delivery_estimate', 'pinterest_audience_estimate', 'snapchat_audience_size',
      'spotify_audience_estimate', 'spotify_bid_estimate']) {
      expect(carded(name), name).toBe(true);
    }
    // Exercise each actual guarded handler without making network requests or
    // duplicating the tool definitions. Input validation is covered by providers.
    let guarded = 0;
    const base = await createMockContext({ providerModules: providerModules(), mediaTools: true });
    for (const source of base.registry.list()) {
      if (!source.input.shape.pending_operation_id || source.namespace === 'audit') continue;
      guarded++;
      const planned = { summary: 'Review "Example"', changes: ['~ status ACTIVE → PAUSED'], coercions: [], budgetDeltas: [], serverValidated: false };
      const engine = {
        validateSet: async (op: { tool: string }) => { expect(op.tool).toBe(source.name); return { pendingOperationId: 'pending', expiresAt: '2099-01-01T00:00:00Z', preview: planned }; },
        applySet: async (op: { tool: string }, _set: unknown, pending: string) => { expect(op.tool).toBe(source.name); expect(pending).toBe('pending'); return { result: { applied: true, resourceIds: ['example'] }, preview: planned }; },
        validate: async (_provider: unknown, op: { tool: string }) => { expect(op.tool).toBe(source.name); return { pendingOperationId: 'pending', expiresAt: '2099-01-01T00:00:00Z', preview: planned }; },
        apply: async (_provider: unknown, op: { tool: string }, pending: string) => { expect(op.tool).toBe(source.name); expect(pending).toBe('pending'); return { result: { applied: true, resourceIds: ['example'] }, preview: planned }; },
      } as unknown as PolicyEngine;
      const args: Record<string, unknown> & { provider?: string } = source.name === 'campaigns_bulk_update'
        ? { provider: 'meta', account_id: '1234567890', changes: [{ provider: 'meta', account_id: '1234567890', level: 'campaign', id: '123', status: 'paused' }] }
        : source.name === 'customer_list_upload'
        ? { provider: 'meta', account_id: '1234567890', audience_id: '123', people: [{ email: 'mary@example.com' }] }
        : source.name === 'campaign_set_status'
        ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', status: 'paused' }
        : source.name === 'campaign_duplicate'
        ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', name: 'New name' }
        : source.name === 'ad_group_duplicate'
        ? { provider: 'meta', account_id: '1234567890', ad_group_id: '123' }
        : source.name === 'ad_duplicate'
        ? { provider: 'meta', account_id: '1234567890', ad_id: '123' }
        : source.name === 'campaign_rename'
        ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', name: 'New name' }
        : source.name === 'ad_group_rename'
        ? { provider: 'meta', account_id: '1234567890', ad_group_id: '123', name: 'New name' }
        : source.name === 'campaign_set_budget'
          ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', daily_budget: 25 }
          : source.name === 'ad_group_set_status'
            ? { provider: 'meta', account_id: '1234567890', ad_group_id: '123', status: 'paused' }
            : source.name === 'ad_group_set_budget'
              ? { provider: 'meta', account_id: '1234567890', ad_group_id: '123', daily_budget: 25 }
              : source.name === 'ad_set_status'
                ? { provider: 'meta', account_id: '1234567890', ad_id: '123', status: 'paused' }
                : { account_id: 'example', name: 'Example', status: 'PAUSED', arbitrary_setting: { enabled: false } };
      const media = { scopeId: 'example', get: async () => undefined, previewWrite: async () => planned, applyWrite: async () => ({ applied: true, resourceIds: [] }) } as unknown as NonNullable<typeof base.ctx.media>;
      const preview = await source.handler(args as never, { ...base.ctx, engine, media });
      const applied = await source.handler({ ...args, pending_operation_id: 'pending' } as never, { ...base.ctx, engine, media });
      for (const result of [preview, applied]) {
        expect(source.output!.safeParse(result).success, source.name).toBe(true);
        expect(result, source.name).toHaveProperty('preview.review.provider', args.provider ?? (source.name.startsWith('media_') ? 'media' : source.namespace));
        expect(result, source.name).toHaveProperty('preview.review.accountId', args.account_id);
        expect(result, source.name).toHaveProperty('preview.review.fields');
      }
    }
    expect(guarded).toBeGreaterThan(60);
  } finally {
    if (previous === undefined) delete process.env.ADPORT_HOME; else process.env.ADPORT_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
