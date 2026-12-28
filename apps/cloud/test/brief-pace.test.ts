import { monthProgress } from '@adport/core';
import { describe, expect, it } from 'vitest';
import { budgetPace, dailyTarget } from '@/lib/brief/options';
import { totalSpend } from '@/lib/brief/run';
import { budgetFailingMessage, budgetMessage } from '@/lib/monitoring/messages';
import { ReadFailure } from '@/lib/monitoring/reader';
import type { AvailableAccount } from '@/lib/monitoring/store';

const account = (accountId: string, currency: string | null = 'EUR') => ({ provider: 'google', accountId, name: `Shop ${accountId}`, currency }) as AvailableAccount;
const links = { manage: 'https://app.example.test/dashboard/brief?projectId=p', unsubscribe: 'https://app.example.test/u' };

describe('pace', () => {
  it.each([
    [{ spent: 500, projected: 1050 }, 15, 'on_track'],
    [{ spent: 500, projected: 1051 }, 15, 'over_pace'],
    [{ spent: 1000, projected: 1000 }, 31, 'on_track'],
    [{ spent: 1000.01, projected: 1000.01 }, 31, 'exceeded'],
    [{ spent: 300, projected: 899 }, 7, 'under_pace'],
    // Most campaigns need a few days to start, so an early gap is no news yet.
    [{ spent: 20, projected: 100 }, 6, 'on_track'],
  ])('judges %o on day %i as %s', (reading, day, pace) => expect(budgetPace(1000, reading, day)).toBe(pace));

  it('spreads the rest over the remaining days', () => {
    const progress = monthProgress(new Date('2026-06-21T00:00:00Z'), 'UTC');
    expect(dailyTarget(3000, 1000, progress)).toBe(200);
    expect(dailyTarget(3000, 3500, progress)).toBe(0);
    expect(dailyTarget(3000, 1000, { remainingDays: 0 })).toBe(0);
  });
});

describe('total spend', () => {
  const first = account('1'), second = account('2'), dollars = account('3', 'USD'), unknown = account('4', null);
  const reading = (month: number, week: number, currency = 'EUR') => ({ month, week, currency });
  it('projects from the last seven days', () => {
    expect(totalSpend([first, second], 'EUR', new Map([[first, reading(100, 70)], [second, reading(50, 0)]]), { remainingDays: 10 }))
      .toEqual({ state: 'ok', spent: 150, dailyAverage: 10, projected: 250, detail: null });
  });
  it('leaves other currencies out and says so', () => {
    expect(totalSpend([first, dollars, unknown], 'EUR', new Map([[first, reading(100, 70)], [unknown, reading(9, 9, 'GBP')]]), { remainingDays: 0 }))
      .toMatchObject({ state: 'ok', spent: 100, detail: '2 accounts in other currencies are not included.' });
    expect(totalSpend([dollars], 'EUR', new Map(), { remainingDays: 1 })).toEqual({ state: 'no_accounts', detail: 'No enabled ad account reports in EUR.' });
  });
  it('gives no total when one account is missing', () => {
    const failure = new ReadFailure('Reconnect Google Ads.', 'grant');
    expect(totalSpend([first, second], 'EUR', new Map<AvailableAccount, ReturnType<typeof reading> | ReadFailure>([[first, reading(100, 70)], [second, failure]]), { remainingDays: 1 }))
      .toEqual({ state: 'error', detail: '1 of 2 accounts could not be read. Shop 2: Reconnect Google Ads.' });
    // The dollar account never counts here, so its failure does not matter.
    expect(totalSpend([first, dollars], 'EUR', new Map<AvailableAccount, ReturnType<typeof reading> | ReadFailure>([[first, reading(100, 70)], [dollars, failure]]), { remainingDays: 0 }))
      .toMatchObject({ state: 'ok', spent: 100, detail: '1 account in another currency is not included.' });
    expect(totalSpend([first], 'EUR', new Map(), { remainingDays: 1 })).toMatchObject({ state: 'error', detail: 'There was not enough time to read every account.' });
    expect(totalSpend([], 'EUR', new Map(), { remainingDays: 1 })).toMatchObject({ state: 'no_accounts' });
  });
});

describe('emails', () => {
  const input = { projectName: 'Schuh <& Co>', provider: 'google', target: 'Google Ads, Shop', amount: 3000, currency: 'EUR', spent: 2400, projected: 3600, dailyAverage: 120, detail: null,
    progress: monthProgress(new Date('2026-06-21T00:00:00Z'), 'UTC'), timeZone: 'Europe/Berlin', links };
  it('says what was spent, what is expected and what to do', () => {
    const message = budgetMessage('over_pace', input);
    expect(message.subject).toContain('Heading over budget: Google Ads, Shop, June 2026');
    expect(message.html).toContain('Forecast for 30 Jun 2026');
    expect(message.text).toContain('€600.00 over budget');
    expect(message.text).toContain('€2,400.00 of €3,000.00 spent');
    expect(message.text).toContain('Projected by 30 Jun 2026: €3,600.00 (120% of the budget)');
    expect(message.text).toContain('spend about €60.00 per day until 30 Jun 2026');
    expect(message.text).toContain('Adport did not change any campaign.');
    expect(message.html).toContain('Schuh &lt;&amp; Co&gt;');
    expect(message.html).not.toContain('Schuh <');
  });
  it('does not suggest a daily amount once the budget is gone', () => {
    const message = budgetMessage('exceeded', { ...input, spent: 3100 });
    expect(message.text).toContain('The budget for this month is used up.');
    expect(message.html).toContain('€100.00 over budget');
    expect(message.html).not.toContain('€600.00 over budget');
  });
  it('labels a projected shortfall as a forecast', () => {
    const message = budgetMessage('under_pace', { ...input, spent: 1000, projected: 2200 });
    expect(message.html).toContain('Forecast for 30 Jun 2026');
    expect(message.text).toContain('€800.00 under budget');
  });
  it('names the budgets that cannot be checked', () => {
    const message = budgetFailingMessage({ projectName: 'Shop', reason: 'Reconnect Google Ads.', budgets: Array.from({ length: 12 }, (_, index) => `Budget ${index + 1}`), links });
    expect(message.text).toContain('Reconnect Google Ads.');
    expect(message.text).toContain('Budget 10');
    expect(message.text).toContain('and 2 more');
    expect(message.text).not.toContain('Budget 11');
  });
});
