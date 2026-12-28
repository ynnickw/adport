import { promises as fs } from 'node:fs';
import path from 'node:path';
import { adportHome } from '../paths.js';

export interface AuditEntry {
  ts: string;
  /** 'note' includes apply lifecycle diagnostics and external/manual changes. */
  event: 'validated' | 'applied' | 'rejected' | 'note';
  provider: string;
  tool: string;
  accountId: string;
  pendingId?: string;
  summary: string;
  details?: unknown;
}

/** Append-only persistence contract shared by local and hosted runtimes. */
export interface AuditEntryStore {
  append(entry: Omit<AuditEntry, 'ts'>): Promise<void>;
}

/** Append-only JSONL, one file per month: ${ADPORT_HOME}/audit/audit-YYYY-MM.jsonl */
export class AuditLog implements AuditEntryStore {
  constructor(private readonly dir: string = path.join(adportHome(), 'audit')) {}

  private file(now = new Date()): string {
    const month = now.toISOString().slice(0, 7);
    return path.join(this.dir, `audit-${month}.jsonl`);
  }

  async append(entry: Omit<AuditEntry, 'ts'>): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const full: AuditEntry = { ts: new Date().toISOString(), ...entry };
    const file = await fs.open(this.file(), 'a+', 0o600);
    try {
      // A crash or a full disk can cut off the last line. Start a new one, so only that line is lost.
      const { size } = await file.stat();
      const { buffer } = await file.read(Buffer.alloc(1), 0, 1, Math.max(size - 1, 0));
      await file.appendFile(`${size && buffer.toString() !== '\n' ? '\n' : ''}${JSON.stringify(full)}\n`);
    } finally { await file.close(); }
  }

  /** Most recent entries, newest last. Reads across all monthly files. Lines that are not intact are left out and named to `onDamaged`. */
  async read(limit = 50, onDamaged?: (file: string, line: number) => void): Promise<AuditEntry[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter((n) => n.endsWith('.jsonl')).sort();
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const entries: AuditEntry[] = [];
    for (const name of names) {
      const file = path.join(this.dir, name);
      for (const [index, line] of (await fs.readFile(file, 'utf8')).split('\n').entries()) {
        if (!line.trim()) continue;
        try {
          entries.push(JSON.parse(line) as AuditEntry);
        } catch {
          onDamaged?.(file, index + 1);
        }
      }
    }
    return entries.slice(-limit);
  }
}
