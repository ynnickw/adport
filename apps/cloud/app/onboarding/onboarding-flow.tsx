'use client';

import type { BriefView } from '@adport/core';
import { DraftDialog, firstQuestion, useDraft } from '../dashboard/brief/brief-draft';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { SuccessToast } from '@/components/ui/toast';
import { ListToolbar, SearchField } from '@/components/ui/list-controls';
import { Empty } from '@/components/ui/ui';
import { BrandLockup, ProviderLogo } from '@/components/connections/logos';
import { SupportLauncher } from '@/components/support/support-widget';
import { PendingAccountSelections } from '@/components/connections/pending-account-selections';
import { isCloudProvider, type CloudProvider } from '@/lib/types';
import { FunnelStep } from '@/components/product-analytics/billing-analytics';
import { matchesProvider, providerLabel, providerResourceName, usesAdAccountSlot } from '@/lib/connections/providers';
import { ProviderAccountPicker, type ProviderAccountSelection } from '../account-selection/provider-account-picker';
import { AccountAccessManager, type AccountAccessItem } from '../dashboard/accounts/account-access-manager';
import { AssistantConnect } from '@/components/assistants/assistant-connect';
import type { AssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import type { AssistantListings } from '@/lib/assistants/assistant-listings';
import { ProviderConnections, type ConnectionView, type OAuthProviderView } from '../dashboard/connections/provider-connections';
import { SetupProgress, type SetupStep } from './setup-progress';
import { PiQuestion } from 'react-icons/pi';

type Step = 'welcome' | SetupStep | 'complete';
type StepAction = 'next' | 'back' | 'revisit' | 'exit';

export function OnboardingFlow({ brief, canEditBrief, userId, organizationId, projectName, setupKind, projectSwitcher, resuming = false, initialStep, initialAgent, initialAssistantStatus, baseUrl, listings, connectedProvider, pendingSelection, accountsSaved = false, accountsEnabled = false, oauthError, providers, connections, accounts, maxActiveAccounts, organizationActiveCount, returnTo }: {
  brief?: BriefView; canEditBrief?: boolean; userId?: string;
  organizationId: string;
  projectName: string;
  setupKind: 'first_project' | 'new_project';
  projectSwitcher: React.ReactNode;
  resuming?: boolean;
  initialStep: Step;
  initialAgent: string | null;
  initialAssistantStatus?: AssistantConnectionStatus;
  baseUrl: string;
  listings?: AssistantListings;
  connectedProvider?: string;
  pendingSelection?: ProviderAccountSelection;
  accountsSaved?: boolean;
  accountsEnabled?: boolean;
  oauthError?: string;
  providers: OAuthProviderView[];
  connections: ConnectionView[];
  accounts: AccountAccessItem[];
  maxActiveAccounts: number | null;
  organizationActiveCount: number;
  returnTo: string;
}) {
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const shouldFocus = useRef(false);
  const flight = useRef(false);
  const [step, setStep] = useState<SetupStep>(pendingSelection ? 'accounts' : accountsEnabled ? 'agent' : connectedProvider ? 'accounts' : initialStep === 'welcome' ? 'connect' : initialStep === 'complete' ? 'agent' : initialStep);
  const [agent, setAgent] = useState(initialAgent ?? 'chatgpt');
  const [assistantStatus, setAssistantStatus] = useState(initialAssistantStatus);
  const setupReady = Boolean(assistantStatus?.verified && assistantStatus.hasAccounts);
  const assistantConnected = Boolean(assistantStatus?.authorized || assistantStatus?.existingConnection?.coversProject);
  const [action, setAction] = useState<StepAction>();
  const busy = Boolean(action);
  const [error, setError] = useState<string>();
  const [providerFilter, setProviderFilter] = useState<CloudProvider | undefined>(connectedProvider && isCloudProvider(connectedProvider) ? connectedProvider : undefined);
  const [query, setQuery] = useState('');
  const onboardingPath = '/onboarding?' + new URLSearchParams({ return_to: returnTo, ...(resuming ? { resume: '1' } : {}) });
  const byProvider = new Map(connections.map(connection => [connection.provider, connection]));
  const accountRows = accounts.map(account => {
    const connection = byProvider.get(account.provider);
    return { ...account, connectionStatus: connection?.status ?? 'revoked', accountSelectionId: connection?.accountSelectionId, accountSelectionUnavailable: connection?.accountSelectionUnavailable };
  });
  const connected = connections.some(connection => connection.status === 'connected');
  const hasEnabledAccounts = accountRows.some(account => account.enabled && account.connectionStatus === 'connected' && !account.accountSelectionId);
  const hasPendingSelection = connections.some(connection => connection.status === 'connected' && connection.accountSelectionId);
  const accountStepAvailable = Boolean(accounts.length || hasPendingSelection);
  const eligibleProviders = providers.filter(provider => provider.available || byProvider.has(provider.id));
  const canConnectPlatform = eligibleProviders.some(provider => provider.available && byProvider.get(provider.id)?.status !== 'connected');
  const unavailable = query.trim() && providers.some(provider => !provider.available && matchesProvider(provider.id, query));
  const matchingProviders = eligibleProviders.filter(provider => matchesProvider(provider.id, query));
  useEffect(() => {
    if (shouldFocus.current) { heading.current?.focus(); shouldFocus.current = false; }
  }, [step]);

  async function advance(next: Step, options: { complete?: boolean; skip?: boolean } = {}, intent: StepAction = 'next') {
    if (flight.current) return;
    flight.current = true;
    setAction(intent); setError(undefined);
    let leaving = false;
    try {
      const response = await fetch('/api/onboarding', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organizationId, currentStep: next, selectedAgent: agent, setupKind, ...options }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) setError(result.error ?? 'Setup could not be saved. Please try again.');
      else if (options.complete || options.skip) { leaving = true; router.replace(returnTo); router.refresh(); }
      else if (next !== 'complete' && next !== 'welcome') {
        shouldFocus.current = true;
        if (step === 'agent') setAssistantStatus(undefined);
        if (next === 'connect') setQuery('');
        setStep(next);
        // The state is already saved. Update the resume URL without reloading
        // server data or carrying over one-time OAuth result parameters.
        window.history.replaceState(null, '', onboardingPath + '&step=' + next);
      }
    } catch { setError('Setup could not be saved. Check your connection and try again.'); }
    finally { if (!leaving) { flight.current = false; setAction(undefined); } }
  }

  const resumeDraft = useDraft(organizationId, userId ?? '');
  const [draftOpen, setDraftOpen] = useState(false);
  const selectingAccounts = step === 'accounts' && Boolean(pendingSelection);
  const selectionInventory = pendingSelection?.replacesInventory ? [] : accounts.filter(account => account.provider === pendingSelection?.provider);
  const skip = () => void advance(step, { skip: true }, 'exit');
  const title = step === 'connect' ? 'Connect a platform' : step === 'accounts' ? pendingSelection
    ? `Choose your ${providerLabel(pendingSelection.provider)} ${providerResourceName(pendingSelection.provider)}.` : 'Enable account access'
    : setupReady ? 'Your assistant is ready' : assistantConnected ? 'Your assistant is connected' : 'Connect your assistant';
  return <>
    <SuccessToast message={accountsSaved ? accountsEnabled ? 'Accounts enabled for assistants.' : 'Selection saved without enabling new accounts.' : undefined} />
    <header className="onboarding-head">
      <Link href={returnTo} aria-label="Adport dashboard" onClick={event => { event.preventDefault(); skip(); }}><BrandLockup /></Link>
      <div className="onboarding-project">{projectSwitcher}</div>
      <div className="onboarding-head-actions">
        <SupportLauncher className="support-inline"><PiQuestion aria-hidden="true" /></SupportLauncher>
        {step !== 'agent' ? <Button type="button" className="button secondary small" disabled={busy} pending={action === 'exit'} pendingLabel="Leaving…" aria-label="Set up later" onClick={skip}>
          <span className="setup-later"><span>Set up </span>later</span>
        </Button> : null}
      </div>
    </header>
    <div className="setup-scroll"><div className="onboarding-shell setup-layout">
      <div className="setup-rail">
        <p className="setup-rail-label" aria-hidden="true">Project setup</p>
        <SetupProgress step={step} disabled={busy}
          onRevisit={selectingAccounts || !accountStepAvailable ? undefined : target => void advance(target, {}, 'revisit')}
          completed={{ connect: connected, accounts: hasEnabledAccounts, agent: setupReady }} />
      </div>
      <div className="setup-flow">
        <div className="onboarding-title">
          <h1 ref={heading} tabIndex={-1}>{selectingAccounts && pendingSelection ? <span className="provider-logo" aria-hidden="true"><ProviderLogo name={pendingSelection.provider} /></span> : null}{title}</h1>
          {step === 'connect' ? <p>Choose a platform to see the last 7 days. Connecting won’t change your campaigns. Analytics sources use no ad-account slots.</p>
            : step === 'accounts' && !selectingAccounts ? <p>Choose what your assistant can access in this project.</p> : null}
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        {oauthError && step !== 'agent' ? <Notice tone="error">{oauthError}</Notice> : null}
        <div className="setup-flow-content">
          {step === 'connect' ? <>
            <FunnelStep interaction={{ event: 'provider_chooser_opened', surface: 'onboarding' }} />
            {eligibleProviders.length > 5 || !accountStepAvailable ? <ListToolbar
              filters={!accountStepAvailable ? <Button type="button" className="button secondary small" disabled={busy} pending={action === 'next'} pendingLabel="Continuing…" onClick={() => void advance('agent')}>Connect assistant first</Button> : null}>
              {eligibleProviders.length > 5 ? <SearchField aria-label="Find a platform" placeholder="Find a platform…" value={query} onChange={event => setQuery(event.target.value)} /> : null}
            </ListToolbar> : null}
            {query.trim() && !matchingProviders.length ? <section className="card"><Empty title={unavailable ? 'Platform unavailable' : 'No matching platforms'} copy={unavailable ? 'New connections are unavailable for this project. Contact support for help.' : 'Try another platform name.'}><Button type="button" className="button secondary small" onClick={() => setQuery('')}>Clear search</Button></Empty></section> :
              <ProviderConnections variant="onboarding" organizationId={organizationId} projectName={projectName} canManage connections={connections} oauthProviders={matchingProviders} returnTo={onboardingPath} />}
          </> : null}
          {step === 'accounts' ? pendingSelection ? <ProviderAccountPicker organizationId={organizationId} selectionId={pendingSelection.id} provider={pendingSelection.provider} accounts={pendingSelection.accounts} key={pendingSelection.id} draft={pendingSelection.draft} initialPageIds={pendingSelection.initialPageIds} pages={pendingSelection.pages} initialSelectedIds={selectionInventory.map(account => account.accountId)} initialEnabledIds={selectionInventory.filter(account => account.enabled).map(account => account.accountId)} maxActiveAccounts={maxActiveAccounts} organizationActiveCount={organizationActiveCount} backHref={onboardingPath + '&step=connect'} nextPath={onboardingPath} showProgress={false} /> : <>
            <PendingAccountSelections connections={connections} canManage setupReturnTo={returnTo} setupResume={resuming} />
            {providerFilter ? <Button type="button" className="link-button" onClick={() => setProviderFilter(undefined)}>View all platforms’ accounts</Button> : null}
            {accounts.length || providerFilter ? <AccountAccessManager key={organizationId} organizationId={organizationId} accounts={accountRows} canManage maxActiveAccounts={maxActiveAccounts} providerFilter={providerFilter} organizationActiveCount={organizationActiveCount} setupReturnTo={returnTo} /> : !hasPendingSelection ? <div className="card"><Empty title="No accounts added yet" copy="Go back to connect a platform, or connect your assistant now and add data later." /></div> : null}
          </> : null}
          {step === 'agent' ? <>
            <AssistantConnect organizationId={organizationId} briefQuestion={brief?.configured ? firstQuestion(brief) : undefined} baseUrl={baseUrl} projectName={projectName} initialAgent={agent} initialStatus={assistantStatus} listings={listings} onSelectionChange={setAgent} onStatusChange={setAssistantStatus} canManageAccounts
              accountAction={<Button type="button" className="link-button" disabled={busy} onClick={() => void advance(accountStepAvailable ? 'accounts' : 'connect', {}, 'back')}>Enable an account</Button>} />
            {brief && hasEnabledAccounts && canEditBrief && (!brief.configured || resumeDraft.draft) ? <div className="setup-draft">
              <Button type="button" className="link-button" onClick={() => setDraftOpen(true)}>{resumeDraft.draft ? 'Resume draft' : 'Generate my brief'}</Button>
              <span className="cell-sub">Optional</span>
              {draftOpen ? <DraftDialog {...resumeDraft} projectId={organizationId} brief={brief}
                onSave={() => router.refresh()} onClose={() => setDraftOpen(false)} /> : null}
            </div> : null}
          </> : null}
          </div>
          {!selectingAccounts && (step !== 'connect' || accountStepAvailable) ? <div className="setup-flow-actions" data-step={step}>
            {step !== 'connect' ? <Button type="button" className="button secondary" disabled={busy} pending={action === 'back'} pendingLabel="Loading…"
              onClick={() => void advance(step === 'accounts' ? 'connect' : accountStepAvailable ? 'accounts' : 'connect', {}, 'back')}>
              {step !== 'accounts' ? 'Back' : connected && canConnectPlatform ? 'Connect another platform' : 'Back to platforms'}
            </Button> : null}
            {step === 'agent' ? setupReady ? <Button type="button" className="button" disabled={busy} pending={action === 'next'} pendingLabel="Finishing setup…" onClick={() => void advance('complete', { complete: true })}>{returnTo === '/dashboard' && accounts.some(account => account.enabled && usesAdAccountSlot(account.provider)) ? 'Analyze the last 7 days' : 'Finish setup'}</Button>
              : <Button type="button" className={assistantConnected ? 'button' : 'button secondary'} disabled={busy} pending={action === 'exit'} pendingLabel="Opening…" onClick={skip}>{assistantConnected ? 'Continue to dashboard' : 'Skip assistant setup'}</Button>
              : <Button type="button" className="button" disabled={busy} pending={action === 'next'} pendingLabel="Continuing…"
                onClick={() => void advance(step === 'connect' ? 'accounts' : 'agent')}>{step === 'connect' ? 'Continue to accounts' : hasEnabledAccounts ? 'Continue to assistant' : 'Continue without enabling'}</Button>}
          </div> : null}
      </div>
    </div></div>
  </>;
}
