import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mediaCoverSource, mediaCoverUrl } from '@/lib/media/media-cover';
import { GET } from '@/app/api/media/cover/route';
import { pdfCover } from '@/lib/media/pdf-cover';
import sharp from 'sharp';
import { existsSync } from 'node:fs';

const origin = 'https://example.supabase.co';
const source = origin+'/storage/v1/object/sign/creative-media/0350a0a1-567d-427e-a479-c3a385cd3da6/ccd3710c-594a-4c31-8cc0-3f0317213154?token=temporary-read-grant';
/** Minimal valid one-page PDF with exact byte offsets. */
function pdfFile(drawing: string, resources = '', image?: { width: number; height: number; filter: string; bytes: Buffer }): Buffer<ArrayBuffer> {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 4 0 R ${resources}>>`, `<< /Length ${Buffer.byteLength(drawing)} >>\nstream\n${drawing}endstream`].map(body => Buffer.from(body));
  if (image) objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${image.filter} /Length ${image.bytes.length} >>\nstream\n`), image.bytes, Buffer.from('\nendstream')]));
  let pdf = Buffer.from('%PDF-1.7\n');
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf = Buffer.concat([pdf, Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    return String(offset).padStart(10, '0') + ' 00000 n ';
  });
  return Buffer.concat([pdf, Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`)]);
}
const imagePage = (image: { width: number; height: number; filter: string; bytes: Buffer }) => new Uint8Array(pdfFile('q 200 0 0 300 0 0 cm /Photo Do Q\n', '/Resources << /XObject << /Photo 5 0 R >> >> ', image));
const jpeg = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#ff6600' } }).jpeg().toBuffer();
// 32 x 24 pixels in #ff6600, encoded as JPEG 2000.
const JPEG_2000 = 'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAGAAAACAAAwcHAAAAAAAPY29scgEAAAAAABAAAADqanAyY/9P/1EALwAAAAAAIAAAABgAAAAAAAAAAAAAACAAAAAYAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAQAEBAAB/1wABEBA/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAcgAB/5PB8hMRUFSv/3//VjEAAAAAAMJCX/9/z7R8EVBUr/9/1sGcwAAAAAAGEhL/czRwAAAAAAGEhL//f9+BSBQAXK//T06gSAAAAAADCQl/8zRwAAAAAAGEhL/5mjgAAAAAAMJCX/9//9k=';

beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('private PDF cover rendering', () => {
  it('accepts only the existing exact Storage read capability and never an arbitrary URL', async () => {
    expect(mediaCoverSource(source, origin).href).toBe(source);
    expect(new URL(mediaCoverUrl(source, 'https://app.adport.test', origin)).pathname).toBe('/api/media/cover');
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    for (const invalid of ['http://127.0.0.1/private.pdf', 'https://untrusted.test/private.pdf', source.replace('/object/sign/', '/object/public/'), source.replace('?token=', '?other='), source+'&download=1', source.replace('/0350a0a1-567d-427e-a479-c3a385cd3da6/', '/not-a-project/')]) {
      expect((await GET(new Request('https://app.adport.test/api/media/cover?source='+encodeURIComponent(invalid)))).status).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('supports only the configured local Storage origin over HTTP, retaining exact grant paths', () => {
    const local = source.replace(origin, 'http://127.0.0.1:54321');
    expect(mediaCoverSource(local, 'http://127.0.0.1:54321').href).toBe(local);
    expect(() => mediaCoverSource(local, origin)).toThrow('Invalid private media preview');
    expect(() => mediaCoverSource(local.replace(':54321', ':54322'), 'http://127.0.0.1:54321')).toThrow();
    expect(() => mediaCoverSource(source.replace(origin, 'http://remote.example'), 'http://remote.example')).toThrow();
    expect(() => mediaCoverSource(local.replace('/object/sign/', '/object/public/'), 'http://127.0.0.1:54321')).toThrow();
  });
  it('forwards no credentials, refuses redirects and oversized or non-PDF source data', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('not PDF', { status: 200 })); vi.stubGlobal('fetch', fetcher);
    const response = await GET(new Request('https://app.adport.test/api/media/cover?source='+encodeURIComponent(source)));
    expect(response.status).toBe(404); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(fetcher).toHaveBeenCalledWith(new URL(source), expect.objectContaining({ redirect: 'error', cache: 'no-store' }));
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty('headers');
    fetcher.mockResolvedValue(new Response('tiny', { headers: { 'content-length': String(51 * 1024 * 1024) } }));
    expect((await GET(new Request('https://app.adport.test/api/media/cover?source='+encodeURIComponent(source)))).status).toBe(404);
  });
  it('renders the actual first page as a bounded PNG in an isolated worker', async () => {
    const pdf = pdfFile('0.8 0.2 0.1 rg\n10 10 100 200 re f\n');
    const image = await pdfCover(new Uint8Array(pdf));
    expect(Buffer.from(image).subarray(0, 8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
    expect(Buffer.from(image).readUInt32BE(16)).toBeLessThanOrEqual(512);
    expect(Buffer.from(image).readUInt32BE(20)).toBeLessThanOrEqual(640);
    const width = Buffer.from(image).readUInt32BE(16), height = Buffer.from(image).readUInt32BE(20);
    const pixel = await sharp(image).extract({ left: Math.floor(width / 4), top: Math.floor(height / 2), width: 1, height: 1 }).raw().toBuffer();
    expect(pixel[0]).toBeGreaterThan(180); expect(pixel[1]).toBeLessThan(80); expect(pixel[2]).toBeLessThan(80);
    // CI builds first: exercise the same standalone package layout used on Vercel.
    if (existsSync('.pdf-renderer/worker.mjs')) {
      vi.stubEnv('NODE_ENV', 'production');
      expect(Buffer.from(await pdfCover(new Uint8Array(pdf)))).toEqual(Buffer.from(image));
      vi.stubEnv('NODE_ENV', 'test');
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(pdf, { headers: { 'content-type': 'application/pdf' } })));
    const response = await GET(new Request('https://app.adport.test/api/media/cover?source='+encodeURIComponent(source)));
    expect(response.status).toBe(200); expect(response.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await response.arrayBuffer()).length).toBeGreaterThan(100);
  });
  it.each([
    ['a Full HD slide', async () => ({ width: 1920, height: 1080, filter: 'DCTDecode', bytes: await jpeg(1920, 1080) })],
    ['a JPEG 2000 scan', async () => ({ width: 32, height: 24, filter: 'JPXDecode', bytes: Buffer.from(JPEG_2000, 'base64') })],
  ])('shows a first page that is %s', async (_name, image) => {
    const { channels } = await sharp(await pdfCover(imagePage(await image()))).stats();
    expect(channels.slice(0, 3).map(channel => Math.round(channel.mean / 10))).toEqual([26, 10, 0]);
  });
  it('reports no preview instead of a page without its oversized image', async () => {
    await expect(pdfCover(imagePage({ width: 5000, height: 5000, filter: 'DCTDecode', bytes: await jpeg(50, 50) }))).rejects.toThrow('unavailable');
  });
});
