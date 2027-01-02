import 'server-only';
import { AdportError, canonicalJson, PolicyEngine, dailyBudgetChange, mapBounded, reviewAgainstRules, type AdportRuntime, type PendingOperation } from '@adport/core';
import { mayApprove } from '../brief/access';
import { briefReviewer } from '../brief/review';
import { projectRules } from '../brief/store';
import { canWriteOnPlan, getOrganizationEntitlement } from '../billing/plans';
import { accountKey } from '../connections/account-scope';
import { db } from '../db';
import { HttpError } from '../http';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { listOrganizationAdAccounts, loadEnabledAccountIds, PostgresAuditStore, PostgresPendingStore, recordAudit, resolveMembership } from '../repository';
import type { TenantPrincipal } from '../types';
import { selectionTargets } from './selection-targets';

type Item = Pick<PendingOperation, 'id' | 'opHash' | 'op' | 'preview'>;
type Decision = 'execute' | 'skip';
type Prepared = { item: Item; release: (decision: Decision) => void; abort: () => void; done: Promise<boolean> };
const closed = () => new HttpError('A preview expired or was already used. Refresh the queue.', 409);

function checkSelection(items: Item[]) {
  const seen = new Set<string>();
  for (const [index, { op, preview }] of items.entries()) {
    const keys = selectionTargets(op, preview);
    if (!keys) throw new HttpError(`Review change ${index + 1} separately.`, 409);
    if (keys.some(key => seen.has(key))) throw new HttpError(`Change ${index + 1} overlaps another selected target or shared budget. Review them separately.`, 409);
    keys.forEach(key => seen.add(key));
  }
}

// No decrease can finance another change until the platform confirms it.
function exposure({ op, preview }: Item) {
  return { op, preview: { ...preview, budgetDeltas: preview.budgetDeltas.filter(d => d.fromMicros === undefined || d.toMicros >= d.fromMicros) } };
}

export async function selectionReceipt(principal: TenantPrincipal, requestId: string, ids: string[]) {
  const rows = await db()<Array<{ id: string; status: string }>>`
    select s.pending_id as id, case
      when e.event = 'applied' and e.details->>'processing' = 'true' then 'processing'
      when e.event = 'applied' and e.details ? 'warnings' then 'warnings'
      when e.event = 'applied' then 'applied'
      when e.details->>'outcome' = 'REFUSED' then 'refused'
      when e.details->>'outcome' = 'NOT_STARTED' then 'skipped'
      else 'unconfirmed' end as status
    from public.audit_events s left join lateral (
      select event, details from public.audit_events a where a.organization_id = s.organization_id
        and a.pending_id = s.pending_id and a.id > s.id and (a.event = 'applied' or a.details->>'phase' = 'apply_failed')
      order by a.id desc limit 1
    ) e on true where s.organization_id = ${principal.organizationId} and s.actor_user_id = ${principal.userId!}
      and s.event = 'note' and s.details->>'selectionId' = ${requestId} order by s.id`;
  if (!rows.length) return;
  if (rows.length !== ids.length || rows.some((row, i) => row.id !== ids[i])) throw new HttpError('This request belongs to a different selection.', 409);
  return rows;
}

async function claim(principal: TenantPrincipal, requestId: string, items: Item[]) {
  const { organizationId: project, userId } = principal;
  checkSelection(items);
  return db().begin(async sql => {
    await lockProjectOrganization(project, sql);
    const { role } = await resolveMembership(userId!, project, sql);
    if (!role || role === 'viewer' || role !== principal.role || !await canWriteOnPlan((await getOrganizationEntitlement(project, sql)).plan, project, userId, role, sql))
      throw new HttpError('Project write access changed. Refresh the queue.', 403);
    const enabled = await loadEnabledAccountIds(project, sql);
    const writable = new Set((await listOrganizationAdAccounts(project, sql)).filter(a => !a.reportingOnly && enabled[a.provider]?.has(a.accountId)).map(a => accountKey(a.provider, a.accountId)));
    if (items.some(({ op }) => !writable.has(accountKey(op.provider, op.accountId)))) throw new HttpError('Account access changed. Refresh the queue.', 409);
    const [existing] = await sql`select 1 from public.audit_events where organization_id = ${project}
      and actor_user_id = ${userId!} and event = 'note' and details->>'selectionId' = ${requestId} limit 1`;
    if (existing) throw closed();
    for (const { id, opHash } of [...items].sort((a,b) => a.id.localeCompare(b.id))) {
      if (!await new PostgresPendingStore(principal, id).consumeInTransaction(sql, id, opHash)) throw closed();
    }
    // Serialize with ordinary single and bulk starts. No provider calls inside this transaction.
    await sql`select pg_advisory_xact_lock(hashtextextended(${'adport:budget-start:' + project}, 0))`;
    const rules = await projectRules(project, {}, sql);
    const violations = rules && reviewAgainstRules(items, rules, new Date(), { independent: true }).violations;
    if (violations?.length) throw new HttpError(violations[0]!.reason, 409);
    for (const item of items) {
      const { op: { provider, tool, accountId }, preview: { budgetDeltas } } = exposure(item);
      const budgets = dailyBudgetChange(budgetDeltas) > 0 ? [{ provider, accountId, budgetDeltas }] : undefined;
      await recordAudit(principal, { provider, tool, accountId, pendingId: item.id, event: 'note',
        summary: 'Approved together. Waiting for platform confirmation.',
        details: { phase: 'apply_started', outcome: 'UNCONFIRMED', selectionId: requestId, ...(budgets ? { budgets } : {}) } }, sql);
    }
    const [expired] = await sql`select 1 from public.pending_operations where organization_id = ${project}
      and id = any(${items.map(i => i.id)}::uuid[]) and expires_at <= clock_timestamp() limit 1`;
    if (expired) throw closed();
  });
}

