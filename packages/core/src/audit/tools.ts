import { z } from 'zod';
import { AdportError } from '../errors.js';
import { DATE_PRESETS } from '../model.js';
import { defineTool, type AnyToolDefinition, type ToolContext } from '../tools/registry.js';
import { fullCampaignReplacement } from '../tools/campaign-mappings.js';
import { AuditRunner } from './runner.js';
import { FindingsStore } from './store.js';
import type { AuditFinding } from './types.js';
import { auditOutput, recommendationsOutput, dismissOutput, recommendationApplyOutput } from '../tools/outputs.js';

const dateRangeSchema = z.union([
  z.enum(DATE_PRESETS),
  z.object({
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);

function visibleFindings(findings: AuditFinding[], ctx: ToolContext): AuditFinding[] {
  const profile = ctx.catalog?.selection.profile;
  if (profile !== 'standard' && profile !== 'full') return findings;
  const sources = ctx.registry?.list().find(tool => tool.name === 'campaign_set_status')?.sourceProviders;
  return findings.map(finding => {
    const action = finding.proposedAction;
    if (!action || action.tool !== finding.provider + '_set_campaign_status'
      || fullCampaignReplacement(action.tool) !== 'campaign_set_status'
      || !sources?.some(provider => provider === finding.provider)) return finding;
    const { account_id, campaign_id, campaign_ids, status, operation_status, configured_status } = action.input;
    const paused = status === 'PAUSED' || status === 'Paused' || status === 'paused'
      || operation_status === 'DISABLE' || configured_status === 'PAUSED';
    const id = campaign_id ?? (Array.isArray(campaign_ids) && campaign_ids.length === 1 ? campaign_ids[0] : undefined);
    if (!paused || account_id !== finding.accountId || id !== finding.entity.id) return finding;
    return { ...finding, proposedAction: {
      tool: 'campaign_set_status',
      input: { provider: finding.provider, account_id, campaign_id: id, status: 'paused' },
    } };
  });
}

export function auditTools(): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'audit_preview',
      output: auditOutput,
      namespace: 'audit',
      description:
        'Evaluate the cross-platform audit rule packs over connected accounts and return structured findings ' +
        'without persisting them. Use this read-only audit in Reader workspaces or for one-off analysis.',
      input: z.object({
        provider: z.string().optional(),
        account_ids: z.array(z.string()).optional(),
        date_range: dateRangeSchema.default('last_30_days'),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input, ctx) {
        const runner = new AuditRunner(ctx.providers, ctx.findings ?? new FindingsStore());
        const result = await runner.run({
          provider: input.provider,
          accountIds: input.account_ids,
          dateRange: input.date_range,
          persist: false,
        });
        return { ...result, findings: visibleFindings(result.findings, ctx) };
      },
    }),
    defineTool({
      name: 'audit_run',
      output: auditOutput,
      namespace: 'audit',
      description:
        'Run the cross-platform audit rule packs over connected accounts (campaign level). ' +
        'Persists structured findings for recommendation lifecycle management; some carry a ready-to-apply proposed action.',
      input: z.object({
        provider: z.string().optional(),
        account_ids: z.array(z.string()).optional(),
        date_range: dateRangeSchema.default('last_30_days'),
      }),
      // Both provider reads and persisted findings stay within connected accounts.
      annotations: { readOnly: false, openWorld: false },
      async handler(input, ctx) {
        const runner = new AuditRunner(ctx.providers, ctx.findings ?? new FindingsStore());
        const result = await runner.run({
          provider: input.provider,
          accountIds: input.account_ids,
          dateRange: input.date_range,
        });
        return { ...result, findings: visibleFindings(result.findings, ctx) };
      },
    }),
    defineTool({
      name: 'recommendations_list',
      output: recommendationsOutput,
      namespace: 'audit',
      description: 'List persisted audit findings/recommendations (default: open ones), most severe first.',
      input: z.object({
        status: z.enum(['open', 'dismissed', 'applied']).default('open'),
        provider: z.string().optional(),
      }),
      annotations: { readOnly: true },
      async handler(input, ctx) {
        const findings = await (ctx.findings ?? new FindingsStore()).list(input);
        return { findings: visibleFindings(findings, ctx), count: findings.length };
      },
    }),
    defineTool({
      name: 'recommendation_dismiss',
      output: dismissOutput,
      namespace: 'audit',
      description: 'Dismiss a finding (it will not be re-opened by future audit runs).',
      input: z.object({ finding_id: z.string() }),
      annotations: { readOnly: false },
      async handler(input, ctx) {
        const store = ctx.findings ?? new FindingsStore();
        if (!await store.get(input.finding_id)) {
          throw new AdportError('INVALID_INPUT', `Finding not found: ${input.finding_id}`);
        }
        const finding = await store.setStatus(input.finding_id, 'dismissed');
        return { finding };
      },
    }),
    defineTool({
      name: 'recommendation_apply',
      output: recommendationApplyOutput,
      namespace: 'audit',
      description:
        "Execute a finding's proposed action through the normal two-step write flow: first call returns the dry-run " +
        'preview and pending_operation_id; second call (with the id) applies and marks the finding applied.',
      input: z.object({
        finding_id: z.string(),
        pending_operation_id: z.string().optional(),
      }),
      annotations: { readOnly: false, openWorld: true },
      async handler(input, ctx) {
        if (!ctx.registry) {
          throw new AdportError('PROVIDER_ERROR', 'recommendation_apply requires a tool registry in context');
        }
        const store = ctx.findings ?? new FindingsStore();
        const finding = await store.get(input.finding_id);
        if (!finding) throw new AdportError('INVALID_INPUT', `Finding not found: ${input.finding_id}`);
        if (finding.status !== 'open') {
          throw new AdportError('INVALID_INPUT', `Finding ${input.finding_id} is ${finding.status}, not open`);
        }
        if (!finding.proposedAction) {
          throw new AdportError(
            'INVALID_INPUT',
            `Finding ${input.finding_id} has no proposed action — it needs human judgment (${finding.recommendation})`,
          );
        }
        const result = (await ctx.registry.call(
          finding.proposedAction.tool,
          {
            ...finding.proposedAction.input,
            ...(input.pending_operation_id ? { pending_operation_id: input.pending_operation_id } : {}),
          },
          ctx,
        )) as { status?: string };
        if (result.status === 'applied') {
          await store.setStatus(finding.id, 'applied');
        }
        return { finding_id: finding.id, action: finding.proposedAction, result };
      },
    }),
  ];
}
