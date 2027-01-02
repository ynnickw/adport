import 'server-only';
import { approvableInDashboard, canonicalHash, budgetKind, type WriteOperation, type WritePreview } from '@adport/core';
import { accountKey } from '../connections/account-scope';
import { PROVIDER_LABELS } from '../connections/providers';

/** Different tool names may write the same entity. Include parent IDs and shared budgets,
 * and send only opaque conflict keys to the browser. */
export function selectionTargets(op: WriteOperation, preview: WritePreview) {
  if (op.kind !== 'update' || !Object.hasOwn(PROVIDER_LABELS, op.provider) || !approvableInDashboard(op)
    || preview.items || preview.fromFinding || op.tool === 'campaigns_bulk_update' || op.tool === 'gtm_publish_version'
    || op.affectedAccountIds?.length || preview.affectedAccountIds?.length) return;
  const account = accountKey(op.provider, op.accountId);
  const keys = Object.entries(op.payload).flatMap(([name, value]) =>
    /(?:^|_)id$/.test(name) && typeof value === 'string' && value.trim() ? [canonicalHash([account, value.trim()])] : []);
  if (!keys.length) return;
  for (const { resource } of preview.budgetDeltas) if (resource) keys.push(canonicalHash([op.provider, 'budget', resource]));
  return [...new Set(keys)];
}

export function selectionAmounts(preview: WritePreview) {
  return preview.budgetDeltas.map(delta => ({ fromMicros: delta.fromMicros, toMicros: delta.toMicros, currency: delta.currency, kind: budgetKind(delta) }));
}
