import { describe, expect, it } from 'vitest';
import { AdportError, createContext, gtmTools } from '@adport/core';
import { GtmClient, GtmProvider } from '@adport/provider-gtm';
import { createMcpServer } from '../src/index.js';
import { connect } from './widget-harness.js';

describe('GTM hosted MCP surface', () => {
  it('preserves account-selection recovery instead of replacing it with a generic connection error', async () => {
    const runtime = await createContext({ providerModules: [] });
    runtime.registry.register(gtmTools({ read: async () => undefined, workspaceStatus: async () => undefined }));
    runtime.ctx.authorizeToolCall = () => { throw new AdportError('NOT_CONNECTED', 'Finish GTM account selection. No write was started.', { apply_state: 'NOT_STARTED', connection_recovery: { kind: 'account_selection' } }); };
    const server = createMcpServer({ runtime, productionOnly: true, scopes: ['tools:read', 'tools:write'], notConnectedMessage: 'Generic reconnect instructions' });
    const client = await connect(server);
    const result = await client.callTool({ name: 'gtm_publish_version', arguments: { account_id: '1', container_id: '2', version_id: '4', expected_fingerprint: 'reviewed', expected_live_version_id: '3', pending_operation_id: 'unused' } });
    expect(result.isError).toBe(true); expect(JSON.stringify(result)).toContain('Finish GTM account selection');
    expect(JSON.stringify(result)).toContain('NOT_STARTED'); expect(JSON.stringify(result)).not.toContain('Generic reconnect instructions');
  });
  it.each([['tools:read'], ['tools:read', 'tools:write']])('exposes the shared GTM tools with grant scopes %j', async (...scopes) => {
    const provider = new GtmProvider(new GtmClient({ clientId: 'test', clientSecret: 'test', refreshToken: 'test' },
      (() => { throw new Error('Unexpected provider request'); }) as typeof fetch));
    const runtime = await createContext({ providerModules: [{ provider, tools: gtmTools(provider) }] });
    const server = createMcpServer({ runtime, productionOnly: true, scopes });
    const client = await connect(server);
    const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith('gtm_'));
    expect(tools.some(tool => tool.name === 'gtm_get_installation_snippet')).toBe(true);
    expect(tools.some(tool => tool.name === 'gtm_publish_version')).toBe(scopes.includes('tools:write'));
    for (const tool of tools) {
      expect(tool.annotations?.openWorldHint).toBe(true);
      if (tool.annotations?.readOnlyHint) continue;
      expect(tool.annotations?.destructiveHint).toBe(true);
      expect(tool.inputSchema.properties).toHaveProperty('pending_operation_id');
    }
  });
});
