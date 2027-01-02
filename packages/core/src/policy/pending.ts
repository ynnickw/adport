import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalAccountId } from '../account-id.js';
import { adportHome } from '../paths.js';
import type { WriteOperation, WritePreview } from '../provider.js';

export interface PendingOperation {
  id: string;
  provider: string;
  opHash: string;
  op: WriteOperation;
  preview: WritePreview;
  createdAt: string;
  expiresAt: string;
}

/** Where a preview stands. A card that is still on screen reads it to stop offering a closed approval. */
export type ApprovalState = 'open' | 'replaced' | 'applied' | 'used' | 'expired';
export interface ApprovalStatus {
  state: ApprovalState;
  /** Set for a used approval that changed nothing: the platform refused the change, or it was never sent. */
  outcome?: 'REFUSED' | 'NOT_STARTED';
  reason?: string;
}

/** These tools create a new object unless its ID is given, so two previews without it are two objects. */
const CREATES_WITHOUT: Record<string, string> = { alert_save: 'alert_id', scheduled_report_save: 'schedule_id' };

/**
 * Whether a later preview revises an earlier one: the same tool and object, and
 * one sets a subset of what the other sets. Lists and nested values can add to
 * each other, so those previews never replace one another.
 */
export function replacesPreview(newer: WriteOperation, older: WriteOperation): boolean {
  if (newer.tool !== older.tool || newer.provider !== older.provider || newer.kind !== 'update' || older.kind !== 'update'
    || canonicalAccountId(newer.provider, newer.accountId) !== canonicalAccountId(older.provider, older.accountId)) return false;
  const ownId = CREATES_WITHOUT[newer.tool];
  if (ownId && newer.payload[ownId] === undefined) return false;
  const split = ({ payload }: WriteOperation) => {
    const entries = Object.entries(payload).filter(([, value]) => value !== undefined);
    return {
      target: JSON.stringify(entries.filter(([key]) => /(?:^|_)id$/.test(key)).sort(([a], [b]) => a.localeCompare(b))),
      settings: entries.filter(([key]) => !/(?:^|_)id$/.test(key)).map(([key]) => key),
      simple: entries.every(([, value]) => value === null || typeof value !== 'object'),
    };
  };
  const a = split(newer), b = split(older);
  if (!a.simple || !b.simple || a.target !== b.target || a.target === '[]' || !a.settings.length || !b.settings.length) return false;
  return a.settings.every(key => b.settings.includes(key)) || b.settings.every(key => a.settings.includes(key));
}

/** Persistence contract used by the policy engine in local and hosted runtimes. */
export interface PendingOperationStore {
  put(op: PendingOperation): Promise<void | 'dashboard' | 'delegated' | { reusedId: string; expiresAt: string }>;
  get(id: string): Promise<PendingOperation | undefined>;
  /** Describe a matching inactive approval without making it reusable. */
  unavailableReason?(id: string, expectedHash: string): Promise<'expired' | 'used' | 'recorded' | 'declined' | undefined>;
  /** Report the state without the operation. Undefined when this store has no such preview. */
  state?(id: string): Promise<ApprovalStatus | undefined>;
  /** Atomically consume one matching, unexpired approval before provider execution. */
  consume(id: string, expectedHash: string): Promise<boolean>;
  /** Dashboard selections commit all claims and start audits together before releasing any native plan. */
  consumeAndStart?(item: Pick<PendingOperation, 'id' | 'opHash' | 'op' | 'preview'>): Promise<'execute' | 'skip'>;
  delete(id: string): Promise<void>;
  sweep(now?: Date): Promise<void>;
}

/**
 * File-backed store so validate and apply can happen in different processes
 * (CLI invocations, MCP server restarts).
 */
export class PendingStore implements PendingOperationStore {
  constructor(private readonly dir: string = path.join(adportHome(), 'pending')) {}

  private file(id: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error(`Invalid pending operation id: ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  async put(op: PendingOperation): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(this.file(op.id), JSON.stringify(op, null, 2), { mode: 0o600 });
  }

  async get(id: string): Promise<PendingOperation | undefined> {
    try {
      return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as PendingOperation;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
  }

  async consume(id: string, expectedHash: string): Promise<boolean> {
    const current = await this.get(id);
    if (!current || current.opHash !== expectedHash || !(Date.parse(current.expiresAt) > Date.now())) return false;
    const source = this.file(id), claimed = `${source}.${randomUUID()}.claim`;
    try { await fs.rename(source, claimed); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    // Rename removes the shared source atomically across processes. Never put
    // it back, including after a crash, bad receipt, timeout or failed audit.
    try {
      const actual = JSON.parse(await fs.readFile(claimed, 'utf8')) as PendingOperation;
      return actual.opHash === expectedHash && Date.parse(actual.expiresAt) > Date.now();
    } finally { await fs.rm(claimed, { force: true }); }
  }

  async state(id: string): Promise<ApprovalStatus> {
    const current = await this.get(id);
    // Only consuming or expiry removes a file, and a card stops asking once its preview expires.
    if (!current) return { state: 'used' };
    if (!(Date.parse(current.expiresAt) > Date.now())) return { state: 'expired' };
    for (const name of await fs.readdir(this.dir)) {
      if (!name.endsWith('.json') || name === `${id}.json`) continue;
      const other = await this.get(name.slice(0, -5)).catch(() => undefined);
      if (other && other.createdAt > current.createdAt && replacesPreview(other.op, current.op)) return { state: 'replaced' };
    }
    return { state: 'open' };
  }

  /** Remove expired entries. Called opportunistically; never throws on races. */
  async sweep(now = new Date()): Promise<void> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.json') && !name.endsWith('.claim')) continue;
      try {
        const op = JSON.parse(await fs.readFile(path.join(this.dir, name), 'utf8')) as PendingOperation;
        if (Date.parse(op.expiresAt) < now.getTime()) {
          await fs.rm(path.join(this.dir, name), { force: true });
        }
      } catch {
        // Unreadable entry: leave it; get() will surface the problem explicitly.
      }
    }
  }
}
