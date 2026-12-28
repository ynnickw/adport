import type { WriteOperation, WritePreview } from '@adport/core';
import { describe, expect, it } from 'vitest';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Shapes and refusals: Meta's flexible ad format, asset feed and ad preview guides, plus reads and validate_only requests
// in a live ad account, all on 2026-12-23. Nothing was created there; the answers to real creations are simulated.
const account = '1234', guard = { forcePausedCreation: true };
type Row = Record<string, unknown>;
interface Call { method: string; path: string; query: URLSearchParams; body: Record<string, string> }
const page = '50', image = (hash: string, name = `${hash}.png`): Row => ({ hash, name, url: `https://scontent.xx.fbcdn.net/${hash}.jpg`, status: 'ACTIVE' });
const video = (id: string, extra: Row = {}): Row => ({ id, title: `Clip ${id}`, picture: `https://scontent.xx.fbcdn.net/${id}-small.jpg`, source: `https://video.xx.fbcdn.net/${id}.mp4`, status: { video_status: 'ready' },
  thumbnails: { data: [{ uri: `https://scontent.xx.fbcdn.net/${id}-a.jpg`, is_preferred: false }, { uri: `https://scontent.xx.fbcdn.net/${id}-b.jpg`, is_preferred: true }] }, ...extra });
const refused = (message: string, trace = 'AbC') => Response.json({ error: { message: 'Invalid parameter', type: 'OAuthException', code: 100, error_subcode: 1, error_user_msg: message, fbtrace_id: trace } }, { status: 400 });

function setup(options: { adSets?: Record<string, Row>; ads?: Row[]; images?: Row[]; videos?: Row[]; post?: (call: Call, index: number) => Response | undefined; get?: (call: Call) => unknown; selected?: string[] } = {}) {
  const calls: Call[] = []; let created = 0, posts = 0;
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', ''), call: Call = { method: init.method!, path, query: url.searchParams, body: Object.fromEntries(new URLSearchParams(String(init.body ?? ''))) };
    calls.push(call);
    if (call.method === 'POST') return options.post?.(call, posts++) ?? Response.json(call.body.execution_options ? { success: true } : { id: String(9000 + ++created) });
    const own = options.get?.(call); if (own !== undefined) return own instanceof Response ? own : Response.json(own);
    if (path === `act_${account}/ads`) return Response.json({ data: options.ads ?? [] });
    if (path === `act_${account}/adimages`) return Response.json({ data: (options.images ?? ['a', 'b', 'c'].map(hash => image(hash))).filter(row => (JSON.parse(url.searchParams.get('hashes')!) as string[]).includes(String(row.hash))) });
    if (path === `act_${account}/advideos`) return Response.json({ data: options.videos ?? [video('70')] });
    if (path === 'me/accounts') return Response.json({ data: [] });
    if (/^9\d{3}$/.test(path)) return Response.json({ id: path, creative: { id: `4${path}` } });
    if (/^3\d$/.test(path)) return Response.json({ id: path, account_id: account, name: `Set ${path}`, status: 'PAUSED', campaign_id: '20', campaign: { id: '20', name: 'Spring', status: 'ACTIVE', objective: 'OUTCOME_SALES' }, ...options.adSets?.[path] });
    throw new Error(`Unexpected call ${call.method} ${path}`);
  }) as typeof fetch), options.selected && new Set(options.selected));
  const tools = metaTools(provider), tool = (name: string) => tools.find(item => item.name === name)!;
  return { provider, calls, tool, posts: (path?: string) => calls.filter(call => call.method === 'POST' && (!path || call.path.endsWith(path))) };
}
const texts = [{ primary_text: 'Fresh coffee', headline: 'Try it', description: 'From 9 euros' }, { primary_text: 'Roasted today', headline: 'Order now' }];
const base = { ad_set_ids: ['30'], name: 'Spring', page_id: page, link: 'https://example.com/', media: [{ image_hash: 'a' }], texts: [texts[0]!] };
const schema = setup().tool('meta_create_ads').input;
const create = (payload: Row = {}): WriteOperation => {
  const { account_id: _account, ...parsed } = schema.parse({ account_id: account, ...base, ...payload }) as Row;
  return { tool: 'meta_create_ads', provider: 'meta', accountId: account, kind: 'create', payload: parsed };
};
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));
const json = (value: string | undefined) => JSON.parse(value!) as Row;

