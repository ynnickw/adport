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
      expect(bootTools.length).toBeLessThanOrEqual(12);
      expect(bootTools).toEqual(expect.arrayContaining([
        'accounts_list', 'report', 'capabilities_list', 'campaigns_list', 'campaign_set_status', 'campaign_set_budget',
        'toolsets_list', 'toolset_enable', 'toolset_disable',
      ]));
      expect(bootTools).not.toContain('meta_create_lookalike_audience');
      expect(bootTools).not.toContain('google_create_experiment');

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
      expect(listUpdates.length).toBeGreaterThan(updatesBeforeEnable);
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
      expect(listUpdates.length).toBeGreaterThan(updatesBeforeDisable);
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
