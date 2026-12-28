import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { adportHome } from '../paths.js';

export type CredentialSource = 'byo' | 'broker';

export interface CredentialRecord {
  provider: string;
  source: CredentialSource;
  /** Provider-specific key/value secrets (tokens, client ids, ...). */
  data: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

interface CredentialFile {
  version: 1;
  credentials: Record<string, CredentialRecord>;
}

const EMPTY: CredentialFile = { version: 1, credentials: {} };
/** A save takes milliseconds. An older lock was left behind by a process that ended. */
const ABANDONED_LOCK_MS = 10_000;

/**
 * File-backed credential store: ${ADPORT_HOME}/credentials.json, chmod 600.
 * OS keychain support may come later; the interface is deliberately async.
 */
export class CredentialStore {
  constructor(private readonly dir: string = adportHome()) {}

  private file(): string {
    return path.join(this.dir, 'credentials.json');
  }

  private async read(): Promise<CredentialFile> {
    try {
      const raw = await fs.readFile(this.file(), 'utf8');
      return JSON.parse(raw) as CredentialFile;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(EMPTY);
      throw err;
    }
  }

  /** Readers never see a half-written file, because the new one takes its place in one step. */
  private async write(data: CredentialFile): Promise<void> {
    // The file can be a link to another folder, and a rename would replace the link.
    const file = await fs.realpath(this.file()).catch(() => this.file()), temporary = `${file}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flush: true });
    await fs.rename(temporary, file);
  }

  /** One change at a time, also between processes, so a save never puts back what another one replaced. */
  private async locked<T>(change: () => Promise<T>): Promise<T> {
    const lock = path.join(this.dir, 'credentials.lock');
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    while (!await this.acquire(lock)) await setTimeout(10);
    try {
      return await change();
    } finally {
      await fs.rm(lock, { recursive: true, force: true });
    }
  }

  private async acquire(lock: string): Promise<boolean> {
    try {
      await fs.mkdir(lock);
      return true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() - (await fs.stat(lock)).mtimeMs > ABANDONED_LOCK_MS) await fs.rm(lock, { recursive: true, force: true });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return false;
  }

  async get(provider: string): Promise<CredentialRecord | undefined> {
    const file = await this.read();
    return file.credentials[provider];
  }

  async list(): Promise<CredentialRecord[]> {
    const file = await this.read();
    return Object.values(file.credentials);
  }

  async set(record: Omit<CredentialRecord, 'createdAt' | 'updatedAt'>): Promise<CredentialRecord> {
    return this.locked(async () => {
      const file = await this.read();
      const now = new Date().toISOString();
      const existing = file.credentials[record.provider];
      const full: CredentialRecord = { ...record, createdAt: existing?.createdAt ?? now, updatedAt: now };
      file.credentials[record.provider] = full;
      await this.write(file);
      return full;
    });
  }

  async delete(provider: string): Promise<boolean> {
    return this.locked(async () => {
      const file = await this.read();
      if (!(provider in file.credentials)) return false;
      delete file.credentials[provider];
      await this.write(file);
      return true;
    });
  }
}
