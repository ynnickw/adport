import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { assembleRuntime } from '@adport/mcp';
import { createMockContext } from '../../core/test/fixtures/mock-provider.js';
import { buildProgram, type ProgramIO } from '../src/program.js';

vi.mock('@adport/mcp', async importOriginal => {
  const actual = await importOriginal<typeof import('@adport/mcp')>();
  return { ...actual, assembleRuntime: vi.fn(actual.assembleRuntime) };
});

let home: string;
let out: string[];
let err: string[];
let io: ProgramIO;

function run(...args: string[]) {
  const program = buildProgram(io);
  program.exitOverride();
  return program.parseAsync(['node', 'adport', ...args]);
}

function runWithFixture(...args: string[]) {
  vi.mocked(assembleRuntime).mockImplementationOnce(() => createMockContext());
  return run(...args);
}

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'adport-cli-test-'));
  process.env.ADPORT_HOME = home;
  delete process.env.ADPORT_DEMO;
  // Never let the developer's real provider env credentials leak into tests.
  for (const key of Object.keys(process.env)) {
    if (/^(GOOGLE_ADS_|META_|TIKTOK_|APPLE_ADS_|MICROSOFT_ADS_|REDDIT_ADS_)/.test(key)) delete process.env[key];
  }
  out = [];
  err = [];
  io = { out: (l) => out.push(l), err: (l) => err.push(l) };
});

afterEach(() => {
  delete process.env.ADPORT_HOME;
  delete process.env.ADPORT_DEMO;
  rmSync(home, { recursive: true, force: true });
});

describe('adport CLI', () => {
  it('rejects the Google-only Data Manager opt-in for other providers before connecting', async () => {
    await expect(run('connect', 'meta', '--data-manager', '--no-browser')).rejects.toThrow('only for Google');
  });
  it.each(['--pin-management', '--secret-pins', '--catalog-management'])('rejects the Pinterest-only %s option for other providers before connecting', async option => {
    await expect(run('connect', 'meta', option, '--no-browser')).rejects.toThrow('only for Pinterest');
  });
  it('requires real providers for account reads and rejects the retired flag', async () => {
    await run('tools', 'list', '--json');
    const tools = JSON.parse(out.join('\n')) as Array<{ name: string }>;
    expect(tools.some((tool) => tool.name.startsWith('mock_'))).toBe(false);
    await expect(run('accounts', '--json')).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
      message: expect.stringContaining('No ad providers are connected'),
    });
    await expect(run('--demo', 'accounts', '--json')).rejects.toMatchObject({ code: 'commander.unknownOption' });
  }, 20_000);

  it('lists tools as JSON', async () => {
    await run('tools', 'list', '--json');
    const tools = JSON.parse(out.join('\n')) as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toContain('accounts_list');
  });

  it('disconnects a provider locally without claiming provider-side revocation', async () => {
    const store = new CredentialStore();
    await store.set({ provider: 'google', source: 'byo', data: { refresh_token: 'local-test-token' } });
    await run('disconnect', 'google');
    expect(await store.get('google')).toBeUndefined();
    expect(out.join('\n')).toContain('Removed local google credentials');
    expect(out.join('\n')).toContain('Provider-side access was not revoked');
  });

  it('lists connected accounts', async () => {
    await runWithFixture('accounts', '--json');
    const accounts = JSON.parse(out.join('\n')) as Array<{ id: string }>;
    expect(accounts.map((a) => a.id)).toEqual(['mock-1', 'mock-2']);
  });

  it('runs a report with human table output', async () => {
    await runWithFixture('report', '--metrics', 'spend,clicks', '--range', 'last_7_days');
    expect(out.join('\n')).toContain('Brand Search');
  });

  it('runs the two-step write through tools run', async () => {
    await runWithFixture('tools', 'run', 'mock_set_budget', '--input', '{"account_id":"mock-1","campaign_id":"c1","daily_budget_micros":11000000}');
    const first = JSON.parse(out.join('\n')) as { status: string; pending_operation_id: string };
    expect(first.status).toBe('pending_validation');

    out = [];
    await runWithFixture(
      'tools',
      'run',
      'mock_set_budget',
      '--input',
      JSON.stringify({
        account_id: 'mock-1',
        campaign_id: 'c1',
        daily_budget_micros: 11_000_000,
        pending_operation_id: first.pending_operation_id,
      }),
    );
    const second = JSON.parse(out.join('\n')) as { status: string };
    expect(second.status).toBe('applied');
  });

  it('records and shows external-change audit notes', async () => {
    await run('audit', 'note', 'CPC ceiling set to 1.2M via direct API call', '--provider', 'google', '--account', '5511000001');
    expect(out).toContain('Noted.');
    out = [];
    await run('audit');
    const entry = JSON.parse(out.join('\n')) as { event: string; provider: string; summary: string };
    expect(entry.event).toBe('note');
    expect(entry.provider).toBe('google');
    expect(entry.summary).toContain('CPC ceiling');
  });

  it('exports the audit trail as JSON and JSONL', async () => {
    await run('audit', 'note', 'Export fixture', '--provider', 'mock', '--account', 'acct-1');

    out = [];
    await run('audit', 'export', '--format', 'json', '--limit', '10');
    expect(JSON.parse(out.join('\n'))).toEqual(
      expect.arrayContaining([expect.objectContaining({ event: 'note', summary: 'Export fixture' })]),
    );

    out = [];
    await run('audit', 'export', '--format', 'jsonl', '--limit', '10');
    expect(out.join('\n')).toContain('"summary":"Export fixture"');
  });

  it('runs the audit and lists + applies recommendations end-to-end', async () => {
    await runWithFixture('audit', 'run');
    expect(out.join('\n')).toContain('zero-conversion-spend:mock:mock-1:c4');

    out = [];
    await runWithFixture('recommendations', '--json');
    const findings = JSON.parse(out.join('\n')) as Array<{ id: string }>;
    const finding = findings.find((f) => f.id.startsWith('zero-conversion-spend'))!;

    out = [];
    await runWithFixture('recommendations', 'apply', finding.id);
    const first = JSON.parse(out.join('\n')) as { result: { status: string; pending_operation_id: string } };
    expect(first.result.status).toBe('pending_validation');

    out = [];
    await runWithFixture('recommendations', 'apply', finding.id, '--pending', first.result.pending_operation_id);
    const second = JSON.parse(out.join('\n')) as { result: { status: string } };
    expect(second.result.status).toBe('applied');
  });

  it('shows the policy with its source', async () => {
    await run('policy');
    const policy = JSON.parse(out.join('\n')) as { source: string; policy: { require_validation: boolean } };
    expect(policy.source).toBe('defaults');
    expect(policy.policy.require_validation).toBe(true);
  });
});
