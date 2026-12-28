import 'server-only';
import { isIP } from 'node:net';
import { Agent, fetch } from 'undici';
import { z } from 'zod';
import { canonicalAccountId, type BriefObjective, type BriefView, type Creative } from '@adport/core';
import { publicLookup } from '../public-lookup';
import { withinReadDeadline } from '../read-deadline';
import { createTenantRuntime } from '../runtime/runtime';
import { availableAccounts } from '../monitoring/store';
import { providerLabel } from '../connections/providers';
import { readBrief } from './store';

export const generationInput = z.strictObject({
  website: z.string().trim().max(1000).optional(), material: z.string().trim().max(12000).optional(),
});
type Source = { label: string; observation: string; checkTracking?: string };
const dispatcher = new Agent({ connect: { lookup: publicLookup }, maxResponseSize: 256_000 });

/** Only fetch the explicitly supplied site. Never follow ad links or redirects,
 * use browser credentials, or pass document text to an execution tool. */
export async function websiteSummary(input: string) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.includes('.') ||
    isIP(url.hostname.replace(/^\[|\]$/g, '')) || url.hostname.endsWith('.')) throw Error('Use a public HTTPS page.');
  url.hash = ''; url.search = '';
  const response = await fetch(url, { dispatcher, redirect: 'error', signal: AbortSignal.timeout(6000), headers: { 'accept-encoding': 'identity' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html') || response.headers.has('content-encoding')) {
    await response.body?.cancel();
    throw Error('Page unavailable');
  }
  const page = await response.text();
  const title = /<title\b[^>]*>([^<]{1,300})</i.exec(page)?.[1];
  const description = /<meta\s+name=["']description["']\s+content=["']([^"']{1,500})/i.exec(page)?.[1];
  const observation = [title, description].filter(Boolean).join(' · ').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
  if (!observation) throw Error('No title or description');
  return { label: url.href, observation };
}

export function propose(brief: BriefView, sources: Source[], gaps: string[], campaigns: string[]) {
  const text = sources.map(row => row.observation).join('\n');
  const outcome = /\b(first[- ]time (buyers|purchasers)|new (paying )?customers|first purchase)\b/i.test(text) ? 'paying_customers'
    : /\bqualified leads?\b/i.test(text) ? 'qualified_leads' : /\bmarket validation\b/i.test(text) ? 'market_validation'
    : /\bacquisition payback\b/i.test(text) ? 'acquisition_payback' : /\bprofitable revenue\b/i.test(text) ? 'profitable_revenue' : undefined;
  const objective: BriefObjective | null = brief.objective ?? (outcome ? { outcome } : null);
  const business = sources.find(row => row.label === 'Client material' || row.label.startsWith('https://') || row.label.startsWith('Ad ·'));
  const focus = [...new Set(campaigns)].slice(0, 3);
  const checkTracking = sources.find(row => row.checkTracking)?.checkTracking;
  const check = checkTracking ? 'Check tracking for ' + checkTracking.slice(0, 155) + ' before judging spend without reported conversions'
    : sources.some(row => row.label.startsWith('Performance')) ? 'Check which reported conversions match the business objective' : undefined;
  const about = brief.about || (business ? business.observation.slice(0, 600) : focus.length ? 'Campaign themes include ' + focus.join(', ') + '.' : '');
  const priorities = brief.priorities?.length ? brief.priorities : [
    ...focus.slice(0, 2).map(name => 'Review results for ' + name.slice(0, 180)),
    ...(check ? [check] : []),
  ];
  return { revision: brief.revision, about, guidance: brief.guidance ?? '', objective, priorities, sources, gaps };
}

export async function generateBrief(projectId: string, input: z.infer<typeof generationInput>) {
  const [brief, accounts] = await Promise.all([readBrief(projectId), availableAccounts(projectId)]);
  const sources: Source[] = [], gaps: string[] = [], campaigns: string[] = [];
  if (input.material) sources.push({ label: 'Client material', observation: input.material });
  if (input.website) try { sources.push(await websiteSummary(input.website)); }
  catch { gaps.push('Could not read the page. Use its final public HTTPS address or paste an excerpt.'); }
  if (!accounts.length) gaps.push('No enabled ad accounts. You can still draft from your site or client material.');
  if (accounts.length > 4) gaps.push('Sampled the first four enabled accounts. Ask your assistant about the rest.');
  if (accounts.length) {
    const runtime = await createTenantRuntime({ organizationId: projectId, scopes: ['tools:read'] }, { surface: 'dashboard' }).catch(() => null);
    const start = new Date(Date.parse(brief.today) - 28 * 86400000).toISOString().slice(0, 10);
    const end = new Date(Date.parse(brief.today) - 86400000).toISOString().slice(0, 10);
    for (const account of accounts.slice(0, 4)) {
      const { provider, accountId, name, currency } = account;
      const label = providerLabel(provider) + ' · ' + name;
      sources.push({ label, observation: 'Enabled account ' + accountId + (currency ? ' · ' + currency : '') });
      if (!runtime || !runtime.ctx.providers.list().some(item => item.id === provider)) { gaps.push(label + ' could not be read.'); continue; }
      const args = { provider, account_id: accountId, limit: 5 };
      const same = (id: string) => canonicalAccountId(provider, id) === canonicalAccountId(provider, accountId);
      const [list, ads, report] = await Promise.allSettled([
        withinReadDeadline(runtime.registry.call('campaigns_list', args, runtime.ctx) as Promise<{ campaigns: { name: string | null; id: string; status: string | null }[] }>, 10000),
        withinReadDeadline(runtime.registry.call('ads_list', { ...args, include_creatives: true }, runtime.ctx) as Promise<{ creatives?: Creative[] }>, 10000),
        withinReadDeadline(Promise.resolve().then(() => runtime.ctx.providers.get(provider).report({ level: 'campaign', metrics: ['spend', 'conversions'], accountIds: [accountId], dateRange: { start, end }, limit: 25 })), 10000),
      ]);
      if (list.status === 'fulfilled' && list.value.campaigns.length) {
        for (const campaign of list.value.campaigns.slice(0, 5)) {
          if (campaign.name) campaigns.push(campaign.name.slice(0, 180));
          sources.push({ label: 'Campaign · ' + label, observation: [campaign.name, campaign.id, campaign.status].filter(Boolean).join(' · ').slice(0, 300) });
        }
      } else gaps.push(label + ' · No campaign sample available.');
      const creatives = ads.status === 'fulfilled' ? ads.value.creatives?.filter(ad => ad.provider === provider && same(ad.account_id)) : [];
      if (creatives?.length) for (const ad of creatives.slice(0, 2)) sources.push({ label: 'Ad · ' + label + ' · ' + ad.id,
        observation: [...ad.headlines, ...ad.descriptions, ...ad.landing_urls.map(link => link.split(/[?#]/)[0])].join(' · ').slice(0, 500) || ad.name });
      else gaps.push(label + ' · Ad copy or destinations unavailable. Some platforms require a campaign or ad group.');
      const rows = report.status === 'fulfilled' ? report.value.rows.filter(row => row.provider === provider && same(row.accountId)) : [];
      if (rows.length) for (const row of rows.slice(0, 3)) {
        if (row.entity.name) campaigns.push(row.entity.name.slice(0, 180));
        sources.push({ label: 'Performance · ' + label + ' · ' + start + ' to ' + end,
          ...((row.metrics.spend ?? 0) > 0 && row.metrics.conversions === 0 ? { checkTracking: row.entity.name || row.entity.id } : {}),
          observation: [row.entity.name, row.metrics.spend != null && 'Spend ' + row.metrics.spend + ' ' + (row.currency ?? currency ?? 'currency unknown'),
            row.metrics.conversions != null && row.metrics.conversions + ' reported conversions'].filter(Boolean).join(' · ') });
      } else gaps.push(label + ' · No performance sample for the last 28 complete days.');
    }
  }
  return propose(brief, sources, gaps, campaigns);
}
