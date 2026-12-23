import { AdportError, type AdportErrorCode } from '../errors.js';
import type { AdProvider, WriteOperation, WritePreview } from '../provider.js';

/** One native change inside a reviewed set. It keeps its own platform, account and audit identity. */
export interface ChangeSetItem {
  provider: AdProvider;
  op: WriteOperation;
  /** Names the changed object. Changes to the same object run one after another. */
  target: string;
}

export interface ChangeSet {
  items: readonly ChangeSetItem[];
  /** Summarize the native previews. Money, coercions and validation stay with the policy engine. */
  compose: (previews: readonly WritePreview[]) => Promise<Pick<WritePreview, 'summary' | 'changes' | 'notes' | 'items' | 'review'>>;
}

export interface ChangeOutcome<T> {
  status: 'applied' | 'failed' | 'not_attempted';
  value?: T;
  code?: AdportErrorCode;
  message?: string;
  resourceIds?: string[];
  warnings?: string[];
}

const PARALLEL = 6;
const PARALLEL_PER_ACCOUNT = 3;
/** A set is read again and applied in one hosted request of five minutes. Both limits count from its start and leave room for the last calls. */
export const READ_WITHIN_MS = 100_000;
export const APPLY_WITHIN_MS = 210_000;

/**
 * Run a few changes at a time, spread across accounts, and collect one outcome
 * per change. A failure never throws; it only stops its own account early.
 */
export async function runChangeSet<T>(items: readonly ChangeSetItem[], options: {
  run: (item: ChangeSetItem, index: number) => Promise<T>;
  /** Return a reason to stop starting changes. */
  expired?: () => string | undefined;
  /** An expired login or an exhausted rate limit fails every later call too. */
  failuresInARow: number;
  /** Start no change after this time. */
  deadline: number;
}): Promise<Array<ChangeOutcome<T>>> {
  const outcomes: Array<ChangeOutcome<T>> = new Array(items.length);
  const waiting = items.map((item, index) => ({ item, index, account: `${item.op.provider}:${item.op.accountId}` }));
  const targets = new Set<string>(), running = new Map<string, number>(), failures = new Map<string, number>(), stopped = new Map<string, string>();
  let active = 0;
  await new Promise<void>(resolve => {
    const next = () => {
      for (let i = 0; i < waiting.length && active < PARALLEL;) {
        const { item, index, account } = waiting[i]!;
        const reason = stopped.get(account) ?? options.expired?.() ?? (Date.now() < options.deadline ? undefined : 'Skipped because the earlier changes took too long. Split the changes into smaller sets.');
        if (reason) {
          waiting.splice(i, 1);
          outcomes[index] = { status: 'not_attempted', message: reason };
          continue;
        }
        const target = `${account}:${item.target}`;
        if (targets.has(target) || (running.get(account) ?? 0) >= PARALLEL_PER_ACCOUNT) { i++; continue; }
        waiting.splice(i, 1);
        targets.add(target); running.set(account, (running.get(account) ?? 0) + 1); active++;
        void Promise.resolve().then(() => options.run(item, index)).then(value => {
          failures.set(account, 0);
          const result = value as { resourceIds?: string[]; warnings?: string[] } | undefined;
          outcomes[index] = { status: 'applied', value, resourceIds: result?.resourceIds, warnings: result?.warnings };
        }, (error: unknown) => {
          const known = error instanceof AdportError ? error : undefined;
          const count = (failures.get(account) ?? 0) + 1;
          failures.set(account, count);
          if (known?.code === 'NOT_CONNECTED') stopped.set(account, 'Skipped because the account is not connected.');
          else if (count >= options.failuresInARow) stopped.set(account, `Skipped because ${count} changes in a row failed in this account.`);
          outcomes[index] = { status: 'failed', code: known?.code ?? 'PROVIDER_ERROR', message: known?.message ?? 'The platform did not confirm this change.' };
        }).then(() => {
          targets.delete(target); running.set(account, running.get(account)! - 1); active--;
          next();
        });
      }
      if (!active && !waiting.length) resolve();
    };
    next();
  });
  return outcomes;
}
