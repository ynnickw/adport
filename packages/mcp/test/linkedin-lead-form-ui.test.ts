import { describe, expect, it } from 'vitest';
import { LinkedInAdsClient, LinkedInAdsProvider, linkedinTools } from '@adport/provider-linkedin';
import { connectedCards } from './connected-cards.js';

describe('LinkedIn native lead form widgets', () => {
  it('returns SDK-valid exact IDs and scoped paging, then renders a safe configuration card and name-only review', async () => {
    const account = '551000001', formId = '6755260984438374401', calls: string[] = [];
    const rawForm = `{"id":${formId},"owner":{"sponsoredAccount":"urn:li:sponsoredAccount:${account}"},"creationLocale":{"country":"US","language":"en"},"name":"QA <literal> form","state":"DRAFT","hiddenFields":[],"content":{"headline":{"localized":{"en_US":"<img src=https://unexpected.invalid/pixel>"}},"questions":[],"legalInfo":{}}}`;
    const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'synthetic-only' }, async (url, init) => {
      const target = new URL(String(url)); calls.push(`${init?.method ?? 'GET'} ${target.pathname}`);
      if (init?.method && init.method !== 'GET') throw new Error('Widget preview must not write');
      if (target.pathname === `/rest/adAccounts/${account}`) return Response.json({ id: Number(account), name: 'QA', currency: 'USD', status: 'DRAFT' });
      if (target.pathname === '/rest/leadForms') return new Response(`{"elements":[${rawForm}],"paging":{"start":0,"count":1,"total":2,"links":[]}}`, { headers: { 'content-type': 'application/json' } });
      if (target.pathname === `/rest/leadForms/${formId}`) return new Response(rawForm, { headers: { 'content-type': 'application/json' } });
      throw new Error('Unexpected resource');
    }));
    const { host, callTool, mount } = await connectedCards({ provider, tools: linkedinTools(provider) }, { projectRouting: false });
    const tools = (await host.listTools()).tools;
    expect(tools.find(tool => tool.name === 'linkedin_get_lead_form')?.outputSchema).toMatchObject({ type: 'object', properties: { form: { properties: { id: { type: 'string' } } } } });
    const list = await host.callTool({ name: 'linkedin_lead_forms', arguments: { account_id: account, count: 1 } });
    expect(list.isError).not.toBe(true);
    expect(list.structuredContent).toMatchObject({ elements: [{ id: formId }], next_start: 1, _adport: { view: 'records', next: { arguments: { account_id: account, start: 1, count: 1 } } } });
    const baseline = await provider.leadForms.get(account, formId);
    const preview = await host.callTool({ name: 'linkedin_update_lead_form', arguments: { account_id: account, form_id: formId, expected_snapshot_hash: baseline.form.snapshot_hash, name: 'Renamed QA form' } });
    expect(preview.isError).not.toBe(true);
    expect(preview.structuredContent).toMatchObject({ status: 'pending_validation', applied: false, preview: { review: { fields: [{ label: 'Name', before: 'QA <literal> form', after: 'Renamed QA form' }] } } });
    for (const [result, operation] of [[list, false], [preview, true]] as const) {
      const main = mount(result);
      expect(main.textContent).toContain('QA <literal> form'); expect(main.querySelector('img,script,iframe,input,form')).toBeNull();
      if (operation) { expect(main.querySelector('.review-before')?.textContent).toBe('QA <literal> form'); expect(main.querySelector('.review-after')?.textContent).toBe('Renamed QA form'); expect(main.querySelector('[data-approve]')?.textContent).toBe('Hold to apply'); }
      else expect(main.querySelectorAll('article')).toHaveLength(1);
    }
    expect(callTool).not.toHaveBeenCalled(); expect(calls.every(call => call.startsWith('GET /rest/'))).toBe(true);
  });
});
