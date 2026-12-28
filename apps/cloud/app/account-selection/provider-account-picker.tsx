'use client';

import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { Account } from '@adport/core';
import { Provider, sentenceCase } from '@/components/ui/ui';
import { accountSelectionSavedPath } from '@/lib/connections/account-selection-path';
import { Button, Checkbox } from '@/components/ui/controls';
import { ConnectionSteps } from '@/components/connections/connection-steps';
import { DataCell, DataTable } from '@/components/ui/data-table';
import { Notice } from '@/components/ui/feedback';
import { SearchField } from '@/components/ui/list-controls';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { useUpgradeContext } from '@/components/billing/upgrade-context';
import { FunnelStep } from '@/components/product-analytics/billing-analytics';
import { isCloudProvider } from '@/lib/types';
import catalog from '@/lib/billing/plan-catalog.json';
import { PlanLimitModal } from '@/components/billing/plan-limit-modal';
import { recommendUpgradePlan, planLimitFromResponse, type PlanLimitDetails } from '@/lib/billing/plan-limit';
import { useConfirm } from '@/components/ui/use-confirm';
import { providerResourceName, usesAdAccountSlot } from '@/lib/connections/providers';

export interface ProviderAccountSelection {
  draft?: { accountIds: string[]; pageIds: string[] };
  initialPageIds?: string[];
  replacesInventory?: boolean;
  id: string;
  provider: string;
  accounts: Account[];
  pages?: Array<{ id: string; name: string; category?: string }>;
}

