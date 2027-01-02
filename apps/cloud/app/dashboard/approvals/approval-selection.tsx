'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PiCaretDown, PiChecks } from 'react-icons/pi';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { Button, Checkbox } from '@/components/ui/controls';
import { DashboardPageHeader, formatMoney } from '@/components/ui/ui';
import type { selectionAmounts } from '@/lib/runtime/selection-targets';
import { HoldToApply } from './approve-button';

interface Row {
  id: string; summary: string; provider: string; account: string; expires: number; warning: boolean;
  keys?: string[]; amounts: ReturnType<typeof selectionAmounts>; details: ReactNode;
}
const statuses = {
  applied: 'Applied', processing: 'Processing', warnings: 'Applied with warnings · Check history',
  refused: 'Refused · Request a new preview', skipped: 'Not sent · Request a new preview',
  unconfirmed: 'Unconfirmed · Check the platform before retrying',
};
type Result = { id: string; status: keyof typeof statuses };

function totals(rows: Row[]) {
  const amounts = new Map<string, string | number>();
  for (const { kind, currency, fromMicros, toMicros } of rows.flatMap(row => row.amounts)) {
    if (kind === 'bid') continue;
    if (!currency || fromMicros === undefined || kind === 'other') {
      amounts.set('unknown', 'Some amounts are excluded. Review each preview.');
      continue;
    }
    const delta = toMicros - fromMicros;
    if (!delta) continue;
    const key = [currency, kind, delta > 0 ? '+' : '−'].join(' ');
    amounts.set(key, Number(amounts.get(key) ?? 0) + Math.abs(delta));
  }
  return [...amounts].map(([key, value]) => {
    if (typeof value === 'string') return value;
    const [currency, kind, sign] = key.split(' ');
    return `${sign}${formatMoney(value / 1e6, currency)} ${currency} ${kind === 'daily' ? 'daily' : 'lifetime'}`;
  });
}

export function ApprovalSelection({ projectId, rows, children, pager }: {
  projectId: string; rows: Row[]; children: ReactNode; pager: ReactNode;
}) {
  const router = useRouter();
  const [selecting, setSelecting] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [ids, setIds] = useState<string[]>([]);
  const [now, setNow] = useState(0);
  const [pending, setPending] = useState(false);
  const [results, setResults] = useState<Result[]>();
  const [error, setError] = useState('');
  const sent = useRef(false);
  useEffect(() => {
    if (!selecting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selecting]);
  const selected = rows.filter(row => ids.includes(row.id));
  const platforms = new Set(selected.map(row => row.provider)).size;
  const keys = new Set(selected.flatMap(row => row.keys ?? []));
  const invalid = selected.length !== ids.length || selected.some(row => !row.keys || row.expires <= now)
    || keys.size !== selected.reduce((n, row) => n + (row.keys?.length ?? 0), 0);
  const locked = pending || !!results || !!error;
  const finish = () => {
    if (locked) { router.refresh(); }
    setSelecting(false); setExpanded({}); setIds([]); setResults(undefined); setError(''); sent.current = false;
  };
  async function approve() {
    if (sent.current || invalid || selected.length < 2 || selected.some(row => row.expires <= Date.now())) return;
    sent.current = true;
    setPending(true);
    try {
      const response = await fetch('/api/approvals/selection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, pendingIds: selected.map(row => row.id), requestId: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok && response.status < 500 && body.error) setError(body.error);
      else if (!response.ok || !Array.isArray(body.results)) throw new Error();
      else setResults(body.results);
    } catch { setError('Could not confirm the result. Check the audit history before retrying.'); }
    finally { setPending(false); }
  }
  return <main className="page">
    <DashboardPageHeader title="Approvals" action={selecting
      ? <Button className="button secondary" disabled={pending} onClick={finish}>{locked ? 'Done' : 'Cancel'}</Button>
      : <><Button className="button secondary select-changes" onClick={() => { setNow(Date.now()); setSelecting(true); }}><PiChecks aria-hidden="true" />Select changes</Button>{pager}</>} />
    {!selecting ? children : <section className="approval-selection" aria-label="Select changes">
      <div className="selection-list">
        {rows.map(row => {
          const checked = ids.includes(row.id);
          const result = results?.find(r => r.id === row.id);
          if (results && !result) return null;
          const reason = !row.keys ? 'Review separately' : row.expires <= now ? 'Expired'
            : !checked && row.keys.some(key => keys.has(key)) ? 'Overlapping target'
            : !checked && ids.length >= 20 ? '20 selected' : undefined;
          const amount = row.amounts.length === 1 ? row.amounts[0] : undefined;
          const open = expanded[row.id] ?? row.warning;
          return <div className="selection-row" key={row.id}>
            {!results && <label className="selection-check">
              <Checkbox checked={checked} disabled={locked || (!checked && !!reason)} aria-label={row.summary}
                onChange={() => setIds(checked ? ids.filter(id => id !== row.id) : [...ids, row.id])} />
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 10.2 8.6 13.3 14.5 7" /></svg>
            </label>}
            <Button type="button" className="selection-preview" aria-expanded={open} aria-controls={`preview-${row.id}`}
              onClick={() => setExpanded(current => ({ ...current, [row.id]: !open }))}>
              <span className="selection-title">
                <small><span className="provider-logo"><ProviderLogo name={row.provider} /></span>{providerLabel(row.provider)} · {row.account}</small>
                <strong>{row.summary}</strong>
                {amount?.currency && amount.fromMicros !== undefined && <span className="selection-diff">
                  {formatMoney(amount.fromMicros / 1e6, amount.currency)} → {formatMoney(amount.toMicros / 1e6, amount.currency)} {amount.currency}
                </span>}
              </span>
              <span className="selection-meta">{result ? statuses[result.status] : reason ?? <>{row.warning && 'Review notes · '}{Math.ceil((row.expires - now) / 60_000)} min left</>}</span>
              <PiCaretDown aria-hidden="true" />
            </Button>
            <div className="selection-details" id={`preview-${row.id}`} hidden={!open}>{row.details}</div>
          </div>;
        })}
      </div>
      <div className="selection-bar">
        <div id="selection-summary" role="status"><strong>{results ? 'Approval results' : `${selected.length} selected`}</strong>
          {results ? <a href="/dashboard/audit">View audit history</a> : <small>{invalid ? 'Selection changed. Clear it and review again.' : selected.length < 2 ? 'Choose 2 to 20 changes' :
            [`${platforms} platform${platforms === 1 ? '' : 's'}`, ...totals(selected)].join(' · ')}</small>}
        </div>
        {!locked && ids.length > 0 && <Button className="selection-clear" onClick={() => setIds([])}>Clear</Button>}
        {!results && !error && <HoldToApply key={JSON.stringify([ids, invalid])} description="selection-summary"
          label={`Hold to approve${selected.length ? ' (' + selected.length + ')' : ''}`} disabled={invalid || selected.length < 2} pending={pending} onApply={() => void approve()} />}
        {error && <p role="alert" className="field-error">{error}</p>}
      </div>
    </section>}
  </main>;
}
