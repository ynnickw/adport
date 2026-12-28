import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const fixture = new URL('../../apps/cloud/test/fixtures/hosted-tools.txt', import.meta.url);
const reads = new Set(['projects_list', 'accounts_list', 'report', 'analytics_goals', 'gsc_get_site', 'gtm_list_containers']);

export function compareCatalog(manifest, tools, { oauth, full }) {
  const expected = new Map();
  for (const line of manifest.trim().split(/\r?\n/)) {
    const [name, mode, providers] = line.split(' ');
    if ((full || mode === 'read') && (oauth || name !== 'projects_list')) {
      expected.set(name, { mode, providers: providers?.split(',') });
    }
  }
  const missing = new Set(expected.keys());
  const unexpected = [], schema = [], seen = new Set();
  for (const tool of tools) {
    const { name } = tool;
    if (typeof name !== 'string' || !/^[a-z0-9_]+$/.test(name) || seen.has(name)) throw new Error('Invalid catalog');
    seen.add(name);
    missing.delete(name);
    const spec = expected.get(name);
    if (!spec) { unexpected.push(name); continue; }
    const fields = tool.inputSchema?.properties;
    const mode = tool.annotations?.readOnlyHint ? 'read' : fields?.pending_operation_id ? 'guarded' : 'other';
    if (!fields || mode !== spec.mode || (mode === 'read' && fields.pending_operation_id)) schema.push({ name, issue: 'mode or input' });
    if (oauth && name !== 'projects_list' && fields?.project_id?.type !== 'string') schema.push({ name, issue: 'project_id' });
    if (spec.providers) {
      const values = fields?.provider?.enum;
      const absent = spec.providers.filter(id => !Array.isArray(values) || !values.includes(id));
      if (absent.length || values?.length !== spec.providers.length) schema.push({ name, issue: 'provider', absent });
    }
  }
  return { expected: expected.size, received: tools.length, missing: [...missing], unexpected, schema };
}

export function transport(token, request = fetch) {
  let id = 0;
  return async (method, params) => {
    const current = ++id;
    const response = await request('https://app.adport.dev/mcp', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json',
        accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: current, method, params }),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body = await response.json();
    if (body.jsonrpc !== '2.0' || body.id !== current || body.error || !body.result || body.result.isError) {
      throw new Error('MCP request failed');
    }
    return body.result;
  };
}

export async function check(rpc, manifest, { oauth, full = false, project, providers = [] }) {
  if (oauth !== Boolean(project) || providers.some(p => !/^[a-z0-9_]+$/.test(p))) throw new Error('Project scope mismatch');
  const tools = [], cursors = new Set();
  let cursor;
  do {
    const page = await rpc('tools/list', cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor != null && (!cursor || typeof cursor !== 'string' || cursors.has(cursor) || cursors.size >= 100)) throw new Error('Invalid pagination');
    cursors.add(cursor);
  } while (cursor);
  const catalog = compareCatalog(manifest, tools, { oauth, full });
  const checks = [];
  const scope = oauth ? { project_id: project } : {};
  async function call(name, args) {
    const tool = tools.find(t => t.name === name);
    if (!reads.has(name) || tool?.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint ||
        (args.provider && tool.inputSchema?.properties?.provider?.enum && !tool.inputSchema.properties.provider.enum.includes(args.provider)) ||
        catalog.schema.some(s => s.name === name && s.issue !== 'provider')) throw new Error('Unavailable read');
    const result = await rpc('tools/call', { name, arguments: args });
    if (result.isError || result.structuredContent?.errors?.length || (!result.structuredContent && !result.content?.length)) throw new Error('Read failed');
    return result.structuredContent;
  }
  if (oauth) {
    const data = await call('projects_list', {});
    if (!data?.projects?.some(p => p.id === project)) throw new Error('Unauthorized project');
  }
  for (const provider of new Set(providers)) {
    let accounts;
    try {
      accounts = (await call('accounts_list', { ...scope, provider })).accounts;
      if (!Array.isArray(accounts) || !accounts.length ||
          accounts.some(a => a.provider !== provider || typeof a.id !== 'string' || !a.id)) throw new Error();
    } catch {
      checks.push({ provider, tool: 'accounts_list', ok: false });
      continue;
    }
    for (const { id } of accounts) {
      const name = provider === 'gtm' ? 'gtm_list_containers' : provider === 'gsc' ? 'gsc_get_site'
        : ['ga4', 'posthog', 'matomo'].includes(provider) ? 'analytics_goals' : 'report';
      const args = name === 'report' ? { provider, account_ids: [id], date_range: 'yesterday', level: 'account', limit: 1 }
        : { account_id: id, ...(name === 'analytics_goals' ? { provider } : {}) };
      try {
        const data = await call(name, { ...args, ...scope });
        if (name === 'report' && !Array.isArray(data?.rows)) throw new Error();
        if (name === 'analytics_goals' && !Array.isArray(data?.goals)) throw new Error();
        checks.push({ provider, tool: name, ok: true });
      } catch {
        checks.push({ provider, tool: name, ok: false });
      }
    }
  }
  return { catalog, checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: {
      project: { type: 'string' }, provider: { type: 'string', multiple: true }, full: { type: 'boolean' },
    } });
    const { ADPORT_API_KEY: key, ADPORT_MCP_ACCESS_TOKEN: token } = process.env;
    if (Boolean(key) === Boolean(token) || Boolean(token) !== Boolean(values.project) ||
        (key && !key.startsWith('adp_')) || token?.startsWith('adp_')) {
      throw new Error('Invalid authorization');
    }
    const result = await check(transport(token || key), await readFile(fixture, 'utf8'), {
      oauth: Boolean(token), project: values.project, providers: values.provider, full: values.full,
    });
    console.log(JSON.stringify(result, null, 2));
    const { missing, unexpected, schema } = result.catalog;
    if (missing.length || unexpected.length || schema.length || result.checks.some(c => !c.ok)) process.exitCode = 1;
  } catch (error) {
    console.error(/^HTTP \d{3}$/.test(error.message) ? error.message :
      'Hosted MCP check failed. Verify the credential, project, scopes and MCP response.');
    process.exitCode = 2;
  }
}
