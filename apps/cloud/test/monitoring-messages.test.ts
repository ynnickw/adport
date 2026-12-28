import { compareAccounts, compareCurrencies } from '@/lib/dashboard/comparison';
import { expect, it } from 'vitest';
import { alertMessage, reportMessage } from '@/lib/monitoring/messages';

const links = { manage: 'https://example.test/manage', unsubscribe: 'https://example.test/stop' };
const range = { start: '2026-12-14', end: '2026-12-20' };

it('keeps the trigger and recovery distinct and escapes names in every alert block', () => {
  const rule = { provider: 'google', accountId: '111', name: 'Sales <DE>', metric: 'cpa', condition: 'above', threshold: 40,
    campaignId: 'c', campaignName: 'Brand <img>', timeWindow: '7_days', conversionDelayDays: 1, timeZone: 'Europe/Berlin' } as const;
  const input = { rule, projectName: 'Team', accountName: 'Store & Co', currency: 'EUR', range, links };
  const triggered = alertMessage('triggered', { ...input, value: null, detail: 'No conversions' });
  expect(triggered.html).toContain('Alert triggered · CPA');
  expect(triggered.html).toContain('N/A');
  expect(triggered.html).toContain('No conversions');
  const recovered = alertMessage('recovered', { ...input, value: 35 });
  expect(recovered.html).toContain('Recovered · CPA');
  expect(recovered.html).toContain('€35.00');
  for (const message of [triggered, recovered]) {
    expect(message.html).toContain('Store &amp; Co');
    expect(message.html).toContain('Brand &lt;img&gt;');
    expect(message.html).not.toContain('<img>');
    expect(message.text).toContain('Brand <img>');
    expect(message.html).toContain(links.unsubscribe);
    expect(message.html).toContain(links.manage);
  }
});

it('labels incomplete reports and preserves missing metrics in the table and text', () => {
  const message = reportMessage({
    name: 'Weekly', timeZone: 'UTC', projectName: 'Example', frequency: 'weekly', links, ongoing: [{ provider: 'tiktok', name: '<b>Spend</b>' }],
    periods: { before: { start: '2026-12-07', end: '2026-12-13' }, after: range },
    accounts: [{ provider: 'meta', accountId: '1', name: 'Shop <US>', missing: ['Meta did not return the results of deleted campaigns in account 1.'] }, { provider: 'google', accountId: '2', name: 'DE', error: 'Reconnect' }],
    groups: [{ provider: 'meta', account: '1', currency: 'USD', flags: [],
      previous: { spend: 400, conversions: null, cpa: null, clicks: 0 }, current: { spend: 500, conversions: null, cpa: null, clicks: 12 } }],
  });
  expect(message.html).toContain('<caption');
  expect(message.html).toContain('<!--logo:provider-meta-->');
  expect(message.html).toContain('<!--logo:project-->');
  expect(message.html).toContain('<!--logo:provider-google-->Google Ads, DE');
  expect(message.html).toContain('<!--logo:provider-tiktok-->TikTok Ads · &lt;b&gt;Spend&lt;/b&gt;');
  expect(message.html).toContain('Shop &lt;US&gt;');
  for (const content of [message.html, message.text]) {
    for (const value of ['Incomplete', 'Reconnect', 'Some results are missing', 'deleted campaigns in account 1', '$500.00', '$400.00', '+25%', 'N/A', links.unsubscribe]) expect(content).toContain(value);
    expect(content).not.toContain('Infinity');
  }
});

it('puts currency totals and escaped campaign changes ahead of individual accounts', () => {
  const row = { provider: 'meta', accountId: '1', currency: 'EUR', entity: { level:'campaign' as const, name:'<Promo>', id:'p' }, metrics:{ spend:100, conversions:4 } };
  const before = [row], after = [{ ...row, metrics:{ spend:200, conversions:2 } }];
  const message = reportMessage({
    name: 'Weekly', timeZone:'UTC', projectName:'Example', frequency:'weekly', links, ongoing:[],
    periods:{ before:{ start:'2026-12-07',end:'2026-12-13' }, after:range },
    accounts:[{ provider:'meta',accountId:'1',name:'Example shop' }],
    groups:compareAccounts(before, after), totals:compareCurrencies(before, after),
  });
  expect(message.html).toContain('&lt;Promo&gt;');
  expect(message.html).not.toContain('<Promo>');
  expect(message.text.indexOf('Total · EUR')).toBeGreaterThan(0);
  expect(message.text.indexOf('What changed')).toBeLessThan(message.text.indexOf('Example shop'));
  expect(message.text).toContain('Conversions 4 → 2');
});
