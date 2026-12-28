import { createContext } from '@adport/core';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createMcpServer, parseStdioCatalogOptions } from '../src/index.js';
import { providerModules } from './provider-fixtures.js';

describe('dynamic local toolsets and stdio catalog flags', () => {
  it('parses stdio profile, providers, categories, and dynamic-toolsets flags cleanly', () => {
    expect(parseStdioCatalogOptions([], {})).toEqual({
      catalog: { profile: 'standard', providers: null },
      dynamicToolsets: false,
    });
    expect(parseStdioCatalogOptions(['--dynamic-toolsets', '--providers=google,meta'], {})).toEqual({
      catalog: { profile: 'full', providers: ['google', 'meta'] },
      dynamicToolsets: true,
    });
    expect(parseStdioCatalogOptions(['--profile', 'reporting', '--categories', 'audiences,measurement'], {})).toEqual({
      catalog: { profile: 'reporting', providers: null, categories: ['audiences', 'measurement'] },
      dynamicToolsets: false,
    });
    // An empty setting means that nothing was chosen, not that nothing is allowed.
    for (const empty of ['', ' , ']) {
      expect(parseStdioCatalogOptions([], { ADPORT_MCP_PROVIDERS: empty, ADPORT_MCP_CATEGORIES: empty })).toEqual(parseStdioCatalogOptions([], {}));
      expect(parseStdioCatalogOptions([`--providers=${empty}`], {})).toEqual(parseStdioCatalogOptions([], {}));
    }
    expect(() => parseStdioCatalogOptions(['--providers', 'unknown'], {})).toThrow(/Unknown provider/);
    expect(() => parseStdioCatalogOptions(['--categories', 'bogus'], {})).toThrow(/Unknown category/);
  });

  it('forbids dynamicToolsets on hosted production connectors', async () => {
    const runtime = await createContext({ providerModules: [] });
    expect(() => createMcpServer({ runtime, productionOnly: true, dynamicToolsets: true }))
      .toThrow(/stateful local MCP sessions/);
  });

  it('boots with a minimal toolset, unlocks tools on demand with list_changed, and disables them again', async () => {
    const runtime = await createContext({ providerModules: providerModules() });
    const server = createMcpServer({
      runtime,
      catalog: { profile: 'full', providers: ['google', 'meta'] },
      dynamicToolsets: true,
      compactOutputSchemas: true,
    });
    const listUpdates: string[][] = [];
    const client = new Client(
      { name: 'dynamic-toolsets-test', version: '1.0.0' },
      {
        listChanged: {
          tools: {
            debounceMs: 0,
            onChanged: (_err, tools) => {
              if (tools) listUpdates.push(tools.map(t => t.name));
            },
          },
        },
      },
    );
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      const bootTools = (await client.listTools()).tools.map(t => t.name);
      expect(bootTools.length).toBeLessThanOrEqual(16);
      expect(bootTools).toEqual(expect.arrayContaining([
        'accounts_list', 'report', 'capabilities_list',
        'campaigns_list', 'campaign_set_status', 'campaign_set_budget',
        'ad_groups_list', 'ad_group_set_status', 'ad_group_set_budget', 'ads_list', 'ad_set_status',
        'toolsets_list', 'toolset_enable', 'toolset_disable',
      ]));
      expect(bootTools).not.toContain('meta_create_lookalike_audience');
      expect(bootTools).not.toContain('google_create_experiment');
      expect(client.getInstructions()).toContain('toolsets_list');

      // Keyword search surfaces exact specialist tool names without loading entire categories.
      const searched = await client.callTool({ name: 'toolsets_list', arguments: { query: 'lookalike audience' } });
      expect(searched.isError).not.toBe(true);
      expect(searched.structuredContent).toMatchObject({
        matching_tools: expect.arrayContaining([
          expect.objectContaining({ name: 'meta_create_lookalike_audience', provider: 'meta', enabled: false }),
        ]),
      });

      // Exact per-tool enable unlocks only the requested tool, not the whole audiences category.
      const singleEnable = await client.callTool({ name: 'toolset_enable', arguments: { tools: ['meta_create_lookalike_audience'] } });
      expect(singleEnable.isError).not.toBe(true);
      expect(singleEnable.structuredContent).toMatchObject({
        enabled_tools: ['meta_create_lookalike_audience'],
        newly_enabled_count: 1,
      });
      const afterSingleEnable = (await client.listTools()).tools.map(t => t.name);
      expect(afterSingleEnable).toContain('meta_create_lookalike_audience');
      expect(afterSingleEnable).not.toContain('meta_list_custom_audiences');

      // Unknown tool names fail cleanly with INVALID_INPUT.
      const unknownEnable = await client.callTool({ name: 'toolset_enable', arguments: { tools: ['does_not_exist'] } });
      expect(unknownEnable.isError).toBe(true);

      // Exact per-tool disable removes only that tool and never disables boot tools.
      const singleDisable = await client.callTool({ name: 'toolset_disable', arguments: { tools: ['meta_create_lookalike_audience', 'accounts_list'] } });
      expect(singleDisable.isError).not.toBe(true);
      expect(singleDisable.structuredContent).toMatchObject({
        disabled_tools: ['meta_create_lookalike_audience'],
        disabled_count: 1,
      });
      expect((await client.listTools()).tools.map(t => t.name)).toContain('accounts_list');

      // Non-provider namespaces (such as audit) can be targeted directly.
      const auditEnable = await client.callTool({ name: 'toolset_enable', arguments: { provider: 'audit' } });
      expect(auditEnable.isError).not.toBe(true);
      expect(auditEnable.structuredContent).toMatchObject({
        enabled_tools: expect.arrayContaining(['audit_run', 'recommendation_dismiss']),
      });
      await client.callTool({ name: 'toolset_disable', arguments: { provider: 'audit' } });

      const listed = await client.callTool({ name: 'toolsets_list', arguments: { provider: 'meta' } });
      expect(listed.isError).not.toBe(true);
      expect(listed.structuredContent).toMatchObject({
        toolsets: expect.arrayContaining([
          expect.objectContaining({ provider: 'meta', category: 'audiences', enabled: false }),
        ]),
      });

      const updatesBeforeEnable = listUpdates.length;
      const enabled = await client.callTool({ name: 'toolset_enable', arguments: { provider: 'meta', category: 'audiences' } });
      expect(enabled.isError).not.toBe(true);
      expect(enabled.structuredContent).toMatchObject({
        enabled_tools: expect.arrayContaining(['meta_create_lookalike_audience']),
      });

      await new Promise(resolve => setTimeout(resolve, 25));
      expect(listUpdates).toHaveLength(updatesBeforeEnable + 1);
      expect(listUpdates.at(-1)).toContain('meta_create_lookalike_audience');

      const expandedTools = (await client.listTools()).tools.map(t => t.name);
      expect(expandedTools).toContain('meta_create_lookalike_audience');
      expect(expandedTools).not.toContain('google_create_experiment');

      const updatesBeforeDisable = listUpdates.length;
      const disabled = await client.callTool({ name: 'toolset_disable', arguments: { provider: 'meta', category: 'audiences' } });
      expect(disabled.isError).not.toBe(true);
      expect(disabled.structuredContent).toMatchObject({
        disabled_tools: expect.arrayContaining(['meta_create_lookalike_audience']),
      });

      await new Promise(resolve => setTimeout(resolve, 25));
      expect(listUpdates).toHaveLength(updatesBeforeDisable + 1);
      expect(listUpdates.at(-1)).not.toContain('meta_create_lookalike_audience');

      const collapsedTools = (await client.listTools()).tools.map(t => t.name);
      expect(collapsedTools).not.toContain('meta_create_lookalike_audience');
      expect(collapsedTools).toContain('accounts_list');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
