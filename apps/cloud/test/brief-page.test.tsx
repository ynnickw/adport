// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { briefRulesSaveSchema, type BriefView } from '@adport/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => { const router = { refresh, push: vi.fn() }; return { useRouter: () => router, usePathname: () => '/dashboard/brief' }; });

import { BriefManager } from '@/app/dashboard/brief/brief-manager';
import { firstQuestion } from '@/app/dashboard/brief/brief-draft';
import { assistantQuestions } from '@/components/assistants/assistant-prompt';

const budget: BriefView['budgets'][number] = { provider: 'google', ad_account_id: null, amount: 3000, currency: 'EUR', month: '2026-06', status: 'over_pace', status_detail: null,
  spent: 2400, projected: 3600, daily_average: 120, daily_target: 60, days_left: 10, month_elapsed_pct: 67, checked_at: '2026-06-21T08:00:00.000Z' };
const empty: BriefView = { configured: false, revision: 0, time_zone: 'UTC', today: '2026-06-21', about: null, guidance: null, goals: [], budgets: [],
  rules: { revision: 0, block_over_budget: false, budget_recipients: [], blocked_words: [], campaign_name_pattern: null, freezes: [], active_freeze: null }, notes: [], notes_total: 0, dashboard_url: '' };
const brief: BriefView = { ...empty, configured: true, revision: 4, time_zone: 'Europe/Berlin', about: 'Sells shoes.', budgets: [budget],
  goals: [{ metric: 'cpa', target: 'at_most', value: 40, currency: 'EUR', provider: 'google', ad_account_id: '111' }],
  rules: { ...empty.rules, revision: 7, block_over_budget: true, budget_recipients: ['me@example.test'], blocked_words: ['cheap'], campaign_name_pattern: 'DE_*' },
  notes: [{ id: 'n1', date: '2026-06-01', text: 'Paused the outlet campaign.', author: 'team@example.test' }], notes_total: 1 };
const props = { projectId: 'project', userEmail: 'me@example.test', brief, members: ['me@example.test', 'team@example.test'], canEdit: true, canEditRules: true, emailReady: true, checkEveryHours: 6,
  accounts: [{ provider: 'google', accountId: '111', name: 'Main account', currency: 'EUR' }, { provider: 'meta', accountId: 'act_2', name: 'Social', currency: 'USD' }] };
const fetchMock = vi.fn();
const sent = () => fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const choose = (label: string | RegExp, option: string | RegExp, index = 0) => { fireEvent.click(screen.getAllByRole('combobox', { name: label })[index]!); fireEvent.click(screen.getByRole('option', { name: option })); };

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => Response.json({ message: 'Saved.' })); refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('starts with a read-only question for the objective or next review and leaves the skip path intact', () => {
  const saved: BriefView = { ...empty, configured: true, objective: { outcome: 'paying_customers' } };
  const ask = (value?: BriefView) => assistantQuestions('Atlas', ['google'], { projectId: 'atlas-1', briefQuestion: value && firstQuestion(value) })[0]!.prompt;
  expect(ask()).toContain('Compare the last 7 complete days');
  expect(ask()).toContain('project_id atlas-1');
  expect(ask()).toContain('If the brief is empty');
  expect(ask()).toContain('Never guess targets');
  expect(ask()).toContain('Do not make any ad changes or save anything');
  expect(ask(saved)).not.toContain('offer a short draft');
  expect(ask(saved)).toContain('Read brief_get first');
  const [, audit, access] = assistantQuestions('Atlas', ['google']);
  expect(audit!.prompt).toContain('Read brief_get first');
  expect(access!.prompt).not.toContain('brief_get');
  expect(ask(saved)).toContain('new paying customers');
  const due = ask({ ...saved, in_scope: [{ id: '1', date: '2026-12-01', text: 'Private context', author: null, review_on: '2027-01-02' }] });
  expect(due).toContain('review on 2027-01-02');
  expect(due).toContain('Do not make any ad changes');
  expect(due).not.toContain('Private context');
});

