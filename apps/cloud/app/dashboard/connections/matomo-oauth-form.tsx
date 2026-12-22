'use client';

import { dashboardReadSignal } from '@/lib/dashboard/read-signal';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Input } from '@/components/ui/controls';
import { CopyButton } from '@/components/ui/copy-button';

export function MatomoOAuthForm({ organizationId, returnTo }: { organizationId: string; returnTo?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [instance, setInstance] = useState('');
  const [setup, setSetup] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState<{ instance: string; attempt: number; redirect?: string }>();
  const validInstance = URL.canParse(instance) && new URL(instance).protocol === 'https:';
  const registration = lookup?.instance === instance && lookup.attempt === attempt ? lookup : undefined;
  useEffect(() => {
    if (!setup || !validInstance) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const response = await fetch('/api/oauth/matomo/registration?' + new URLSearchParams({ instance }), { signal: dashboardReadSignal(controller.signal) });
        if (!response.ok) throw new Error('Callback lookup failed.');
        const data = await response.json() as { redirect_uri?: string };
        if (!data.redirect_uri) throw new Error('Callback URL is missing.');
        if (!controller.signal.aborted) setLookup({ instance, attempt, redirect: data.redirect_uri });
      } catch {
        if (!controller.signal.aborted) setLookup({ instance, attempt });
      }
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [instance, setup, attempt, validInstance]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError(''); setBusy(true);
    try {
      const response = await fetch('/api/oauth/matomo/start', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organization_id: organizationId, return_to: returnTo, url: fields.get('url'),
          client_id: fields.get('client_id') || undefined, client_secret: fields.get('client_secret') || undefined }) });
      const result = await response.json() as { redirect?: string; error?: string };
      if (!response.ok || !result.redirect) throw new Error(result.error ?? 'Could not start Matomo authorization.');
      window.location.assign(result.redirect);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start Matomo authorization.'); setBusy(false); }
  }
  return <form className="stack" onSubmit={submit}>
    <label className="field"><span className="field-label">Matomo instance URL</span>
      <Input name="url" type="url" value={instance} onChange={event => setInstance(event.target.value)} placeholder="https://analytics.example.com/matomo" required maxLength={2048} disabled={busy} /></label>
    <details onToggle={event => setSetup(event.currentTarget.open)}><summary>Set up this instance for the first time</summary>
      <p>In Matomo’s OAuth 2.0 settings, register a confidential client with authorization code, refresh tokens and the <code>matomo:read</code> scope.</p>
      {registration?.redirect ? <div className="assistant-code">
        <span>Callback URL</span><pre><code>{registration.redirect}</code></pre>
        <CopyButton key={registration.redirect} value={registration.redirect} label="Copy callback URL" />
      </div> : registration ? <div className="stack">
        <p className="error-callout" role="alert">Could not load the callback URL. Check the public HTTPS instance URL and try again.</p>
        <Button type="button" className="button secondary small" onClick={() => setAttempt(value => value + 1)}>Retry callback lookup</Button>
      </div> : validInstance ? <p role="status">Loading callback URL…</p> : <p>Enter your public HTTPS instance URL to see its callback.</p>}
      <label className="field"><span className="field-label">Client ID</span><Input name="client_id" autoComplete="off" maxLength={512} disabled={busy} /></label>
      <label className="field"><span className="field-label">Client secret</span><Input name="client_secret" type="password" autoComplete="off" maxLength={4096} disabled={busy} /></label>
    </details>
    {error && <p className="error-callout" role="alert">{error}</p>}
    <Button type="submit" className="button" pending={busy} pendingLabel="Connecting…">Continue to Matomo</Button>
  </form>;
}
