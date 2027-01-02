import { z } from 'zod';
import type { ChangeSet } from '../policy/change-set.js';
import { AdportError } from '../errors.js';
import type { BriefService } from '../brief.js';
import type { MonitoringService } from '../monitoring.js';
import type { AdProvider, WriteKind, WriteOperation, WritePreview } from '../provider.js';
import { additionalAccountIds, defineTool, type AnyToolDefinition, type ToolContext } from './registry.js';
import { writeOutput } from './outputs.js';
import { reviewWrite } from './review.js';
import { MEDIA_UPLOAD_TOOLS } from './media-distribution.js';
import type { ToolProvider } from './catalog.js';

const TWO_STEP_NOTE =
  'Apply with IDENTICAL arguments and the ID from preview.';

/** The fingerprint is only for the check when applying. */
const shown = (op: WriteOperation, { fingerprint: _fingerprint, affectedAccountIds: _affected, ...preview }: WritePreview) => ({ ...preview, review: reviewWrite(op, preview) });

/** A connection limited to some platforms only sees and edits project data for those platforms. */
export const platforms = (ctx: ToolContext) => ctx.catalog?.selection.providers ?? null;

/** Lets a hosted project service pass the policy gate like an ad platform. */
export function serviceTarget(id: string, service: BriefService | MonitoringService, ctx: ToolContext) {
  const selected = platforms(ctx);
  const provider: AdProvider = {
    id, capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [],
    report: async () => { throw new AdportError('INVALID_INPUT', 'Use the report tool for performance data.'); },
    previewWrite: op => service.previewWrite(op, selected), applyWrite: op => service.applyWrite(op, selected),
  };
  return { provider, accountId: service.scopeId };
}

/**
 * Wrap a provider mutation as a two-step (validate → apply) tool.
 * This is the only sanctioned way to expose a write; the handler always goes
 * through the policy engine, so rails and audit logging cannot be skipped.
 */
