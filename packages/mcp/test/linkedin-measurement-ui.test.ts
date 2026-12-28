import { describe, expect, it, vi } from 'vitest';
import { LinkedInAdsClient, LinkedInAdsProvider, linkedinTools } from '@adport/provider-linkedin';
import { structuredResult } from '../src/ui/index.js';
import { connectedCards } from './connected-cards.js';
import { openCard } from './widget-harness.js';

describe('LinkedIn measurement record widgets', () => {
  it('renders an actionable account-bound tag review from the actual guarded SDK preview without writing to LinkedIn', async () => {
    const account = '551000001', requests: string[] = [];
    const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'synthetic-only' }, async (url, init) => {
      requests.push(init?.method ?? 'GET');
      if (init?.method && init.method !== 'GET') throw new Error('Preview must not mutate LinkedIn');
      return new URL(String(url)).pathname === `/rest/adAccounts/${account}`
        ? Response.json({ id: Number(account), name: 'QA', currency: 'EUR', status: 'DRAFT' })
        : Response.json({ elements: [] });
    }));
    const { host, pending, callTool, mount } = await connectedCards({ provider, tools: linkedinTools(provider) }, { projectRouting: false });
    const baseline = await provider.measurement.insightTags(account);
    const args = { account_id: account, expected_account_hash: baseline.account_snapshot_hash };
    const result = await host.callTool({ name: 'linkedin_create_insight_tag', arguments: args });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ status: 'pending_validation', applied: false, preview: { review: {
      provider: 'linkedin', accountId: account, kind: 'create',
      fields: [{ label: 'Account', after: account }, { label: 'First-party tracking (native default)', after: true }],
    } }, _adport: { approval: { arguments: args }, capabilities: { can_write: true } } });
    const pendingId = (result.structuredContent as Record<string, unknown>).pending_operation_id as string;
    expect((await pending.get(pendingId))?.preview.review?.fields).toHaveLength(2);
    const main = mount(result);
    expect(main.textContent).toContain('First-party tracking (native default)');
    expect(main.textContent).toContain(account);
    expect(main.querySelector('[data-approve]')?.textContent).toBe('Hold to apply');
    expect(main.textContent).not.toContain('No change details were returned');
    expect(callTool).not.toHaveBeenCalled();
    expect(requests.every(method => method === 'GET')).toBe(true);
  });
  it('keeps a name-only edit review actionable and shows the observed old name', async () => {
    const account = '551000001', conversion = '1001';
    const requests: string[] = [];
    const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'synthetic-only' }, async (url, init) => {
      requests.push(init?.method ?? 'GET');
      if (init?.method && init.method !== 'GET') throw new Error('Preview must not mutate LinkedIn');
      return new URL(String(url)).pathname === `/rest/adAccounts/${account}`
        ? Response.json({ id: Number(account), name: 'QA', currency: 'EUR', status: 'DRAFT' })
        : Response.json({ id: Number(conversion), account: `urn:li:sponsoredAccount:${account}`, name: 'Original QA rule', type: 'LEAD', enabled: false });
    }));
    const { host, callTool, mount } = await connectedCards({ provider, tools: linkedinTools(provider) }, { projectRouting: false });
    const baseline = await provider.measurement.getConversion(account, conversion);
    const result = await host.callTool({ name: 'linkedin_update_conversion', arguments: { account_id: account, conversion_id: conversion, expected_snapshot_hash: baseline.conversion.snapshot_hash, name: 'Renamed QA rule' } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ status: 'pending_validation', applied: false, preview: { review: {
      subject: 'Original QA rule', fields: [{ label: 'Name', before: 'Original QA rule', after: 'Renamed QA rule' }],
    } } });
    const main = mount(result);
    expect(main.querySelector('.review-before')?.textContent).toBe('Original QA rule');
    expect(main.querySelector('.review-after')?.textContent).toBe('Renamed QA rule');
    expect(main.querySelector('[data-approve]')?.textContent).toBe('Hold to apply');
    expect(callTool).not.toHaveBeenCalled(); expect(requests.every(method => method === 'GET')).toBe(true);
  });
  it('renders real configuration data without fetching a native tracking pixel or executing tag code', async () => {
    const account = '551000001', conversion = '1001', calls: string[] = [];
    const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'synthetic-only' }, async url => {
      const path = new URL(String(url)).pathname; calls.push(path);
      if (path === `/rest/adAccounts/${account}`) return Response.json({ id: Number(account), name: 'QA account', currency: 'EUR', status: 'DRAFT' });
      if (path === `/rest/conversions/${conversion}`) return Response.json({ id: Number(conversion), account: `urn:li:sponsoredAccount:${account}`, name: 'QA <literal> rule', type: 'LEAD', enabled: false, postClickAttributionWindowSize: 30, viewThroughAttributionWindowSize: 7, value: { amount: '1.234567890123', currencyCode: 'EUR' }, imagePixelTag: '<img src="https://px.ads.linkedin.com/collect/?pid=synthetic" onerror="throw 1">' });
      if (path === '/rest/insightTags') return Response.json({ elements: [{ id: 3001, sponsoredAccounts: [`urn:li:sponsoredAccount:${account}`], firstPartyTrackingEnabled: true, tag: '<script>throw new Error("executed")</script>' }] });
      throw new Error('Unexpected request');
    }));
    for (const [tool, data] of [
      ['linkedin_get_conversion', await provider.measurement.getConversion(account, conversion)],
      ['linkedin_insight_tags', await provider.measurement.insightTags(account)],
    ] as const) {
      const callTool = vi.fn(), result = structuredResult(tool, 'records', data, undefined, { project_id: 'b310e750-d001-4427-8184-09bd05920e01' }, { can_write: false }, undefined, undefined, { provider: 'linkedin', accountId: account });
      const main = openCard({ structuredContent: result }, callTool).document.querySelector('main')!;
      expect(main.querySelectorAll('article')).toHaveLength(1);
      expect(main.querySelector('img,script,iframe,input,button,form')).toBeNull();
      expect(callTool).not.toHaveBeenCalled();
      if (tool === 'linkedin_get_conversion') { expect(main.textContent).toContain('QA <literal> rule'); expect(main.textContent).toContain('Disabled'); expect(main.textContent).toContain('1.234567890123 EUR'); }
    }
    expect(calls.every(path => path.startsWith('/rest/'))).toBe(true);
  });
  it('returns SDK-valid measurement outputs with the existing read-only host capability', async () => {
    const account = '551000001', provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'synthetic-only' }, async url => new URL(String(url)).pathname === `/rest/adAccounts/${account}` ? Response.json({ id: Number(account), name: 'QA', currency: 'EUR', status: 'DRAFT' }) : Response.json({ elements: [], paging: { start: 0, count: 50, total: 0 } })));
    const { host } = await connectedCards({ provider, tools: linkedinTools(provider) }, { projectRouting: false, scopes: ['tools:read'] }
);
    const tools = (await host.listTools()).tools;
    for (const name of ['linkedin_insight_tags', 'linkedin_conversions']) {
      expect(tools.find(tool => tool.name === name)?.outputSchema).toMatchObject({ type: 'object', properties: { elements: { type: 'array', items: { properties: { id: { type: 'string' } } } } } });
      const result = await host.callTool({ name, arguments: { account_id: account } });
      expect(result.isError).not.toBe(true); expect(result.structuredContent).toMatchObject({ account_id: account, elements: [], _adport: { view: 'records', capabilities: { can_write: false } } });
    }
  });
});
