'use client';

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { Policy } from '@adport/core';
import { Button, Checkbox, Input, Switch } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { NumberStepper } from '@/components/ui/number-stepper';
import { Select } from '@/components/ui/select';
import { SearchField } from '@/components/ui/list-controls';
import { Field, Provider } from '@/components/ui/ui';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { useToast } from '@/components/ui/toast';
import { isAdPlatform } from '@/lib/connections/providers';
import { createPolicySettingsDraft, policySettingsInput, type PolicySettingsDraft } from '@/lib/dashboard/policy-settings';

interface PolicyAccount {
  provider: string;
  accountId: string;
  name: string;
  currency: string | null;
  status: string | null;
  enabled: boolean;
  reportingOnly?: boolean;
}

type ReadOnlySelection = Pick<PolicySettingsDraft, 'protectedAccounts' | 'otherAccountIds'>;

function ReadOnlyAccountsDialog({ accounts, selection, editable, writeAccess, onClose, onDone }: {
  accounts: PolicyAccount[];
  selection: ReadOnlySelection;
  editable: boolean;
  writeAccess: boolean;
  onClose: () => void;
  onDone: (selection: ReadOnlySelection) => void;
}) {
  const [draft, setDraft] = useState(selection);
  const [query, setQuery] = useState('');
  const idsField = useId();
  const search = query.trim().toLowerCase();
  const visible = accounts.filter(account => `${account.name} ${account.accountId}`.toLowerCase().includes(search));
  return <Dialog title="Read-only accounts" onClose={onClose}>
    <div className="stack">
      {accounts.length > 6 ? <SearchField aria-label="Search ad accounts" placeholder="Find an account…" value={query} onChange={event => setQuery(event.target.value)} /> : null}
      {visible.length ? <div className="policy-account-list">{visible.map(account => {
        const isProtected = draft.protectedAccounts.includes(account.accountId);
        return <label className="policy-account" key={`${account.provider}:${account.accountId}`}>
          <Checkbox disabled={!editable} checked={isProtected} aria-label={`Make ${account.name} read only`}
            onChange={event => {
              const checked = event.target.checked;
              setDraft(current => ({ ...current, protectedAccounts: checked
                ? [...current.protectedAccounts, account.accountId] : current.protectedAccounts.filter(id => id !== account.accountId) }));
            }} />
          <Provider name={account.provider} />
          <span className="policy-account-copy"><strong>{account.name}</strong><small>{account.accountId}{account.currency ? ` · ${account.currency}` : ''}</small></span>
          <span className={`status ${!account.enabled || isProtected || account.reportingOnly || !writeAccess ? 'neutral' : ''}`}>{!account.enabled ? 'Disabled' : isProtected || account.reportingOnly || !writeAccess ? 'Read only' : 'Preview required'}</span>
        </label>;
      })}</div> : <p className="settings-note">{accounts.length ? 'No matching ad accounts.' : 'Connect a platform to choose from its ad accounts.'}</p>}
      <Field label="Other account IDs" htmlFor={idsField} help="Use comma-separated IDs for accounts that are temporarily absent from this list.">
        <Input id={idsField} value={draft.otherAccountIds} readOnly={!editable}
          onChange={event => { const value = event.currentTarget.value; setDraft(current => ({ ...current, otherAccountIds: value })); }} />
      </Field>
      <div className="settings-row-actions settings-dialog-actions">
        <Button type="button" className="button secondary" onClick={onClose}>{editable ? 'Cancel' : 'Close'}</Button>
        {editable ? <Button type="button" className="button" onClick={() => onDone(draft)}>Done</Button> : null}
      </div>
    </div>
  </Dialog>;
}

const byFives = (value: number) => value < 5 ? 1 : 5;
// Half of the leading digit's place: 5 for tens, 50 for hundreds, 500 for thousands.
const byMagnitude = (value: number) => value < 10 ? 1 : 10 ** Math.floor(Math.log10(value)) / 2;

