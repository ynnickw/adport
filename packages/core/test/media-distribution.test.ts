import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createContext, DEFAULT_POLICY, MEDIA_PREPARATION_TOOLS, MEDIA_UPLOAD_TOOLS, PolicyEngine, PROJECT_MEDIA_TYPES, guardedWriteTool, mediaWriteSchemas, selectRuntimeCatalog, type AdProvider, type ManagedMediaLibrary, type PendingOperation, type WriteResult } from '../src/index.js';

const ID = '11111111-1111-4111-8111-111111111111', SHA = 'a'.repeat(64);
function fixture(providerId = 'meta', mime = 'image/png', definitions?: Array<{ name: string; payload: z.ZodObject<z.ZodRawShape> }>) {
  const pending = new Map<string, PendingOperation>(), apply = vi.fn(async () => ({ applied: true as const, resourceIds: ['native-1'] }));
  const engine = new PolicyEngine(DEFAULT_POLICY, { async sweep() {}, async put(value) { pending.set(value.id, value); }, async get(id) { return pending.get(id); }, async delete(id) { pending.delete(id); }, async consume(id, expectedHash) { const value = pending.get(id); return !!value && value.opHash === expectedHash && Date.parse(value.expiresAt) > Date.now() && pending.delete(id); } }, { async append() {} });
  const track = vi.fn(async (_input: Record<string, unknown>, execute: () => Promise<WriteResult>) => execute());
  const media: ManagedMediaLibrary = { scopeId: 'project', list: async () => ({ assets: [], truncated: false }), get: async id => ({ id, name: 'Launch.png', content_type: mime, byte_length: 120, sha256: SHA, status: 'READY' }), read: async () => { throw new Error('Planning must not transfer bytes'); }, previewWrite: async () => { throw new Error('Unexpected library write'); }, applyWrite: async () => { throw new Error('Unexpected library write'); }, trackUpload: track };
  const provider: AdProvider = { id: providerId, capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [{ provider: providerId, id: 'account-1', name: 'Enabled account' }], report: async () => ({ rows: [], truncated: false }), previewWrite: async () => ({ summary: 'Upload exact file', changes: ['Unattached source'], coercions: [], budgetDeltas: [], serverValidated: false }), applyWrite: apply };
  const tools = (definitions ?? [{ name: 'meta_upload_image', payload: z.object({ media_id: z.string().uuid(), expected_sha256: z.string() }) }]).map(value => guardedWriteTool({ ...value, provider: providerId, namespace: providerId, kind: 'create', description: 'Fixture native upload' }));
  return { runtime: createContext({ providerModules: [{ provider, tools }], engine, media }), apply, track, media };
}

