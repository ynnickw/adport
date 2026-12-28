import 'server-only';
import { providerFailure } from '@adport/core';
import { isCloudProvider } from '../types';

type Surface = 'mcp' | 'dashboard' | 'api';
export function operationHealth(surface: Surface, provider: unknown, started: number, error?: unknown) {
  const name = typeof provider === 'string' && isCloudProvider(provider) ? provider : 'shared';
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const outcome = error === undefined ? 'ok' : code === 'QUEUE_TIMEOUT' ? 'pool_timeout'
    : code === 'QUERY_TIMEOUT' || /time[ds]? ?out|timeout|took too long/i.test(message) ? 'timeout'
    : /(?:oauth|token).{0,40}refresh|refresh.{0,40}(?:oauth|token)/i.test(message) ? 'refresh_failure'
    : providerFailure(error);
  return { event: 'cloud_operation', surface, provider: name, outcome, ms: Math.max(0, Date.now() - started) };
}