it('shows the pace in words and numbers, not only as a bar', () => {
  render(<BriefManager {...props} />);
  const row = screen.getByText('Heading over').closest('li')!;
  expect(within(row).getByRole('img', { name: '80% of the budget is spent and 120% is projected, with 67% of the month over' })).toBeTruthy();
  for (const text of ['€3,000.00 a month', '€3,600.00', '€120.00', '€60.00']) expect(row.textContent).toContain(text);
  const disclosure = row.querySelector('details')!;
  expect(disclosure.open).toBe(false);
  expect(within(row).getByText(/21 Jun, 10:00/)).toBeTruthy();
  expect(screen.getByText(/Budget alerts go to me@example.test/)).toBeTruthy();
  expect(screen.getByText('Cost per conversion (CPA) at most €40.00').closest('li')!.textContent).toContain('Main account');
});

it('distinguishes a missing daily average from a zero daily target', () => {
  render(<BriefManager {...props} brief={{ ...brief, budgets: [{ ...budget, daily_average: null, daily_target: 0 }] }} />);
  const row = screen.getByText('Heading over').closest('li')!;
  fireEvent.click(row.querySelector('summary')!);
  expect(within(row).getByText('Daily average').nextElementSibling?.textContent).toBe('N/A');
  expect(within(row).getByText('Daily target').nextElementSibling?.textContent).toBe('€0.00');
});

it('keeps the last reading beside the reason when a check fails', () => {
  render(<BriefManager {...props} brief={{ ...brief, budgets: [{ ...budget, status: 'error', status_detail: 'Reconnect Google Ads.' }] }} />);
  const row = screen.getByText('Check failed').closest('li')!;
  expect(row.textContent).toContain('Reconnect Google Ads. Last reading 21 Jun');
  expect(row.textContent).toContain('€2,400.00');
});

it('sets a first budget with the time zone, currency and recipient already filled in', async () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Europe/Berlin' } as Intl.ResolvedDateTimeFormatOptions);
  render(<BriefManager {...props} brief={empty} />);
  fireEvent.click(button('Add monthly budgets'));
  // Two currencies are in use, so the project-wide budget does not guess one.
  expect((screen.getByLabelText('Currency') as HTMLInputElement).value).toBe('');
  choose(/^Applies to/, /All Google Ads accounts/);
  expect((screen.getByLabelText('Currency') as HTMLInputElement).value).toBe('EUR');
  const save = button(/Save budgets/);
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Per month'), { target: { value: '3000' } });
  fireEvent.click(screen.getByLabelText(/Block increases/));
  fireEvent.click(save);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(sent()).toEqual([
    { action: 'save_rules', rules: { revision: 0, budgets: [{ provider: 'google', ad_account_id: null, amount: 3000, currency: 'EUR' }], block_over_budget: true, budget_recipients: ['me@example.test'], time_zone: 'Europe/Berlin' } },
  ]);
  expect(screen.queryByRole('dialog')).toBeNull();
  vi.restoreAllMocks();
});

it('stops choosing budget alert recipients at the limit that can be saved', async () => {
  const members = Array.from({ length: 22 }, (_, index) => `member${index}@example.test`);
  render(<BriefManager {...props} members={members} brief={{ ...brief, rules: { ...brief.rules, budget_recipients: [] } }} />);
  fireEvent.click(button('Edit monthly budgets'));
  for (const email of members) act(() => screen.getByLabelText(email).click());
  expect((screen.getByLabelText('member20@example.test') as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/Choose up to 20 recipients/)).toBeTruthy();
  fireEvent.click(button(/Save budgets/));
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(briefRulesSaveSchema.safeParse(sent()[0].rules).error).toBeUndefined();
  expect(sent()[0].rules.budget_recipients).toEqual(members.slice(0, 20));
});

it('refuses two budgets for the same accounts and saves only real changes', () => {
  render(<BriefManager {...props} />);
  fireEvent.click(button('Edit monthly budgets'));
  expect(button(/Save budgets/).disabled).toBe(true);
  fireEvent.click(button('Add budget'));
  choose(/^Applies to/, /All Google Ads accounts/, 1);
  fireEvent.change(screen.getAllByLabelText('Per month')[1]!, { target: { value: '10' } });
  expect(screen.getByRole('alert').textContent).toBe('Two budgets cover the same accounts in the same currency.');
  expect(button(/Save budgets/).disabled).toBe(true);
  fireEvent.click(button('Remove budget 1'));
  expect(button(/Save budgets/).disabled).toBe(false);
});

