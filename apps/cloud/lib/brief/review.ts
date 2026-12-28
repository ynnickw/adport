import 'server-only';
import { canonicalAccountId, projectRuleReviewer, type ChangeReviewer } from '@adport/core';
import { db } from '../db';
import type { PlatformScope } from '../monitoring/store';
import { projectRules } from './store';

/** Advisory context is separate from enforcement. Join to the exact account
 * and entity on each reviewed change, including the members of a change set. */
export function briefReviewer(project: string, visible: PlatformScope): ChangeReviewer {
  const enforce = projectRuleReviewer(startedBy => projectRules(project, { visible, startedBy }));
  return async (changes, startedBy) => {
    const review = await enforce(changes, startedBy);
    if (startedBy || review.violations.length || changes.every(({ op }) => ['brief', 'media', 'monitoring'].includes(op.provider))) return review;
    const notes = await db()<Array<{ provider: string | null; accountId: string | null; entity: string | null; kind: string; body: string; due: string | null }>>`
      select n.provider, n.account_id, n.entity, n.kind, n.body, n.review_on::text as due
      from private.brief_notes n left join private.project_briefs b using (organization_id)
      where n.organization_id = ${project} and n.state = 'active'
        and (n.kind in ('restriction','decision','experiment') or n.review_on <= (now() at time zone coalesce(b.time_zone, 'UTC'))::date)
        and (n.provider is null or n.provider = any(${changes.map(({ op }) => op.provider)}::text[]))
      order by (n.kind = 'restriction') desc, n.review_on nulls last, n.noted_on desc limit 500`;
    changes.forEach(({ op }, change) => {
      const ids = Object.entries(op.payload).filter(([name]) => name.endsWith('_id')).map(([, value]) => value);
      const relevant = notes.filter(note => (!note.provider || (note.provider === op.provider && (!visible || visible.includes(note.provider))))
        && (!note.accountId || canonicalAccountId(op.provider, note.accountId) === canonicalAccountId(op.provider, op.accountId))
        && (!note.entity || ids.includes(note.entity)));
      for (const note of relevant.slice(0, 3)) review.notices.push({ change,
        text: 'Advisory ' + note.kind + (note.due ? ' · review ' + note.due : '') + ' · ' + note.body.slice(0, 240) });
    });
    return review;
  };
}
