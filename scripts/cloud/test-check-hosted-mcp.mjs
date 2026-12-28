import assert from 'node:assert/strict';
import test from 'node:test';
import { check, compareCatalog, transport } from './check-hosted-mcp.mjs';

const manifest = 'projects_list read\naccounts_list read\nreport read\nanalytics_goals read ga4,posthog\nchange guarded google';
const tool = (name, fields = {}) => ({
  name, annotations: { readOnlyHint: name !== 'change' },
  inputSchema: { properties: { project_id: { type: 'string' }, ...fields } },
});
const tools = [tool('projects_list'), tool('accounts_list'), tool('report'),
  tool('analytics_goals', { provider: { enum: ['posthog', 'ga4'] } }),
  tool('change', { pending_operation_id: {}, provider: { enum: ['google'] } })];

test('full, read-only and single-project manifests have distinct expectations', () => {
  for (const [oauth, full, list] of [[true, true, tools], [true, false, tools.slice(0, 4)], [false, false, tools.slice(1, 4)]]) {
    assert.deepEqual(compareCatalog(manifest, list, { oauth, full }),
      { expected: list.length, received: list.length, missing: [], unexpected: [], schema: [] });
  }
});

test('catches replacements, permission drift, missing routing and narrowed provider enums', () => {
  const result = compareCatalog(manifest, [tools[0], tool('extra'),
    { ...tool('report', { project_id: undefined }), annotations: {} },
    tool('analytics_goals', { provider: { enum: ['ga4'] } })], { oauth: true });
  assert.deepEqual(result.missing, ['accounts_list']);
  assert.deepEqual(result.unexpected, ['extra']);
  assert.deepEqual(result.schema.map(s => s.issue), ['mode or input', 'project_id', 'provider']);
  assert.deepEqual(result.schema.at(-1).absent, ['posthog']);
  assert.throws(() => compareCatalog(manifest, [tools[0], tools[0]], { oauth: true }));
});

test('paginates and sends only explicitly selected project, provider and account reads', async () => {
  const calls = [];
  const result = await check(async (method, params) => {
    if (method === 'tools/list') return params.cursor ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: 'two' };
    calls.push(params);
    if (params.name === 'projects_list') return { structuredContent: { projects: [{ id: 'chosen' }] } };
    if (params.name === 'accounts_list') return { structuredContent: { accounts: [{ id: 'one', provider: params.arguments.provider }] } };
    return { structuredContent: { rows: [], goals: [] } };
  }, manifest, { oauth: true, project: 'chosen', full: true, providers: ['ga4', 'google', 'ga4'] });
  assert.deepEqual(calls.map(c => c.name), ['projects_list', 'accounts_list', 'analytics_goals', 'accounts_list', 'report']);
  assert.ok(calls.slice(1).every(c => c.arguments.project_id === 'chosen'));
  assert.deepEqual(calls.at(-1).arguments.account_ids, ['one']);
  assert.ok(result.checks.every(c => c.ok));
});

test('rejects unauthorized projects and looping cursors before touching accounts', async () => {
  const options = { oauth: true, project: 'other', providers: ['google'] };
  await assert.rejects(check(async (method, params) => {
    if (method === 'tools/list') return { tools };
    assert.equal(params.name, 'projects_list');
    return { structuredContent: { projects: [{ id: 'chosen' }] } };
  }, manifest, options), /Unauthorized/);
  await assert.rejects(check(async () => ({ tools: [], nextCursor: 'again' }), manifest, options), /pagination/);
});

test('narrow keys, wrong-provider accounts, partial errors and failed reports never pass silently', async () => {
  for (const scenario of ['missing', 'wrong', 'partial', 'failure', 'unsafe']) {
    let reports = 0;
    const result = await check(async (method, params) => {
      if (method === 'tools/list') return { tools: [tools[1], ...(scenario === 'missing' ? [] :
        [scenario === 'unsafe' ? { ...tools[2], annotations: {} } : tools[2]])] };
      assert.ok(!('project_id' in params.arguments));
      if (params.name === 'accounts_list') return { structuredContent: {
        accounts: [{ id: 'one', provider: scenario === 'wrong' ? 'meta' : 'google' }],
        errors: scenario === 'partial' ? ['private'] : [],
      } };
      reports++;
      return { isError: true, content: [{ text: 'private' }] };
    }, manifest, { oauth: false, providers: ['google'] });
    assert.equal(reports, scenario === 'failure' ? 1 : 0);
    assert.equal(result.checks[0].ok, false);
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});

test('pins hosted endpoint, rejects redirects, HTTP errors, RPC errors and mismatched ids', async () => {
  for (const body of [null, { error: { message: 'private' } }, { id: 2, result: {} }, { result: { isError: true } }]) {
    const rpc = transport('private', async (url, init) => {
      assert.equal(url, 'https://app.adport.dev/mcp');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Bearer private');
      return body ? Response.json({ jsonrpc: '2.0', id: 1, ...body }) : new Response('private', { status: 401 });
    });
    await assert.rejects(rpc('tools/list', {}), body ? /^Error: MCP request failed$/ : /^Error: HTTP 401$/);
  }
});

test('does not probe a provider removed from the selected analytics schema', async () => {
  const calls = [];
  const result = await check(async (method, params) => {
    if (method === 'tools/list') return { tools: [tools[1], tool('analytics_goals', { provider: { enum: ['ga4'] } })] };
    calls.push(params.name);
    return { structuredContent: { accounts: [{ provider: 'posthog', id: 'one' }] } };
  }, manifest, { oauth: false, providers: ['posthog'] });
  assert.deepEqual(calls, ['accounts_list']);
  assert.deepEqual(result.checks, [{ provider: 'posthog', tool: 'analytics_goals', ok: false }]);
});