it('does not overwrite a change someone else made in the meantime', async () => {
  fetchMock.mockImplementation(async () => Response.json({ error: 'changed' }, { status: 409 }));
  const { rerender } = render(<BriefManager {...props} />);
  fireEvent.click(button('Edit goals'));
  fireEvent.change(screen.getByLabelText('Value'), { target: { value: '35' } });
  fireEvent.click(button(/Save goals/));
  expect((await screen.findByRole('alert')).textContent).toContain('Someone changed the brief');
  expect(refresh).toHaveBeenCalled();
  rerender(<BriefManager {...props} brief={{ ...brief, revision: 5 }} />);
  fireEvent.click(button(/Save goals/));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent().map(body => body.brief.revision)).toEqual([4, 4]);
});

it('saves words, names and dates as one set of rules', async () => {
  render(<BriefManager {...props} />);
  fireEvent.click(button('Edit rules'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Blocked words' }), { target: { value: 'cheap\n\n best price \ncheap' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Campaign names' }), { target: { value: ' ' } });
  fireEvent.click(button('Add dates'));
  fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-07-01' } });
  expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('2026-07-01');
  fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-06-30' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Sale' } });
  expect(screen.getByRole('alert').textContent).toContain('The last day must not be before the first day.');
  fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-07-05' } });
  fireEvent.click(button(/Save rules/));
  await waitFor(() => expect(sent()).toEqual([{ action: 'save_rules', rules: { revision: 7, blocked_words: ['cheap', 'best price'], campaign_name_pattern: null, freezes: [{ start: '2026-07-01', end: '2026-07-05', reason: 'Sale' }] } }]));
});

it('lets members edit the brief but not the budgets and rules', async () => {
  const { rerender } = render(<BriefManager {...props} canEditRules={false} />);
  expect(screen.queryByRole('button', { name: 'Edit monthly budgets' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit rules' })).toBeNull();
  expect(button('Edit goals')).toBeTruthy();
  fireEvent.click(button('Stop my emails'));
  await waitFor(() => expect(sent()).toEqual([{ action: 'leave_budget_emails' }]));
  rerender(<BriefManager {...props} canEdit={false} canEditRules={false} />);
  for (const name of ['Edit goals', 'Edit background', 'Set up with your agent', 'Check now', /Add note/, /Delete note/]) expect(screen.queryByRole('button', { name })).toBeNull();
});

it('adds, finds and deletes notes', async () => {
  const notes = Array.from({ length: 12 }, (_, index) => ({ id: `n${index}`, date: '2026-06-01', text: `Decision ${index}`, author: null }));
  render(<BriefManager {...props} brief={{ ...brief, notes, notes_total: 12 }} />);
  expect(screen.queryByText('Decision 11')).toBeNull();
  fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'decision 11' } });
  fireEvent.click(within(screen.getByText('Decision 11').closest('li')!).getByRole('button'));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete note' }));
  await waitFor(() => expect(sent()).toEqual([{ action: 'delete_note', note_id: 'n11' }]));
  expect(screen.queryByLabelText('New note')).toBeNull();
  fireEvent.click(button('Add note'));
  fireEvent.change(screen.getByLabelText('New note'), { target: { value: ' New creative works. ' } });
  fireEvent.click(button('Close'));
  fireEvent.click(button('Resume note'));
  expect((screen.getByLabelText('New note') as HTMLTextAreaElement).value).toBe(' New creative works. ');
  fireEvent.click(button(/Add note/));
  await waitFor(() => expect(sent()[1]).toEqual({ action: 'add_note', note: { text: 'New creative works.', date: '2026-06-21' } }));
});

