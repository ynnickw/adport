import { expect, it } from 'vitest';
import { createContext, DEFAULT_POLICY, PolicyEngine, type AdProvider, type WriteOperation, type WritePreview } from '@adport/core';
import { PROVIDER_LABELS } from '@/lib/connections/providers';
import { closeDbForTests, db } from '@/lib/db';
import { PostgresPendingStore, PostgresAuditStore, resolveMembership } from '@/lib/repository';
import { applySelection, selectionReceipt } from '@/lib/runtime/approval-selection';
import { createTestUser, deleteTestUsers, describeDatabase } from './fixtures/supabase';
import recorded from './fixtures/platform-previews.json';
import { googleTools } from '@adport/provider-google';
import { metaTools } from '@adport/provider-meta';
import { appleTools } from '@adport/provider-apple';
import { ebayTools } from '@adport/provider-ebay';
import { tiktokTools } from '@adport/provider-tiktok';
import { gravityTools } from '@adport/provider-gravity';
import { gtmTools } from '@adport/provider-gtm';
import { microsoftTools } from '@adport/provider-microsoft';
import { xTools } from '@adport/provider-x';
import { linkedinTools } from '@adport/provider-linkedin';
import { openaiTools } from '@adport/provider-openai';
import { redditTools } from '@adport/provider-reddit';
import { snapchatTools } from '@adport/provider-snapchat';
import { spotifyTools } from '@adport/provider-spotify';
import { pinterestTools } from '@adport/provider-pinterest';

const factories = {
  google: googleTools,
  meta: metaTools,
  apple: appleTools,
  ebay: ebayTools,
  tiktok: tiktokTools,
  gravity: gravityTools,
  gtm: gtmTools,
  microsoft: microsoftTools,
  x: xTools,
  linkedin: linkedinTools,
  openai: openaiTools,
  reddit: redditTools,
  snapchat: snapchatTools,
  spotify: spotifyTools,
  pinterest: pinterestTools,
};

describeDatabase('independent approval selection', () => {
  it('runs a recorded update through every writable platform’s native tool schema in a single selection', async () => {
    const user = (await createTestUser('selection')).id;
    try {
      const { organizationId } = await resolveMembership(user);
      const principal = { organizationId, userId: user, role: 'owner' as const, scopes: ['tools:read', 'tools:write'] };
      const enabled = Object.keys(PROVIDER_LABELS).filter(p => !['ga4','gsc','matomo','posthog'].includes(p));
      expect(Object.keys(factories).sort()).toEqual(enabled.sort());
      const fixtures = recorded as unknown as Array<{ op: WriteOperation; preview: WritePreview }>;
      const writes: string[] = [];
      const modules = Object.entries(factories).map(([id, factory]) => {
        const { op, preview } = fixtures.find(f => f.op.provider === id && f.op.kind === 'update')!;
        const provider = { id, listAccounts: async () => [], previewWrite: async () => preview,
          applyWrite: async (change: WriteOperation) => { writes.push(change.provider); return { applied: true, resourceIds: [] }; },
          capabilities: () => { throw new Error('Unexpected capability read'); }, report: async () => { throw new Error('Unexpected report'); },
        } satisfies AdProvider;
        return { provider, tools: factory(provider as never), op };
      });
      const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true, max_budget_delta_pct: null };
      await db()`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${organizationId}`;
      await db()`insert into public.organization_settings (organization_id, policy) values (${organizationId}, ${db().json(policy)})
        on conflict (organization_id) do update set policy = excluded.policy`;
      const engine = new PolicyEngine(policy, new PostgresPendingStore(principal), new PostgresAuditStore(principal));
      const runtime = await createContext({ providerModules: modules, engine });
      const ids: string[] = [];
      for (const { op } of modules) {
        await db()`with connected as (insert into public.connections (organization_id, provider, connected_by)
          values (${organizationId}, ${op.provider}, ${user}) returning id)
          insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
          select ${organizationId}, id, ${op.provider}, ${op.accountId}, 'Fixture', true from connected`;
        const result = await runtime.registry.call(op.tool, { ...op.payload, account_id: op.accountId }, runtime.ctx) as { pending_operation_id: string };
        ids.push(result.pending_operation_id);
      }
      expect(writes).toEqual([]);
      const request = crypto.randomUUID();
      await applySelection(principal, runtime, request, ids);
      expect(writes.sort()).toEqual(enabled);
      expect(await selectionReceipt(principal, request, ids)).toEqual(ids.map(id => ({ id, status: 'applied' })));
    } finally { await deleteTestUsers([user]); await closeDbForTests(); }
  });
});