/** The currency every enabled ad account shares, if there is one. */
function sharedCurrency(accounts: PolicyAccount[]): string | undefined {
  const currencies = new Set(accounts.filter(account => account.enabled && isAdPlatform(account.provider)).map(account => account.currency));
  return currencies.size === 1 ? [...currencies][0] ?? undefined : undefined;
}

const plain = (value: number) => new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(value);

function budgetChangeNote(change: number) {
  if (!(change > 0)) return 'Enter a percentage above 0.';
  return `One change can move a budget of 100 to anything from ${plain(Math.max(0, 100 - change))} to ${plain(100 + change)}.`;
}

function dailyBudgetNote(amount: number, currency?: string) {
  if (!(amount > 0)) return 'Enter an amount above 0.';
  return currency ? `No daily budget can go above ${plain(amount)} ${currency}.`
    : `No daily budget can go above ${plain(amount)} in the currency of its ad account.`;
}

function Setting({ title, note, info, htmlFor, toggle, children }: {
  title: string; note: string; info?: ReactNode; htmlFor?: string; toggle?: ReactNode; children?: ReactNode;
}) {
  return <li className="settings-row policy-row">
    <div className="settings-row-copy">
      <h3>{htmlFor ? <label htmlFor={htmlFor}>{title}</label> : title}{info ? <> <InfoTooltip label={`About ${title}`}>{info}</InfoTooltip></> : null}</h3>
      <p className="settings-note">{note}</p>
    </div>
    {children ? <div className="policy-value">{children}</div> : null}
    {toggle}
  </li>;
}

