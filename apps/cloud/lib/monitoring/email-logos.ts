import 'server-only';
import { PROVIDER_LOGOS } from '@adport/mcp';
import sharp from 'sharp';
import { escapeEmailHtml } from '../email/layout';
import type { InlineImage } from '../email/send';
import { isProjectLogoPath } from '../organizations/project-logo-path';
import { createAdminClient } from '../supabase/admin';

// Use the tile colors from the MCP account picker for contrast.
const backgrounds: Record<string, string> = {
  reddit: '#ff4500', linkedin: '#0a66c2', pinterest: '#e60023', spotify: '#1ed760', x: '#111', openai: '#000', gravity: '#111', snapchat: '#fffc00',
};
const providerImages = new Map<string, Buffer>();

async function providerImage(provider: string) {
  if (!Object.hasOwn(PROVIDER_LOGOS, provider)) return;
  const cached = providerImages.get(provider);
  if (cached) return cached;
  const background = backgrounds[provider] ?? '#fff';
  const image = await sharp(Buffer.from(PROVIDER_LOGOS[provider]!), { density: 288 })
    .resize(48, 48, { fit: 'contain', background }).flatten({ background })
    .extend({ top: 6, bottom: 6, left: 6, right: 6, background }).png().toBuffer();
  providerImages.set(provider, image);
  return image;
}

async function projectImage(projectId: string, path: string | null) {
  if (!isProjectLogoPath(projectId, path)) return;
  const { data, error } = await createAdminClient().storage.from('workspace-logos')
    .download(path, {}, { signal: AbortSignal.timeout(1500) });
  if (error || !data || data.type !== 'image/png') return;
  // Uploads are normalized to at most 256 x 256. Preserve non-square wordmarks.
  return sharp(Buffer.from(await data.arrayBuffer()), { limitInputPixels: 256 * 256 })
    .resize(84, 84, { fit: 'contain', background: '#fff' }).flatten({ background: '#fff' }).png().toBuffer();
}

// Keep image bytes out of the queue. Only resolve private artwork after the
// outbox has rechecked access. Missing images must never block delivery.
export async function withEmailLogos(html: string, projectId: string, logoPath: string | null, projectInitial?: string) {
  const images: InlineImage[] = [];
  const marks = new Set(html.match(/<!--logo:(?:project|provider-[a-z0-9_]+)-->/g));
  for (const mark of marks) {
    const name = mark.slice('<!--logo:'.length, -3);
    const project = name === 'project';
    const data = await (project ? projectImage(projectId, logoPath) : providerImage(name.slice('provider-'.length))).catch(() => undefined);
    const id = name + '@adport', size = project ? 28 : 22;
    if (data) images.push({ id, data });
    const fallback = project && projectInitial
      ? `<span aria-hidden="true" style="display:inline-block;vertical-align:middle;margin-right:8px;width:28px;line-height:28px;text-align:center;border-radius:5px;background:#f3f2ee;color:#424245">${escapeEmailHtml(projectInitial)}</span>`
      : '';
    html = html.replaceAll(mark, data
      ? `<img src="cid:${id}" alt="" width="${size}" height="${size}" style="vertical-align:middle;margin-right:8px;border-radius:5px;border:0">` : fallback);
  }
  return { html, images };
}