describe('central media distribution planning', () => {
  it('binds exact source and enabled destination without creating an approval or reading file bytes', async () => {
    const f = fixture(), runtime = await f.runtime;
    expect(runtime.registry.get('meta_upload_image').annotations).toMatchObject({ readOnly: false, destructive: false });
    const result = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: Array<Record<string, unknown>> };
    expect(result.destinations[0]).toMatchObject({ provider: 'meta', account_id: 'account-1', tool: 'meta_upload_image', ready: true, arguments: { account_id: 'account-1', media_id: ID, expected_sha256: SHA } });
    expect(result.destinations[0]).not.toHaveProperty('pending_operation_id'); expect(f.apply).not.toHaveBeenCalled(); expect(f.track).not.toHaveBeenCalled();
    await expect(runtime.registry.call('media_distribution_plan', { media_id: ID, provider: 'meta', account_id: 'other' }, runtime.ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  });
  it.each(['media_id', 'expected_sha256', 'account_id', 'project_id', 'file_path', 'pending_operation_id'])('rejects a %s override in provider parameters', async key => {
    const runtime = await fixture().runtime;
    await expect(runtime.registry.call('media_distribution_plan', { media_id: ID, parameters: { [key]: 'override' } }, runtime.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('does not pretend unsupported files are converted for another channel', async () => {
    const f = fixture('google', 'video/mp4'), runtime = await f.runtime;
    const result = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: unknown[] };
    expect(result.destinations[0]).toMatchObject({ available: false }); expect(f.apply).not.toHaveBeenCalled();
  });
  it.each([['apple', 'apple_upload_asset', true], ['reddit', 'reddit_upload_asset', false], ['x', 'x_upload_media', false], ['snapchat', 'snapchat_create_media', false], ['spotify', 'spotify_create_asset', false]])('offers a HEIC photo to %s only if the platform takes it', async (provider, name, available) => {
    const runtime = await fixture(provider, 'image/heic', [{ name, payload: z.object({ name: z.string() }) }]).runtime;
    const result = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: unknown[] };
    expect(result.destinations[0]).toMatchObject({ available });
  });
  it('plans an image, but no video, for OpenAI Ads', async () => {
    const definitions = [{ name: 'openai_upload_image', payload: z.object({ media_id: z.string().uuid(), expected_sha256: z.string() }) }], input = { media_id: ID, provider: 'openai', account_id: 'account-1' };
    const [image, video] = await Promise.all(['image/webp', 'video/mp4'].map(async type => { const runtime = await fixture('openai', type, definitions).runtime; return runtime.registry.call('media_distribution_plan', input, runtime.ctx) as Promise<{ destinations: unknown[] }>; }));
    expect(image!.destinations[0]).toMatchObject({ tool: 'openai_upload_image', ready: true, arguments: { account_id: 'account-1', media_id: ID, expected_sha256: SHA } });
    expect(video!.destinations[0]).toMatchObject({ available: false });
  });
  it.each<[string, string[]]>([
    ['google', ['image/png', 'image/jpeg', 'image/gif']],
    ['meta', ['image/png', 'image/jpeg', 'video/mp4', 'video/quicktime']],
    ['tiktok', ['image/png', 'image/jpeg', 'video/mp4', 'video/quicktime']],
    ['apple', ['image/png', 'image/jpeg', 'image/heic']],
    ['microsoft', ['image/png', 'image/jpeg', 'image/gif']],
    ['reddit', ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/quicktime']],
    ['snapchat', ['image/png', 'image/jpeg', 'video/mp4', 'video/quicktime']],
    ['spotify', ['image/png', 'image/jpeg', 'video/mp4', 'video/quicktime', 'audio/mpeg', 'audio/wav', 'audio/ogg']],
    ['pinterest', ['image/png', 'image/jpeg', 'video/mp4']],
    ['linkedin', ['image/png', 'image/jpeg', 'image/gif', 'video/mp4', 'application/pdf']],
    ['x', ['image/png', 'image/jpeg', 'image/gif', 'video/mp4']],
    ['openai', ['image/png', 'image/jpeg', 'image/webp']],
  ])('offers %s only the file types its upload tool accepts', async (provider, accepted) => {
    const definitions = [...MEDIA_UPLOAD_TOOLS, ...MEDIA_PREPARATION_TOOLS].filter(name => name.startsWith(`${provider}_`)).map(name => ({ name, payload: z.object({}) }));
    const offered = await Promise.all(PROJECT_MEDIA_TYPES.map(async type => {
      const runtime = await fixture(provider, type, definitions).runtime;
      const { destinations } = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: Array<{ available: boolean }> };
      return destinations[0]!.available ? [type] : [];
    }));
    expect(offered.flat()).toEqual(PROJECT_MEDIA_TYPES.filter(type => accepted.includes(type)));
  });
  it('finds the connected account in every spelling the platform accepts', async () => {
    const f = fixture('google', 'image/png', [{ name: 'google_upload_image_asset', payload: z.object({ media_id: z.string(), expected_sha256: z.string() }) }]), runtime = await f.runtime;
    vi.spyOn(runtime.ctx.providers.get('google'), 'listAccounts').mockResolvedValue([{ provider: 'google', id: '1234567890', name: 'Enabled account' }]);
    for (const account_id of ['1234567890', '123-456-7890', 'customers/1234567890']) {
      expect(await runtime.registry.call('media_distribution_plan', { media_id: ID, provider: 'google', account_id }, runtime.ctx)).toMatchObject({ destinations: [{ ready: true, arguments: { account_id: '1234567890' } }] });
    }
  });
  it('says when the connection may not use the upload tool', async () => {
    const runtime = selectRuntimeCatalog(await fixture().runtime, { profile: 'reporting', providers: null, categories: ['creatives'] });
    for (const input of [{ media_id: ID }, { media_id: ID, provider: 'meta', account_id: 'account-1' }]) {
      expect(await runtime.registry.call('media_distribution_plan', input, runtime.ctx)).toMatchObject({ destinations: [{ account_id: 'account-1', available: false, reason: expect.stringContaining('meta_upload_image') }], errors: [] });
    }
  });
  it('prepares then reuses a Spotify container through existing registered schemas', async () => {
    const f = fixture('spotify', 'audio/mpeg', [{ name: 'spotify_create_asset', payload: z.object({ name: z.string(), asset_type: z.enum(['AUDIO']) }) }, { name: 'spotify_upload_asset', payload: z.object({ asset_id: z.string(), media_id: z.string().uuid(), expected_sha256: z.string() }) }]), runtime = await f.runtime;
    const first = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: unknown[] };
    expect(first.destinations[0]).toMatchObject({ stage: 'prepare', tool: 'spotify_create_asset', arguments: { asset_type: 'AUDIO', name: 'Launch.png' } });
    const next = await runtime.registry.call('media_distribution_plan', { media_id: ID, provider: 'spotify', account_id: 'account-1', parameters: { asset_id: 'native-container' } }, runtime.ctx) as { destinations: unknown[] };
    expect(next.destinations[0]).toMatchObject({ stage: 'upload', tool: 'spotify_upload_asset', arguments: { asset_id: 'native-container', media_id: ID, expected_sha256: SHA } });
    expect(f.apply).not.toHaveBeenCalled();
  });
  it('keeps original-content and board visibility choices explicit for Pinterest', async () => {
    const f = fixture('pinterest', 'image/png', [{ name: 'pinterest_create_image_pin', payload: z.object({ media_id: z.string(), expected_sha256: z.string(), board_id: z.string(), original_content: z.literal(true), expected_board_privacy: z.enum(['PUBLIC', 'SECRET']), confirm_publication: z.boolean().default(false) }) }]), runtime = await f.runtime;
    const result = await runtime.registry.call('media_distribution_plan', { media_id: ID }, runtime.ctx) as { destinations: Array<{ ready: boolean; fields: Array<{ key: string }> }> };
    expect(result.destinations[0]!.ready).toBe(false); expect(result.destinations[0]!.fields.map(field => field.key)).toEqual(expect.arrayContaining(['board_id', 'original_content', 'expected_board_privacy']));
    const publicPlan = await runtime.registry.call('media_distribution_plan', { media_id: ID, provider: 'pinterest', account_id: 'account-1', parameters: { board_id: 'board', original_content: true, expected_board_privacy: 'PUBLIC' } }, runtime.ctx) as typeof result;
    expect(publicPlan.destinations[0]!.ready).toBe(false); expect(publicPlan.destinations[0]!.fields.map(field => field.key)).toContain('confirm_publication');
    expect(f.apply).not.toHaveBeenCalled();
  });
  it('tracks an actual approved provider apply once, never previews, mismatched arguments or replays', async () => {
    const f = fixture(), runtime = await f.runtime, args = { account_id: 'account-1', media_id: ID, expected_sha256: SHA };
    const preview = await runtime.registry.call('meta_upload_image', args, runtime.ctx) as { pending_operation_id: string };
    expect(f.track).not.toHaveBeenCalled();
    await expect(runtime.registry.call('meta_upload_image', { ...args, expected_sha256: 'b'.repeat(64), pending_operation_id: preview.pending_operation_id }, runtime.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect(f.track).not.toHaveBeenCalled();
    await runtime.registry.call('meta_upload_image', { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx);
    expect(f.track).toHaveBeenCalledOnce(); expect(f.track.mock.calls[0]![0]).toEqual({ provider: 'meta', account_id: 'account-1', tool: 'meta_upload_image', media_id: ID, expected_sha256: SHA }); expect(f.apply).toHaveBeenCalledOnce();
    await expect(runtime.registry.call('meta_upload_image', { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx)).rejects.toThrow(); expect(f.apply).toHaveBeenCalledOnce(); expect(f.track).toHaveBeenCalledOnce();
  });
  it('normalizes shared labels and requires the asset metadata version', () => {
    const schema = mediaWriteSchemas.media_update_metadata, input = { media_id: ID, expected_sha256: SHA, expected_version: 1, tags: [' Launch ', 'launch'], platforms: ['meta', 'meta'] };
    expect(schema.parse(input)).toMatchObject({ tags: ['launch'], platforms: ['meta'] });
    expect(schema.safeParse({ ...input, expected_version: undefined }).success).toBe(false);
    expect(schema.safeParse({ ...input, platforms: ['unknown'] }).success).toBe(false);
  });
});
