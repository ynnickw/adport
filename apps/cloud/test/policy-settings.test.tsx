// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, policySchema } from '@adport/core';
import { PolicyForm } from '@/app/dashboard/policies/policy-form';
import { PolicySummary } from '@/components/dashboard/policy-summary';
import { createPolicySettingsDraft, policySettingsInput } from '@/lib/dashboard/policy-settings';
import { OnboardingFlow } from '@/app/onboarding/onboarding-flow';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/components/assistants/assistant-connect', () => ({ AssistantConnect: () => <div>Assistant setup fixture</div>, AssistantPicker: () => <div /> }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const accounts = [
  { provider: 'google', accountId: 'readonly', name: 'Read account', currency: 'EUR', status: null, enabled: true },
  { provider: 'meta', accountId: 'editable', name: 'Edit account', currency: 'USD', status: null, enabled: true },
  { provider: 'apple', accountId: 'disabled', name: 'Disabled account', currency: 'EUR', status: null, enabled: false },
];

describe('optional policy settings', () => {
  it('turns off both limits without disabling previews or losing other safeguards', () => {
    const draft = createPolicySettingsDraft({ ...DEFAULT_POLICY, max_daily_budget_micros: 50_000_000, protected_accounts: ['google-1', 'absent'] }, ['google-1']);
    draft.budgetChangeEnabled = false;
    draft.dailyBudgetEnabled = false;
    const input = policySettingsInput(draft);
    expect(input.policy).toEqual({ ...DEFAULT_POLICY, require_dashboard_approval: false, dashboard_approvers: 'members', max_budget_delta_pct: null, max_daily_budget_micros: null, protected_accounts: ['absent', 'google-1'] });
    expect(policySchema.safeParse(input.policy).success).toBe(true);
    draft.budgetChangeEnabled = true;
    draft.dailyBudgetEnabled = true;
    expect(policySettingsInput(draft).policy).toMatchObject({ max_budget_delta_pct: 25, max_daily_budget_micros: 50_000_000 });
  });

  it('starts a new daily budget limit at a visible amount and never saves an empty one', () => {
    const draft = createPolicySettingsDraft(DEFAULT_POLICY, []);
    expect(policySettingsInput(draft).policy.max_daily_budget_micros).toBeNull();
    draft.dailyBudgetEnabled = true;
    expect(policySettingsInput(draft).policy.max_daily_budget_micros).toBe(100_000_000);
    draft.dailyBudget = '10.25';
    expect(policySettingsInput(draft).policy.max_daily_budget_micros).toBe(10_250_000);
    draft.dailyBudget = '';
    expect(policySchema.safeParse(policySettingsInput(draft).policy).success).toBe(false);
  });

  it('preserves undiscovered protected accounts when another account is unchecked', () => {
    const draft = createPolicySettingsDraft({ ...DEFAULT_POLICY, protected_accounts: ['google-1', 'absent'] }, ['google-1']);
    draft.protectedAccounts = [];
    draft.otherAccountIds += ', absent, other, ';
    expect(policySettingsInput(draft).policy.protected_accounts).toEqual(['absent', 'other']);
  });

  it('renders named switches, explicit unlimited states, account access, and custom info controls', () => {
    const html = renderToStaticMarkup(<PolicyForm organizationId="project" canAdminister policy={{ ...DEFAULT_POLICY, max_budget_delta_pct: null, protected_accounts: ['readonly'] }} writeAccess accounts={accounts} />);
    expect(html).toContain('role="switch"');
    expect(html).toContain('One change can raise or lower a budget by any amount.');
    expect(html).toContain('A daily budget can have any amount.');
    expect(html).not.toContain('id="max-budget-change"');
    expect(html).not.toContain('id="max-daily-budget"');
    expect(html).toContain('aria-label="About Limit budget changes"');
    expect(html).toContain('Assistants can read 1 account but not change it.');
    expect(html).toContain('Choose accounts');
    // Adport sets how long history is kept.
    expect(html).not.toMatch(/retention|history/i);
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Discard</button>');
    expect(html).not.toContain('Save policy');
    expect(html).not.toContain('name="require_validation"');
  });

  it('keeps the choice of approvers only while approval in Adport is on', () => {
    const draft = createPolicySettingsDraft({ ...DEFAULT_POLICY, dashboard_approvers: 'admins' }, []);
    expect(draft).toMatchObject({ dashboardApproval: true, approvers: 'admins' });
    expect(policySettingsInput(draft).policy).toMatchObject({ require_dashboard_approval: true, dashboard_approvers: 'admins' });
    draft.dashboardApproval = false;
    expect(policySettingsInput(draft).policy).toMatchObject({ require_dashboard_approval: false, dashboard_approvers: 'members' });
  });

  it('asks who approves once approval in Adport is on', () => {
    render(<PolicyForm organizationId="project" canAdminister policy={DEFAULT_POLICY} writeAccess accounts={accounts} />);
    expect(screen.queryByLabelText('Who can approve')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Require approval in Adport' }));
    expect(screen.getByRole('combobox', { name: 'Who can approve: Members, admins and owners' })).toBeTruthy();
  });

  it('reviews account choices locally and applies them only when the policy is saved', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    const fetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetch);
    render(<PolicyForm organizationId="project" canAdminister policy={{ ...DEFAULT_POLICY, protected_accounts: ['readonly'] }} writeAccess accounts={accounts} />);
    const choose = screen.getByRole('button', { name: 'Choose accounts' });
    fireEvent.click(choose);
    let dialog = within(screen.getByRole('dialog', { name: 'Read-only accounts' }));
    expect(dialog.getByText('Read only')).toBeTruthy();
    expect(dialog.getByText('Preview required')).toBeTruthy();
    expect(dialog.getByText('Disabled')).toBeTruthy();
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Make Edit account read only' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Assistants can read 1 account but not change it.')).toBeTruthy();

    fireEvent.click(choose);
    dialog = within(screen.getByRole('dialog', { name: 'Read-only accounts' }));
    const account = dialog.getByRole('checkbox', { name: 'Make Edit account read only' });
    expect(account).toHaveProperty('checked', false);
    fireEvent.click(account);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Other account IDs' }), { target: { value: 'unlisted' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Assistants can read 3 accounts but not change them.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Require approval in Adport' }));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toMatchObject({
      organizationId: 'project', policy: { protected_accounts: ['editable', 'readonly', 'unlisted'], require_validation: true, require_dashboard_approval: true },
      openedPolicy: { ...DEFAULT_POLICY, protected_accounts: ['readonly'] },
    });
    // The next save starts from what was just saved.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save policy' })).toBeNull());
    fireEvent.click(screen.getByRole('switch', { name: 'Require approval in Adport' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const [first, second] = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(second.openedPolicy).toEqual(first.policy);
  });
});

