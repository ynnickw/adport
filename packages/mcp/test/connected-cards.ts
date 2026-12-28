import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import { AuditLog, createContext, DEFAULT_POLICY, PendingStore, PolicyEngine, withProjectRouting, type CreateContextOptions, type ProviderModule } from '@adport/core';
import { createMcpServer } from '../src/index.js';
import { connect, openCard } from './widget-harness.js';

export const project = 'b310e750-d001-4427-8184-09bd05920e01';

interface CardOptions extends Pick<CreateContextOptions, 'media' | 'authorizeToolCall'> {
  bridge?: 'openai' | 'mcp';
  /** False for a local runtime without projects. */
  projectRouting?: boolean;
  scopes?: string[];
  /** Arguments that `call` adds to every tool call. */
  scope?: Record<string, unknown>;
  /** Text that no tool result may contain. */
  privateText?: string;
}

export async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'adport-cards-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Connects cards to the real registry, policy engine and MCP SDK transport until the test ends. */
export async function connectedCards(module: ProviderModule, options: CardOptions = {}) {
  const { bridge, projectRouting = true, scopes = ['tools:read', 'tools:write'], scope, privateText, ...context } = options;
  const dir = await tempDir();
  const pending = new PendingStore(join(dir, 'pending'));
  const base = await createContext({ ...context, engine: new PolicyEngine(DEFAULT_POLICY, pending, new AuditLog(join(dir, 'audit'))), providerModules: [module] });
  const runtime = !projectRouting ? base : withProjectRouting(base, {
    list: async () => [{ id: project, name: 'Adport', organization_name: 'QA', role: 'owner', providers: [module.provider.id] }],
    resolve: async id => {
      expect(id).toBe(project);
      return base;
    },
  });
  const connectAs = (granted: string[]) => connect(createMcpServer({ runtime, scopes: granted }));
  const host = await connectAs(scopes);
  await host.listTools(); // The client checks results against output schemas only after listing.
  const results = new Map<string, any>();
  const notifications: Record<string, any>[] = [];
  const request = async (name: string, args: Record<string, unknown>) => {
    const result = await host.callTool({ name, arguments: args });
    if (privateText) expect(JSON.stringify(result)).not.toContain(privateText);
    return result;
  };
  /** The agent's tool call, which must succeed. */
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await request(name, { ...scope, ...args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return result;
  };
  /** The card's own tool call, passed on unchanged. `results` keeps the last result of each tool. */
  const callTool = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (projectRouting) expect(args.project_id).toBe(project);
    const result = await request(name, args);
    results.set(name, result);
    return result;
  });
  const mount = (result: unknown) => openCard(result, callTool, bridge, notifications).document.querySelector('main')!;
  return { host, pending, connectAs, call, callTool, results, notifications, mount };
}