export function PolicyForm({ organizationId, canAdminister, policy, writeAccess, accounts }: {
  organizationId: string;
  canAdminister: boolean;
  policy: Policy;
  writeAccess: boolean;
  accounts: PolicyAccount[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => createPolicySettingsDraft(policy, accounts.map(account => account.accountId)));
  const [saved, setSaved] = useState(draft);
  const [openedPolicy, setOpenedPolicy] = useState(policy);
  const [message, setMessage] = useState<{ error?: string }>({});
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [managingAccounts, setManagingAccounts] = useState(false);
  const input = policySettingsInput(draft);
  const readOnlyCount = input.policy.protected_accounts.length;
  const currency = sharedCurrency(accounts);
  const dirty = JSON.stringify(input) !== JSON.stringify(policySettingsInput(saved));
  const disabled = !canAdminister || busy;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function update<K extends keyof PolicySettingsDraft>(key: K, value: PolicySettingsDraft[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    setMessage({});
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canAdminister || !dirty) return;
    setBusy(true);
    setMessage({});
    try {
      const response = await fetch('/api/settings', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organizationId, openedPolicy, ...input }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) setMessage({ error: result.error ?? 'Unable to save settings.' });
      else { toast('Policy saved.'); setSaved(draft); setOpenedPolicy(input.policy); router.refresh(); }
    } catch {
      setMessage({ error: 'Could not save the policy. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form className="form" onSubmit={(event) => void save(event)}>
      <ul className="settings-list">
        <Setting title="Require approval in Adport" htmlFor="dashboard-approval"
          note={draft.dashboardApproval ? 'Ad changes wait in Adport until someone approves them.' : 'People approve in their assistant or in Adport. Everyone except viewers can apply changes.'}
          toggle={<Switch id="dashboard-approval" disabled={disabled} checked={draft.dashboardApproval} onClick={() => update('dashboardApproval', !draft.dashboardApproval)} />} />
        {draft.dashboardApproval ? <Setting title="Who can approve" htmlFor="dashboard-approvers" note="Viewers never can. Monthly budgets and rules always need an owner or admin.">
          <Select id="dashboard-approvers" aria-label="Who can approve" disabled={disabled} value={draft.approvers} onValueChange={value => update('approvers', value as PolicySettingsDraft['approvers'])}
            options={[{ value: 'members', label: 'Members, admins and owners' }, { value: 'admins', label: 'Only admins and owners' }]} />
        </Setting> : null}
        <Setting title="Limit budget changes" htmlFor="budget-change-enabled" info="Counts for each change, up or down, whenever the current budget is known."
          note={draft.budgetChangeEnabled ? budgetChangeNote(Number(draft.budgetChange)) : 'One change can raise or lower a budget by any amount.'}
          toggle={<Switch id="budget-change-enabled" disabled={disabled} checked={draft.budgetChangeEnabled} onClick={() => update('budgetChangeEnabled', !draft.budgetChangeEnabled)} />}>
          {draft.budgetChangeEnabled ? <NumberStepper id="max-budget-change" label="Largest budget change" unit="%" min={0.01} step={byFives} disabled={disabled} value={draft.budgetChange} onValueChange={value => update('budgetChange', value)} /> : null}
        </Setting>
        <Setting title="Limit daily budgets" htmlFor="daily-budget-enabled" info="Counts for each daily budget. It does not cap what an account spends in total."
          note={draft.dailyBudgetEnabled ? dailyBudgetNote(Number(draft.dailyBudget), currency) : 'A daily budget can have any amount.'}
          toggle={<Switch id="daily-budget-enabled" disabled={disabled} checked={draft.dailyBudgetEnabled} onClick={() => update('dailyBudgetEnabled', !draft.dailyBudgetEnabled)} />}>
          {draft.dailyBudgetEnabled ? <NumberStepper id="max-daily-budget" label="Highest daily budget" unit={currency} min={0.01} step={byMagnitude} disabled={disabled} value={draft.dailyBudget} onValueChange={value => update('dailyBudget', value)} /> : null}
        </Setting>
        <Setting title="Start new campaigns and ads paused" htmlFor="paused-creation" info="Applies wherever the platform supports it. Existing campaigns are not affected."
          note={draft.pausedCreation ? 'New campaigns, ad groups and ads wait until someone turns them on.' : 'New campaigns and ads start with the status the assistant asked for.'}
          toggle={<Switch id="paused-creation" disabled={disabled} checked={draft.pausedCreation} onClick={() => update('pausedCreation', !draft.pausedCreation)} />} />
        <Setting title="Previews expire after" htmlFor="approval-lifetime" note="After that, a change needs a new preview before anyone can apply it.">
          <NumberStepper id="approval-lifetime" label="Previews expire after" unit="min" integer min={1} step={byFives} disabled={disabled} value={draft.previewLifetime} onValueChange={value => update('previewLifetime', value)} />
        </Setting>
        <Setting title="Read-only accounts" note={readOnlyCount
          ? `Assistants can read ${readOnlyCount === 1 ? '1 account' : `${readOnlyCount} accounts`} but not change ${readOnlyCount === 1 ? 'it' : 'them'}.`
          : 'None. Choose accounts that assistants can read but not change.'}>
          <Button type="button" className="button secondary small" disabled={busy} onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            setManagingAccounts(true);
          }}>{canAdminister ? 'Choose accounts' : 'View accounts'}</Button>
        </Setting>
      </ul>
      {canAdminister ? dirty || busy || message.error ? <div className="form-actions save-bar">
        <div className="save-feedback">
          {message.error ? <p className="save-state is-error" role="alert">{message.error}</p> : null}
          <p className={`save-state${dirty && !busy ? ' is-dirty' : ''}`} role="status">
            {busy ? 'Saving policy…' : dirty && !message.error ? 'Unsaved changes' : null}
          </p>
          {dirty && !busy && !message.error ? <small>Pending changes will need a fresh preview.</small> : null}
        </div>
        {dirty || busy ? <>
          <Button type="button" className="button secondary" disabled={busy} onClick={() => { setDraft(saved); setMessage({}); }}>Discard</Button>
          <Button type="submit" className="button" pending={busy} pendingLabel="Saving…">Save policy</Button>
        </> : null}
      </div> : null : <p className="inline-note">Owners and admins can change the policy.</p>}
    </form>
    {managingAccounts ? <ReadOnlyAccountsDialog accounts={accounts} selection={{ protectedAccounts: draft.protectedAccounts, otherAccountIds: draft.otherAccountIds }}
      editable={canAdminister} writeAccess={writeAccess} onClose={() => setManagingAccounts(false)} onDone={selection => {
        setDraft(current => ({ ...current, ...selection }));
        setMessage({});
        setManagingAccounts(false);
      }} /> : null}
    </>
  );
}