export function ProviderAccountPicker({ organizationId, selectionId, provider, accounts, initialSelectedIds, initialEnabledIds = [], draft, initialPageIds = [], maxActiveAccounts = null, organizationActiveCount = 0, pages, backHref = '/dashboard/connections', nextPath, showProgress = true }: {
  organizationId: string; selectionId: string; provider: string;
  accounts: Account[]; initialSelectedIds: string[];
  pages?: Array<{ id: string; name: string; category?: string }>;
  backHref?: string;
  nextPath?: string;
  initialEnabledIds?: string[];
  draft?: ProviderAccountSelection['draft'];
  initialPageIds?: string[];
  maxActiveAccounts?: number | null;
  organizationActiveCount?: number;
  showProgress?: boolean;
}) {
  const router = useRouter();
  const { planId } = useUpgradeContext();
  const available = new Set(accounts.map(account => account.id));
  const existing = new Set(initialSelectedIds);
  const enabled = new Set(initialEnabledIds);
  const singleAccount = accounts.length === 1;
  const [selected, setSelected] = useState(() => new Set((draft?.accountIds ?? initialSelectedIds).filter(id => available.has(id))));
  const [query, setQuery] = useState('');
  const [selectedPages, setSelectedPages] = useState(() => new Set((draft?.pageIds ?? initialPageIds).filter(id => pages?.some(page => page.id === id))));
  const [error, setError] = useState<string>();
  const [planLimit, setPlanLimit] = useState<PlanLimitDetails>();
  const [pending, startTransition] = useTransition();
  const [saveMode, setSaveMode] = useState<'enable' | 'import'>();
  const [confirm, confirmationDialog] = useConfirm();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const visible = accounts.filter(account => `${account.name} ${account.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  const chosenIds = singleAccount ? accounts.map(account => account.id) : [...selected];
  const chosen = new Set(chosenIds);
  const removedCount = initialSelectedIds.filter(id => !chosen.has(id)).length;
  const removedPages = initialPageIds.filter(id => !selectedPages.has(id)).length;
  const removals = [removedCount ? `${removedCount} ${providerResourceName(provider, removedCount)}` : '', removedPages ? `${removedPages} Facebook Page${removedPages === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  const added = chosenIds.filter(id => !existing.has(id)).length;
  const required = organizationActiveCount - initialEnabledIds.filter(id => !chosen.has(id)).length + added;
  const billable = usesAdAccountSlot(provider);
  const showCurrency = billable || accounts.some(account => Boolean(account.currency));
  const resource = providerResourceName(provider);
  const singular = providerResourceName(provider, 1);
  const header = singular[0]!.toUpperCase() + singular.slice(1);
  const exceedsLimit = billable && added > 0 && maxActiveAccounts !== null && required > maxActiveAccounts;
  const limitMessage = `Your organization needs ${required} slots across projects. ${catalog[planId].name} includes ${maxActiveAccounts}.`;

  function reviewUpgrade(limit?: PlanLimitDetails) {
    setError(undefined);
    setSaveMode(undefined);
    startTransition(async () => {
      try {
        const response = await fetch('/api/account-selection', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ organizationId, selectionId, accountIds: chosenIds, pageIds: [...selectedPages], draft: true }),
        });
        if (!response.ok) { setError((await response.json()).error ?? 'Refresh to review your selection.'); return; }
        setPlanLimit(limit ?? { kind: 'active_accounts', currentPlan: catalog[planId].name, message: limitMessage,
          recommendedPlan: recommendUpgradePlan(planId, { activeAccounts: required }) });
      } catch { setError('Could not save your choices. Check your connection and retry.'); }
    });
  }

  async function save(enableAccess: boolean) {
    const accountIds = chosenIds;
    if (removals && !await confirm({
      title: `Remove ${removals} from this project?`,
      description: `Adport and connected assistants will lose access to these items. Nothing changes at the platform.`,
      confirmLabel: 'Remove and save',
    })) return;
    setError(undefined);
    setSaveMode(enableAccess ? 'enable' : 'import');
    startTransition(async () => {
      try {
        const response = await fetch('/api/account-selection', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ organizationId, selectionId, accountIds, enableAccess,
            ...(provider === 'meta' && pages !== undefined ? { pageIds: [...selectedPages] } : {}),
          }),
        });
        const body = await response.json() as { error?: string; returnPath?: string; enabledCount?: number };
        const limit = planLimitFromResponse(body);
        if (limit) { reviewUpgrade(limit); return; }
        if (!response.ok) { setError(body.error ?? 'Could not save account selection.'); return; }
        router.replace(accountSelectionSavedPath(nextPath ?? body.returnPath ?? '/dashboard/accounts', provider, enableAccess && (body.enabledCount ?? added) > 0));
      } catch { setError('Could not save account selection. Check your connection and try again.'); }
    });
  }

  return <div className="account-selection-step">{showProgress ? <ConnectionSteps active={pending && saveMode ? 'save' : 'choose'} resources={resource} /> : null}<section className="card account-selection-card">
    {confirmationDialog}
    {isCloudProvider(provider) ? <>
      <FunnelStep interaction={{ event: 'account_picker_progress', provider, stage: accounts.length ? 'discovered' : 'empty' }} />
      {added ? <FunnelStep interaction={{ event: 'account_picker_progress', provider, stage: 'selected' }} /> : null}
      {exceedsLimit ? <FunnelStep interaction={{ event: 'account_picker_progress', provider, stage: 'limit' }} /> : null}
    </> : null}
    <PlanLimitModal selection={{ id: selectionId, projectId: organizationId, added, saveLater: () => { setPlanLimit(undefined); void save(false); } }} limit={planLimit} onClose={() => setPlanLimit(undefined)} />
    <div className="card-head"><h2 ref={heading} tabIndex={-1}><Provider name={provider} /></h2><span className="card-note" aria-live="polite">{singleAccount ? `1 ${singular} available` : `${selected.size} of ${accounts.length} selected`}</span></div>
    <p className="selection-guidance">{draft ? 'Selection restored. ' : ''}New {resource} will be available to your assistants. {billable ? 'Campaigns stay unchanged.' : 'Sources don’t use ad-account slots.'} {initialSelectedIds.some(id => !enabled.has(id) && chosen.has(id)) ? 'Disabled items stay disabled.' : ''}
      <InfoTooltip label="About saving for later">Save for later adds new {resource} with access off. You can enable them later. Unchecked items are removed when you save.</InfoTooltip>
    </p>
    {accounts.length > 2 ? <div className="account-picker-toolbar">
      {accounts.length > 6 ? <div className="account-picker-search"><SearchField aria-label={`Search ${resource}`} value={query} disabled={pending} onChange={event => setQuery(event.target.value)} placeholder={`Search ${resource} by name or ID`} /></div> : null}
      <Button type="button" className="button secondary small" disabled={pending || !visible.length} onClick={() => setSelected(current => new Set([...current, ...visible.map(account => account.id)]))}>{query.trim() ? 'Select matching' : 'Select all'}</Button>
      <Button type="button" className="button secondary small" disabled={pending || !selected.size} onClick={() => setSelected(new Set())}>Clear selection</Button>
    </div> : null}
    {visible.length ? <DataTable busy={pending} responsive className="account-picker-table" columns={[...(!singleAccount ? ['Add'] : []), header, ...(showCurrency ? ['Currency'] : []), 'Platform status']}>
      {visible.map(account => <tr key={account.id}>
        {!singleAccount ? <DataCell label="Add"><Checkbox aria-label={`Add ${account.name} (${account.id})`} checked={selected.has(account.id)} disabled={pending} onChange={event => {
          const checked = event.target.checked;
          setSelected(current => { const next = new Set(current); if (checked) next.add(account.id); else next.delete(account.id); return next; });
        }} /></DataCell> : null}
        <DataCell label={header} className="account-picker-identity">
          {provider === 'gsc' && account.id === account.name && account.id.startsWith('sc-domain:')
            ? <><strong>{account.name.slice('sc-domain:'.length)}</strong><div className="cell-sub">Domain property</div></>
            : <><strong>{account.name}</strong>{account.id !== account.name ? <div className="cell-sub">{account.id}</div> : null}</>}
          <span className={existing.has(account.id) && !enabled.has(account.id) ? 'selection-state muted' : 'selection-state'}>{enabled.has(account.id) ? 'Already enabled' : existing.has(account.id) ? 'Disabled' : chosen.has(account.id) ? 'New' : ''}</span>
        </DataCell>
        {showCurrency ? <DataCell label="Currency">{account.currency ?? 'N/A'}</DataCell> : null}<DataCell label="Platform status"><span className="status neutral">{sentenceCase(account.status ?? 'available')}</span></DataCell>
      </tr>)}
    </DataTable> : <div className="empty"><h3>{accounts.length ? `No matching ${resource}` : `No ${resource} returned`}</h3><p>{accounts.length ? 'Try another name or ID.' : `This connection returned no ${resource}. Continue without adding any, or reconnect later.`}</p></div>}
    {provider === 'meta' && pages !== undefined ? <section aria-labelledby="meta-pages-heading">
      <div className="card-head"><h2 id="meta-pages-heading">Facebook Pages</h2><span className="card-note" aria-live="polite">{selectedPages.size} of {pages.length} selected</span></div>
      <div className="account-picker-help"><span>Optional Page access</span><InfoTooltip label="About Page access">Page tools will have no access unless you select a Page. Selecting a Page allows reading; it does not link it to an ad account or publish content.</InfoTooltip></div>
      {pages.length ? <DataTable responsive columns={['Allow', 'Page', 'Category']}>
        {pages.map(page => <tr key={page.id}>
          <DataCell label="Allow"><Checkbox aria-label={`Allow Page ${page.name} (${page.id})`} checked={selectedPages.has(page.id)} disabled={pending}
            onChange={event => { const checked = event.target.checked; setSelectedPages(current => { const next = new Set(current); if (checked) next.add(page.id); else next.delete(page.id); return next; }); }} /></DataCell>
          <DataCell label="Page"><strong>{page.name}</strong><div className="cell-sub">{page.id}</div></DataCell><DataCell label="Category">{page.category ?? 'N/A'}</DataCell>
        </tr>)}
      </DataTable> : <p className="inline-note" style={{ padding: '0 1.5rem' }}>Meta returned no Pages. To grant a Page, re-authorize Meta and use Edit settings in Facebook to review Page access.</p>}
    </section> : null}
    <div className="account-picker-footer selection-bar">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div className="selection-summary" role="status">
        <strong>{chosenIds.length} selected</strong>
        {billable && maxActiveAccounts !== null ? <span className={exceedsLimit ? 'selection-over' : ''}>{required} of {maxActiveAccounts} slots across projects{exceedsLimit ? ' · Over limit' : ''}</span> : null}
        {removals ? <span className="selection-over">{removals} will be removed</span> : null}
      </div>
      <div className="selection-controls">
        <Link className="button secondary" href={backHref} aria-disabled={pending} onClick={event => { if (pending) event.preventDefault(); }}>Back</Link>
        {added && !exceedsLimit ? <Button type="button" className="link-button save-later" disabled={pending} pending={pending && saveMode === 'import'} pendingLabel="Saving…" onClick={() => void save(false)}>Save for later</Button> : null}
        <Button type="button" className="button account-picker-save" disabled={pending} pending={pending && (saveMode !== 'import' || !added || exceedsLimit)} pendingLabel={exceedsLimit ? 'Preparing…' : 'Saving…'}
          onClick={() => exceedsLimit ? reviewUpgrade() : void save(Boolean(added))}>
          {exceedsLimit ? 'Continue' : removals ? 'Review changes' : added ? `Add ${added} ${providerResourceName(provider, added)}`
            : chosenIds.length ? 'Save changes' : selectedPages.size ? 'Save Pages and continue' : `Continue without ${resource}`}
        </Button>
      </div>
    </div>
  </section></div>;
}