describe('number settings', () => {
  const form = (policy = DEFAULT_POLICY, canAdminister = true, list = accounts) =>
    render(<PolicyForm organizationId="project" canAdminister={canAdminister} policy={policy} writeAccess accounts={list} />);
  const press = (name: string, times = 1) => { for (let i = 0; i < times; i++) fireEvent.click(screen.getByRole('button', { name })); };
  const value = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name }).value;

  it('steps the budget change with − and +, in ones below five, and explains the result', () => {
    form();
    const name = 'Largest budget change (%)';
    expect(screen.getByText('One change can move a budget of 100 to anything from 75 to 125.')).toBeTruthy();
    press('Increase Largest budget change');
    expect(value(name)).toBe('30');
    expect(screen.getByText('One change can move a budget of 100 to anything from 70 to 130.')).toBeTruthy();
    press('Decrease Largest budget change', 6);
    expect(value(name)).toBe('4');
    press('Decrease Largest budget change', 3);
    expect(value(name)).toBe('1');
    expect(screen.getByRole('button', { name: 'Decrease Largest budget change' })).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByRole('spinbutton', { name }), { target: { value: '150' } });
    expect(screen.getByText('One change can move a budget of 100 to anything from 0 to 250.')).toBeTruthy();
  });

  it('keeps typed values and steps to the next round number, also with the arrow keys', () => {
    form();
    const field = screen.getByRole('spinbutton', { name: 'Previews expire after (min)' });
    fireEvent.change(field, { target: { value: '17' } });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(value('Previews expire after (min)')).toBe('20');
    fireEvent.change(field, { target: { value: '17' } });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(value('Previews expire after (min)')).toBe('15');
    fireEvent.change(field, { target: { value: '' } });
    press('Increase Previews expire after');
    expect(value('Previews expire after (min)')).toBe('1');
  });

  it('steps daily budgets by their size and names the currency only when all ad accounts share it', () => {
    const euro = accounts.filter(account => account.currency === 'EUR');
    const view = form({ ...DEFAULT_POLICY, max_daily_budget_micros: 95_000_000 }, true, euro);
    press('Increase Highest daily budget');
    expect(value('Highest daily budget (EUR)')).toBe('100');
    press('Increase Highest daily budget');
    expect(value('Highest daily budget (EUR)')).toBe('150');
    expect(screen.getByText('No daily budget can go above 150 EUR.')).toBeTruthy();
    press('Decrease Highest daily budget', 2);
    expect(value('Highest daily budget (EUR)')).toBe('95');
    view.unmount();
    form({ ...DEFAULT_POLICY, max_daily_budget_micros: 95_000_000 });
    expect(value('Highest daily budget')).toBe('95');
    expect(screen.getByText('No daily budget can go above 95 in the currency of its ad account.')).toBeTruthy();
  });

  it('shows the values without letting other roles change them', () => {
    form(DEFAULT_POLICY, false);
    expect(screen.getByRole('spinbutton', { name: 'Largest budget change (%)' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Increase Largest budget change' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Decrease Largest budget change' })).toHaveProperty('disabled', true);
  });
});

describe('onboarding safety summary', () => {
  it('shows the current saved policy rather than assuming the defaults', () => {
    const html = renderToStaticMarkup(<PolicySummary policy={{ ...DEFAULT_POLICY, paused_creation: false, max_budget_delta_pct: null, max_daily_budget_micros: 125_500_000 }} settingsHref="/dashboard/policies?setup=1" />);
    expect(html).toContain('Preview required');
    expect(html).toContain('Use requested status');
    expect(html).toContain('No limit');
    expect(html).toContain('125.5');
    expect(html).not.toContain('25%');
    expect(html).toContain('href="/dashboard/policies?setup=1"');
  });

  it('keeps assistant setup focused without the safety banner', () => {
    const html = renderToStaticMarkup(<OnboardingFlow projectName="Client" setupKind="first_project" organizationId="project" canManage initialStep="agent" initialAgent={null} baseUrl="https://app.adport.test" providers={[]} connections={[]} accounts={[]} maxActiveAccounts={3} organizationActiveCount={0} returnTo="/dashboard/agents" />);
    expect(html).toContain('Assistant setup fixture');
    expect(html).not.toContain('Preview required for every ad change');
    expect(html).not.toContain('Project safeguards');
    expect(html).not.toContain('Safety settings');
  });
});
