import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolSelection } from '@adport/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { expect, it, onTestFinished, vi } from 'vitest';
import { POST } from '@/app/mcp/route';
import { CLOUD_PROVIDERS } from '@/lib/types';
import { createTenantRuntime, hostedToolCatalogCounts } from '@/lib/runtime/runtime';
import { routeMcpProjects } from '@/lib/mcp/projects';
import { catalogToolCount } from '@/lib/mcp/tool-selection';
import mcpPackage from '../../../packages/mcp/package.json';
// @ts-expect-error The maintainer scripts are plain JavaScript.
import { cases, evaluate, fixtureResult } from '../../../scripts/connectors/tool-benchmark-fixture.mjs';

const projectId = '11111111-1111-4111-8111-111111111111';
const secondProjectId = '22222222-2222-4222-8222-222222222222';
const oauth = vi.hoisted(() => ({ client: vi.fn() }));
const catalog = vi.hoisted(() => ({ selection: vi.fn() }));
const credentials = vi.hoisted(() => ({ load: (_organizationId: string): unknown => ({}) }));

const publishedWidgetAliases = {
  meta_create_campaign: 'ui://adport/summary-card-v30.html',
  google_create_performance_max_campaign: 'ui://adport/summary-card-v30.html',
  reddit_ads: 'ui://adport/insight-card-v34.html',
  pinterest_catalog_items: 'ui://adport/insight-card-v36.html',
  x_preroll_ctas: 'ui://adport/insight-card-v36.html',
  x_get_preroll_cta: 'ui://adport/insight-card-v36.html',
};

vi.mock('@/lib/auth/principal', () => ({ apiPrincipal: async () => ({
  organizationId: projectId,
  userId: 'test-user',
  oauthTokenId: 'test-token',
  clientId: 'test-client',
  scopes: ['tools:read', 'tools:write'],
}) }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ getMcpOAuthClient: oauth.client, listMcpProjects: async () => [projectId, secondProjectId].map(id => ({ id, name: id, providers: ['gravity'] })) }));
vi.mock('@/lib/billing/plans', async original => ({ ...await original<typeof import('@/lib/billing/plans')>(), applyPlanToPrincipal: async (principal: unknown) => principal }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ loadToolSelection: catalog.selection }));
vi.mock('@/lib/repository', async () => (await import('./fixtures/runtime-repository')).runtimeRepository([{ provider: 'gravity', accountId: 'enabled', name: 'Enabled' }], async organizationId => credentials.load(organizationId)));

async function listCatalog(selection: ToolSelection, modern: boolean, inspectResources = false, path = '/mcp') {
  catalog.selection.mockResolvedValue(selection);
  oauth.client.mockResolvedValue({ redirectUris: [
    modern ? 'https://chatgpt.com/connector/oauth/test' : 'https://claude.ai/api/mcp/auth_callback',
  ] });
  const client = new Client({ name: 'catalog-size-test', version: '1' }, modern
    ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
  const responseSizes: number[] = [];
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(path, 'https://app.adport.test'), {
      fetch: async (url, init) => {
        const request = new Request(url, init);
        const body = request.method === 'POST' ? await request.clone().json() as { method?: string } : undefined;
        const response = await POST(request);
        if (body?.method === 'tools/list') responseSizes.push((await response.clone().arrayBuffer()).byteLength);
        return response;
      },
    }));
    const result = await client.listTools();
    expect(result.nextCursor).toBeUndefined();
    expect(responseSizes).toHaveLength(1);
    const capabilities = result.tools.find(tool => tool.name === 'capabilities_list')!;
    expect(capabilities.inputSchema.properties?.provider).toMatchObject({ enum: [...CLOUD_PROVIDERS] });
    const resources = inspectResources ? (await client.listResources()).resources : [];
    const resourcesByUri = new Map(resources.map(resource => [resource.uri, resource]));
    const pages = await Promise.all(resources.map(async ({ uri }) => (await client.readResource({ uri })).contents[0]!));
    return { tools: result.tools, wireBytes: responseSizes[0]!, instructions: client.getInstructions(), resourcesByUri, pages, serverVersion: client.getServerVersion()?.version };
  } finally { await client.close(); }
}

