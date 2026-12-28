'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';

const regions = [
  { value: 'us', label: 'US Cloud (us.posthog.com)' },
  { value: 'eu', label: 'EU Cloud (eu.posthog.com)' },
];

/** PostHog Cloud regions are separate authorization servers, so the region is chosen before consent. */
export function PostHogConnectButton({ organizationId, actionLabel, connected, returnTo }: { organizationId: string; actionLabel?: string; connected: boolean; returnTo?: string }) {
  const [open, setOpen] = useState(false);
  const [region, setRegion] = useState('us');
  const action = actionLabel ?? (connected ? 'Reconnect' : 'Connect');
  const query = new URLSearchParams({ organization_id: organizationId, posthog_region: region });
  if (returnTo) query.set('return_to', returnTo);
  return <><Button className="button secondary" type="button" onClick={() => setOpen(true)} aria-label={`${action} PostHog`}>{action}</Button>
    {open ? <Dialog title={`${action} PostHog`} onClose={() => setOpen(false)}>
      <div className="stack">
        <label className="field"><span className="field-label">PostHog Cloud region</span>
          <Select aria-label="PostHog Cloud region" value={region} onValueChange={setRegion} options={regions} />
        </label>
        <p>Sign in to PostHog and choose the projects to connect. Adport requests read-only access to project settings, Actions, event definitions and queries.</p>
        <a className="button" href={'/api/oauth/posthog/start?' + query}>Continue to PostHog</a>
      </div>
    </Dialog> : null}</>;
}
