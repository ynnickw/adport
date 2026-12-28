import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type AdProvider, type MediaLibrary } from '@adport/core';
import { afterEach } from 'vitest';

type Row = Record<string, any>;
export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export const MARY = sha('mary@example.com');
export const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) };
export const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

/** Uses the shared tool the way an assistant does: preview first, then apply with the ID. */
export async function uploads(provider: AdProvider, account: string, csv: string) {
  const dir = await mkdtemp(join(tmpdir(), 'adport-lists-'));
  dirs.push(dir);
  const media = { read: async () => ({ bytes: new TextEncoder().encode(csv) }) } as unknown as MediaLibrary;
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: [] }] });
  const call = (input: Row) => runtime.registry.call('customer_list_upload', { provider: provider.id, account_id: account, ...input }, runtime.ctx) as Promise<Row>;
  return { preview: call, apply: async (input: Row) => call({ ...input, pending_operation_id: (await call(input)).pending_operation_id }) };
}
