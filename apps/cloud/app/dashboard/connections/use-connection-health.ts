import { useEffect, useState } from 'react';
import type { ConnectionHealth } from '@/lib/connections/health';
import type { ProviderCategory } from '@/lib/connections/providers';

type Checks = Record<string, ConnectionHealth>;

export function useConnectionHealth(organizationId: string, category: ProviderCategory, revision: string) {
  const key = JSON.stringify([organizationId, category, revision]);
  const [result, setResult] = useState<{ key: string; checks: Checks }>();
  useEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    async function check() {
      let checks: Checks = {};
      try {
        const response = await fetch('/api/connections/health', {
          method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ organization_id: organizationId, category }),
        });
        if (response.ok) checks = await response.json();
      } catch { /* A transport failure says nothing about the grant. */ }
      if (!controller.signal.aborted) setResult({ key, checks });
    }
    const timer = setTimeout(check, 100);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, organizationId, category, revision]);
  return (id: string) => result?.key === key ? result.checks[id] ?? 'unknown' : 'checking';
}
