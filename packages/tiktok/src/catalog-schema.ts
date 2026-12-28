import { AdportError, ConnectionError } from '@adport/core';
import { z } from 'zod';
import { refusalMessage } from './client.js';

export const catalogId = z.string().regex(/^\d{1,30}$/);
export const nativeId = z.union([catalogId, z.number().int().positive().safe()]).transform(String);
export const count = z.number().int().nonnegative().safe();
export const catalogHash = z.string().regex(/^[a-f0-9]{64}$/);
export const catalogInput = z.object({ account_id: catalogId, bc_id: catalogId, catalog_id: catalogId }).strict();

export const catalogPermissionSelection = z.object({ account_id: catalogId, bc_id: catalogId, catalog_id: catalogId.optional(), resource_kind: z.enum(['catalog', 'catalog_creation', 'catalog_migration']).optional() }).strict();
export const validCatalogPermission = (input: { catalog_id?: string; resource_kind?: string; mode?: string; acknowledge_source_ownership?: boolean; acknowledge_shared_effects?: boolean }) => input.resource_kind === 'catalog_creation'
  ? !input.catalog_id && (!input.mode || ['none', 'create'].includes(input.mode))
  : input.resource_kind === 'catalog_migration'
    ? !!input.catalog_id && (!input.mode || input.mode === 'none' || input.mode === 'migrate' && input.acknowledge_source_ownership === true && input.acknowledge_shared_effects === true)
    : !!input.catalog_id && (!input.mode || ['none', 'read', 'write'].includes(input.mode));
export const catalogPermissionSnapshot = catalogPermissionSelection.refine(validCatalogPermission, 'Choose an exact catalog/transfer, or creation delegation without a catalog ID');

/** Keeps only the code and request ID of a provider error, never its native body. */
export const catalogFailure = (error: unknown, message: string, known: Record<string, unknown> = {}) => {
  const details = error instanceof AdportError && error.details && typeof error.details === 'object' ? error.details as Record<string, unknown> : {};
  const code = details.provider_code ?? details.code;
  return new AdportError('PROVIDER_ERROR', refusalMessage(error) ?? message, { ...(Number.isSafeInteger(code) ? { provider_code: code } : {}), ...(typeof details.request_id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(details.request_id) ? { request_id: details.request_id } : {}), ...known });
};
/** Missing access and a missing answer already say what to do, so only other errors of a read are replaced. */
export const catalogReadFailure = (error: unknown, message: string) =>
  error instanceof ConnectionError || error instanceof AdportError && ['POLICY_VIOLATION', 'NOT_CONNECTED'].includes(error.code) ? error : catalogFailure(error, message);