/** Suspend the original registry call at its single-use claim, retaining its revalidated plan and wrappers. */
function prepare(principal: TenantPrincipal, runtime: AdportRuntime, pending: PendingOperation): Promise<Prepared> {
  const { id, op } = pending;
  const resources = (item: Item) => canonicalJson(item.preview.budgetDeltas.map(delta => delta.resource));
  return new Promise((ready, fail) => {
    class SelectionStore extends PostgresPendingStore {
      override async consume(): Promise<boolean> { throw closed(); }
      consumeAndStart(item: Item) {
        return new Promise<Decision>((release, reject) => {
          if (item.id !== id || item.opHash !== pending.opHash || resources(item) !== resources(pending)) return reject(closed());
          ready({ item, release, abort: () => reject(closed()), done });
        });
      }
    }
    const engine = new PolicyEngine(runtime.ctx.engine.policy, new SelectionStore(principal, id), new PostgresAuditStore(principal),
      { dashboardOperationId: id }, briefReviewer(principal.organizationId, null));
    // A call that exits before reaching consumeAndStart must reject preparation.
    // Once ready has resolved, only the completion audit determines whether we continue.
    const done: Promise<boolean> = runtime.registry.call(op.tool, { ...op.payload, account_id: op.accountId, pending_operation_id: id },
      { ...runtime.ctx, engine }).then(result => {
        fail(closed());
        return (result as { applied?: boolean })?.applied === true;
      }, (error: unknown) => {
        fail(error);
        const details = error instanceof AdportError ? error.details as { failure_audit_recorded?: boolean } | undefined : undefined;
        return details?.failure_audit_recorded === true;
      });
  });
}

export async function applySelection(principal: TenantPrincipal, runtime: AdportRuntime, requestId: string, ids: string[]) {
  const deadline = Date.now() + 210_000;
  const store = new PostgresPendingStore(principal);
  const pending = await mapBounded(ids, 4, async id => {
    const item = await store.get(id);
    if (!item || Date.parse(item.expiresAt) <= Date.now() || (await store.state(id))?.state !== 'open') throw closed();
    if (!mayApprove(runtime.ctx.engine.policy, item.op.tool, principal.role)) throw new HttpError('Admin approval required.', 403);
    return item;
  });
  checkSelection(pending);
  const prepared: Prepared[] = [];
  try {
    // Sequential revalidation also avoids simultaneous rotating-token refreshes for one provider.
    for (const item of pending) {
      if (Date.now() >= deadline) throw new HttpError('Review timed out. Select fewer changes.', 409);
      try { prepared.push(await prepare(principal, runtime, item)); }
      catch { throw new HttpError(`Change ${prepared.length + 1} could not be revalidated. Review it separately. Nothing was applied.`, 409); }
    }
    if (Date.now() >= deadline) throw new HttpError('Review timed out. Select fewer changes.', 409);
    await claim(principal, requestId, prepared.map(p => p.item));
  } catch (error) {
    for (const task of prepared) task.abort();
    await Promise.all(prepared.map(task => task.done));
    throw error;
  }
  let auditHealthy = true;
  for (const task of prepared) {
    task.release(auditHealthy && Date.now() < deadline ? 'execute' : 'skip');
    if (!await task.done) auditHealthy = false;
  }
}