export function guardedWriteTool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  namespace: string;
  description: string;
  provider: string;
  sourceProviders?: AnyToolDefinition['sourceProviders'];
  kind: WriteKind;
  payload: S;
  hosted?: { description: string; payload: z.ZodObject<z.ZodRawShape> };
  standard?: { description: string; payload: z.ZodObject<z.ZodRawShape> };
  destructive?: boolean;
  openWorld?: boolean;
  fileInputs?: AnyToolDefinition['fileInputs'];
  sensitiveInputs?: AnyToolDefinition['sensitiveInputs'];
  additionalAccountInputs?: AnyToolDefinition['additionalAccountInputs'];
  catalog?: AnyToolDefinition['catalog'];
  /** Resolve project resources or an explicitly selected provider before entering the policy gate. */
  contextTarget?: (ctx: ToolContext, input: z.infer<S>) => { provider: AdProvider; accountId: string };
  /** Replaces personal data with hashes before anything is previewed, stored or audited. Must leave its own result unchanged. */
  protect?: (ctx: ToolContext, input: z.infer<S>) => Record<string, unknown>;
  /** Resolve the independent native changes covered by one preview and approval. */
  changeSet?: (ctx: ToolContext, input: z.infer<S>) => Promise<ChangeSet>;
  /** Rebuild the payload for a connection limited to some platforms, when provider is not a top-level field. */
  payloadForProviders?: (providers: readonly ToolProvider[]) => z.ZodObject<z.ZodRawShape>;
}): AnyToolDefinition {
  const approvalFields = {
    ...(def.contextTarget ? {} : { account_id: z.string().min(1) }),
    pending_operation_id: z
      .string()
      .optional()
      .describe('Omit to preview. Supply to apply.'),
  };

  return defineTool({
    name: def.name,
    namespace: def.namespace,
    ...(def.sourceProviders ? { sourceProviders: def.sourceProviders } : {}),
    description: `${def.description}\n\n${TWO_STEP_NOTE}`,
    input: def.payload.safeExtend(approvalFields),
    ...(def.payloadForProviders ? { inputForProviders: providers => def.payloadForProviders!(providers).safeExtend(approvalFields) } : {}),
    ...(def.hosted ? { hosted: {
      description: `${def.hosted.description}\n\n${TWO_STEP_NOTE}`,
      input: def.hosted.payload.safeExtend(approvalFields),
    } } : {}),
    ...(def.standard ? { standard: {
      description: `${def.standard.description}\n\n${TWO_STEP_NOTE}`,
      input: def.standard.payload.safeExtend(approvalFields),
    } } : {}),
    output: writeOutput,
    ...(def.catalog ? { catalog: def.catalog } : {}),
    ...(def.fileInputs ? { fileInputs: def.fileInputs } : {}),
    ...(def.sensitiveInputs ? { sensitiveInputs: def.sensitiveInputs } : {}),
    ...(def.additionalAccountInputs ? { additionalAccountInputs: def.additionalAccountInputs } : {}),
    annotations: { readOnly: false, destructive: def.destructive ?? !MEDIA_UPLOAD_TOOLS.has(def.name), ...(def.openWorld === undefined ? {} : { openWorld: def.openWorld }) },
    async handler(raw, ctx) {
      const target = def.contextTarget?.(ctx, raw as z.infer<S>);
      const { account_id, pending_operation_id, ...payload } = (def.protect?.(ctx, raw as z.infer<S>) ?? raw) as Record<string, unknown> & {
        account_id: string;
        pending_operation_id?: string;
      };
      let provider = target?.provider ?? ctx.providers.get(def.provider);
      const trackUpload = ctx.media?.trackUpload?.bind(ctx.media);
      if (trackUpload && MEDIA_UPLOAD_TOOLS.has(def.name) && typeof payload.media_id === 'string' && typeof payload.expected_sha256 === 'string') {
        const native = provider, media_id = payload.media_id, expected_sha256 = payload.expected_sha256;
        provider = { id: native.id, capabilities: () => native.capabilities(), listAccounts: () => native.listAccounts(), report: query => native.report(query), previewWrite: (op, guard) => native.previewWrite(op, guard),
          applyWrite: (op, guard) => trackUpload({ media_id, expected_sha256, provider: native.id, account_id, tool: def.name }, () => native.applyWrite(op, guard)) };
      }
      const accounts = additionalAccountIds(def, payload);
      const op: WriteOperation = {
        tool: def.name,
        provider: target?.provider.id ?? def.provider,
        accountId: target?.accountId ?? account_id,
        ...(accounts.length ? { affectedAccountIds: accounts } : {}),
        kind: def.kind,
        payload,
      };
      const set = await def.changeSet?.(ctx, raw as z.infer<S>);
      if (!pending_operation_id) {
        const outcome = set ? await ctx.engine.validateSet(op, set) : await ctx.engine.validate(provider, op, ctx.fromFinding);
        return {
          status: 'pending_validation',
          applied: false,
          pending_operation_id: outcome.pendingOperationId,
          expires_at: outcome.expiresAt,
          preview: shown(op, outcome.preview),
          ...(outcome.dashboardApprovalUrl ? { dashboard_approval_url: outcome.dashboardApprovalUrl } : {}),
          next_step: outcome.dashboardApprovalUrl
            ? 'Ask an authorized user to review and apply this change in the Adport dashboard.'
            : outcome.delegated
            ? 'Owner-delegated campaign pause. You may apply this exact preview once with pending_operation_id. Adport rechecks authority and the shared limit. Reconcile uncertain outcomes before any new attempt.'
            : 'Show the user this preview and wait. Apply only after they approve it, or if they already told you to make this change without a review: call this tool again with the same arguments plus pending_operation_id. If the preview shows as a card, the user can also apply it there. Do not apply it a second time.',
        };
      }
      const outcome = set ? await ctx.engine.applySet(op, set, pending_operation_id) : await ctx.engine.apply(provider, op, pending_operation_id);
      return { status: 'applied', applied: true, result: outcome.result, preview: shown(op, outcome.preview) };
    },
  });
}
