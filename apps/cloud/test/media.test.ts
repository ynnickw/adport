import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdportError, DEFAULT_POLICY, mediaUploadMetadataSchema, PolicyEngine, trackWriteRequest, type AdProvider, type PendingOperation } from '@adport/core';
import { cleanupDeletedProjectMedia, inspectMediaBytes, ProjectMediaLibrary } from '@/lib/media/media';

const mocks = vi.hoisted(() => ({ answer: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: () => (first: TemplateStringsArray | unknown[], ...values: unknown[]) => 'raw' in first ? Promise.resolve(mocks.answer(first.join('?'), values) ?? []) : first }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ storage: { from: () => ({ remove: mocks.remove }) } }) }));

// 32 x 24 pixels, HEVC compressed.
const HEIC = 'AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABw21ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5mlwcnAAAADFaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAAAgAAAAGAAAAAlpcm90AAAAABBwaXhpAAAAAAMICAgAAABxaHZjQwEDcAAAALAAAAAAAB7wAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADAB5wJKEAAQAjQgEBA3AAAAMAsAAAAwAAAwAeoBQgQcCDCuIe5FlU3AgIGAKiAAEACUQBwGEiyERTZAAAABlpcG1hAAAAAAAAAAEAAQaBAgMFhoQAAAAsaWxvYwAAAABEAAACAAEAAAABAAACQwAAADAAAgAAAAEAAAH3AAAATAAAAAFtZGF0AAAAAAAAAIwAAAAGRXhpZgAATU0AKgAAAAgAAwEaAAUAAAABAAAAMgEbAAUAAAABAAAAOgEoAAMAAAABAAIAAAAAAAAAAAAZAAAAAQAAABkAAAABAAAALCgBr6LS87jUzz+/pw1SBivjJlt7PIUk9uaUnE7jfq+yb1mvFPwbobNdWpy8';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('private creative media verification', () => {
  it('validates declared CSV after renaming without an extension, preserving exact source bytes', async () => {
    const bytes = Buffer.from('sku_id\r\n00012\r\n9007199254740993\r\n');
    const metadata = { name: 'Product IDs', content_type: 'text/csv' as const, byte_length: bytes.length, sha256: hash(bytes) };
    expect(mediaUploadMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(await inspectMediaBytes(bytes, metadata)).toMatchObject({ file: { bytes, contentType: 'text/csv', sha256: metadata.sha256 } });
    const malformed = Buffer.from('sku_id\n"unclosed');
    await expect(inspectMediaBytes(malformed, { ...metadata, byte_length: malformed.length, sha256: hash(malformed) })).rejects.toThrow('UTF-8 CSV');
    await expect(inspectMediaBytes(bytes, { ...metadata, content_type: 'application/pdf' })).rejects.toThrow();
  });
  it.each(['png', 'jpeg', 'webp'] as const)('fully decodes %s and retains the approved bytes/checksum', async format => {
    const bytes = await sharp({ create: { width: 1200, height: 628, channels: 3, background: '#ff6600' } }).toFormat(format).toBuffer();
    const result = await inspectMediaBytes(bytes, { name: 'creative', content_type: format === 'jpeg' ? 'image/jpeg' : `image/${format}`, byte_length: bytes.byteLength, sha256: hash(bytes) });
    expect(result).toMatchObject({ width: 1200, height: 628, file: { sha256: hash(bytes) } });
    expect(Buffer.from(result.file.bytes).equals(bytes)).toBe(true);
  });

  it('accepts an iPhone photo, although the server cannot decode it', async () => {
    const bytes = Buffer.from(HEIC, 'base64');
    const metadata = { name: 'photo.heic', content_type: 'image/heic' as const, byte_length: bytes.length, sha256: hash(bytes) };
    expect(await inspectMediaBytes(bytes, metadata)).toMatchObject({ width: 32, height: 24, file: { contentType: 'image/heic' } });
    const cut = bytes.subarray(0, 60);
    await expect(inspectMediaBytes(cut, { ...metadata, byte_length: cut.length, sha256: hash(cut) })).rejects.toThrow('decoded');
  });

  it('reports the size of an image as it is shown', async () => {
    const inspect = async (bytes: Buffer<ArrayBuffer>, content_type: 'image/jpeg' | 'image/gif') => inspectMediaBytes(bytes, { name: 'image', content_type, byte_length: bytes.length, sha256: hash(bytes) });
    const upright = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#ff6600' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect(await inspect(upright, 'image/jpeg')).toMatchObject({ width: 300, height: 400 });
    const frames = Buffer.concat([Buffer.alloc(40 * 30 * 3, 0), Buffer.alloc(40 * 30 * 3, 255)]);
    const animated = await sharp(frames, { raw: { width: 40, height: 60, channels: 3, pageHeight: 30 } }).gif().toBuffer();
    expect(await inspect(animated, 'image/gif')).toMatchObject({ width: 40, height: 30 });
  });

  it('rejects size, checksum, MIME mismatches and fake images before publication to the library', async () => {
    const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();
    const metadata = { name: 'creative.png', content_type: 'image/png' as const, byte_length: bytes.byteLength, sha256: hash(bytes) };
    await expect(inspectMediaBytes(bytes, { ...metadata, byte_length: 1 })).rejects.toThrow('size');
    await expect(inspectMediaBytes(bytes, { ...metadata, sha256: '0'.repeat(64) })).rejects.toThrow('SHA-256');
    await expect(inspectMediaBytes(bytes, { ...metadata, content_type: 'image/jpeg' })).rejects.toThrow('media type');
    const broken = Buffer.concat([bytes.subarray(0, 8), Buffer.from('not a PNG container')]);
    await expect(inspectMediaBytes(broken, { ...metadata, byte_length: broken.byteLength, sha256: hash(broken) })).rejects.toThrow('decoded');
    expect(mediaUploadMetadataSchema.safeParse({ ...metadata, content_type: 'text/html' }).success).toBe(false);
  });

  it('never reads a server-local path for a hosted provider upload', async () => {
    const library = new ProjectMediaLibrary({ organizationId: '00000000-0000-4000-8000-000000000001', role: 'owner', scopes: ['tools:read', 'tools:write'] });
    await expect(library.read({ file_path: '/etc/passwd', expected_sha256: '0'.repeat(64) })).rejects.toThrow('server file paths');
    await expect(library.read({ media_id: 'invalid', expected_sha256: '0'.repeat(64) })).rejects.toThrow('valid project media_id');
  });

  it('reviews verified uploads without duplicate payload fields or attached bytes', async () => {
    const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();
    const library = new ProjectMediaLibrary({ organizationId: '00000000-0000-4000-8000-000000000001', role: 'owner', scopes: ['tools:read', 'tools:write'] });
    const op = { tool: 'media_upload', provider: 'media', accountId: library.scopeId, kind: 'create' as const, payload: { name: 'qa.png', content_type: 'image/png', byte_length: bytes.length, sha256: hash(bytes), data_base64: bytes.toString('base64') } };
    const preview = await library.previewWrite(op);
    expect(preview.review?.fields).toEqual([{ label: 'Type', after: 'image/png' }, { label: 'Size', after: `${bytes.length} bytes` }, { label: 'SHA-256', after: hash(bytes) }]);
    expect(preview.review).toMatchObject({ title: 'Upload file', subject: 'qa.png', notices: expect.arrayContaining(['File bytes, type, size and SHA-256 verified.']) });
    expect(JSON.stringify(preview.review)).not.toContain(bytes.toString('base64')); expect(preview.serverValidated).toBe(false);
    await expect(library.previewWrite({ ...op, payload: { ...op.payload, sha256: '0'.repeat(64) } })).rejects.toThrow('SHA-256');
    const reserved = await library.previewWrite({ ...op, tool: 'media_prepare_upload', payload: { ...op.payload, data_base64: undefined } });
    expect(reserved.review?.title).toBe('Prepare upload'); expect(reserved.review?.notices).toContain('File bytes will be verified after transfer.');
    expect(reserved.review?.notices).not.toContain('File bytes, type, size and SHA-256 verified.');
  });
});

describe('platform upload history', () => {
  const media_id = '11111111-1111-4111-8111-111111111111', sha256 = 'a'.repeat(64);
  const library = new ProjectMediaLibrary({ organizationId: '00000000-0000-4000-8000-000000000001', role: 'owner', scopes: ['tools:read', 'tools:write'] });
  let saved: unknown[] | undefined;
  beforeEach(() => {
    saved = undefined;
    mocks.answer.mockReset().mockImplementation((text: string, values: unknown[]) => {
      if (text.startsWith('select * from private.creative_media ')) return [{ id: media_id, status: 'ready', sha256, deletedAt: null }];
      if (text.startsWith('update private.creative_media_distributions')) saved = values;
    });
  });

  /** Apply an approved upload whose platform request fails in the given way. */
  async function upload(fail: () => never) {
    const pending = new Map<string, PendingOperation>();
    const engine = new PolicyEngine(DEFAULT_POLICY, { async sweep() {}, async put(value) { pending.set(value.id, value); }, async get(id) { return pending.get(id); }, async delete(id) { pending.delete(id); }, async consume(id) { return pending.delete(id); } }, { async append() {} });
    const destination = { media_id, expected_sha256: sha256, provider: 'microsoft', account_id: 'account-1', tool: 'microsoft_upload_image' };
    const provider: AdProvider = { id: 'microsoft', capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [], report: async () => ({ rows: [], truncated: false }), previewWrite: async () => ({ summary: 'Upload image', changes: [], coercions: [], budgetDeltas: [], serverValidated: false }), applyWrite: () => library.trackUpload(destination, async () => fail()) };
    const op = { tool: destination.tool, provider: provider.id, accountId: destination.account_id, kind: 'create' as const, payload: { media_id } };
    const { pendingOperationId } = await engine.validate(provider, op);
    return engine.apply(provider, op, pendingOperationId).catch(error => error);
  }

  it.each(['resource_ids', 'resourceIds'])('names the created resource when an upload ends unconfirmed with %s', async key => {
    const error = await upload(() => { trackWriteRequest(); throw new AdportError('PROVIDER_ERROR', 'Readback failed', { [key]: ['43'] }); });
    expect(error.details).toMatchObject({ apply_state: 'UNCONFIRMED', distribution_id: expect.any(String) });
    expect(saved?.slice(0, 3)).toEqual(['UNCONFIRMED', ['43'], 'PROVIDER_ERROR']);
  });

  it('records an upload that the platform refused as refused', async () => {
    const error = await upload(() => { trackWriteRequest()(['INVALID_IMAGE_SIZE']); throw new AdportError('PROVIDER_ERROR', 'Invalid image size'); });
    expect(error.details).toMatchObject({ apply_state: 'REFUSED' });
    expect(saved?.slice(0, 3)).toEqual(['REFUSED', [], 'PROVIDER_ERROR']);
  });
});

describe('scheduled media cleanup', () => {
  const row = { id: '11111111-1111-4111-8111-111111111111', objectPath: 'project/11111111-1111-4111-8111-111111111111', byteLength: 10 };
  const deleted: unknown[] = [];
  beforeEach(() => {
    deleted.length = 0;
    mocks.remove.mockReset().mockResolvedValue({ error: null });
    mocks.answer.mockReset().mockImplementation((text: string, values: unknown[]) => {
      if (text.startsWith('select id, object_path')) return [row];
      if (text.startsWith('delete from private.creative_media where')) deleted.push(...values);
    });
  });

  it('removes the bytes and then the record of deleted and unfinished files in projects that still exist', async () => {
    expect(await cleanupDeletedProjectMedia()).toMatchObject({ failed: 0 });
    expect(mocks.remove).toHaveBeenCalledWith([row.objectPath, `${row.objectPath}.part-0`]);
    expect(deleted).toEqual([[row.id]]);
  });

  it('keeps the record for the next run when the bytes could not be removed', async () => {
    mocks.remove.mockResolvedValue({ error: new Error('Storage unavailable') });
    expect(await cleanupDeletedProjectMedia()).toMatchObject({ failed: 1 });
    expect(deleted).toEqual([]);
  });
});
