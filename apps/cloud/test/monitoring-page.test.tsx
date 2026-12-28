// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }), usePathname: () => '/dashboard/alerts' }));
vi.mock('@/components/billing/plan-limit-modal', () => ({ PlanLimitModal: ({ limit }: { limit?: { message: string } }) => limit ? <div role="dialog" aria-label="Plan limit">{limit.message}</div> : null }));
vi.mock('@/components/billing/upgrade-button', () => ({ UpgradeButton: () => <button>Compare plans (upgrade)</button> }));

import { MonitoringManager, type AlertItem, type ScheduleItem } from '@/app/dashboard/alerts/monitoring-manager';

const alert: AlertItem = { id: 'a1', name: 'Brand CPA', provider: 'google', ad_account_id: '111', campaign_id: null, campaign_name: null, metric: 'cpa', condition: 'above', threshold: 40,
  currency: 'EUR', window: '7_days', conversion_delay_days: 1, minimum_spend: null, time_zone: 'Europe/Berlin', recipients: ['me@example.test'], recipientIds: ['me'], enabled: true,
  status: 'triggered', status_detail: null, last_value: null, evaluated_range: { start: '2026-03-01', end: '2026-03-07' }, last_checked_at: '2026-03-09T08:00:00.000Z',
  triggered_since: '2026-03-08T08:00:00.000Z', last_recovered_at: null, next_check_at: '2026-03-09T09:00:00.000Z' };
const schedule: ScheduleItem = { id: 's1', name: 'Weekly', frequency: 'weekly', weekday: 1, day_of_month: null, hour: 8, time_zone: 'Europe/Berlin', provider: null, ad_account_id: null,
  recipients: ['me@example.test'], recipientIds: ['me'], enabled: true, status: 'pending', status_detail: null, last_run_at: null, next_run_at: '2026-03-16T07:00:00.000Z' };
const props = { projectId: 'project', userId: 'me', userEmail: 'me@example.test', canEdit: true, alerts: [alert], alertLimit: { used: 1, max: 5, everyHours: 6 }, schedules: [schedule],
  scheduleLimit: { used: 1, max: 5 }, planName: 'Pro', accounts: [{ provider: 'google', accountId: '111', name: 'Main account', currency: 'EUR' }], members: ['me@example.test', 'team@example.test'] };
const fetchMock = vi.fn();
const body = (call = 0) => JSON.parse(fetchMock.mock.calls[call]![1].body);

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => Response.json({ message: 'Saved.' })); refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['alert', 'report'])('identifies the platform in the %s picker and keeps it when returning from setup', kind => {
  render(<MonitoringManager {...props} accounts={[...props.accounts, { provider: 'reddit', accountId: '222', name: 'Main account', currency: 'USD' }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'New ' + kind }));
  const picker = () => screen.getByRole('combobox', { name: /^Ad accounts?:/ });
  if (kind === 'alert') expect(picker().querySelector('.provider-logo .google-logo')).toBeTruthy();
  else expect(picker().textContent).toContain('All enabled ad accounts');
  fireEvent.click(picker());
  const choice = screen.getByRole('option', { name: /Main account.*222.*Reddit Ads/ });
  expect(choice.querySelector('.provider-logo .reddit-logo')).toBeTruthy();
  fireEvent.click(choice);
  expect(picker().getAttribute('aria-description')).toBe('Reddit Ads');
  fireEvent.click(screen.getByRole('button', { name: 'Set up with your agent' }));
  expect((screen.getByLabelText('Setup prompt') as HTMLTextAreaElement).value).toContain('222');
  fireEvent.click(screen.getByRole('button', { name: 'Back to ' + kind }));
  expect(picker().querySelector('.provider-logo .reddit-logo')).toBeTruthy();
});

it('shows status, dates in the alert time zone and N/A for a missing value', () => {
  render(<MonitoringManager {...props} />);
  const row = screen.getByText('Brand CPA').closest('tr')!;
  expect(within(row).getByText('Triggered')).toBeTruthy();
  expect(within(row).getByText('N/A')).toBeTruthy();
  expect(row.textContent).toContain('1 Mar to 7 Mar');
  expect(row.textContent).toMatch(/Since 8 Mar.*09:00/);
  expect(screen.getByText('1 of 5 active · Checked every 6 hours')).toBeTruthy();
});

