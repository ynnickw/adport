// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }), usePathname: () => '/dashboard/alerts' }));
vi.mock('@/components/billing/plan-limit-modal', () => ({ PlanLimitModal: ({ limit }: { limit?: { message: string } }) => limit ? <div role="dialog" aria-label="Plan limit">{limit.message}</div> : null }));
vi.mock('@/components/billing/upgrade-button', () => ({ UpgradeButton: ({ label }: { label: string }) => <button>{label} (upgrade)</button> }));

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
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  fetchMock.mockReset().mockImplementation(async () => Response.json({ message: 'Saved.' })); refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
  expect(screen.getByRole('button', { name: 'New alert (upgrade)' })).toBeTruthy();
});

it('gives viewers only a way to stop their own emails', async () => {
  render(<MonitoringManager {...props} canEdit={false} schedules={[{ ...schedule, recipientIds: ['someone'] }]} />);
  expect(screen.queryByRole('button', { name: 'New alert' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit Brand CPA' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stop emails for Weekly' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop emails for Brand CPA' }));
  await waitFor(() => expect(body()).toEqual({ action: 'leave', kind: 'alert', id: 'a1' }));
});
