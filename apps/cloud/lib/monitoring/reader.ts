import 'server-only';
import type { DateRange, MetricName, Report } from '@adport/core';
import { db } from '@/lib/db';
import { canonicalAccountId } from '../connections/account-scope';
import { describeProviderError } from '../connections/provider-errors';
import { emailReady } from '../email/send';
import { createTenantRuntime } from '../runtime/runtime';
import { availableAccounts, projectMembers, type AvailableAccount } from './store';

// Shared by the alert, report and budget checks.
export const CONCURRENCY = 4;
const READ_TIMEOUT_MS = 45_000, ROW_LIMIT = 1000;
/** One large or slow project must not use up everyone's run. */
export const PROJECT_BUDGET_MS = 90_000;

export type Reader = (provider: string, query: { accountId: string; level: 'account' | 'campaign'; metrics: MetricName[]; dateRange: DateRange }) => Promise<Report>;
export type FailureKind = 'access' | 'rate_limit' | 'temporary';

export class ReadFailure extends Error {
  constructor(message: string, readonly kind: FailureKind) { super(message); }
}

export function classify(error: unknown, provider: string): ReadFailure {
  if (error instanceof ReadFailure) return error;
  const raw = error instanceof Error ? error.message : String(error);
  const kind: FailureKind = /\b429\b|rate.?limit|too many requests|quota|resource_exhausted/i.test(raw) ? 'rate_limit'
    : /\b40[13]\b|invalid_grant|expired|revoked|permission|not connected/i.test(raw) ? 'access' : 'temporary';
  // Never log account data or upstream bodies. They can contain customer details.
  console.error('Monitoring read failed', { provider, kind });
  return new ReadFailure(describeProviderError(error, provider).replace(/ Retry in a moment\.$/, '').slice(0, 500), kind);
}

/** Read-only by construction: this principal has no write scope and only the report call is exposed. */
export async function projectReader(projectId: string): Promise<Reader> {
  const runtime = await createTenantRuntime({ organizationId: projectId, scopes: ['tools:read'] }, { surface: 'dashboard' });
  return async (provider, { accountId, ...query }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        runtime.ctx.providers.get(provider).report({ ...query, accountIds: [accountId], limit: ROW_LIMIT }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadFailure('The platform did not respond in time.', 'temporary')), READ_TIMEOUT_MS); }),
      ]);
    } finally { clearTimeout(timer); }
  };
}

export const findAccount = (accounts: AvailableAccount[], provider: string, id: string) =>
  accounts.find(account => account.provider === provider && canonicalAccountId(provider, account.accountId) === canonicalAccountId(provider, id));

export async function pool(deadline: number, work: () => Promise<boolean>): Promise<number> {
  let errors = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (Date.now() < deadline) {
      try { if (!await work()) return; }
      catch (error) { errors++; console.error('Monitoring step failed', { name: error instanceof Error ? error.name : 'unknown' }); }
    }
  }));
  return errors;
}

export interface ProjectContext { id: string; name: string; accounts: AvailableAccount[]; memberIds: Set<string>; emailReady: boolean }

export async function projectContext(id: string): Promise<ProjectContext> {
  const [accounts, members, [project]] = await Promise.all([
    availableAccounts(id), projectMembers(id), db()<Array<{ name: string }>>`select name from public.organizations where id = ${id}`,
  ]);
  return { id, name: project?.name ?? 'your project', accounts, memberIds: new Set(members.map(member => member.userId)), emailReady: emailReady() };
}
