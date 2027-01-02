import { createHash, randomUUID } from 'node:crypto';
import { AdportError } from '../errors.js';
import type { AdProvider, WriteGuard, WriteOperation, WritePreview, WriteResult } from '../provider.js';
import { AuditLog, type AuditEntryStore } from './audit.js';
import { PendingStore, type ApprovalStatus, type PendingOperationStore } from './pending.js';
import { requiresDashboardApproval, type Policy } from './policy.js';
import { canonicalAccountId } from '../account-id.js';
import { dailyBudgetChange } from './brief-rules.js';
import { failureAuditDetails } from './failure.js';
import { observeWrite, type WriteRefusal } from './write-outcome.js';
import { reportedValues, reviewWrite, type ReviewField } from '../tools/review.js';
import { APPLY_WITHIN_MS, READ_WITHIN_MS, runChangeSet, type ChangeOutcome, type ChangeSet, type ChangeSetItem } from './change-set.js';

export interface ValidationOutcome {
  pendingOperationId: string;
  preview: WritePreview;
  expiresAt: string;
  dashboardApprovalUrl?: string;
  delegated?: boolean;
}

export interface ApplyOutcome {
  result: WriteResult;
  preview: WritePreview;
}

/** Project rules evaluated next to the static policy, before preview and again before apply. */
export interface ChangeReview {
  /** Reasons to block a change, by its position in the reviewed list. */
  violations: Array<{ change: number; reason: string }>;
  /** Facts the approver should see. They never block. */
  notices: Array<{ change?: number; text: string }>;
}
type ReviewedChanges = ReadonlyArray<{ op: WriteOperation; preview: WritePreview }>;
/** `startedBy` names an apply that recorded its start and asks whether changes that started earlier still leave room for it. */
export type ChangeReviewer = (changes: ReviewedChanges, startedBy?: string) => Promise<ChangeReview>;

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

export const canonicalJson = (value: unknown): string => JSON.stringify(canonicalize(value));
/** Providers hash what they read, so an apply can tell that the state changed since the preview. Missing state hashes too. */
export const canonicalHash = (value: unknown): string => createHash('sha256').update(canonicalJson(value) ?? 'undefined').digest('hex');