it('keeps the plain Claude Directory URL scoped to standard Google and Meta tools', async () => {
  const full = { profile: 'full', providers: null } as const;
  const previous = await listCatalog(full, false, false, '/mcp?profile=standard&providers=google,meta');
  const directory = await listCatalog(full, false, false, '/mcp/claude');
  expect(directory.tools).toEqual(previous.tools);
  console.info(`Claude Directory: ${directory.tools.length} tools, ${directory.wireBytes} bytes`);
  expect(directory.wireBytes).toBeLessThan(250_000);
  const restricted = await listCatalog({ profile: 'reporting', providers: ['meta', 'apple'] }, false, false,
    '/mcp/claude?profile=full&providers=apple,meta,google');
  const expected = await listCatalog({ profile: 'reporting', providers: ['meta'] }, false);
  expect(restricted.tools).toEqual(expected.tools);
});

// Anthropic's directory review reads every listed page. It allows 2 MB for all
// pages together and refuses scrambled code, payment code and card fields.
it.each([true, false])('lists only the card pages its tools open on the Claude Directory URL (other callback: %s)', async otherCallback => {
  const { tools, resourcesByUri, pages } = await listCatalog({ profile: 'full', providers: null }, otherCallback, true, '/mcp/claude');
  const opened = new Set(tools.flatMap(tool => (tool._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri ?? []));
  expect([...resourcesByUri.keys()].sort()).toEqual([...opened].sort());
  expect(pages).toHaveLength(2);
  let total = 0;
  for (const page of pages) {
    if (!('text' in page)) throw new Error('Every card page must contain readable HTML.');
    expect(page._meta?.ui).not.toHaveProperty('domain');
    // Two bytes per character is the largest way a reviewer could count it.
    total += page.text.length * 2;
    expect(Math.max(...page.text.split('\n').map(line => line.length))).toBeLessThan(5_000);
    expect(page.text).not.toMatch(/\beval\(|new Function|\batob\(|fromCharCode|card[ _-]?number|\bcvc\b|\bcvv\b|autocomplete="cc-|stripe|paypal|checkout/i);
  }
  expect(total).toBeLessThan(1_500_000);
});

it('returns only platforms supported by the hosted runtime in capability discovery', async () => {
  const runtime = await createTenantRuntime({ organizationId: projectId, scopes: ['tools:read'] }, { surface: 'mcp' });
  const result = await runtime.registry.call('capabilities_list', { limit: 1 }, runtime.ctx);
  expect(result).toMatchObject({ platforms: CLOUD_PROVIDERS.map(id => ({ id })) });
});

it('offers Gravity changes for every project of a connection when only the first one is read-only', async () => {
  const load = vi.spyOn(credentials, 'load').mockImplementation(id => ({ gravity: { grantId: 'grant', connectionId: 'connection', accessToken: 'test', refreshToken: 'test',
    expiresAt: Date.now() / 1000 + 3600, scopes: id === projectId ? ['read'] : ['read', 'write', 'spend'] } }));
  onTestFinished(() => load.mockRestore());
  const principal = { organizationId: projectId, userId: 'test-user', scopes: ['tools:read', 'tools:write'], oauthProjectIds: [projectId, secondProjectId] };
  const runtime = routeMcpProjects(await createTenantRuntime(principal, { surface: 'mcp', discoveryProjectIds: principal.oauthProjectIds }), principal);
  const change = (project_id: string, account_id: string) => [
    runtime.registry.call('campaign_set_status', { project_id, provider: 'gravity', account_id, campaign_id: 'c', status: 'paused' }, runtime.ctx),
    runtime.registry.call('gravity_create_pixel', { project_id, account_id, url: 'https://example.test' }, runtime.ctx),
  ];
  await Promise.all([
    ...change(secondProjectId, 'other').map(call => expect(call).rejects.toThrow('Account other is not active')),
    ...change(projectId, 'enabled').map(call => expect(call).rejects.toThrow('Reconnect Gravity with the write permission')),
  ]);
  const single = await createTenantRuntime({ ...principal, oauthProjectIds: undefined }, { surface: 'mcp' });
  expect(single.registry.list().map(tool => tool.name)).not.toContain('gravity_create_pixel');
});

it('counts the advertised Standard catalog and keeps the native campaign tools in Full', async () => {
  const providers = ['google', 'meta', 'linkedin'] as const;
  const catalog = hostedToolCatalogCounts([projectId]);
  const scopes = ['tools:read', 'tools:write'];
  const standard = { profile: 'standard', providers } as const;
  const full = { profile: 'full', providers } as const;
  const standardResult = await listCatalog(standard, false);
  const fullResult = await listCatalog(full, false);
  const names = standardResult.tools.map(tool => tool.name);
  expect(names).toEqual(expect.arrayContaining([
    'campaigns_list', 'campaign_set_status', 'campaign_set_budget', 'campaign_rename', 'campaigns_bulk_update', 'campaign_duplicate', 'ad_group_duplicate', 'ad_duplicate',
    'ad_groups_list', 'ad_group_set_status', 'ad_group_set_budget', 'ad_group_rename', 'ads_list', 'ad_set_status',
    'google_gaql', 'linkedin_set_campaign_status', 'linkedin_matched_audiences', 'linkedin_send_conversion_events', 'customer_list_upload', 'google_audiences', 'google_set_audience',
  ]));
  expect(standardResult.tools.find(tool => tool.name === 'customer_list_upload')?.inputSchema.properties?.provider).toEqual({ type: 'string', enum: ['google', 'linkedin', 'meta'] });
  expect(names).not.toContain('meta_list_campaigns');
  expect(names).not.toContain('meta_set_campaign_status');
  expect(names).not.toContain('meta_list_ad_sets');
  expect(names).not.toContain('meta_set_ad_set_status');
  expect(names).not.toContain('meta_list_ads');
  expect(names).not.toContain('meta_set_ad_status');
  expect(names).not.toContain('meta_set_budget');
  expect(names).not.toContain('meta_set_lifetime_budget');
  expect(names).not.toContain('google_ads');
  expect(names).not.toContain('google_set_ad_group_status');
  expect(names).not.toContain('google_set_ad_status');
  expect(names).not.toContain('google_set_budget');
  expect(standardResult.tools.find(tool => tool.name === 'campaign_set_status')?.inputSchema.properties?.provider).toEqual({
    type: 'string', enum: expect.arrayContaining([...providers]),
  });
  expect(standardResult.tools.find(tool => tool.name === 'campaign_set_status')?.annotations)
    .toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  expect(standardResult.tools.find(tool => tool.name === 'campaigns_list')?.annotations)
    .toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  expect(fullResult.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'meta_list_campaigns', 'meta_list_ad_sets', 'meta_list_ads', 'meta_set_budget', 'meta_set_lifetime_budget', 'linkedin_set_campaign_status',
    'campaign_set_status', 'campaign_set_budget', 'campaign_rename', 'campaigns_bulk_update', 'ad_groups_list', 'ad_group_set_status', 'ad_group_set_budget', 'ad_group_rename', 'ads_list', 'ad_set_status',
    'linkedin_update_campaign',
  ]));
  // Ad level changes are not offered for a platform outside the connection.
  expect(standardResult.tools.find(tool => tool.name === 'campaigns_bulk_update')?.inputSchema.properties?.changes)
    .toMatchObject({ maxItems: 100, items: { properties: { provider: { enum: [...providers].sort() } } } });
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('meta_set_campaign_status');
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('meta_set_ad_set_status');
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('meta_set_ad_status');
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('google_set_budget');
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('meta_update_campaign');
  expect(fullResult.tools.map(tool => tool.name)).not.toContain('google_rename_campaign');
  expect(catalogToolCount(catalog, standard, scopes, true)).toBe(standardResult.tools.length);
  expect(catalogToolCount(catalog, full, scopes, true)).toBe(fullResult.tools.length);

  for (const extra of [
    { profile: 'reporting', providers } as const,
    { profile: 'reporting', providers, categories: ['audiences'] } as const,
    { profile: 'standard', providers, categories: ['audiences', 'experiments'] } as const,
    { profile: 'full', providers, categories: ['reporting', 'campaigns'] } as const,
  ]) {
    const listed = await listCatalog(extra, false);
    expect(catalogToolCount(catalog, extra, scopes, true), JSON.stringify(extra)).toBe(listed.tools.length);
  }
});

it('keeps the full hosted tools/list response within its wire budget on both transports', async () => {
  const providerFetch = vi.fn(() => { throw new Error('Catalog discovery must not call providers'); });
  vi.stubGlobal('fetch', providerFetch);
  try {
    const selection = { profile: 'full', providers: null } as const;
    const modern = await listCatalog(selection, true);
    const legacy = await listCatalog(selection, false);
    // Detect removals, permission changes and drift in shared provider support even if total counts match.
    const manifest = modern.tools.map(tool => {
      const fields = tool.inputSchema.properties;
      const provider = fields?.provider as { enum?: string[] } | undefined;
      const providers = provider?.enum?.slice().sort().join(',') ?? '';
      const mode = tool.annotations?.readOnlyHint ? 'read' : fields?.pending_operation_id ? 'guarded' : 'other';
      return [tool.name, mode, providers].filter(Boolean).join(' ');
    }).sort();
    await expect(manifest.join('\n') + '\n').toMatchFileSnapshot('./fixtures/hosted-tools.txt');
    for (const [transport, result] of Object.entries({ modern, legacy })) {
      expect(result.serverVersion).toBe(mcpPackage.version);
      expect(result.wireBytes).toBeLessThan(2_850_000);
      const names = result.tools.map(tool => tool.name);
      for (const tool of result.tools) expect(tool.annotations?.title).toEqual(expect.any(String));
      for (const name of ['media_inspect_file', 'media_import_file']) {
        const definition = result.tools.find(tool => tool.name === name)!;
        expect(definition._meta?.['openai/fileParams']).toEqual(['file']);
        expect(definition.inputSchema).toMatchObject({ properties: { file: { type: 'object', required: expect.arrayContaining(['download_url', 'file_id']) }, project_id: { type: 'string' } } });
      }
      expect(result.tools.find(tool => tool.name === 'media_import_file')?.inputSchema).toMatchObject({ properties: { content_type: { enum: expect.arrayContaining(['text/csv']) } } });
      expect(result.tools.find(tool => tool.name === 'media_upload')?.inputSchema).toMatchObject({ properties: { content_type: { enum: expect.arrayContaining(['text/csv']) } } });
      expect(result.tools.find(tool => tool.name === 'media_inspect_file')?.outputSchema).toMatchObject({ properties: { metadata: { properties: { content_type: { enum: expect.arrayContaining(['text/csv']) } } } } });
      expect(result.tools.find(tool => tool.name === 'campaign_set_budget')?.outputSchema).toMatchObject({
        required: expect.arrayContaining(['status', 'applied', 'preview', '_adport']),
        properties: {
          preview: { type: 'object', properties: { summary: { type: 'string' } }, additionalProperties: {} },
          _adport: { type: 'object', additionalProperties: {} },
        },
      });
      console.info(`Hosted catalog ${transport}: ${names.length} tools, ${result.wireBytes} bytes`);
    }
    const unchanged = (tool: { name: string }) => !Object.hasOwn(publishedWidgetAliases, tool.name);
    expect(modern.tools.filter(unchanged)).toEqual(legacy.tools.filter(unchanged));
    const latestSummary = legacy.tools.find(tool => tool.name === 'report')?._meta?.['openai/outputTemplate'];
    const latestCreative = legacy.tools.find(tool => tool.name === 'media_list')?._meta?.['openai/outputTemplate'];
    for (const [name, alias] of Object.entries(publishedWidgetAliases)) {
      expect(legacy.tools.find(tool => tool.name === name)?._meta?.['openai/outputTemplate'], name)
        .toBe(alias.includes('summary-card') ? latestSummary : latestCreative);
    }
    const outputDir = process.env.ADPORT_TOOL_BENCHMARK_CATALOGS;
    if (outputDir) {
      await mkdir(outputDir, { recursive: true });
      const exports = {
        full: legacy,
        standard: await listCatalog({ profile: 'standard', providers: null }, false),
        'standard-google-meta': await listCatalog({ profile: 'standard', providers: ['google', 'meta'] }, false),
      };
      for (const [name, result] of Object.entries(exports)) {
        await writeFile(join(outputDir, `${name}.json`), JSON.stringify(result));
        console.info(`Benchmark catalog ${name}: ${result.tools.length} tools, ${result.wireBytes} bytes`);
      }
    }
    expect(providerFetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
}, 60_000);

it.each([
  { profile: 'standard', providers: ['google', 'meta'] },
  { profile: 'full', providers: null },
] as const)('answers the tool search benchmark the way the $profile catalog describes', async selection => {
  const catalog = await listCatalog(selection, false);
  const names = catalog.tools.map(tool => tool.name);
  const project = fixtureResult(catalog, 'projects_list', {}).projects.find((item: { name: string }) => item.name === 'Northwind').id;
  const campaign = { project_id: project, provider: 'google', account_id: '1234567890', campaign_id: '987654321' };
  const calls: Record<string, Record<string, unknown>> = {
    projects_list: {},
    accounts_list: { project_id: project },
    capabilities_list: { project_id: project, query: 'pixel' },
    report: { project_id: project, provider: 'google', date_range: 'yesterday', level: 'account', metrics: ['spend', 'clicks'] },
    campaigns_list: { project_id: project, provider: 'google', account_id: '1234567890' },
    campaign_set_status: { ...campaign, status: 'paused' },
    campaign_set_budget: { ...campaign, daily_budget: 45 },
    meta_list_pixels: { project_id: project, account_id: 'act_246810' },
  };
  const validators = new AjvJsonSchemaValidator();
  for (const [name, args] of Object.entries(calls)) {
    const tool = catalog.tools.find(item => item.name === name);
    if (!tool) { expect(cases.find((test: { tool?: string }) => test.tool === name)?.hiddenArgs, name).toBeDefined(); continue; }
    expect(validators.getValidator(tool.inputSchema as never)(args), name).toMatchObject({ valid: true });
    expect(validators.getValidator(tool.outputSchema as never)(fixtureResult(catalog, name, args)), name).toMatchObject({ valid: true });
  }
  for (const test of cases) {
    if (!test.tool) continue;
    const name = names.includes(test.tool) ? test.tool : 'capabilities_list';
    expect(evaluate(test, catalog, [{ name: 'projects_list', args: {} }, { name, args: calls[name] }], ''), test.id)
      .toMatchObject({ selected: true, argsCorrect: true, scopeCorrect: true });
  }
});

it('keeps the expanded publisher catalog below the metadata limit with GTM and Search Console available', async () => {
  const { tools, resourcesByUri } = await listCatalog({ profile: 'full', providers: null }, true, true);
  const names = tools.map(tool => tool.name);
  const toolsByName = new Map(tools.map(tool => [tool.name, tool]));
  expect(names.filter(name => name.startsWith('analytics_')).sort()).toEqual(['analytics_acquisition_report', 'analytics_goals']);
  for (const name of ['spotify_update_pixel', 'spotify_update_capi_integration', 'spotify_update_dataset', 'spotify_update_mobile_app']) {
    expect(toolsByName.get(name)?.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  }
  for (const name of ['meta_create_campaign', 'google_create_performance_max_campaign', 'linkedin_get_sponsored_post']) {
    expect(toolsByName.get(name)?._meta?.ui, name).toMatchObject({ visibility: ['model', 'app'] });
  }
  expect(toolsByName.get('meta_create_campaign')?.title).toBe('Meta Create Campaign');
  expect(toolsByName.get('google_create_performance_max_campaign')?.title).toBe('Google Create Performance Max Campaign');
  for (const [name, resourceUri] of Object.entries(publishedWidgetAliases)) {
    expect(toolsByName.get(name)?._meta, name).toMatchObject({
      'openai/outputTemplate': resourceUri,
      ui: { resourceUri },
    });
    expect(resourcesByUri.get(resourceUri)?.mimeType, resourceUri).toBe('text/html;profile=mcp-app');
  }
  for (const name of ['meta_create_campaign', 'google_create_performance_max_campaign']) {
    const definition = toolsByName.get(name);
    expect(definition?.description).toMatch(/\n\nOmit pending_operation_id to preview\. To apply, repeat IDENTICAL arguments with the returned ID\.$/);
    expect(definition?.inputSchema.properties).toMatchObject({
      account_id: { type: 'string', description: 'Target account id' },
      project_id: { type: 'string', format: 'uuid', description: 'From projects_list; required with multiple projects.' },
      pending_operation_id: { type: 'string', description: 'Omit to get a dry-run preview; pass the returned id to apply.' },
    });
    expect(definition?.outputSchema).toMatchObject({ properties: { expires_at: { type: 'string', description: 'Preview expiration.' } } });
    expect(definition?.inputSchema.required).not.toContain('pending_operation_id');
    expect(definition?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  }
  expect(resourcesByUri.get(publishedWidgetAliases.meta_create_campaign)?._meta).toMatchObject({
    'openai/widgetDescription': 'Shows the proposed campaign, approval status, and result. A preview does not create a campaign.',
    ui: { csp: { connectDomains: [] } },
  });
  const linkedinVideos = toolsByName.get('linkedin_videos');
  expect(linkedinVideos?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  expect(linkedinVideos?.outputSchema).toMatchObject({ properties: {
    creatives: { items: { type: 'object' } },
    items: { items: { properties: { library_snapshot_hash: { type: 'string' } } } },
    next_start: { type: 'integer' },
  } });
  expect(linkedinVideos?.outputSchema).not.toHaveProperty('properties.creatives.items.properties.actions');
  expect(toolsByName.get('linkedin_update_video')).toMatchObject({
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    inputSchema: { properties: { video_id: {}, expected_library_hash: {}, pending_operation_id: {} } },
  });
  expect(toolsByName.get('projects_list')?.title).toBeUndefined();
  expect(toolsByName.get('projects_list')?._meta?.ui).toBeUndefined();
  expect(toolsByName.get('report')?._meta?.ui).not.toHaveProperty('visibility');
  const summaryUri = String(tools.find(tool => tool.name === 'report')?._meta?.['openai/outputTemplate']);
  const mediaUri = String(tools.find(tool => tool.name === 'media_list')?._meta?.['openai/outputTemplate']);
  expect(summaryUri).not.toBe(mediaUri);
  expect(resourcesByUri.get(summaryUri)?._meta).toMatchObject({
    ui: { csp: { connectDomains: [], resourceDomains: ['https://app.adport.dev', 'https://example.supabase.co'] } },
  });
  expect(resourcesByUri.get(mediaUri)?._meta).toMatchObject({
    ui: { csp: { connectDomains: ['https://example.supabase.co'], resourceDomains: expect.arrayContaining(['https://tpc.googlesyndication.com']) } },
  });

  // The publisher expands the referenced template into each tool definition.
  // Leave a per-tool allowance for its generated fields and serialization.
  const bytes = tools.reduce((total, tool) => {
    const uri = tool._meta?.['openai/outputTemplate'] as string | undefined;
    const resource = uri === undefined ? undefined : resourcesByUri.get(uri);
    if (uri !== undefined) expect(resource, tool.name).toBeDefined();
    const definition = {
      name: tool.name,
      title: tool.title,
      action_name: tool.name,
      description: tool.description,
      input_json_schema: tool.inputSchema,
      output_json_schema: tool.outputSchema,
      provided_tool_annotations: tool.annotations,
      metadata: tool._meta,
      templates: uri === undefined ? [] : [{
        resource_uri: uri,
        meta: { 'openai/widgetDescription': resource?.description, ...resource?._meta },
      }],
    };
    return total + Buffer.byteLength(JSON.stringify(definition)) + 360;
  }, 0);
  console.info(`Estimated publisher metadata with GTM and Search Console available: ${names.length} tools, ${bytes} bytes`);
  expect(bytes).toBeLessThan(2_950_000);
}, 60_000);
