import { describe, expect, it, vi } from 'vitest';
import { createContext, selectRuntimeCatalog } from '../src/context.js';
import { MockProvider } from './fixtures/mock-provider.js';
import { classifyTool, toolInSelection } from '../src/tools/catalog.js';
import { MEDIA_PREPARATION_TOOLS, MEDIA_UPLOAD_TOOLS } from '../src/tools/media-distribution.js';
import { defineTool } from '../src/tools/registry.js';
import { guardedWriteTool } from '../src/tools/write.js';
import { z } from 'zod';

describe('catalog runtime boundaries', () => {
  it('restricts shared account reads and reports to the selected providers', async () => {
    const original = new MockProvider();
    const excluded = new MockProvider();
    Object.defineProperty(excluded, 'id', { value: 'other' });
    const read = vi.spyOn(excluded, 'listAccounts');
    const report = vi.spyOn(excluded, 'report');
    const runtime = await createContext({ providerModules: [{ provider: original, tools: [] }, { provider: excluded, tools: [] }] });
    const selected = selectRuntimeCatalog(runtime, { profile: 'reporting', providers: [] });
    await expect(selected.registry.call('accounts_list', {}, selected.ctx)).rejects.toThrow(/No ad providers are connected/);
    await expect(selected.registry.call('report', { provider: 'other' }, selected.ctx)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
  });
  it('marks raw dispatchers separately from typed specialist tools', () => {
    expect(classifyTool('meta_api_read', 'meta').exposure).toBe('raw');
    expect(classifyTool('meta_create_ad', 'meta').exposure).toBe('standard');
    expect(classifyTool('meta_advertisable_applications', 'meta').exposure).toBe('standard');
    expect(classifyTool('google_create_experiment', 'google')).toEqual({ category: 'experiments', exposure: 'specialist' });
    for (const name of ['x_web_event_tags', 'x_get_app_event_tag', 'x_update_tracking_tag', 'x_conversion_stats']) expect(classifyTool(name, 'x')).toEqual({ category: 'measurement', exposure: 'specialist' });
  });
  it('includes Google extension creation and associations in Standard', () => {
    for (const name of ['google_create_extension_asset', 'google_asset_links', 'google_link_asset', 'google_set_asset_link_status', 'google_unlink_asset']) {
      expect(classifyTool(name, 'google').exposure, name).toBe('standard');
    }
    expect(classifyTool('google_update_extension_asset', 'google').exposure).toBe('specialist');
  });
  it('keeps the complete central asset upload and metadata flow in Standard', () => {
    // Catalog SKU imports are tracked file uploads but require the specialist catalog workflow.
    for (const name of ['tiktok_upload_product_set', 'tiktok_import_catalog_file', 'tiktok_upload_catalog_videos']) expect(classifyTool(name, 'tiktok').exposure).toBe('specialist');
    for (const name of [...MEDIA_UPLOAD_TOOLS].filter(name => !['tiktok_upload_product_set', 'tiktok_import_catalog_file', 'tiktok_upload_catalog_videos'].includes(name)).concat([...MEDIA_PREPARATION_TOOLS,
      'media_rename', 'media_update_metadata', 'media_delete', 'reddit_asset_upload_status',
      'spotify_get_asset', 'pinterest_get_media_upload', 'pinterest_create_video_pin',
      'linkedin_get_document', 'x_media_upload_status', 'x_register_uploaded_media'])) {
      const namespace = name.startsWith('media_') ? 'core' : name.split('_')[0]!;
      expect(classifyTool(name, namespace).exposure, name).toBe('standard');
    }
  });
  it('preserves explicit catalog metadata through the guarded write adapter', () => {
    const tool = guardedWriteTool({ name: 'spotify_update_capi_integration', namespace: 'spotify', provider: 'spotify',
      description: 'Rename an integration', payload: z.object({ name: z.string() }), kind: 'update',
      catalog: { category: 'measurement', exposure: 'specialist' } });
    expect(tool.catalog).toEqual({ category: 'measurement', exposure: 'specialist' });
    expect(tool.input.shape.pending_operation_id).toBeDefined();
    expect(tool.annotations.readOnly).toBe(false);
  });
  it('keeps reporting lean, separates GTM authoring from core reads, and supports category toolsets across profiles', async () => {
    const meta = new MockProvider();
    Object.defineProperty(meta, 'id', { value: 'meta' });
    const gtm = new MockProvider();
    Object.defineProperty(gtm, 'id', { value: 'gtm' });
    const noop = async () => ({});
    const tools = [
      defineTool({ name: 'meta_list_campaigns', namespace: 'meta', description: 'list', input: z.object({}), annotations: { readOnly: true }, handler: noop }),
      defineTool({ name: 'meta_set_campaign_status', namespace: 'meta', description: 'meta campaign status', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'linkedin_set_campaign_status', namespace: 'linkedin', description: 'linkedin campaign status', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'meta_insights', namespace: 'meta', description: 'insights', input: z.object({}), annotations: { readOnly: true }, handler: noop }),
      defineTool({ name: 'meta_set_budget', namespace: 'meta', description: 'meta budget', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'google_set_budget', namespace: 'google', description: 'budget', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'meta_get_custom_audience', namespace: 'meta', description: 'read audience', input: z.object({}), annotations: { readOnly: true }, handler: noop }),
      defineTool({ name: 'meta_create_lookalike_audience', namespace: 'meta', description: 'create audience', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'gtm_list_containers', namespace: 'gtm', description: 'containers', input: z.object({}), annotations: { readOnly: true }, handler: noop }),
      defineTool({ name: 'gtm_create_tag', namespace: 'gtm', description: 'create tag', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'apple_create_keyword', namespace: 'apple', description: 'single keyword', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
      defineTool({ name: 'spotify_set_budget', namespace: 'spotify', description: 'spotify ad set budget', input: z.object({}), annotations: { readOnly: false }, handler: noop }),
    ];
    const byName = new Map(tools.map(t => [t.name, t]));
    expect(classifyTool('gtm_list_containers', 'gtm').exposure).toBe('standard');
    expect(classifyTool('gtm_create_tag', 'gtm')).toEqual({ category: 'measurement', exposure: 'specialist' });
    expect(classifyTool('apple_create_keyword', 'apple').exposure).toBe('specialist');
    expect(classifyTool('google_set_budget', 'google').exposure).toBe('specialist');
    expect(classifyTool('media_prepare_upload', 'core').exposure).toBe('specialist');
    expect(classifyTool('media_upload_part', 'core').exposure).toBe('specialist');
    expect(classifyTool('media_finalize_upload', 'core').exposure).toBe('specialist');
    expect(classifyTool('google_negative_keyword_lists', 'google').exposure).toBe('specialist');
    expect(classifyTool('meta_set_ad_set_status', 'meta').exposure).toBe('specialist');
    expect(classifyTool('meta_set_ad_status', 'meta').exposure).toBe('specialist');
    // Ad-group/ad-set budgets and ad listings are unified in Standard via ad_group_set_budget and ads_list.
    expect(classifyTool('meta_set_budget', 'meta').exposure).toBe('specialist');
    expect(classifyTool('meta_set_lifetime_budget', 'meta').exposure).toBe('specialist');
    expect(classifyTool('meta_list_ads', 'meta').exposure).toBe('specialist');
    expect(classifyTool('spotify_set_budget', 'spotify').exposure).toBe('specialist');

    // Reporting stays lean (core + reporting + campaigns_list), excluding specialist reads unless requested.
    expect(toolInSelection(byName.get('meta_insights')!, { profile: 'reporting', providers: null })).toBe(true);
    expect(toolInSelection(byName.get('meta_list_campaigns')!, { profile: 'reporting', providers: null })).toBe(false);
    expect(toolInSelection(byName.get('meta_get_custom_audience')!, { profile: 'reporting', providers: null })).toBe(false);
    expect(toolInSelection(byName.get('meta_get_custom_audience')!, { profile: 'reporting', providers: null, categories: ['audiences'] })).toBe(true);
    expect(toolInSelection(byName.get('meta_create_lookalike_audience')!, { profile: 'reporting', providers: null, categories: ['audiences'] })).toBe(false);

    // Standard + categories unlocks only the selected specialist category without restoring duplicate campaign replacements.
    expect(toolInSelection(byName.get('meta_create_lookalike_audience')!, { profile: 'standard', providers: null })).toBe(false);
    expect(toolInSelection(byName.get('meta_create_lookalike_audience')!, { profile: 'standard', providers: null, categories: ['audiences'] })).toBe(true);
    expect(toolInSelection(byName.get('gtm_create_tag')!, { profile: 'standard', providers: null, categories: ['audiences'] })).toBe(false);
    expect(toolInSelection(byName.get('google_set_budget')!, { profile: 'standard', providers: null, categories: ['campaigns'] })).toBe(false);

    // Full + categories scopes down to core + selected categories, and always deduplicates replaced campaign writes.
    expect(toolInSelection(byName.get('gtm_create_tag')!, { profile: 'full', providers: null, categories: ['measurement'] })).toBe(true);
    expect(toolInSelection(byName.get('meta_create_lookalike_audience')!, { profile: 'full', providers: null, categories: ['measurement'] })).toBe(false);
    expect(toolInSelection(byName.get('google_set_budget')!, { profile: 'full', providers: null })).toBe(false);
    expect(toolInSelection(byName.get('meta_set_campaign_status')!, { profile: 'full', providers: null })).toBe(false);
    expect(toolInSelection(byName.get('meta_list_campaigns')!, { profile: 'full', providers: null })).toBe(true);
    expect(toolInSelection(byName.get('meta_set_budget')!, { profile: 'full', providers: null })).toBe(true);
    expect(toolInSelection(byName.get('linkedin_set_campaign_status')!, { profile: 'full', providers: null })).toBe(true);
  });
});