export function hashOperation(op: WriteOperation, policy?: Policy): string {
  // Who approves is checked when the approval is used, so changing it alone does not invalidate a preview.
  const { require_dashboard_approval: _dashboardApproval, dashboard_approvers: _approvers, ...basePolicy } = policy ?? {};
  const canonical = canonicalize({
    approval_protocol: 'single_attempt_v1',
    tool: op.tool,
    provider: op.provider,
    accountId: op.accountId,
    ...(op.affectedAccountIds?.length ? { affectedAccountIds: [...new Set(op.affectedAccountIds)].sort() } : {}),
    kind: op.kind,
    payload: op.payload,
    ...(policy ? { policy: {
      ...basePolicy, protected_accounts: [...new Set(policy.protected_accounts)].sort(),
      ...(requiresDashboardApproval(policy, op) ? { require_dashboard_approval: true } : {}),
    } } : {}),
  });
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Later checks need the exact amounts, not only the summary. A new campaign starts paused, so its budget adds nothing yet. */
const budgetDetails = (op: WriteOperation, { budgetDeltas }: WritePreview) => budgetDeltas.length && op.kind !== 'create' ? { budgetDeltas } : {};

/** Many platforms report a budget without its currency. The account has one, so a reviewer sees which money it is. */
async function withCurrency(provider: AdProvider, op: WriteOperation, preview: WritePreview): Promise<WritePreview> {
  const fields = preview.review?.fields, lacking = (field: ReviewField) => field.format === 'money' && !field.currency;
  if (preview.budgetDeltas.every(delta => delta.currency) && !fields?.some(lacking)) return preview;
  const read = async () => provider.accountMetadata ? provider.accountMetadata(op.accountId)
    : (await provider.listAccounts()).find(account => canonicalAccountId(op.provider, account.id) === canonicalAccountId(op.provider, op.accountId));
  // A missing currency never blocks a change. The preview then says that it is unknown.
  const currency = (await read().catch(() => undefined))?.currency;
  return currency ? {
    ...preview, budgetDeltas: preview.budgetDeltas.map(delta => delta.currency ? delta : { ...delta, currency }),
    ...(preview.review && fields ? { review: { ...preview.review, fields: fields.map(field => lacking(field) ? { ...field, currency } : field) } } : {}),
  } : preview;
}

const refused = ({ reason }: WriteRefusal) => `The platform refused this change${reason ? `: ${reason}` : ''}. Nothing was changed.`;
const nextPreview = 'The approval was used. Correct the request, then ask for a new preview.';

function describeOutcome(item: ChangeSetItem, index: number, outcome: ChangeOutcome<WriteResult>, status: ChangeOutcome<WriteResult>['status'] | 'refused') {
  return {
    change: index + 1, provider: item.op.provider, account_id: item.op.accountId, target: item.target, status,
    ...(outcome.message ? { message: outcome.message } : {}),
  };
}

/**
 * The single gate for all mutations. Enforces the two-step contract:
 * validate() dry-runs the operation and issues a pending-operation id;
 * apply() only executes an operation whose id, hash, and expiry check out.
 */
export class PolicyEngine {
  constructor(
    readonly policy: Policy,
    private readonly pending: PendingOperationStore = new PendingStore(),
    private readonly audit: AuditEntryStore = new AuditLog(),
    private readonly approval: { dashboardUrl?: (pendingId: string) => string; dashboardOperationId?: string } = {},
    /** Hosted projects check changes against their client brief. */
    private readonly reviewer?: ChangeReviewer,
  ) {}

  // Keep executable closures in memory only, isolated even for identical batch items.
  private executionGuards() {
    let state: 'new' | 'building' | 'ready' | 'used' = 'new';
    let plan: unknown;
    const recheck: WriteGuard = { ...this.guard(true), usePlan: async build => {
      if (state !== 'new') throw new AdportError('PENDING_MISMATCH', 'Duplicate write plan.');
      state = 'building';
      const value = await build();
      plan = value;
      state = 'ready';
      return value;
    } };
    const execute: WriteGuard = { ...this.guard(), usePlan: async <T>() => {
      if (state !== 'ready') throw new AdportError('PENDING_MISMATCH', 'Request a fresh preview before applying.');
      state = 'used';
      const value = plan as T;
      plan = undefined;
      return value;
    } };
    return { recheck, execute };
  }

  guard(applying = false): WriteGuard {
    return { forcePausedCreation: this.policy.paused_creation, ...(applying ? { applying } : {}) };
  }

  /** Where a preview stands, without what it changes. */
  async approvalState(pendingId: string): Promise<ApprovalStatus | undefined> {
    const status = await this.pending.state?.(pendingId);
    if (status?.state !== 'used' || !(this.audit instanceof AuditLog)) return status;
    // Local approvals leave no row behind. The audit log says how they ended.
    for (const entry of (await this.audit.read(Infinity)).reverse()) {
      if (entry.pendingId !== pendingId) continue;
      const details = (entry.details ?? {}) as { change?: number; phase?: string; outcome?: string; reason?: string };
      if (details.change !== undefined) continue;
      if (entry.event === 'applied') return { state: 'applied' };
      if (details.phase === 'apply_failed' && (details.outcome === 'REFUSED' || details.outcome === 'NOT_STARTED')) {
        return { state: 'used', outcome: details.outcome, ...(details.reason ? { reason: details.reason } : {}) };
      }
    }
    return status;
  }

  async validate(provider: AdProvider, op: WriteOperation, fromFinding = false): Promise<ValidationOutcome> {
    await this.pending.sweep(); // opportunistic cleanup of expired entries
    const preview = await this.preview(provider, op);
    return this.issue(provider.id, op, fromFinding ? { ...preview, fromFinding } : preview);
  }

  /**
   * Preview several independent changes as one operation. One approval covers
   * exactly this list; if any change is not allowed, nothing is approvable.
   */
  async validateSet(op: WriteOperation, set: ChangeSet): Promise<ValidationOutcome> {
    await this.pending.sweep();
    return this.issue(op.provider, op, (await this.previewSet(op, set)).preview);
  }

  private async issue(provider: string, op: WriteOperation, preview: WritePreview): Promise<ValidationOutcome> {
    const id = randomUUID();
    const now = Date.now();
    const expiresAt = new Date(now + this.policy.pending_ttl_minutes * 60_000).toISOString();
    const route = await this.pending.put({
      id,
      provider,
      // Bind the effective policy too: changing limits or coercions requires a new preview.
      opHash: hashOperation(op, this.policy),
      op,
      preview,
      createdAt: new Date(now).toISOString(),
      expiresAt,
    });
    if (typeof route === 'object') {
      return { pendingOperationId: route.reusedId, preview, expiresAt: route.expiresAt };
    }
    await this.audit.append({
      event: 'validated',
      provider,
      tool: op.tool,
      accountId: op.accountId,
      pendingId: id,
      summary: preview.summary,
    });
    return {
      pendingOperationId: id, preview, expiresAt,
      ...(route === 'delegated' && !requiresDashboardApproval(this.policy, op) ? { delegated: true } : {}),
      ...(this.approval.dashboardUrl && (route === 'dashboard' || requiresDashboardApproval(this.policy, op))
        ? { dashboardApprovalUrl: this.approval.dashboardUrl(id) } : {}),
    };
  }

  async apply(provider: AdProvider, op: WriteOperation, pendingId: string): Promise<ApplyOutcome> {
    const { pending, expectedHash } = await this.approved(provider.id, op, pendingId);
    // Policy, project rules and provider state may have changed while the
    // approval was pending. Re-read them so the caps also hold at apply.
    const guards = this.executionGuards();
    const preview = await this.preview(provider, op, guards.recheck);
    await this.assertSameTargets(provider.id, op, pendingId, preview, pending.preview);
    const dispatch = this.pending.consumeAndStart && this.approval.dashboardOperationId === pendingId
      ? await this.pending.consumeAndStart({ id: pendingId, opHash: expectedHash, op, preview })
      : await this.start(provider.id, op, pendingId, expectedHash, [{ op, preview }]);

    const identity = { provider: provider.id, tool: op.tool, accountId: op.accountId, pendingId };
    const write = observeWrite();
    let result: WriteResult, attempted = false;
    try {
      if (dispatch === 'skip') throw new AdportError('PROVIDER_ERROR', 'Stopped before provider execution.');
      if (!(Date.parse(pending.expiresAt) > Date.now())) throw new AdportError('PENDING_EXPIRED', 'The approval expired before provider execution. The provider apply was not called.');
      attempted = true;
      result = await write.run(() => provider.applyWrite(op, guards.execute));
    }
    catch (error) {
      const refusal = write.refusal();
      let recorded = true;
      try { await this.audit.append({ ...identity, event: refusal ? 'rejected' : 'note', summary: refusal ? `Not applied: ${preview.summary}. ${refused(refusal)}` : attempted ? 'Provider apply did not confirm completion. Changes may be partial or unknown; reconcile before a new preview. The approval cannot be replayed.' : 'Stopped before provider execution. The provider apply was not called; the approval cannot be replayed.', details: { ...failureAuditDetails(provider.id, error, refusal), ...(!attempted ? { outcome: 'NOT_STARTED' } : {}) } }); }
      catch { recorded = false; }
      const original = error instanceof AdportError ? error : undefined;
      const details = original?.details && typeof original.details === 'object' && !Array.isArray(original.details) ? original.details as Record<string, unknown> : original?.details !== undefined ? { native_details: original.details } : {};
      const consequence = refusal ? `${original ? 'Nothing was changed.' : refused(refusal)} ${nextPreview}`
        : 'The approval was consumed. Reconcile provider state before requesting another preview; do not replay this apply.';
      throw new AdportError(original?.code ?? 'PROVIDER_ERROR', `${original ? `${original.message} ` : refusal ? '' : 'Provider apply outcome could not be confirmed. '}${consequence}${recorded ? '' : ' The failure audit could not be recorded.'}`, { ...details, approval_consumed: true, apply_state: refusal ? 'REFUSED' : attempted ? 'UNCONFIRMED' : 'NOT_STARTED', ...(refusal?.reason ? { refusal_reason: refusal.reason } : {}), failure_audit_recorded: recorded });
    }
    try {
      const details = result.details as { status?: string; processed?: boolean } | undefined;
      const processing = details?.status === 'ACCEPTED_FOR_PROCESSING' && details.processed === false;
      await this.audit.append({ ...identity, event: 'applied', summary: preview.summary, details: {
        resourceIds: result.resourceIds, ...budgetDetails(op, preview), ...(processing ? { processing } : {}),
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
      } });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'The provider reported the change applied, but the completion audit could not be recorded. The approval was consumed. Reconcile these resource IDs; do not repeat the write.', { approval_consumed: true, apply_state: 'APPLIED_AUDIT_UNCONFIRMED', resource_ids: result.resourceIds });
    }
    return { result, preview };
  }

  /**
   * Apply an approved set. Every change is re-checked before the first write.
   * A change the platform refuses does not undo the others: each one reports
   * its own outcome and leaves its own audit entry.
   */
  async applySet(op: WriteOperation, set: ChangeSet, pendingId: string): Promise<ApplyOutcome> {
    const { pending, expectedHash } = await this.approved(op.provider, op, pendingId);
    const deadline = Date.now() + APPLY_WITHIN_MS;
    const guards = set.items.map(() => this.executionGuards());
    const { preview, previews } = await this.previewSet(op, set, guards.map(pair => pair.recheck));
    await this.assertSameTargets(op.provider, op, pendingId, preview, pending.preview);
    await this.start(op.provider, op, pendingId, expectedHash, set.items.map((item, index) => ({ op: item.op, preview: previews[index]! })));

    const total = set.items.length;
    const refusals = new Map<number, WriteRefusal>();
    let auditLost = false;
    const outcomes = await runChangeSet(set.items, {
      failuresInARow: 3, deadline,
      expired: () => auditLost ? 'Skipped because the audit log stopped responding.'
        : Date.parse(pending.expiresAt) > Date.now() ? undefined : 'Skipped because the approval expired.',
      run: async (item, index) => {
        const identity = { provider: item.op.provider, tool: item.op.tool, accountId: item.op.accountId, pendingId };
        const position = { change: index + 1, changes: total };
        const write = observeWrite();
        let result: WriteResult;
        try { result = await write.run(() => item.provider.applyWrite(item.op, guards[index]!.execute)); }
        catch (error) {
          const refusal = write.refusal();
          if (refusal) refusals.set(index, refusal);
          try { await this.audit.append({ ...identity, event: refusal ? 'rejected' : 'note', summary: refusal ? `Change ${index + 1} of ${total} was not applied: ${previews[index]!.summary}. ${refused(refusal)}` : `Change ${index + 1} of ${total} was not confirmed: ${previews[index]!.summary}`, details: { ...failureAuditDetails(item.op.provider, error, refusal), ...position } }); }
          catch { auditLost = true; }
          throw error;
        }
        try { await this.audit.append({ ...identity, event: 'applied', summary: previews[index]!.summary, details: { resourceIds: result.resourceIds, ...budgetDetails(item.op, previews[index]!), ...position, ...(result.warnings?.length ? { warnings: result.warnings } : {}) } }); }
        catch { auditLost = true; }
        return result;
      },
    });
    const statuses = outcomes.map((outcome, index) => refusals.has(index) ? 'refused' as const : outcome.status);
    const counts = { applied: 0, failed: 0, refused: 0, not_attempted: 0 };
    for (const status of statuses) counts[status]++;
    const resourceIds = [...new Set(outcomes.flatMap(outcome => outcome.value?.resourceIds ?? []))];
    const warnings = [
      ...(counts.failed ? [`${counts.failed} of ${total} changes were not confirmed. Check their current state before trying again.`] : []),
      ...(counts.refused ? [`The platform refused ${counts.refused} of ${total} changes. Those changed nothing.`] : []),
      ...(counts.not_attempted ? [`${counts.not_attempted} of ${total} changes were not started.`] : []),
      ...(auditLost ? ['Some results could not be recorded in the audit log.'] : []),
      ...new Set(outcomes.flatMap(outcome => outcome.value?.warnings ?? [])),
    ];
    const details = { counts, changes: outcomes.map((outcome, index) => describeOutcome(set.items[index]!, index, outcome, statuses[index]!)) };
    const identity = { provider: op.provider, tool: op.tool, accountId: op.accountId, pendingId };
    if (!counts.applied) {
      let recorded = true;
      // One change with an unknown result leaves the whole set unknown.
      const outcome = counts.failed ? 'UNCONFIRMED' : counts.refused ? 'REFUSED' : 'NOT_STARTED';
      const reason = outcome === 'REFUSED' ? [...new Set([...refusals.values()].flatMap(refusal => refusal.reason ?? []))].slice(0, 3).join(', ') : '';
      const summary = counts.failed ? `None of the ${total} changes were confirmed.` : `None of the ${total} changes were applied.`;
      try { await this.audit.append({ ...identity, event: outcome === 'REFUSED' ? 'rejected' : 'note', summary: `${summary} ${counts.failed ? 'Check their current state before a new preview.' : `${reason ? `The platform refused them: ${reason}. ` : ''}Nothing was changed.`}`, details: { phase: 'apply_failed', outcome, ...(reason ? { reason } : {}), counts } }); }
      catch { recorded = false; }
      const first = outcomes.find(outcome => outcome.message);
      throw new AdportError(first?.code ?? 'PROVIDER_ERROR', `${summary} ${first?.message ?? ''} ${counts.failed ? 'The approval was consumed. Check the current state before requesting another preview.' : `Nothing was changed. ${nextPreview}`}`.replace(/\s+/g, ' '), {
        ...details, approval_consumed: true, apply_state: outcome, ...(reason ? { refusal_reason: reason } : {}), failure_audit_recorded: recorded,
      });
    }
    const result: WriteResult = { applied: true, resourceIds, details, ...(warnings.length ? { warnings } : {}) };
    try {
      await this.audit.append({ ...identity, event: 'applied', summary: counts.applied === total ? preview.summary : `${counts.applied} of ${total} changes applied: ${preview.summary}`, details: { counts, ...(warnings.length ? { warnings } : {}) } });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'The changes ran, but the completion audit could not be recorded. The approval was consumed. Check each result; do not repeat the set.', { ...details, approval_consumed: true, apply_state: 'APPLIED_AUDIT_UNCONFIRMED', resource_ids: resourceIds });
    }
    return { result, preview };
  }

  /** Find a matching, unexpired approval that this caller may use. */
  private async approved(provider: string, op: WriteOperation, pendingId: string) {
    if (requiresDashboardApproval(this.policy, op) && this.approval.dashboardOperationId !== pendingId) {
      await this.reject(op, 'Approve this change in the Adport dashboard.');
    }
    // No sweep here: an expired entry must still be readable so the caller
    // gets PENDING_EXPIRED (actionable) instead of PENDING_NOT_FOUND.
    const pending = await this.pending.get(pendingId);
    const expectedHash = hashOperation(op, this.policy);
    if (!pending) throw await this.unavailableApproval(pendingId, expectedHash);
    if (Date.parse(pending.expiresAt) < Date.now()) {
      await this.pending.delete(pendingId);
      throw new AdportError(
        'PENDING_EXPIRED',
        `Pending operation ${pendingId} expired at ${pending.expiresAt}. Validate again.`,
      );
    }
    if (pending.provider !== provider || pending.opHash !== expectedHash) {
      throw new AdportError(
        'PENDING_MISMATCH',
        'The operation or safety policy differs from this preview. Call the tool without pending_operation_id to preview again before applying.',
      );
    }
    return { pending, expectedHash };
  }

  /** Do not silently approve a new amount, or a change from a value the approver never saw. */
  private async assertSameTargets(provider: string, op: WriteOperation, pendingId: string, preview: WritePreview, approved: WritePreview): Promise<void> {
    // A currency that only one of the two reads could find does not change the amount.
    const targets = (value: WritePreview, other: WritePreview) => JSON.stringify(canonicalize(value.budgetDeltas.map(({ target, toMicros, currency }, index) =>
      ({ target, toMicros, ...(currency && other.budgetDeltas[index]?.currency ? { currency } : {}) }))));
    const previous = (value: WritePreview) => JSON.stringify(canonicalize([[reviewWrite(op, value), ...(value.items ?? [])]
      .map(({ fields }) => fields.filter(field => field.before !== undefined).map(({ label, before }) => ({ label, before }))), reportedValues(value), value.fingerprint ?? null]));
    // A copy names its amounts after the original, so a new name there is no new amount.
    const reason = preview.fingerprint === approved.fingerprint && targets(preview, approved) !== targets(approved, preview) ? 'The proposed monetary targets changed after preview'
      : previous(preview) !== previous(approved) || targets(preview, approved) !== targets(approved, preview) ? 'The current values changed after preview' : undefined;
    if (!reason) return;
    await this.audit.append({ event: 'rejected', provider, tool: op.tool, accountId: op.accountId, pendingId, summary: reason });
    throw new AdportError('PENDING_MISMATCH', `${reason}. Request and approve a fresh preview before applying.`);
  }

  /** Consume the approval once and record that provider execution is about to begin. */
  private async start(provider: string, op: WriteOperation, pendingId: string, expectedHash: string, changes: ReviewedChanges): Promise<void> {
    if (!await this.pending.consume(pendingId, expectedHash)) throw await this.unavailableApproval(pendingId, expectedHash);
    const identity = { provider, tool: op.tool, accountId: op.accountId, pendingId };
    const budgets = !this.reviewer ? [] : changes.filter(change => change.op.kind !== 'create' && dailyBudgetChange(change.preview.budgetDeltas) > 0)
      .map(change => ({ provider: change.op.provider, accountId: change.op.accountId, budgetDeltas: change.preview.budgetDeltas }));
    try {
      await this.audit.append({ ...identity, event: 'note', summary: 'Approval consumed; provider apply is starting. This is not proof of a completed change.', details: { phase: 'apply_started', outcome: 'UNCONFIRMED', ...(budgets.length ? { budgets } : {}) } });
    } catch {
      throw new AdportError('PROVIDER_ERROR', 'The approval was consumed, but its start audit could not be recorded. The provider apply was not called. Request a fresh preview after resolving the audit failure.', { approval_consumed: true, apply_state: 'NOT_STARTED' });
    }
    if (!budgets.length || !this.reviewer) return;
    // Two increases that each fit can exceed a monthly budget together. The
    // recorded start makes them visible to each other, so the later one stops here.
    let reason: string, violation = true;
    try {
      const { violations } = await this.reviewer(changes, pendingId);
      if (!violations.length) return;
      reason = [...new Set(violations.map(item => item.reason))].join(' ');
    } catch { reason = 'The project rules could not be checked again.'; violation = false; }
    try { await this.audit.append({ ...identity, event: 'rejected', summary: reason, details: { phase: 'apply_failed', outcome: 'NOT_STARTED' } }); } catch { /* Nothing was sent, and the start entry expires by itself. */ }
    throw new AdportError(violation ? 'POLICY_VIOLATION' : 'PROVIDER_ERROR', `${violation ? 'Policy violation: ' : ''}${reason} The approval was consumed and nothing was changed. Request a fresh preview.`,
      { approval_consumed: true, apply_state: 'NOT_STARTED', ...(violation ? { policy: this.policy } : {}) });
  }

  /** Read current provider state and check it against the policy and the project's rules. */
  private async preview(provider: AdProvider, op: WriteOperation, guard = this.guard()): Promise<WritePreview> {
    const blocked = this.accountProblems(op)[0];
    if (blocked) await this.reject(op, blocked);
    const preview = await withCurrency(provider, op, await provider.previewWrite(op, guard));
    const problem = this.previewProblems(op, preview)[0];
    if (problem) await this.reject(op, problem);
    const review = await this.reviewer?.([{ op, preview }]);
    if (review?.violations.length) await this.reject(op, review.violations.map(item => item.reason).join(' '));
    return review?.notices.length ? { ...preview, notes: [...(preview.notes ?? []), ...review.notices.map(item => item.text)] } : preview;
  }

  /** Check every change, then report every problem at once so one more round is enough. */
  private async previewSet(op: WriteOperation, set: ChangeSet, guards?: WriteGuard[]): Promise<{ preview: WritePreview; previews: WritePreview[] }> {
    const { items } = set;
    const problems: Array<{ change: number; reason: string; policy: boolean }> = [];
    items.forEach((item, change) => { for (const reason of this.accountProblems(item.op)) problems.push({ change, reason, policy: true }); });
    if (!problems.length) {
      const outcomes = await runChangeSet(items, { failuresInARow: 10, deadline: Date.now() + READ_WITHIN_MS, run: (item, index) => item.provider.previewWrite(item.op, guards?.[index] ?? this.guard()) });
      const previews = outcomes.map(outcome => outcome.value);
      outcomes.forEach((outcome, change) => {
        if (outcome.message) problems.push({ change, reason: outcome.message, policy: outcome.code === 'POLICY_VIOLATION' });
        else for (const reason of this.previewProblems(items[change]!.op, outcome.value!)) problems.push({ change, reason, policy: true });
      });
      // Two campaigns can draw from one shared budget. Applying both amounts
      // would leave whichever ran last, not what was reviewed.
      const budgets = new Map<string, number>();
      previews.forEach((preview, change) => {
        for (const { resource } of preview?.budgetDeltas ?? []) {
          if (!resource) continue;
          const key = `${items[change]!.op.provider}:${resource}`, first = budgets.get(key);
          if (first === undefined) budgets.set(key, change);
          else problems.push({ change, reason: `Uses the same shared budget as change ${first + 1}. Set that budget once.`, policy: false });
        }
      });
      if (!problems.length) {
        const complete = previews as WritePreview[];
        const review = await this.reviewer?.(items.map((item, index) => ({ op: item.op, preview: complete[index]! })));
        for (const item of review?.violations ?? []) problems.push({ ...item, policy: true });
        if (!problems.length) {
          const noted = complete.map((preview, change) => {
            const notices = review?.notices.filter(item => item.change === change).map(item => item.text) ?? [];
            return notices.length ? { ...preview, notes: [...(preview.notes ?? []), ...notices] } : preview;
          });
          const composed = await set.compose(noted);
          const general = review?.notices.filter(item => item.change === undefined).map(item => item.text) ?? [];
          return { previews: noted, preview: {
            ...composed, notes: [...(composed.notes ?? []), ...general],
            coercions: [...new Set(noted.flatMap(preview => preview.coercions))],
            budgetDeltas: noted.flatMap(preview => preview.budgetDeltas),
            serverValidated: noted.every(preview => preview.serverValidated),
          } };
        }
      }
    }
    problems.sort((a, b) => a.change - b.change);
    const listed = problems.map(({ change, reason }) => ({ change: change + 1, target: items[change]!.target, reason }));
    const message = `${new Set(problems.map(item => item.change)).size} of ${items.length} changes cannot be previewed, so nothing is ready to approve. `
      + listed.slice(0, 10).map(item => `Change ${item.change} (${item.target}): ${item.reason}`).join(' ')
      + (listed.length > 10 ? ` ${listed.length - 10} more are listed in details.` : '');
    if (problems.some(item => item.policy)) {
      await this.audit.append({ event: 'rejected', provider: op.provider, tool: op.tool, accountId: op.accountId, summary: message.slice(0, 1000) });
      throw new AdportError('POLICY_VIOLATION', message, { problems: listed, policy: this.policy });
    }
    throw new AdportError('INVALID_INPUT', message, { problems: listed });
  }

  private async unavailableApproval(id: string, expectedHash: string): Promise<AdportError> {
    const reason = await this.pending.unavailableReason?.(id, expectedHash);
    if (reason === 'expired') return new AdportError('PENDING_EXPIRED', 'This preview expired. Request a fresh preview before applying.');
    if (reason === 'declined') {
      return new AdportError('PENDING_NOT_FOUND', 'A person declined this change in Adport. Nothing was changed. Ask them before you prepare it again.', { approval_consumed: true, declined: true });
    }
    if (reason === 'recorded' || reason === 'used') {
      return new AdportError('PENDING_NOT_FOUND', reason === 'recorded'
        ? 'This approval was already used. Adport recorded the result in the audit log.'
        : 'This approval was already used. Check the provider and audit log for the outcome.', {
        approval_consumed: true,
        ...(reason === 'recorded' ? { apply_result_recorded: true } : {}),
      });
    }
    return new AdportError('PENDING_NOT_FOUND', 'No unused approval was found. It may have expired or already been attempted. Check provider state and the audit log before requesting a new preview.');
  }

  private accountProblems(op: WriteOperation): string[] {
    return [op.accountId, ...(op.affectedAccountIds ?? [])]
      .filter(account => this.policy.protected_accounts.some(id => canonicalAccountId(op.provider, id) === canonicalAccountId(op.provider, account)))
      .map(account => `Account ${account} is protected by policy`);
  }

  private previewProblems(op: WriteOperation, preview: WritePreview): string[] {
    return [...this.accountProblems({ ...op, affectedAccountIds: preview.affectedAccountIds }), ...this.budgetProblems(preview)];
  }

  private budgetProblems(preview: WritePreview): string[] {
    const pctCap = this.policy.max_budget_delta_pct;
    const absCap = this.policy.max_daily_budget_micros;
    return preview.budgetDeltas.flatMap(delta => {
      if (absCap !== null && delta.toMicros > absCap) return [`${delta.target}: ${delta.toMicros} micros exceeds the absolute budget cap (${absCap})`];
      if (pctCap !== null && delta.fromMicros !== undefined && delta.fromMicros > 0) {
        const pct = (Math.abs(delta.toMicros - delta.fromMicros) / delta.fromMicros) * 100;
        if (pct > pctCap) return [`${delta.target}: ${pct.toFixed(1)}% change exceeds the ${pctCap}% budget-delta cap`];
      }
      return [];
    });
  }

  private async reject(op: WriteOperation, reason: string): Promise<never> {
    await this.audit.append({
      event: 'rejected',
      provider: op.provider,
      tool: op.tool,
      accountId: op.accountId,
      summary: reason,
    });
    throw new AdportError('POLICY_VIOLATION', `Policy violation: ${reason}`, { policy: this.policy });
  }
}
