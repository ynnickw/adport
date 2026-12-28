import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { AdportError } from '../errors.js';
import { adportHome } from '../paths.js';

export const policySchema = z.object({
  /** The preview gate is structural and cannot be disabled. */
  require_validation: z.literal(true).default(true),
  /** Cloud projects can require a signed-in dashboard approval for provider writes. */
  require_dashboard_approval: z.boolean().optional(),
  /** Who approves ad changes in Cloud. 'admins' always requires dashboard approval, because only a signed-in person has a role. */
  dashboard_approvers: z.enum(['members', 'admins']).optional(),
  /** Created campaigns/ad groups/ads are coerced to PAUSED. */
  paused_creation: z.boolean().default(true),
  /** Reject budget changes exceeding this percentage of the current value. null = no cap. */
  max_budget_delta_pct: z.number().positive().nullable().default(25),
  /** Reject any budget set above this absolute value (micros). null = no cap. */
  max_daily_budget_micros: z.number().positive().nullable().default(null),
  /** Account ids that no write may touch. */
  protected_accounts: z.array(z.string()).default([]),
  /** How long a validated pending operation stays applicable. */
  pending_ttl_minutes: z.number().positive().default(15),
});

export type Policy = z.infer<typeof policySchema>;

/** Whether this project's ad changes are approved in the dashboard. */
export const approvesInDashboard = (policy: Policy): boolean => policy.require_dashboard_approval === true || policy.dashboard_approvers === 'admins';

/** People grant access to a catalog on the Accounts page. Its preview is confirmed there, by the runtime that made it. */
const CATALOG_ACCESS_TOOLS = new Set(['tiktok_set_catalog_access', 'reddit_set_catalog_access']);
export const approvableInDashboard = (operation: { tool: string }): boolean => !CATALOG_ACCESS_TOOLS.has(operation.tool);

export function requiresDashboardApproval(policy: Policy, operation: { provider: string; tool: string }): boolean {
  // An assistant must not be able to loosen the rules its own changes are checked against.
  if (operation.tool === 'brief_rules_save') return true;
  // Project files, notes, alerts, report schedules and browser-managed catalog permissions are not ad changes.
  return approvesInDashboard(policy) && !['media', 'monitoring', 'brief'].includes(operation.provider)
    && approvableInDashboard(operation);
}

export const DEFAULT_POLICY: Policy = policySchema.parse({});

export interface LoadedPolicy {
  policy: Policy;
  /** Where the policy came from: a file path or "defaults". */
  source: string;
}

/**
 * Resolution order: explicit path → $ADPORT_POLICY → ./adport.policy.yaml →
 * ${ADPORT_HOME}/policy.yaml → built-in defaults.
 * A file that exists but cannot be read, or has an unknown or invalid setting,
 * is a hard error. Never silently fall back to weaker rails.
 */
export async function loadPolicy(explicitPath?: string): Promise<LoadedPolicy> {
  const candidates = [
    explicitPath,
    process.env.ADPORT_POLICY,
    path.join(process.cwd(), 'adport.policy.yaml'),
    path.join(adportHome(), 'policy.yaml'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    let settings: unknown;
    try {
      settings = YAML.parse(await fs.readFile(candidate, 'utf8')) ?? {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AdportError('INVALID_INPUT', `Cannot read the policy file ${candidate}. Correct the file or its permissions, then try again. ${(error as Error).message}`);
      }
      if (candidate === explicitPath || candidate === process.env.ADPORT_POLICY) {
        throw new AdportError('INVALID_INPUT', `Policy file not found: ${candidate}`);
      }
      continue;
    }
    // Stored Cloud policies use the plain schema, so only a file rejects unknown settings.
    const parsed = policySchema.strict().safeParse(settings);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((issue) => [...issue.path, issue.message].join(': ')).join('. ');
      throw new AdportError('INVALID_INPUT', `Invalid policy file ${candidate}. ${problems}. Correct the file, then try again.`);
    }
    return { policy: parsed.data, source: candidate };
  }
  return { policy: DEFAULT_POLICY, source: 'defaults' };
}
