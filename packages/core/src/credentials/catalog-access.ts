import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { AdportError } from '../errors.js';

export interface CatalogAccessScope { accountId: string; businessId: string; resourceId: string; kind: string }
export interface CatalogAccessGrant<S, M> { scope: S; mode: M; revision: number; hash: string }
/** The platform's own scope format, allowed modes and grant hash. */
export interface CatalogAccessRules<S extends CatalogAccessScope, M extends string> {
  platform: string;
  scope: { parse(value: unknown): S; shape: { accountId: { safeParse(value: unknown): { success: boolean } } } };
  grant(scope: S, mode?: M | 'write', revision?: number): CatalogAccessGrant<S, M>;
  creationScope(accountId: string, businessId: string): S;
  requireCreation(store: FileCatalogAccessStore<S, M>, scope: S, write: boolean): Promise<CatalogAccessGrant<S, M>>;
}

/** Local-owner scope, separate from OAuth secrets. No default business wildcard. */
export class FileCatalogAccessStore<S extends CatalogAccessScope, M extends string> {
  readonly canManage = true;
  readonly canWrite = true;
  constructor(private readonly dir: string, private readonly rules: CatalogAccessRules<S, M>) {}
  private key(scope: S) { return this.rules.grant(scope).hash; }
  private async read(key: string): Promise<CatalogAccessGrant<S, M>> {
    const handle = await fs.open(path.join(this.dir, key + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      await handle.chmod(0o600);
      if ((await handle.stat()).size > 65536) throw new Error('size');
      const value = JSON.parse(await handle.readFile('utf8')) as CatalogAccessGrant<S, M>;
      const grant = this.rules.grant(value.scope, value.mode, value.revision);
      if (this.key(grant.scope) !== key) throw new Error('scope');
      return grant;
    } finally { await handle.close(); }
  }
  async authorize(scope: S, _write: boolean) { return this.get(scope); }
  async get(scope: S): Promise<CatalogAccessGrant<S, M>> {
    const absent = this.rules.grant(scope);
    try { return await this.read(absent.hash); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return absent;
      throw new AdportError('POLICY_VIOLATION', `Local ${this.rules.platform} catalog access could not be verified.`);
    }
  }
  async list(accountId: string): Promise<CatalogAccessGrant<S, M>[]> {
    if (!this.rules.scope.shape.accountId.safeParse(accountId).success) throw new AdportError('INVALID_INPUT', 'Invalid advertiser ID.');
    let files: string[];
    try { files = await fs.readdir(this.dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];throw error; }
    const names = files.filter(value => /^[a-f0-9]{64}\.json$/.test(value));
    if (names.length > 5000) throw new AdportError('POLICY_VIOLATION', 'Local catalog access inventory exceeds its verification bound.');
    const rows: CatalogAccessGrant<S, M>[] = [];
    for (const name of names) {
      try {
        const grant = await this.read(path.basename(name, '.json'));
        if (grant.scope.accountId === accountId && grant.mode !== 'none') rows.push(grant);
      } catch { throw new AdportError('POLICY_VIOLATION', `Local ${this.rules.platform} catalog access inventory could not be verified.`); }
    }
    return rows;
  }
  /** A change takes milliseconds. A lock that is older than a minute was left by a process that was killed. */
  private async lock(scope: S, busy: string): Promise<string> {
    const lock = path.join(this.dir, this.key(scope) + '.lock');
    const createdAt = await fs.stat(lock).then(stat => stat.mtimeMs, () => undefined);
    if (createdAt !== undefined && Date.now() - createdAt > 60_000) await fs.rmdir(lock).catch(() => undefined);
    try { await fs.mkdir(lock, { mode: 0o700 }); } catch { throw new AdportError('POLICY_VIOLATION', busy); }
    return lock;
  }
  async adoptCreated(value: S, expectedCreationHash: string) {
    const scope = this.rules.scope.parse(value);if (scope.kind !== 'catalog') throw new AdportError('POLICY_VIOLATION', 'Only a new exact catalog can be adopted.');
    const parent = this.rules.creationScope(scope.accountId, scope.businessId);await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });await fs.chmod(this.dir, 0o700);
    const lock = await this.lock(parent, 'Catalog creation access is changing. Reconcile the known catalog before retrying.');
    try {
      const grant = await this.rules.requireCreation(this, parent, true);if (grant.hash !== expectedCreationHash) throw new AdportError('POLICY_VIOLATION', 'Creation delegation changed. The created catalog was not adopted.');
      return await this.compareAndSet(scope, this.rules.grant(scope).hash, 'write');
    } finally { await fs.rmdir(lock); }
  }
  async compareAndSet(scope: S, expectedHash: string, mode: M | 'write') {
    this.rules.grant(scope, mode);if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new AdportError('INVALID_INPUT', 'Read the current catalog access hash first.');
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });await fs.chmod(this.dir, 0o700);
    const lock = await this.lock(scope, 'Catalog access is being changed by another local operation. Read it again in a minute, then retry.');
    const temporary = path.join(this.dir, randomUUID() + '.tmp');
    try {
      const current = await this.get(scope);
      if (current.hash !== expectedHash) throw new AdportError('POLICY_VIOLATION', 'Catalog access changed. Read and review it again.');
      const next = this.rules.grant(scope, mode, current.revision + 1), handle = await fs.open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(next) + '\n');await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, path.join(this.dir, this.key(scope) + '.json'));return next;
    } finally {
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });await fs.rmdir(lock);
    }
  }
}
