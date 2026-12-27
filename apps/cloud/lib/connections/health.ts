import type { AdportRuntime } from '@adport/core';
import { withinReadDeadline } from '../read-deadline';
import { AccountScopedProvider } from './account-scope';
import { providerCategory, type ProviderCategory } from './providers';

export type ConnectionHealth = 'connected' | 'empty' | 'reconnect' | 'limited' | 'unknown';

export function failedCheck(error: unknown): ConnectionHealth {
  const message = error instanceof Error ? error.message : '';
  if (/\b429\b|rate.?limit|quota|too many requests|\b5\d\d\b/i.test(message)) return 'unknown';
  if (/\b403\b|permission|insufficient.scope|access denied/i.test(message)) return 'limited';
  if (/\b401\b|invalid_grant|invalid_token|token (?:has )?expired|revoked|OAuth.*failed.*400|code 190\b/i.test(message)) return 'reconnect';
  return 'unknown';
}

// A single live read checks the grant. Never enumerate the grant or probe disabled accounts.
export async function checkConnections(runtime: AdportRuntime, category: ProviderCategory, only?: string) {
  const results: Record<string, ConnectionHealth> = {};
  const queue = runtime.ctx.providers.list().filter(p => (!only || p.id === only) && providerCategory(p.id) === category);
  async function worker() {
    for (let source; (source = queue.shift());) {
      const provider = source.id;
      if (!(source instanceof AccountScopedProvider)) continue;
      const account_id = source.firstEnabledId();
      if (!account_id) { results[provider] = 'empty'; continue; }
      const tool = provider === 'gsc' ? 'gsc_get_site' : provider === 'gtm' ? 'gtm_list_containers'
        : category === 'analytics' ? 'analytics_goals' : 'campaigns_list';
      const input = tool === 'campaigns_list' ? { provider, account_id, limit: 1 }
        : tool === 'analytics_goals' ? { provider, account_id } : { account_id };
      try {
        await withinReadDeadline(runtime.registry.call(tool, input, runtime.ctx), 8000);
        results[provider] = 'connected';
      } catch (error) {
        results[provider] = failedCheck(error);
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return results;
}
