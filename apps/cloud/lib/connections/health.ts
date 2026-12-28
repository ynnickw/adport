import type { ReadObservation } from './read-health';
import type { AdportRuntime } from '@adport/core';
import { ReadTimeout, withinReadDeadline } from '../read-deadline';
import { providerFailure } from '@adport/core';
import { AccountScopedProvider } from './account-scope';
import { providerCategory, type ProviderCategory } from './providers';

export type ConnectionHealth = 'connected' | 'empty' | 'reconnect' | 'limited' | 'unknown' | 'rate_limit' | 'temporary' | 'partial';

export function failedCheck(error: unknown): ReadObservation['status'] {
  const kind = providerFailure(error);
  if (kind === 'rate_limit' || kind === 'temporary') return kind;
  return kind === 'permission' ? 'limited' : kind === 'authorization' ? 'reconnect' : 'unknown';
}

// Each worker probes one grant at a time. A timeout retires that worker because
// the provider may still be finishing the underlying request.
export async function checkConnections(runtime: AdportRuntime, category: ProviderCategory, only?: string, observations?: ReadObservation[]) {
  const results: Record<string, ConnectionHealth> = {};
  const queue = runtime.ctx.providers.list().filter(p => (!only || p.id === only) && providerCategory(p.id) === category);
  const deadline = Date.now() + 20_000;
  async function worker() {
    for (let source; (source = queue.shift());) {
      if (!(source instanceof AccountScopedProvider)) continue;
      const provider = source.id;
      const ids = source.enabledIds();
      if (!ids.length) { results[provider] = 'empty'; continue; }
      const tool = provider === 'gsc' ? 'gsc_get_site' : provider === 'gtm' ? 'gtm_list_containers'
        : category === 'analytics' ? 'analytics_goals' : 'campaigns_list';
      let status: ConnectionHealth = 'connected';
      const limit = Math.min(ids.length, 16);
      // Rotate bounded samples for large grants, keeping retries deterministic within the hour.
      const offset = ids.length > limit ? (Math.floor(Date.now() / 3_600_000) * limit) % ids.length : 0;
      for (let i = 0; i < limit; i++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) { if (status === 'connected') status = 'partial'; break; }
        const account_id = ids[(offset + i) % ids.length]!;
        const input = tool === 'campaigns_list' ? { provider, account_id, limit: 1 }
          : tool === 'analytics_goals' ? { provider, account_id } : { account_id };
        try {
          await withinReadDeadline(runtime.registry.call(tool, input, runtime.ctx), Math.min(8000, remaining));
          observations?.push({ provider, account: account_id, status: 'connected' });
        } catch (error) {
          status = failedCheck(error);
          observations?.push({ provider, account: account_id, status });
          if (error instanceof ReadTimeout) { results[provider] = status; return; }
          if (status !== 'limited') break;
        }
      }
      results[provider] = status === 'connected' && limit < ids.length ? 'partial' : status;
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  for (const source of queue) results[source.id] = 'unknown';
  return results;
}
