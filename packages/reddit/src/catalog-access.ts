import { createHash } from 'node:crypto';
import path from 'node:path';
import { AdportError, FileCatalogAccessStore, adportHome } from '@adport/core';
import { z } from 'zod';
import { redditId } from './schemas.js';
export const redditBusinessId = z.string().regex(/^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/).toLowerCase();
export const redditCatalogId = redditId.min(1).max(256);
const accountId = redditCatalogId;

export const catalogScope = z.object({ accountId, businessId: redditBusinessId, resourceId: redditCatalogId, kind: z.enum(['catalog', 'catalog_creation']) }).strict();
export type RedditCatalogScope = z.infer<typeof catalogScope>;
export const catalogAccessMode = z.enum(['none', 'read', 'write', 'create']);
export type RedditCatalogAccessMode = z.infer<typeof catalogAccessMode>;
export interface RedditCatalogGrant { scope: RedditCatalogScope; mode: RedditCatalogAccessMode; revision: number; hash: string }
export interface RedditCatalogAccessStore {
  readonly canManage: boolean;
  readonly canWrite: boolean;
  get(scope: RedditCatalogScope): Promise<RedditCatalogGrant>;
  /** Recheck active account/principal scope before native resource access. */
  authorize(scope: RedditCatalogScope, write: boolean): Promise<RedditCatalogGrant>;
  list(accountId: string): Promise<RedditCatalogGrant[]>;
  /** Only the local owner or authenticated dashboard owner/admin may change access. */
  compareAndSet(scope: RedditCatalogScope, expectedHash: string, mode: RedditCatalogAccessMode): Promise<RedditCatalogGrant>;
  /** Internal creation receipt: adopt only a freshly created, independently verified native catalog. */
  adoptCreated?(scope: RedditCatalogScope, expectedCreationHash: string): Promise<RedditCatalogGrant>;
}
export function catalogGrant(scope: RedditCatalogScope, mode: RedditCatalogAccessMode = 'none', revision = 0): RedditCatalogGrant {
  const parsed = catalogScope.parse(scope);catalogAccessMode.parse(mode);
  if (!Number.isSafeInteger(revision) || revision < 0 || parsed.kind === 'catalog_creation' && (parsed.resourceId !== parsed.businessId || !['none', 'create'].includes(mode)) || parsed.kind === 'catalog' && mode === 'create') throw new AdportError('INVALID_INPUT', 'Invalid Reddit catalog access configuration.');
  return { scope: parsed, mode, revision, hash: createHash('sha256').update(JSON.stringify(['reddit', parsed.accountId, parsed.businessId, parsed.kind, parsed.resourceId, mode, revision])).digest('hex') };
}
export function catalogScopeKey(scope: RedditCatalogScope) { return catalogGrant(scope).hash; }
export async function requireCatalogAccess(store: RedditCatalogAccessStore | undefined, scope: RedditCatalogScope, write = false) {
  if (!store) throw new AdportError('POLICY_VIOLATION', 'Catalog access has not been selected for this project. An owner or admin must grant the exact Business/catalog in Accounts.');
  if (write && !store.canWrite) throw new AdportError('POLICY_VIOLATION', 'This connection cannot modify Reddit catalogs.');
  const grant = await store.authorize(scope, write);
  if (catalogScopeKey(grant.scope) !== catalogScopeKey(scope)) throw new AdportError('POLICY_VIOLATION', 'Catalog grant scope does not match the requested resource.');
  if (!(write ? grant.mode === 'write' : grant.mode === 'read' || grant.mode === 'write')) throw new AdportError('POLICY_VIOLATION', `This project does not have ${write ? 'write' : 'read'} access to the selected Reddit catalog. Ask an owner or admin to review catalog access in Accounts.`);
  return grant;
}

export const creationScope = (accountId: string, businessId: string): RedditCatalogScope => { const normalized = redditBusinessId.parse(businessId);return catalogScope.parse({ accountId, businessId: normalized, resourceId: normalized, kind: 'catalog_creation' }); };
export async function requireCatalogCreationAccess(store: RedditCatalogAccessStore | undefined, scope: RedditCatalogScope, write = false) {
  if (!store || scope.kind !== 'catalog_creation' || scope.resourceId !== scope.businessId || write && !store.canWrite) throw new AdportError('POLICY_VIOLATION', 'Catalog creation requires owner-delegated creation access and a writable connection.');
  const grant = await store.authorize(scope, write);
  if (catalogScopeKey(grant.scope) !== catalogScopeKey(scope) || grant.mode !== 'create') throw new AdportError('POLICY_VIOLATION', 'An owner must delegate catalog creation for this exact advertiser and Business. Existing catalog grants do not grant creation access.');
  return grant;
}

/** Local-owner scope, separate from OAuth secrets. No default Business wildcard. */
export class FileRedditCatalogAccessStore extends FileCatalogAccessStore<RedditCatalogScope, RedditCatalogAccessMode> implements RedditCatalogAccessStore {
  constructor(dir = path.join(adportHome(), 'catalog-access', 'reddit')) {
    super(dir, { platform: 'Reddit', scope: catalogScope, grant: catalogGrant, creationScope, requireCreation: requireCatalogCreationAccess });
  }
}
