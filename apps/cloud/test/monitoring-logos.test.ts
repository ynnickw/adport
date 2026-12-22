import { PROVIDER_LOGOS } from '@adport/mcp';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { withEmailLogos } from '@/lib/monitoring/email-logos';
import { failingMessage } from '@/lib/monitoring/messages';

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
