'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/controls';
import { SearchField } from '@/components/ui/list-controls';
import { Empty } from '@/components/ui/ui';
import { Dialog } from '@/components/ui/dialog';
import { ProviderConnections, type ConnectionView, type OAuthProviderView } from './provider-connections';
import { FunnelStep } from '@/components/product-analytics/billing-analytics';
import { matchesProvider } from '@/lib/connections/providers';

export function AddProviderDialog({ projectId, projectName, providers, connections, category, className = 'button' }: {
  projectId: string; projectName: string; providers: OAuthProviderView[]; connections: ConnectionView[];
  category: 'advertising' | 'analytics'; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const analytics = category === 'analytics';
  const label = analytics ? 'Add source' : 'Add accounts';
  const choices = providers.filter(provider => provider.available || connections.some(connection => connection.provider === provider.id && (connection.pendingReconnectId || connection.accountSelectionId && !connection.accountSelectionUnavailable)));
  const unavailable = query.trim() && providers.some(provider => !provider.available && matchesProvider(provider.id, query));
  const matching = choices.filter(provider => matchesProvider(provider.id, query));
  return <>
    <Button type="button" className={className} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setQuery(''); setOpen(true); }}>{label}</Button>
    {open ? <Dialog title={label} className="provider-chooser-dialog" onClose={() => setOpen(false)}>
      <FunnelStep interaction={{ event: 'provider_chooser_opened', surface: category }} />
      <p className="plan-kicker">Project · {projectName}{analytics ? ' · No ad-account slots needed' : ''}</p>
      {choices.length > 5 ? <SearchField data-autofocus="fine-pointer" value={query} onChange={event => setQuery(event.target.value)} aria-label="Find a platform" placeholder="Find a platform…" /> : null}
      {matching.length ? <ProviderConnections organizationId={projectId} projectName={projectName} canManage
        connections={connections} oauthProviders={matching} returnTo={analytics ? '/dashboard/analytics' : undefined} variant="chooser" />
        : <Empty heading="h3" className="compact-empty" title={unavailable ? 'Platform unavailable' : choices.length ? 'No matching platforms' : 'No platforms available'} copy={unavailable ? 'New connections are unavailable for this project. Contact support for help.' : choices.length ? undefined : 'Try again later.'}>
          {choices.length ? <Button className="button secondary small" type="button" onClick={() => setQuery('')}>Clear search</Button> : null}
        </Empty>}
    </Dialog> : null}
  </>;
}
