'use client';

import { useState, useEffect } from 'react';
import { Button, Input } from '@/components/ui/controls';
import { summary } from '@/lib/marketplace/summary';

export default function Teams() {
  const [result, show] = useState<ReturnType<typeof summary>>();
  const [pending, busy] = useState(false);
  const [status, say] = useState('');
  useEffect(() => {
    if (window.parent !== window)
      void import('@microsoft/teams-js')
        .then(({ app }) => app.initialize())
        .catch(() => say('Open this tab in Microsoft Teams or a separate browser window.'));
  }, []);
  return (
    <main style={{ maxWidth: 660, margin: 'auto', padding: '6vh 5vw' }}>
      <h1>Ad spend</h1>
      <p>
        Use a{' '}
        <a href="/dashboard/developer" target="_blank" rel="noreferrer">
          read-only Adport key
        </a>
        . Your key is cleared after each request.
      </p>
      <form
        style={{ display: 'grid', gap: 14 }}
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const key = String(data.get('key')).trim();
          form.reset();
          show(undefined);
          busy(true);
          say('');
          try {
            const r = await fetch('/api/v1/tools/report', {
              method: 'POST',
              redirect: 'error',
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                level: 'account',
                date_range: data.get('period'),
                limit: 1000,
                metrics: ['spend', 'conversions', 'roas'],
              }),
            });
            if (!r.ok) throw Error();
            const totals = summary(await r.json());
            show(totals);
            if (!totals.rows.length) say('No data for this period.');
          } catch {
            say('A complete report is unavailable. Check your key and connected accounts.');
          } finally {
            busy(false);
          }
        }}
      >
        <Input
          name="key"
          required
          type="password"
          autoComplete="off"
          aria-label="Project key"
          placeholder="Read-only project key"
        />
        <label>
          Report date (UTC){' '}
          <select name="period">
            <option value="yesterday">Yesterday</option>
            <option value="today">Today</option>
          </select>
        </label>
        <Button type="submit" className="button" pending={pending} pendingLabel="Loading…">
          Show report
        </Button>
        <Button type="button" disabled={pending} onClick={() => {
          say('Sample data. No accounts were queried.');
          show({ start: 'Example report', end: '', rows: [
            { currency: 'USD', spend: 425, conversions: 26, roas: 3.4 },
            { currency: 'EUR', spend: 92, conversions: 4, roas: null },
          ] });
        }}>Try sample data</Button>
      </form>
      <p role="status">{status}</p>
      {result && (
        <section>
          <h2>{result.start}</h2>
          {result.rows.map((r) => (
            <p key={r.currency}>
              <strong>
                {r.currency} {r.spend?.toLocaleString() ?? 'N/A'}
              </strong>{' '}
              · {r.conversions ?? 'N/A'} conversions · ROAS {r.roas == null ? 'N/A' : r.roas.toFixed(2) + '×'}
            </p>
          ))}
          <Button
            onClick={() => {
              show(undefined);
              say('');
            }}
          >
            Clear report
          </Button>
        </section>
      )}
    </main>
  );
}