it('creates an alert with explicit window, delay, time zone and recipients', async () => {
  render(<MonitoringManager {...props} alerts={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'New alert' }));
  const save = screen.getByRole('button', { name: /Create alert/ }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Threshold (EUR)'), { target: { value: '250' } });
  fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
  fireEvent.click(screen.getByText('Send to'));
  fireEvent.click(screen.getByLabelText('team@example.test'));
  fireEvent.click(save);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body()).toEqual({ action: 'save_alert', alert: { provider: 'google', ad_account_id: '111', campaign_id: null, metric: 'spend', condition: 'above', threshold: 250, window: '7_days',
    conversion_delay_days: 0, minimum_spend: null, time_zone: 'Europe/Berlin', recipients: ['me@example.test', 'team@example.test'] } });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the form open with the reason when saving fails, and offers plans at the limit', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'Threshold is not valid.' }, { status: 400 }));
  const { rerender } = render(<MonitoringManager {...props} linked={{ kind: 'alert', id: 'a1' }} />);
  fireEvent.click(screen.getByRole('button', { name: /Save alert/ }));
  expect((await screen.findByRole('alert')).textContent).toBe('Threshold is not valid.');
  expect(body()).toMatchObject({ alert: { alert_id: 'a1', metric: 'cpa', conversion_delay_days: 1 } });
  rerender(<MonitoringManager {...props} alertLimit={{ used: 5, max: 5, everyHours: 6 }} />);
  expect(screen.getByRole('button', { name: 'Compare plans (upgrade)' })).toBeTruthy();
});

