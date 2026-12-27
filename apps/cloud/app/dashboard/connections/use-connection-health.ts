import { useCallback, useEffect, useState } from 'react';
import type { ConnectionHealth } from '@/lib/connections/health';
import type { ProviderCategory } from '@/lib/connections/providers';

type Checks = Record<string, ConnectionHealth | 'retrying'>;

export function useConnectionHealth(organizationId: string, category: ProviderCategory, revision: string) {
  const key = JSON.stringify([organizationId, category, revision]);
  const [result, setResult] = useState<{ key: string; checks: Checks; signal: AbortSignal }>();
  const read = useCallback(async (signal: AbortSignal, provider?: string): Promise<Record<string, ConnectionHealth>> => {
    try {
      const response = await fetch('/api/connections/health', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_id: organizationId, category, provider }),
      });
      if (response.ok) return await response.json();
    } catch { /* A transport failure says nothing about the grant. */ }
    return {};
  }, [organizationId, category]);

  useEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      const checks = await read(signal);
      if (!signal.aborted) setResult({ key, checks, signal });
    }, 100);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, read, revision]);

  async function retry(provider: string) {
    if (result?.key !== key || result.checks[provider] === 'retrying') return;
    const { signal } = result;
    function update(status: ConnectionHealth | 'retrying') {
      setResult(current => current?.signal === signal ? { ...current, checks: { ...current.checks, [provider]: status } } : current);
    }
    update('retrying');
    const checks = await read(signal, provider);
    if (!signal.aborted) update(checks[provider] ?? 'unknown');
  }

  return { health: (id: string) => result?.key === key ? result.checks[id] ?? 'unknown' : 'checking' as const, retry };
}
