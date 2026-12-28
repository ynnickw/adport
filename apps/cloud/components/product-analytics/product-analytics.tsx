'use client';

import { Button } from '@/components/ui/controls';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { analyticsPage } from '@/lib/product-analytics/analytics-pages';
import { useToast } from '../ui/toast';
import { BillingAnalyticsContext } from './billing-analytics';
import type { BillingInteraction } from '@/lib/product-analytics/analytics-events';

export const ANALYTICS_PREFERENCES_EVENT = 'adport:analytics-preferences';

export function ProductAnalytics({ projectId, children, noticeFirst = false }: { projectId: string; children?: ReactNode; noticeFirst?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [preference, setPreference] = useState<boolean | null | undefined>();
  const [configured, setConfigured] = useState<boolean>();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lastPage = useRef<string | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let loaded = false;
    async function load() {
      const response = await fetch('/api/analytics', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error();
      const value = await response.json() as { configured: boolean; enabled: boolean | null };
      loaded = true;
      setConfigured(value.configured);
      setPreference(value.enabled);
      return value;
    }
    void load().then(value => { if (value.configured && value.enabled === null) setOpen(true); }).catch(() => {});
    const show = () => {
      setOpen(true); setError('');
      if (!loaded) void load().catch(() => {
        if (!controller.signal.aborted) setError('Your analytics settings could not be loaded. Close this notice and open it again.');
      });
    };
    window.addEventListener(ANALYTICS_PREFERENCES_EVENT, show);
    return () => { controller.abort(); window.removeEventListener(ANALYTICS_PREFERENCES_EVENT, show); };
  }, []);

  useEffect(() => {
    const page = analyticsPage(pathname);
    const key = `${projectId}:${page}`;
    if (!configured || !preference || !page || lastPage.current === key) return;
    lastPage.current = key;
    void fetch('/api/analytics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'page', page }) }).catch(() => {});
  }, [pathname, preference, configured, projectId]);

  const trackBilling = useCallback((interaction: BillingInteraction) => {
    if (!configured || preference !== true) return false;
    void fetch('/api/analytics', { method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ action: 'billing', projectId, interaction }) }).catch(() => {});
    return true;
  }, [configured, preference, projectId]);

  async function save(enabled: boolean) {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/analytics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'preference', enabled }) });
      if (!response.ok) throw new Error();
      setPreference(enabled); setOpen(false); toast('Analytics preference saved.'); router.refresh();
    } catch { setError('Your choice could not be saved. Please try again.'); }
    finally { setSaving(false); }
  }

  const notice = open ? (
    <section className="analytics-notice" role="region" aria-label="Optional product analytics">
      <h2>Help us improve Adport</h2>
      <p>Allow optional analytics to help us improve setup, useful features, and plans. PostHog receives pseudonymous dashboard and hosted-agent usage, role, plan, and outcome metadata. We exclude ad content, account details, credentials, and session recordings.</p>
      <p>You can change your choice in Settings → Account. <a href="https://adport.dev/privacy#product-analytics" target="_blank" rel="noreferrer">Learn more</a></p>
      {configured === false ? <p>Product analytics is currently disabled.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="analytics-notice-actions">
        <Button type="button" disabled={saving} onClick={() => void save(false)}>Decline analytics</Button>
        <Button type="button" disabled={saving || !configured} onClick={() => void save(true)}>Allow analytics</Button>
        <Button type="button" disabled={saving} onClick={() => setOpen(false)}>Close</Button>
      </div>
    </section>
  ) : null;
  return <BillingAnalyticsContext.Provider value={trackBilling}>
    {noticeFirst ? notice : null}{children}{noticeFirst ? null : notice}
  </BillingAnalyticsContext.Provider>;
}