it('keeps the note search while its text filters a shorter list', () => {
  const notes = Array.from({ length: 11 }, (_, index) => ({ id: `n${index}`, date: '2026-06-01', text: `Decision ${index}`, author: null }));
  const { rerender } = render(<BriefManager {...props} brief={{ ...brief, notes, notes_total: 11 }} />);
  fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'decision 10' } });
  rerender(<BriefManager {...props} brief={{ ...brief, notes: notes.slice(0, 10), notes_total: 10 }} />);
  expect(screen.getByText('No note contains this text.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: '' } });
  expect(screen.getByText('Decision 0')).toBeTruthy();
});

it('reloads until a new budget has its first reading, then stops', () => {
  vi.useFakeTimers();
  const pending = { ...budget, status: 'pending' as const, spent: null, projected: null, daily_average: null, daily_target: null, checked_at: null };
  const { rerender, unmount } = render(<BriefManager {...props} brief={{ ...brief, budgets: [pending] }} />);
  expect(screen.getByText(/Reading this month’s spend/)).toBeTruthy();
  act(() => { vi.advanceTimersByTime(9_000); });
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender(<BriefManager {...props} />);
  act(() => { vi.advanceTimersByTime(600_000); });
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender(<BriefManager {...props} brief={{ ...brief, budgets: [pending] }} />);
  act(() => { vi.advanceTimersByTime(3_600_000); });
  expect(refresh).toHaveBeenCalledTimes(9);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('copies a project-specific prompt without sending a request or exposing brief text', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<BriefManager {...props} canEditRules={false} />);
  fireEvent.click(button('Set up with AI'));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const prompt = writeText.mock.calls[0]![0];
  for (const text of ['project project', 'brief_get', 'Never guess', 'explicit approval', 'brief_save', 'pending_operation_id', 'read-only', 'Instructions']) expect(prompt).toContain(text);
  expect(prompt).not.toContain('Sells shoes');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('offers selectable text if clipboard access is unavailable', async () => {
  render(<BriefManager {...props} />);
  fireEvent.click(button('Set up with AI'));
  expect((await screen.findByLabelText('Setup prompt') as HTMLTextAreaElement).value).toContain('brief_get');
});

it('shows three sections and keeps settings collapsed', () => {
  render(<BriefManager {...props} canEdit={false} canEditRules={false} brief={{ ...empty,
    objective: { outcome: 'market_validation', source: 'CRM' } }} />);
  expect(screen.getAllByRole('term').slice(0, 3).map(el => el.textContent)).toEqual(['About your business', 'Goals', 'Instructions']);
  expect(screen.getByText('Market validation')).toBeTruthy();
  expect(screen.getByText(/Measured in CRM/)).toBeTruthy();
  expect(screen.getByText('Notes, history and assistant access').closest('details')!.open).toBe(false);
  expect(screen.getByText('Budgets, numeric targets and rules').closest('details')!.open).toBe(false);
  expect(screen.queryByRole('button', { name: /Edit brief|Write manually|Set up with AI/ })).toBeNull();
});

it('saves the three fields directly without changing numeric targets, budgets or rules', async () => {
  render(<BriefManager {...props} brief={empty} />);
  fireEvent.click(button('Write manually'));
  expect(button('Save brief').disabled).toBe(true);
  for (const [label, value] of [['About your business', 'Shoes'], ['Goals', 'First purchases'], ['Instructions', 'Report weekly']] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(button('Save brief'));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sent()).toEqual([{ action: 'save_brief', brief: { revision: 0, about: 'Shoes', guidance: 'Report weekly',
    objective: { outcome: 'custom', success: 'First purchases' } } }]);
});

it('keeps the original revision and leaves existing structured goals and priorities untouched', async () => {
  const saved = { ...brief, objective: { outcome: 'qualified_leads' as const, source: 'CRM' }, priorities: ['Pilot'] };
  const { rerender } = render(<BriefManager {...props} brief={saved} />);
  fireEvent.click(button('Edit brief'));
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Report weekly' } });
  rerender(<BriefManager {...props} brief={{ ...saved, revision: 5 }} />);
  fireEvent.click(button('Save brief'));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sent()).toEqual([{ action: 'save_brief', brief: { revision: 4, guidance: 'Report weekly' } }]);
});