it('gives viewers only a way to stop their own emails', async () => {
  render(<MonitoringManager {...props} canEdit={false} schedules={[{ ...schedule, recipientIds: ['someone'] }]} />);
  expect(screen.queryByRole('button', { name: 'New alert' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit Brand CPA' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stop emails for Weekly' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop emails for Brand CPA' }));
  await waitFor(() => expect(body()).toEqual({ action: 'leave', kind: 'alert', id: 'a1' }));
});

it('prefills a low ROAS alert and rejects an impossible threshold before saving', async () => {
  render(<MonitoringManager {...props} alerts={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Low ROAS' }));
  expect(screen.getByRole('combobox', { name: 'Condition: Below' })).toBeTruthy();
  const input = screen.getByLabelText('Threshold (×)');
  const save = screen.getByRole('button', { name: 'Create alert' }) as HTMLButtonElement;
  fireEvent.change(input, { target: { value: '0' } });
  expect(save.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('above zero');
  fireEvent.change(input, { target: { value: '3' } });
  expect(screen.getByText(/If checked now/)).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body().alert).toMatchObject({ condition: 'below', metric: 'roas', threshold: 3, conversion_delay_days: 1 });
});

it('previews report dates, validates the zone and submits only the selected frequency fields', async () => {
  render(<MonitoringManager {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'New report' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Daily' }));
  expect(screen.queryByRole('combobox', { name: /^Day:/ })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const zone = screen.getByLabelText('Time zone');
  const save = screen.getByRole('button', { name: 'Create report' }) as HTMLButtonElement;
  fireEvent.change(zone, { target: { value: 'Unknown' } });
  expect(save.disabled).toBe(true);
  expect(screen.getByText('Choose a valid time zone')).toBeTruthy();
  fireEvent.change(zone, { target: { value: 'Europe/Berlin' } });
  expect(screen.getByText(/Next report · .+08:00/)).toBeTruthy();
  expect(screen.getByText(/^Compares/)).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body().report).toMatchObject({ frequency: 'monthly', day_of_month: 1, hour: 8, time_zone: 'Europe/Berlin' });
  expect(body().report).not.toHaveProperty('weekday');
});

it('keeps deletion behind a confirmation and only pauses the chosen alert', async () => {
  render(<MonitoringManager {...props} />);
  const actions = screen.getByRole('button', { name: 'Actions for Brand CPA' });
  fireEvent.click(actions);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(screen.getByRole('dialog', { name: 'Delete alert?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(actions);
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body()).toEqual({ action: 'save_alert', alert: { alert_id: 'a1', enabled: false } });
});

it('renames an automatically named item with its condition and keeps a chosen name', async () => {
  const named = { ...alert, name: 'Main account: Cost per conversion (CPA) above €40.00' };
  render(<MonitoringManager {...props} alerts={[named]} schedules={[{ ...schedule, name: 'Weekly performance report' }]} linked={{ kind: 'alert', id: 'a1' }} />);
  const name = () => screen.getByLabelText('Name (optional)') as HTMLInputElement;
  fireEvent.change(screen.getByLabelText('Threshold (EUR)'), { target: { value: '50' } });
  expect(name().value).toBe('');
  expect(name().placeholder).toBe('Main account: Cost per conversion (CPA) above €50.00');
  fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body().alert).toMatchObject({ alert_id: 'a1', threshold: 50 });
  expect(body().alert).not.toHaveProperty('name');
  cleanup();
  render(<MonitoringManager {...props} schedules={[{ ...schedule, name: 'Weekly performance report' }]} linked={{ kind: 'report', id: 's1' }} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  expect([name().value, name().placeholder]).toEqual(['', 'Monthly performance report']);
  cleanup();
  render(<MonitoringManager {...props} linked={{ kind: 'alert', id: 'a1' }} />);
  expect(name().value).toBe('Brand CPA');
});

it('retries a failed campaign lookup without clearing the alert draft', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'Read failed.' }, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ campaigns: [{ id: 'a', name: 'Brand' }] }));
  render(<MonitoringManager {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'New alert' }));
  const threshold = screen.getByLabelText('Threshold (EUR)') as HTMLInputElement;
  fireEvent.change(threshold, { target: { value: '100' } });
  fireEvent.click(screen.getByRole('combobox', { name: /^Applies to:/ }));
  fireEvent.click(screen.getByRole('option', { name: 'One campaign' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  fireEvent.click(await screen.findByRole('combobox', { name: /^Campaign:/ }));
  fireEvent.click(screen.getByRole('option', { name: 'Brand' }));
  expect(threshold.value).toBe('100');
  expect(body(1)).toEqual(body(0));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('explains an unavailable ad account instead of loading its campaigns forever', () => {
  render(<MonitoringManager {...props} accounts={[{ provider: 'google', accountId: '999', name: 'Other account', currency: 'EUR' }]} linked={{ kind: 'alert', id: 'a1' }} />);
  fireEvent.click(screen.getByRole('combobox', { name: /^Applies to:/ }));
  fireEvent.click(screen.getByRole('option', { name: 'One campaign' }));
  expect(screen.getByText(/This ad account is unavailable/)).toBeTruthy();
  expect(screen.queryByText('Loading campaigns…')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('hands an unsaved draft to MCP without guessing a missing threshold or submitting it', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<MonitoringManager {...props} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('New alert');
  click('Set up with your agent');
  click('Copy setup prompt');
  await screen.findByText('Copied!');
  const first: string = writeText.mock.calls[0]![0];
  expect(first).toContain('Ask me for the threshold');
  expect(first).not.toContain('"threshold":');
  expect(first).not.toContain('team@example.test');
  click('Back to alert');
  fireEvent.change(screen.getByLabelText('Threshold (EUR)'), { target: { value: '250' } });
  fireEvent.click(screen.getByText('Send to'));
  fireEvent.click(screen.getByLabelText('team@example.test'));
  click('Set up with your agent');
  click('Copy setup prompt');
  await screen.findByText('Copied!');
  const prompt: string = writeText.mock.calls[1]![0];
  expect(prompt).toContain('Wait for my explicit approval');
  expect(prompt).toContain('pending_operation_id');
  expect(prompt).toContain('alerts_list');
  expect(fetchMock).not.toHaveBeenCalled();
  click('Back to alert');
  click('Create alert');
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(prompt).toContain(JSON.stringify(body().alert, null, 2));
});

it('keeps the existing alert ID and offers manual copying if clipboard permission is denied', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) } });
  render(<MonitoringManager {...props} linked={{ kind: 'alert', id: alert.id }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Set up with your agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy setup prompt' }));
  await screen.findByText(/Couldn’t copy automatically/);
  const field = screen.getByLabelText('Setup prompt') as HTMLTextAreaElement;
  expect(field.closest('details')?.open).toBe(true);
  expect(field.value).toContain('"alert_id": "a1"');
  expect(field.value).toContain('"conversion_delay_days": 1');
  expect(field.value).toContain('Europe/Berlin');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('copies the same monthly report draft that the form submits, with explicit all-account scope', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<MonitoringManager {...props} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('New report');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
  fireEvent.click(screen.getByText('Send to'));
  fireEvent.click(screen.getByLabelText('team@example.test'));
  click('Set up with your agent');
  click('Copy setup prompt');
  await screen.findByText('Copied!');
  const prompt: string = writeText.mock.calls[0]![0];
  expect(prompt).toContain('Preview scheduled_report_save without pending_operation_id');
  expect(prompt).toContain('Wait for my explicit approval');
  expect(prompt).toContain('verify with scheduled_reports_list');
  expect(prompt).toContain('Include all enabled ad accounts');
  expect(prompt).not.toContain('"weekday"');
  expect(fetchMock).not.toHaveBeenCalled();
  click('Back to report');
  click('Create report');
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(body().report).toMatchObject({ provider: null, ad_account_id: null, frequency: 'monthly', day_of_month: 1, recipients: props.members });
  expect(prompt).toContain(JSON.stringify(body().report, null, 2));
});

it('targets the existing paused report and asks for missing details instead of guessing', () => {
  render(<MonitoringManager {...props} schedules={[{ ...schedule, provider: 'google', ad_account_id: '111', enabled: false }]}
    linked={{ kind: 'report', id: schedule.id }} />);
  fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Unknown' } });
  fireEvent.click(screen.getByText('Send to'));
  fireEvent.click(screen.getByLabelText('me@example.test'));
  fireEvent.click(screen.getByRole('button', { name: 'Set up with your agent' }));
  const prompt = (screen.getByLabelText('Setup prompt') as HTMLTextAreaElement).value;
  expect(prompt).toContain('update this existing scheduled report by ID');
  expect(prompt).toContain('Ask me for the delivery time zone, recipient emails');
  expect(prompt).not.toContain('Unknown');
  expect(prompt).toContain('"schedule_id": "s1"');
  expect(prompt).toContain('"ad_account_id": "111"');
  expect(prompt).toContain('"weekday": 1');
  expect(screen.getByText(/stay paused/)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});
