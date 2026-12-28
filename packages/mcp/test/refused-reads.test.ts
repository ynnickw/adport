import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '@adport/core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { providerModules } from './provider-fixtures.js';

type Schema = { type?: string; const?: unknown; enum?: unknown[]; anyOf?: Schema[]; oneOf?: Schema[]; pattern?: string; format?: string; minLength?: number; maxLength?: number; minimum?: number; exclusiveMinimum?: number; items?: Schema; minItems?: number; properties?: Record<string, Schema>; required?: string[] };
const texts = ['1234567890', '1', 'a', 'example', '2026-12-01', '2026-12', '2026-12-01T00:00:00Z', '2026-12-01 00:00:00', 'a'.repeat(64), 'https://example.com/', '00000000-0000-4000-8000-000000000000', 'DE', 'EUR', 'de', 'en_US', 't2_abc', 'urn:li:sponsoredAccount:1', 'urn:li:sponsoredCampaign:1'];
/** Smallest input that fits a tool's schema. Tools with rules a schema cannot express are skipped. */
function sample(schema: Schema): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const variant = schema.anyOf ?? schema.oneOf;
  if (variant) return sample(variant[0]!);
  if (schema.type === 'object') return Object.fromEntries((schema.required ?? []).map(key => [key, sample(schema.properties?.[key] ?? {})]));
  if (schema.type === 'array') return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => sample(schema.items ?? {}));
  if (schema.type === 'integer' || schema.type === 'number') return Math.max(1, schema.minimum ?? 1, (schema.exclusiveMinimum ?? 0) + 1);
  if (schema.type === 'boolean') return true;
  if (schema.format === 'uri') return 'https://example.com/';
  return texts.find(text => text.length >= (schema.minLength ?? 0) && text.length <= (schema.maxLength ?? Infinity) && (!schema.pattern || new RegExp(schema.pattern, 'u').test(text))) ?? 'example';
}

const home = mkdtempSync(join(tmpdir(), 'adport-refused-reads-')), previous = process.env.ADPORT_HOME;
let refused = 0, noAnswer: (() => Response) | undefined;
beforeAll(() => {
  process.env.ADPORT_HOME = home;
  // Clients keep the fetch they are created with. Sign-in works, everything else is refused.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (/token/i.test(url.pathname)) return Response.json({ access_token: 'x', refresh_token: 'x', expires_in: 3600, token_type: 'bearer', scope: '' });
    refused++;
    if (!init?.signal) throw new Error('This request has no time limit');
    if (noAnswer) return noAnswer();
    return url.hostname === 'business-api.tiktok.com' ? Response.json({ code: 40001, message: 'No permission', request_id: 'qa' }) : Response.json({ message: 'No permission' }, { status: 403 });
  });
});
afterAll(() => { vi.unstubAllGlobals(); if (previous === undefined) delete process.env.ADPORT_HOME; else process.env.ADPORT_HOME = previous; rmSync(home, { recursive: true, force: true }); });

/** Runs every read once that a sample input fits, and returns the platforms whose read failed and the errors that `isWrong` picks. */
async function failedReads(isWrong: (error: Error) => boolean) {
  const { ctx, registry } = await createContext({ providerModules: providerModules() });
  // Shared tools call the same platform clients, so only each platform's own tools are listed here.
  const reads = registry.list().filter(tool => tool.annotations.readOnly && !['core', 'audit', 'campaigns'].includes(tool.namespace));
  const wrong: string[] = [], checked = new Set<string>();
  for (const tool of reads) {
    const parsed = tool.input.safeParse(sample(z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Schema));
    if (!parsed.success) continue;
    const before = refused, error = await tool.handler(parsed.data as never, ctx).then(() => undefined, (caught: Error) => caught);
    if (!error || refused === before) continue;
    checked.add(tool.namespace);
    if (isWrong(error)) wrong.push(`${tool.name}: ${error.message}`);
  }
  expect([...checked].sort(), 'every platform needs at least one failed read').toEqual([...new Set(reads.map(tool => tool.namespace))].sort());
  return wrong;
}

it('never describes a refused read as an uncertain change, on any platform', async () => {
  expect(await failedReads(error => /unconfirmed|reconcile/i.test(error.message))).toEqual([]);
});

it.each<[string, () => Response]>([
  ['cannot connect', () => { throw new TypeError('fetch failed'); }],
  ['takes too long', () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }],
  ['breaks off', () => new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('{"data":[')); }, pull(stream) { stream.error(new TypeError('terminated')); } }))],
  ['gets a web page', () => new Response('<html>Sign in to this network</html>')],
])('says on every platform that a read got no answer when it %s', async (_what, answer) => {
  noAnswer = answer;
  // Matomo runs on the user's own server, so its errors name the setting to check.
  expect(await failedReads(error => !/Matomo/.test(error.message) && !/^[\w ]+ did not answer\. .* Try again in a few minutes\.$/.test(error.message))).toEqual([]);
});