describe('creating many Meta ads with one approval', () => {
  it('makes one ad for every image and text, checks each once and creates them paused', async () => {
    const { provider, posts } = setup();
    const op = create({ media: [{ image_hash: 'a', label: 'Cup' }, { image_hash: 'b' }, { video_id: '70' }], texts, status: 'ACTIVE', call_to_action: 'SHOP_NOW', url_tags: 'utm_source=meta' });
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: true, coercions: ['status coerced to PAUSED by policy (paused_creation)'], budgetDeltas: [] });
    expect(preview.review).toMatchObject({ title: 'Create ads', subject: 'Spring', notices: [] });
    expect(shown(preview)).toEqual({ 'New ads': '6 (2 images and 1 video × 2 texts)', 'Ad set': 'Set 30', 'Facebook Page': page, Images: 'Cup, b.png', Video: 'Clip 70',
      'Text 1': 'Fresh coffee\nTry it\nFrom 9 euros', 'Text 2': 'Roasted today\nOrder now', Link: 'https://example.com/', 'Added to the link': 'utm_source=meta', Button: 'Shop now', Status: 'Paused' });
    // One full dry run per ad set, and one creative for every further image, video and text.
    expect(posts().map(call => [call.path, call.body.name])).toEqual([[`act_${account}/ads`, 'Spring - Cup - Text 1'], [`act_${account}/adcreatives`, 'Spring - Image 2 - Text 2'], [`act_${account}/adcreatives`, 'Spring - Video 1 - Text 1']]);
    expect(posts().every(call => call.body.execution_options === '["validate_only"]')).toBe(true);
    expect(json(posts('/ads')[0]!.body.creative)).toEqual({ name: 'Spring - Cup - Text 1', url_tags: 'utm_source=meta', object_story_spec: { page_id: page, link_data: { image_hash: 'a', link: 'https://example.com/', message: 'Fresh coffee', name: 'Try it', description: 'From 9 euros', call_to_action: { type: 'SHOP_NOW', value: { link: 'https://example.com/' } } } } });
    expect(json(posts('/adcreatives')[1]!.body.object_story_spec)).toEqual({ page_id: page, video_data: { video_id: '70', image_url: 'https://scontent.xx.fbcdn.net/70-b.jpg', message: 'Fresh coffee', title: 'Try it', link_description: 'From 9 euros', call_to_action: { type: 'SHOP_NOW', value: { link: 'https://example.com/' } } } });

    const before = posts().length, approved = await provider.previewWrite(op, { ...guard, applying: true });
    expect(posts()).toHaveLength(before);
    expect(approved.changes).toEqual(preview.changes);
    const result = await provider.applyWrite(op, guard), sent = posts().slice(before);
    expect(sent).toHaveLength(6);
    expect(sent.every(call => call.path === `act_${account}/ads` && call.body.status === 'PAUSED' && !call.body.execution_options)).toBe(true);
    expect(result.resourceIds).toHaveLength(6);
    expect(((result.details as Row).ads as Row[]).map(row => row.name)).toEqual(['Spring - Cup - Text 1', 'Spring - Cup - Text 2', 'Spring - Image 2 - Text 1', 'Spring - Image 2 - Text 2', 'Spring - Video 1 - Text 1', 'Spring - Video 1 - Text 2']);
  });

  it('keeps the approval valid when the link to a video thumbnail changes', async () => {
    let reads = 0;
    const { provider } = setup({ get: call => call.path.endsWith('/advideos') ? { data: [video('70', { thumbnails: { data: [{ uri: `https://scontent.xx.fbcdn.net/t.jpg?token=${reads++}` }] } })] } : undefined });
    const op = create({ media: [{ video_id: '70' }] });
    expect((await provider.previewWrite(op, guard)).changes).toEqual((await provider.previewWrite(op, guard)).changes);
    expect(reads).toBe(2);
  });

  it('lets Meta choose between several texts in one ad', async () => {
    const { provider, posts } = setup({ images: [image('a', 'bytes'), image('b', 'untitled')] }), op = create({ media: [{ image_hash: 'a' }, { image_hash: 'b' }], texts: [...texts, { primary_text: 'Fresh coffee', headline: 'Try it' }], combine: 'text_options' });
    expect(shown(await provider.previewWrite(op, guard))).toMatchObject({ 'New ads': '2', 'Meta chooses': 'The text for each person', Images: 'Image 1, Image 2', 'Primary text': '1. Fresh coffee\n2. Roasted today', Headline: '1. Try it\n2. Order now', Description: 'From 9 euros' });
    expect(json(posts('/ads')[0]!.body.creative).asset_feed_spec).toEqual({ optimization_type: 'DEGREES_OF_FREEDOM', bodies: [{ text: 'Fresh coffee' }, { text: 'Roasted today' }], titles: [{ text: 'Try it' }, { text: 'Order now' }], descriptions: [{ text: 'From 9 euros' }] });
    expect(posts().map(call => call.body.name)).toEqual(['Spring - Image 1', 'Spring - Image 2']);
  });

  it('sends the description a flexible ad shows for approval, also when the first text has none', async () => {
    const { provider, posts } = setup(), op = create({ texts: [texts[1]!, texts[0]!, { primary_text: 'Slow brewed', headline: 'Taste it', description: 'Free shipping' }], combine: 'flexible' }), preview = await provider.previewWrite(op, guard);
    expect(shown(preview)).toMatchObject({ Description: 'From 9 euros' });
    expect(preview.review!.notices).toContain('Meta mixes only primary texts and headlines in a flexible ad. The first description is used for all of them.');
    await provider.applyWrite(op, guard);
    expect(json(posts('/ads').at(-1)!.body.creative)).toMatchObject({ object_story_spec: { link_data: { message: 'Roasted today', description: 'From 9 euros' } } });
  });

  it('puts everything into one flexible ad whose creative matches the first image', async () => {
    const { provider, posts } = setup(), op = create({ media: [{ video_id: '70', thumbnail_hash: 'c' }, { image_hash: 'b' }, { image_hash: 'a' }], texts, combine: 'flexible' });
    const preview = await provider.previewWrite(op, guard), sent = posts('/ads')[0]!.body;
    expect(posts()).toHaveLength(1);
    expect(shown(preview)).toMatchObject({ 'New ads': '1', 'Meta chooses': 'The image or video and the text for each person', Images: 'b.png, a.png', Video: 'Clip 70' });
    expect(json(sent.creative_asset_groups_spec)).toEqual({ groups: [{ images: [{ hash: 'b' }, { hash: 'a' }], videos: [{ video_id: '70', image_hash: 'c' }], call_to_action: { type: 'LEARN_MORE', value: { link: 'https://example.com/' } },
      texts: [{ text: 'Fresh coffee', text_type: 'primary_text' }, { text: 'Roasted today', text_type: 'primary_text' }, { text: 'Try it', text_type: 'headline' }, { text: 'Order now', text_type: 'headline' }] }] });
    expect(json(sent.creative)).toMatchObject({ object_story_spec: { link_data: { image_hash: 'b' } } });
    const other = setup({ adSets: { 30: { campaign: { status: 'PAUSED', objective: 'OUTCOME_TRAFFIC' } } } });
    await expect(other.provider.previewWrite(op, guard)).rejects.toThrow('Meta offers flexible ads only in sales and app campaigns, and ad set "Set 30" is in a traffic campaign.');
    expect(other.posts()).toEqual([]);
  });

  it('uses the store link and the install button for app ad sets', async () => {
    const store = 'https://apps.apple.com/app/id1', { provider, posts } = setup({ adSets: { 30: { promoted_object: { application_id: '1', object_store_url: store } } } });
    await provider.previewWrite(create({ link: undefined }), guard);
    expect(json(posts('/ads')[0]!.body.creative)).toMatchObject({ object_story_spec: { link_data: { link: store, call_to_action: { type: 'INSTALL_MOBILE_APP', value: { link: store } } } } });
    await expect(setup().provider.previewWrite(create({ link: undefined }), guard)).rejects.toThrow('Pass the link the ads lead to.');
  });

  it('shares one creative between ad sets and says when ads start right away', async () => {
    const { provider, posts } = setup({ adSets: { 30: { status: 'ACTIVE' } } }), op = create({ ad_set_ids: ['30', '31'], status: 'ACTIVE' }), free = { forcePausedCreation: false };
    const preview = await provider.previewWrite(op, free);
    expect(preview.review!.notices).toEqual(['Ad set "Set 30" is on. The new ads start there as soon as Meta has reviewed them.']);
    expect(shown(preview)).toMatchObject({ 'New ads': '2 (1 image × 1 text × 2 ad sets)', 'Ad sets': 'Set 30, Set 31', Status: 'Active' });
    expect(posts('/ads')).toHaveLength(2);
    const result = await provider.applyWrite(op, free), sent = posts('/ads').slice(2);
    expect(sent.map(call => [call.body.adset_id, call.body.status])).toEqual([['30', 'ACTIVE'], ['31', 'ACTIVE']]);
    expect(json(sent[1]!.body.creative)).toEqual({ creative_id: '49001' });
    expect(result.details).toMatchObject({ status: 'ACTIVE', ads: [{ id: '9001', name: 'Spring', ad_set_id: '30' }, { id: '9002', name: 'Spring', ad_set_id: '31' }] });
  });

  it('reports each reason once when the dry run of Meta refuses ads', async () => {
    let trace = 0;
    const { provider } = setup({ post: call => refused(call.body.name!.includes('Image 2') ? 'The image is too small.' : 'No permission for this Page.', `T${trace++}`) });
    const error = await provider.previewWrite(create({ media: [{ image_hash: 'a' }, { image_hash: 'b' }, { image_hash: 'c' }] }), guard).catch(reason => reason as Error);
    expect((error as Error).message.match(/Meta refused/g)).toHaveLength(2);
    expect((error as Error).message).toContain('Meta refused "Spring - Image 1 (ad set Set 30)":');
    expect((error as Error).message).toContain('The image is too small.');
    expect((error as Error).message).not.toContain('fbtrace');
  });

  it('keeps what worked when Meta refuses some ads, and stops when three in a row fail for a reason that concerns all', async () => {
    const some = setup({ post: call => call.body.name === 'Spring - Image 2' ? refused('Too small.') : undefined }), op = create({ media: [{ image_hash: 'a' }, { image_hash: 'b' }, { image_hash: 'c' }] });
    const result = await some.provider.applyWrite(op, guard);
    expect(result).toMatchObject({ warnings: ['Meta created 2 of 3 ads. The others and their reasons are in the result.'], details: { failed: [{ name: 'Spring - Image 2', ad_set_id: '30', message: expect.stringContaining('Too small.') as string }] } });
    expect(result.resourceIds).toHaveLength(2);
    const many = create({ media: ['a', 'b', 'c'].map(hash => ({ image_hash: hash })), texts: Array.from({ length: 10 }, (_, index) => ({ primary_text: `Text ${index}`, headline: 'Same' })) });
    const none = setup({ post: () => refused('There have been too many calls from this ad-account. Wait a bit and try again.') });
    await expect(none.provider.applyWrite(many, guard)).rejects.toThrow(/^Meta created none of the ads\. [^]*too many calls from this ad-account/);
    expect(none.posts().length).toBeLessThan(10);
    // A refused ad says nothing about the next one.
    const last = setup({ post: call => call.body.name!.includes('Image 3') ? undefined : refused('Too small.') });
    expect((await last.provider.applyWrite(many, guard)).resourceIds).toHaveLength(10);
  });

  it.each<[string, () => Response]>([
    ['an unknown error', () => Response.json({ error: { message: 'An unknown error occurred', code: 1 } }, { status: 500 })],
    ['a temporary error', () => Response.json({ error: { message: 'Try again', code: 100, is_transient: true } }, { status: 400 })],
    ['a dropped connection', () => { throw new TypeError('fetch failed'); }],
  ])('says that an ad may exist after %s', async (_name, answer) => {
    const media = [{ image_hash: 'a' }, { image_hash: 'b' }, { image_hash: 'c' }], some = setup({ post: call => call.body.name === 'Spring - Image 2' ? answer() : undefined }), result = await some.provider.applyWrite(create({ media }), guard);
    expect(result).toMatchObject({ warnings: ['Meta created 2 of 3 ads. The others and their reasons are in the result. Meta may have created 1 of them as well. Check Ads Manager before trying again.'],
      details: { failed: [{ name: 'Spring - Image 2', message: expect.stringMatching(/Look for it in Ads Manager before trying again\.$/) as string }] } });
    await expect(setup({ post: answer }).provider.applyWrite(create({ media }), guard)).rejects.toThrow(/^Meta confirmed none of the ads\. [^]*Look for it in Ads Manager/);
  });

  it.each<[string, Row, Parameters<typeof setup>[0]]>([
    ['would create 60 ads', { media: ['a', 'b', 'c'].map(hash => ({ image_hash: hash })), texts: Array.from({ length: 20 }, (_, index) => ({ primary_text: `Text ${index}`, headline: 'Same' })) }, {}],
    ['"Set 30" has 49, so 2 more ads would not fit', { texts }, { ads: Array.from({ length: 49 }, (_, index) => ({ id: String(index + 1), adset_id: '30' })) }],
    ['An ad set is listed twice', { ad_set_ids: ['30', '30'] }, {}],
    ['An image or video is listed twice', { media: [{ image_hash: 'a' }, { image_hash: 'a' }] }, {}],
    ['does not belong to the selected ad account', {}, { adSets: { 30: { account_id: '9' } } }],
    ['"Set 30" is already archived', {}, { adSets: { 30: { status: 'ARCHIVED' } } }],
    ['older dynamic creative', {}, { adSets: { 30: { is_dynamic_creative: true } } }],
    ['Image z is not in the library', { media: [{ image_hash: 'z' }] }, {}],
    ['Video 71 is not in the library', { media: [{ video_id: '71' }] }, {}],
    ['still processing video "Clip 70"', { media: [{ video_id: '70' }] }, { videos: [video('70', { status: { video_status: 'processing' } })] }],
    ['could not process video "Clip 70"', { media: [{ video_id: '70' }] }, { videos: [video('70', { status: { video_status: 'error' } })] }],
    ['has no preview image yet', { media: [{ video_id: '70' }] }, { videos: [video('70', { thumbnails: undefined, picture: undefined })] }],
    ['at least two different primary texts', { combine: 'text_options' }, {}],
    ['up to 5 primary texts', { combine: 'text_options', texts: Array.from({ length: 6 }, (_, index) => ({ primary_text: `Text ${index}`, headline: 'Same' })) }, {}],
    ['A flexible ad needs a choice', { combine: 'flexible' }, {}],
  ])('refuses before asking Meta: %s', async (message, payload, options) => {
    const { provider, posts } = setup(options);
    await expect(provider.previewWrite(create(payload), guard)).rejects.toThrow(message);
    expect(posts()).toEqual([]);
  });

  it.each<Row>([{ media: [{}] }, { media: [{ image_hash: 'a', video_id: '70' }] }, { media: [{ image_hash: 'a', thumbnail_hash: 'b' }] }, { link: 'javascript:alert(1)' }, { ad_set_ids: [] }])('refuses the input %j', payload => {
    expect(schema.safeParse({ account_id: account, ...base, ...payload }).success).toBe(false);
  });
});

