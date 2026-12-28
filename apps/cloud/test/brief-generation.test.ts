import { beforeEach, expect, it, vi } from 'vitest';
import type { BriefView } from '@adport/core';
import { generateBrief, generationInput, propose, websiteSummary } from '@/lib/brief/generate';

const { read, accounts, runtime, fetchPage } = vi.hoisted(() => ({
  read: vi.fn(), accounts: vi.fn(), runtime: vi.fn(), fetchPage: vi.fn(),
}));
vi.mock('@/lib/brief/store', () => ({ readBrief: read }));
vi.mock('@/lib/monitoring/store', () => ({ availableAccounts: accounts }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: runtime }));
vi.mock('undici', async original => ({ ...await original<object>(), fetch: fetchPage }));

const empty = { revision: 0, today: '2026-12-28', about: null, guidance: null, priorities: [] } as unknown as BriefView;
beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(empty);
  accounts.mockResolvedValue([]);
});

it('samples the enabled account with read-only calls and keeps monetary observations out of enforcement', async () => {
  accounts.mockResolvedValue([{ provider: 'google', accountId: '123', name: 'Atlas', currency: 'EUR' }]);
  const ad = { provider: 'google', account_id: '123', id: 'a', headlines: ['Grow your mobile app'], descriptions: [],
    landing_urls: ['https://atlas.example/path?token=secret'] };
  const call = vi.fn(async (tool: string) => tool === 'campaigns_list'
    ? { campaigns: [{ name: 'Screenshot', id: '5', status: 'paused' }, { name: 'Competitor', id: '6', status: 'active' }] }
    : { creatives: [ad, { ...ad, account_id: '321', headlines: ['Hidden'] }] });
  const report = vi.fn(async () => ({ rows: [
    { entity: { name: 'Screenshot' }, provider: 'google', accountId: '123', metrics: { spend: 6, conversions: 0 } },
    { entity: { name: 'Hidden' }, provider: 'google', accountId: '321', metrics: { spend: 19 } },
  ] }));
  runtime.mockResolvedValue({ registry: { call }, ctx: { providers: { list: () => [{ id: 'google' }], get: () => ({ report }) } } });
  const draft = await generateBrief('test', { material: 'We need first-time purchasers. €6 and €3 are observed average daily budgets.' });
  expect(runtime).toHaveBeenCalledWith({ organizationId: 'test', scopes: ['tools:read'] }, { surface: 'dashboard' });
  expect(call.mock.calls.map(args => args[0])).toEqual(['campaigns_list', 'ads_list']);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['123'], dateRange: { start: '2026-11-30', end: '2026-12-27' } }));
  expect(draft.objective).toEqual({ outcome: 'paying_customers' });
  expect(draft.priorities).toContain('Review results for Competitor');
  expect(JSON.stringify(draft.sources)).toContain('Spend 6 EUR · 0 reported conversions');
  expect(JSON.stringify(draft.sources)).toContain('https://atlas.example/path');
  expect(JSON.stringify(draft)).not.toMatch(/secret|Hidden/);
  for (const key of ['goals', 'budgets', 'rules', 'authority']) expect(draft).not.toHaveProperty(key);
});

it('preserves all existing content and never derives an objective from spend or conversions alone', async () => {
  const saved = { ...empty, revision: 9, about: 'Atlas', guidance: 'Ask first', objective: { outcome: 'market_validation' as const }, priorities: ['Keep'] };
  expect(propose(saved, [{ label: 'Client material', observation: 'Qualified leads' }], [], ['Replace'])).toMatchObject({
    revision: 9, about: 'Atlas', guidance: 'Ask first', objective: saved.objective, priorities: ['Keep'],
  });
  const draft = await generateBrief('test', { material: 'Three conversions. Spend €30.' });
  expect(draft.objective).toBeNull();
  expect(draft.gaps[0]).toMatch(/No enabled/);
  expect(runtime).not.toHaveBeenCalled();
  expect(generationInput.safeParse({ authority: { mode: 'pause' } }).success).toBe(false);
});

it('uses only the supplied public HTTPS address and bounded HTML metadata', async () => {
  for (const address of ['http://site.example', 'https://127.0.0.1', 'https://[::1]', 'https://a:b@site.example', 'https://site.example:4433', 'file:///etc/hosts']) {
    await expect(websiteSummary(address)).rejects.toThrow();
  }
  expect(fetchPage).not.toHaveBeenCalled();
  fetchPage.mockResolvedValueOnce(new Response('<title>Atlas</title><script>secret</script><meta name="description" content="Mobile marketing">', { headers: { 'content-type': 'text/html' } }));
  expect(await websiteSummary('https://site.example/home?token=secret#id')).toEqual({ label: 'https://site.example/home', observation: 'Atlas · Mobile marketing' });
  expect(fetchPage.mock.calls[0]![1]).toMatchObject({ redirect: 'error' });
  fetchPage.mockRejectedValueOnce(Error('private network address'));
  const draft = await generateBrief('test', { website: 'https://site.example' });
  expect(draft.gaps[0]).toMatch(/Could not read/);
  expect(draft.about).toBe('');
});
