import { createHash } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalMediaResolver, mediaContentType, verifyMedia } from '../src/media.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('checksum-bound media', () => {
  it('uses the bytes rather than a filename or declared MIME type', () => {
    expect(verifyMedia(png, 'misleading.jpg', hash(png))).toMatchObject({ contentType: 'image/png', sha256: hash(png) });
    const svg = Buffer.from('<svg onload="alert(1)"/>');
    expect(() => verifyMedia(svg, 'image.png', hash(svg))).toThrow('supported media');
    expect(() => verifyMedia(png, 'image.png', hash(png), { contentTypes: ['video/mp4'] })).toThrow('supported media');
    expect(() => verifyMedia(png, 'image.png', hash(png), { maxBytes: 2 })).toThrow('size limit');
  });
  it.each([
    ['isom', 'iso2avc1mp41', 'video/mp4'], ['mp42', '', 'video/mp4'], ['M4V ', 'mp42isom', 'video/mp4'], ['3gp5', 'isom', 'video/mp4'], ['XAVC', 'mp42iso2', 'video/mp4'], ['qt  ', '', 'video/quicktime'],
    ['heic', 'mif1heic', 'image/heic'], ['mif1', 'miafheic', 'image/heic'], ['mif1', 'miafavif', undefined], ['avif', 'mif1miaf', undefined], ['avis', 'msf1iso8', undefined], ['M4A ', 'mp42isom', undefined], ['jxl ', '', undefined],
  ])('reads the brand "%s" with "%s" as %s', (brand, compatible, type) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(16 + compatible.length);
    expect(mediaContentType(Buffer.concat([size, Buffer.from(`ftyp${brand}\0\0\0\0${compatible}isom`)]))).toBe(type);
  });
  it.each([
    [[0xff, 0xfb, 0x90, 0x64], 'audio/mpeg'], [[0xff, 0xf3, 0x44, 0xc4], 'audio/mpeg'], [[0xff, 0xfd, 0x84, 0x00], 'audio/mpeg'], [[...Buffer.from('ID3')], 'audio/mpeg'],
    [[0xff, 0xfe, 0x65, 0x00], undefined], [[0xff, 0xf1, 0x50, 0x80], undefined], [[0xff, 0xfb, 0xf0, 0x64], undefined], [[0xff, 0xfb, 0x9c, 0x64], undefined],
  ])('reads the audio bytes %s as %s', (bytes, type) => { expect(mediaContentType(Uint8Array.from(bytes))).toBe(type); });
  it('identifies PDF bytes independently of the filename and rejects a malformed header', () => {
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
    expect(verifyMedia(pdf, 'misleading.png', hash(pdf), { contentTypes: ['application/pdf'] })).toMatchObject({ contentType: 'application/pdf' });
    expect(() => verifyMedia(pdf, 'document.pdf', hash(pdf), { contentTypes: ['image/png'] })).toThrow('supported media');
    const invalid = Buffer.from('%PDF-9.9\n<html>not a PDF</html>');
    expect(() => verifyMedia(invalid, 'document.pdf', hash(invalid))).toThrow('supported media');
  });

  it('reopens and rechecks bytes for every invocation, rejecting file replacement and symlinks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'adport-media-'));
    try {
      const file = join(directory, 'creative.png'), link = join(directory, 'alias.png');
      await writeFile(file, png);
      const resolver = new LocalMediaResolver(), source = { file_path: file, expected_sha256: hash(png) };
      await expect(resolver.read(source)).resolves.toMatchObject({ name: 'creative.png', contentType: 'image/png' });
      await writeFile(file, Buffer.concat([png, Buffer.from('changed')]));
      await expect(resolver.read(source)).rejects.toThrow('SHA-256 mismatch');
      await symlink(file, link);
      await expect(resolver.read({ ...source, file_path: link })).rejects.toThrow();
      await expect(resolver.read({ ...source, file_path: 'relative.png' })).rejects.toThrow('absolute');
      await expect(resolver.read({ ...source, media_id: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow('no media_id');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
