'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { createPortal } from 'react-dom';
import { PiChecks, PiCaretUp } from 'react-icons/pi';
import { ProviderLogo, providerLabel } from '../connections/logos';
import { DashboardLink, useDashboardPath } from './dashboard-navigation';

export type QueueEntry = { id: string; provider: string; summary: string; expiresAt: Date };
export type RecentEntry = { provider: string; summary: string; createdAt: Date; count: number };

export function ReviewDock({ pending, recent, selected }: {
  pending: QueueEntry[]; recent: RecentEntry[]; selected?: string;
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [now, setNow] = useState(0);
  const path = useDashboardPath(usePathname());
  // The sidebar replaces this element when the area changes, also while this page is still mounted.
  useEffect(() => setTarget(document.getElementById('review-dock')), [path]);
  useEffect(() => {
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    if (!target || !selected) return;
    const list = target.querySelector<HTMLElement>('.review-list > div');
    const row = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !row || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      const item = row.getBoundingClientRect(), bounds = list.getBoundingClientRect();
      if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
      else if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [target, selected, pending]);
  if (!target) return null;
  const active = pending.filter(row => row.expiresAt.getTime() > now);
  const today = recent.filter(row => row.createdAt.toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10));
  return createPortal(<>
    {active.length > 0 && <section className="review-list">
      <h2>Review queue</h2>
      <div>{active.map(row => {
        const remaining = Math.ceil((row.expiresAt.getTime() - now) / 60_000);
        return <DashboardLink key={row.id} prefetch={false} href={'/dashboard/approvals?review=' + encodeURIComponent(row.id)}
          aria-current={selected === row.id ? 'true' : undefined} title={row.summary}>
          <span className="provider-logo"><ProviderLogo name={row.provider} /></span>
          <span><strong>{row.summary}</strong><small>{providerLabel(row.provider)} <time data-urgent={remaining < 5}>{remaining} min left</time></small></span>
        </DashboardLink>;
      })}</div>
    </section>}
    {today.length > 0 && <details className="recent-changes">
      <summary title="From midnight UTC"><PiChecks aria-hidden="true" />Applied today <span>{today[0]!.count}</span><PiCaretUp aria-hidden="true" /></summary>
      <div>{today.map((row, i) => <DashboardLink href="/dashboard/audit?show=applied" key={i} title={row.summary}>
        <span className="provider-logo"><ProviderLogo name={row.provider} /></span><span><strong>{row.summary}</strong><small>{row.createdAt.toISOString().slice(11,16)} UTC</small></span>
      </DashboardLink>)}</div>
    </details>}
  </>, target);
}
