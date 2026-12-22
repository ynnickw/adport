import { createMockContext } from '../../core/test/fixtures/mock-provider.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fullCampaignReplacement, withProjectRouting, type PolicyEngine } from '@adport/core';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { expect, it } from 'vitest';
import { createMcpServer } from '../src/index.js';
import { ADPORT_UI_URI, viewForTool } from '../src/ui/index.js';
import { PROVIDER_LOGOS } from '../src/ui/provider-logos.js';
import { providerModules } from './provider-fixtures.js';
import connectedCatalog from './fixtures/connected-tool-catalog.json';

it('maps every registered tool to a branded view and supplies a structured review for every guarded preview and apply', async () => {
  const home = mkdtempSync(join(tmpdir(), 'adport-widget-coverage-'));
  const previous = process.env.ADPORT_HOME; process.env.ADPORT_HOME = home;
  const client = new Client({ name: 'widget-coverage', version: '1' });
  const runtime = withProjectRouting(await createMockContext({ providerModules: providerModules(), mediaTools: true }), {
    list: async () => [], resolve: async () => { throw new Error('No provider access in this test'); },
  });
  const server = createMcpServer({ runtime, includeRawTools: true });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(st), client.connect(ct)]);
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
      expect(tool._meta, source.name).toMatchObject({ ui: { resourceUri: ADPORT_UI_URI } });
      expect(tool._meta?.['openai/outputTemplate'], source.name).toBe(ADPORT_UI_URI);
      const view = source.presentation ?? viewForTool(source.name, source.annotations.readOnly ?? false);
      if (source.name === 'projects_list') expect(view).toBe('data');
      if (!source.presentation && source.annotations.readOnly && !/^(accounts_list|report|audit_|recommendations_)/.test(source.name)) expect(['data','receipt']).toContain(view);
      if (source.sourceProviders) {
        for (const platform of source.sourceProviders) expect(PROVIDER_LOGOS[platform], source.name).toContain('<svg');
      } else if (source.namespace !== 'core' && source.namespace !== 'audit' && source.namespace !== 'mock') expect(PROVIDER_LOGOS[source.namespace], source.name).toContain('<svg');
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
        validate: async (_provider: unknown, op: { tool: string }) => { expect(op.tool).toBe(source.name); return { pendingOperationId: 'pending', expiresAt: '2099-01-01T00:00:00Z', preview: planned }; },
        apply: async (_provider: unknown, op: { tool: string }, pending: string) => { expect(op.tool).toBe(source.name); expect(pending).toBe('pending'); return { result: { applied: true, resourceIds: ['example'] }, preview: planned }; },
      } as unknown as PolicyEngine;
      const args = source.name === 'campaign_set_status'
        ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', status: 'paused' }
        : source.name === 'campaign_set_budget'
          ? { provider: 'meta', account_id: '1234567890', campaign_id: '123', daily_budget: 25 }
          : source.name === 'ad_group_set_status'
            ? { provider: 'meta', account_id: '1234567890', ad_group_id: '123', status: 'paused' }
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
    await client.close(); await server.close();
    if (previous === undefined) delete process.env.ADPORT_HOME; else process.env.ADPORT_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