describe('ad previews', () => {
  const frame = (format: string) => ({ data: [{ body: `<iframe src="https://business.facebook.com/ads/api/preview_iframe.php?d=${format}&amp;t=1" width="320" height="690" scrolling="yes" style="border: none;"></iframe>` }] });
  const get = (call: Call) => call.path.endsWith('previews') ? frame(call.query.get('ad_format')!)
    : call.path === '10' ? { id: '10', account_id: account, name: 'Coffee ad', status: 'PAUSED', campaign_id: '20', adset_id: '30', preview_shareable_link: 'https://fb.me/abc', creative: { id: '40', object_story_spec: { link_data: { name: 'Try it', message: 'Fresh coffee', link: 'https://example.com/' } } } } : undefined;
  const run = async (options: ReturnType<typeof setup>, input: Row) => {
    const tool = options.tool('meta_preview_ad'), result = await tool.handler(tool.input.parse({ account_id: account, ...input }) as never, {} as never);
    expect(tool.output!.safeParse(result).success).toBe(true);
    return result as Row;
  };

  it('gives links for an existing ad and never writes', async () => {
    const own = setup({ get }), result = await run(own, { ad_id: '10' });
    expect(result.previews).toEqual([['facebook_feed', 'Facebook feed', 'MOBILE_FEED_STANDARD'], ['instagram_feed', 'Instagram feed', 'INSTAGRAM_STANDARD'], ['instagram_story', 'Instagram story', 'INSTAGRAM_STORY'], ['instagram_reels', 'Instagram reels', 'INSTAGRAM_REELS']]
      .map(([placement, label, format]) => ({ placement, label, url: `https://business.facebook.com/ads/api/preview_iframe.php?d=${format}&t=1` })));
    expect(result).toMatchObject({ share_link: 'https://fb.me/abc', valid_hours: 24, creatives: [{ id: '10', name: 'Coffee ad', headlines: ['Try it'] }] });
    expect(own.calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('shows a draft that does not exist yet', async () => {
    const own = setup({ get }), result = await run(own, { placements: ['facebook_story'], draft: { ...texts[0], page_id: page, link: 'https://example.com/', media: { image_hash: 'a' } } });
    const asked = own.calls.find(call => call.path === `act_${account}/generatepreviews`)!;
    expect(asked.query.get('ad_format')).toBe('FACEBOOK_STORY_MOBILE');
    expect(json(asked.query.get('creative')!)).toMatchObject({ object_story_spec: { page_id: page, link_data: { image_hash: 'a', message: 'Fresh coffee', call_to_action: { type: 'LEARN_MORE' } } } });
    expect(result).toMatchObject({ creatives: [{ id: 'draft', status: 'Draft', headlines: ['Try it'], landing_urls: ['https://example.com/'], media: [{ type: 'image' }], actions: [] }] });
    expect(own.calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('keeps the other previews when one placement does not fit, and fails when none does', async () => {
    const one = await run(setup({ get: call => call.query.get('ad_format') === 'INSTAGRAM_STORY' ? refused('Not available for this creative.') : get(call) }), { ad_id: '10', placements: ['instagram_story', 'facebook_feed'] });
    expect(one).toMatchObject({ previews: [{ placement: 'facebook_feed' }], warnings: [{ provider: 'meta', message: expect.stringMatching(/^Instagram story: [^]*Not available/) as string }] });
    await expect(run(setup({ get: call => call.path.endsWith('previews') ? refused('Not available for this creative.') : get(call) }), { ad_id: '10' })).rejects.toThrow('Not available');
  });

  it('never passes on a link that leaves Meta', async () => {
    const foreign = (source: string) => setup({ get: call => call.path.endsWith('previews') ? { data: [{ body: `<iframe src="${source}"></iframe>` }] } : call.path === '10' ? { ...get(call) as Row, preview_shareable_link: 'https://evil.example/x' } : undefined });
    for (const source of ['https://evil.example/facebook.com', 'http://www.facebook.com/x', 'https://facebook.com.evil.example/', 'https://user@facebook.com/']) await expect(run(foreign(source), { ad_id: '10' })).rejects.toThrow('no preview');
    const mixed = setup({ get: call => call.path === '10' ? { ...get(call) as Row, preview_shareable_link: 'https://evil.example/x' } : get(call) });
    expect(await run(mixed, { ad_id: '10' })).not.toHaveProperty('share_link');
  });

  it('refuses an ad of another account and unclear input', async () => {
    const other = setup({ get: call => call.path === '10' ? { id: '10', account_id: '9' } : undefined });
    await expect(run(other, { ad_id: '10' })).rejects.toThrow('selected ad account');
    expect(other.calls).toHaveLength(1);
    const { input } = setup().tool('meta_preview_ad');
    for (const value of [{}, { ad_id: '10', creative_id: '40' }]) expect(input.safeParse({ account_id: account, ...value }).success).toBe(false);
  });
});

describe('Facebook Pages', () => {
  it('names the Pages that ads already use when Meta lists none', async () => {
    const own = setup({ selected: [], get: call => call.path === `act_${account}/adcreatives` ? { data: [{ id: '1', object_story_spec: { page_id: '50' } }, { id: '2', actor_id: '51' }, { id: '3', object_story_spec: { page_id: '50' }, actor_id: '51' }, { id: '4' }] } : undefined }), tool = own.tool('meta_list_pages');
    const result = await tool.handler({ account_id: account } as never, {} as never);
    expect(result).toEqual({ pages: [], page_count: 0, pages_in_ads: [{ id: '50', creatives: 2 }, { id: '51', creatives: 1 }] });
    expect(tool.output!.safeParse(result).success).toBe(true);
    expect(await tool.handler({} as never, {} as never)).toEqual({ pages: [], page_count: 0 });
  });
});
