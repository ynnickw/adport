import 'server-only';
import { approvesInDashboard, type BriefNoteAddInput, type BriefNoteView, type BriefRulesSaveInput, type BriefSaveInput, type BriefView } from '@adport/core';
import { db } from '../db';
import { getOrganizationPolicy } from '../repository';
import type { TenantPrincipal } from '../types';
import type { AvailableAccount } from '../monitoring/store';
import { readerSummary } from './reads';
import { authority, pauseAccounts, protectedAccount } from './authority';

type Version = { revision: number; changedAt: Date; author: string | null } & (
  { section: 'brief'; snapshot: Omit<BriefSaveInput, 'revision'> } |
  { section: 'rules'; snapshot: Omit<BriefRulesSaveInput, 'revision'> } |
  { section: 'note'; snapshot: BriefNoteView }
);
export type Suggestion = { source: string; note: BriefNoteAddInput };
type Activity = { id: string; summary: string; provider: string; accountId: string; date: string; entity: string | null };

export function suggestions(brief: BriefView, activity: Activity[], reviewed: Set<string>, accounts: AvailableAccount[]) {
  const proposed: Suggestion[] = [];
  for (const item of brief.notes) {
    if (item.kind !== 'experiment' || item.state !== 'resolved') continue;
    proposed.push({ source: 'experiment:' + item.id, note: { kind: 'learning', text: 'Result of “' + item.text.slice(0, 400) + '” · ',
      evidence: (item.evidence || 'Experiment recorded on ' + item.date).slice(0, 500), rationale: 'Keep the result for the next test.',
      provider: item.provider, ad_account_id: item.ad_account_id, entity: item.entity ?? undefined } });
  }
  // Keep only the latest instance of an identical action on the same
  // target, including when that instance was already dismissed.
  const seen = new Set(brief.notes.map(note => JSON.stringify([note.provider, note.ad_account_id, note.entity, note.text.trim().toLowerCase()])));
  for (const event of activity) {
    if (!accounts.some(account => event.provider === account.provider && account.accountId === event.accountId)) continue;
    const identity = JSON.stringify([event.provider, event.accountId, event.entity, event.summary.slice(0, 1000).trim().toLowerCase()]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    proposed.push({ source: 'activity:' + event.id, note: { kind: 'decision', provider: event.provider, ad_account_id: event.accountId,
      entity: event.entity?.slice(0, 200) || undefined, date: event.date, text: event.summary.slice(0, 1000),
      evidence: 'Applied in Adport on ' + event.date + ' · History #' + event.id,
      rationale: 'Review the effect against the project objective before repeating the change.',
      review_on: new Date(Date.parse(event.date) + 7 * 86400000).toISOString().slice(0, 10) } });
  }
  return proposed.filter(item => !reviewed.has(item.source)).slice(0, 5);
}

export async function workspace(tenant: Pick<TenantPrincipal, 'userId' | 'organizationId' | 'role'>, brief: BriefView, accounts: AvailableAccount[]) {
  const project = tenant.organizationId;
  const access = await authority(project);
  const [history, actions, reviewed, readers, policy, candidates] = await Promise.all([
    db()<Version[]>`select section, revision, snapshot, changed_at, member.email as author
      from private.brief_history h left join private.organization_member_directory(${project}) member on member.user_id = h.changed_by
      where h.organization_id = ${project} order by changed_at desc limit 40`,
    db()<Activity[]>`select id::text, summary, provider, account_id, (created_at at time zone ${brief.time_zone})::date::text as date,
        details->'resourceIds'->>0 as entity from public.audit_events where organization_id = ${project} and event = 'applied'
      and created_at > now() - interval '30 days' and tool ~ '(campaign_set_(status|budget)|_set_(campaign_status|budget)|_experiment)$'
      and not coalesce(details ? 'change', false) order by created_at desc limit 20`,
    db()<Array<{ source: string }>>`select source from private.brief_suggestions where organization_id = ${project}`,
    readerSummary(tenant, brief, access?.revision), getOrganizationPolicy(project), tenant.role === 'owner' ? pauseAccounts(project) : [],
  ]);
  return {
    history: history.map(version => ({ ...version, changedAt: version.changedAt.toISOString() })),
    suggestions: suggestions(brief, actions, new Set(reviewed.map(row => row.source)), accounts),
    readers, owner: tenant.role === 'owner', dashboardRequired: approvesInDashboard(policy),
    supported: candidates.filter(item => !protectedAccount(policy, item.provider, item.accountId))
      .map(({ provider, accountId }) => ({ provider, accountId })),
    access: access ? { ...access, expiresAt: access.expiresAt?.toISOString() ?? null } : null,
  };
}
export type Workspace = Awaited<ReturnType<typeof workspace>>;
