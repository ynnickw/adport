import { PROVIDER_LOGOS } from '@adport/mcp';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { compareAccounts, compareCurrencies } from '@/lib/dashboard/comparison';
import { withEmailLogos } from '@/lib/monitoring/email-logos';
import { failingMessage, reportMessage } from '@/lib/monitoring/messages';

const download = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ storage: { from: () => ({ download }) } }) }));

const projectId = randomUUID();
const message = failingMessage({ projectName: 'Shop <West>', provider: 'google', reason: 'Reconnect', alerts: ['Spend'], links: { manage: 'https://example.test/manage' } });

it('deduplicates provider images and leaves names visible without a project logo', async () => {
  const { html, images } = await withEmailLogos(message.html + '<!--logo:provider-google-->', projectId, null);
  expect(html).toContain('Shop &lt;West&gt;');
  expect(html).toContain('Google Ads checks failed');
  expect(html).not.toContain('<!--logo:');
  expect(html.match(/cid:provider-google@adport/g)).toHaveLength(2);
  expect(images).toHaveLength(1);
  expect(images[0]!.id).toBe('provider-google@adport');
  expect(Buffer.from(images[0]!.data).subarray(1, 4).toString()).toBe('PNG');
});

it('never downloads another project’s logo and falls back if storage fails', async () => {
  download.mockClear();
  const wrong = await withEmailLogos(message.html, projectId, `project/${randomUUID()}/${randomUUID()}.png`);
  expect(download).not.toHaveBeenCalled();
  download.mockRejectedValueOnce(new Error('Timeout'));
  const failed = await withEmailLogos(message.html, projectId, `project/${projectId}/${randomUUID()}.png`);
  expect(download).toHaveBeenCalledOnce();
  expect(failed.html).toEqual(wrong.html);
  expect(failed.html).not.toContain('cid:project');
  expect(failed.html).toContain('Shop &lt;West&gt;');
});

it('renders each bundled provider with contrast on its email tile', async () => {
  for (const provider of Object.keys(PROVIDER_LOGOS)) {
    const { images } = await withEmailLogos(`<!--logo:provider-${provider}-->`, projectId, null);
    expect(images, provider).toHaveLength(1);
    const { channels } = await sharp(images[0]!.data).stats();
    expect(channels.some(channel => channel.max - channel.min > 50), provider).toBe(true);
  }
});

it('resolves the weekly project icon and reuses one inline tile per platform throughout the report', async () => {
  const account = { provider: 'google', accountId: '1', name: 'Search' };
  const before = [{ ...account, currency: 'EUR', entity: { level: 'campaign' as const, id: 'a', name: 'Bikes <DE>' }, metrics: { spend: 100, conversions: 4 } }];
  const after = [{ ...before[0]!, metrics: { spend: 200, conversions: 2 } }];
  const report = reportMessage({
    name: 'Weekly performance', projectName: 'Kestrel Bikes', frequency: 'weekly', timeZone: 'UTC',
    periods: { before: { start: '2026-12-10', end: '2026-12-16' }, after: { start: '2026-12-17', end: '2026-12-23' } },
    groups: compareAccounts(before, after), totals: compareCurrencies(before, after),
    accounts: [account, { provider: 'meta', accountId: '2', name: 'Social', error: 'Reconnect' }],
    ongoing: [{ provider: 'microsoft', name: 'Spend' }], links: { manage: 'https://example.test/reports' },
  });
  const path = `project/${projectId}/${randomUUID()}.png`;
  const icon = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#254536' } }).png().toBuffer();
  download.mockResolvedValueOnce({ data: new Blob([new Uint8Array(icon)], { type: 'image/png' }) });
  const { html, images } = await withEmailLogos(report.html, projectId, path, report.projectInitial);
  expect(download).toHaveBeenCalledWith(path, {}, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(html).toMatch(/cid:project@adport[^>]*>Kestrel Bikes/);
  expect(html).toMatch(/What changed[\s\S]*cid:provider-google@adport[^>]*>Google Ads · Bikes &lt;DE&gt;/);
  expect(html.match(/cid:provider-google@adport/g)).toHaveLength(2);
  expect(images.map(image => image.id).sort()).toEqual(['project@adport', 'provider-google@adport', 'provider-meta@adport', 'provider-microsoft@adport']);
  expect(html).not.toContain('<!--logo:');
  expect(report.text).not.toMatch(/cid:|<!--logo:/);
  expect(report.text).toContain('Google Ads · Bikes <DE>');
  const fallback = await withEmailLogos(report.html, projectId, null, report.projectInitial);
  expect(fallback.html).toContain('>K</span>Kestrel Bikes');
  expect(fallback.html).not.toContain('cid:project');
});
