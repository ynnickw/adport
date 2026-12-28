import { providerFailure } from '@adport/core';
import 'server-only';
import { type DateRange, type MetricName, type Report } from '@adport/core';
import { db } from '@/lib/db';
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
/** `grant` concerns the whole connection, `account` only the account that was read. */
type FailureKind = 'grant' | 'account' | 'rate_limit' | 'temporary';

export class ReadFailure extends Error {
  constructor(message: string, readonly kind: FailureKind) { super(message); }
  /** After a rejected grant or a rate limit, more calls to that platform would only make it worse. */
  get stopsPlatform() { return this.kind === 'grant' || this.kind === 'rate_limit'; }
}

export function classify(error: unknown, provider: string): ReadFailure {
  if (error instanceof ReadFailure) return error;
  const failure = providerFailure(error);
  const kind: FailureKind = failure === 'authorization' ? 'grant' : failure === 'permission' ? 'account'
    : failure === 'rate_limit' ? 'rate_limit' : 'temporary';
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

/** Each worker claims a job and runs it until nothing is due. Returns the number of errors. */
export async function pool(deadline: number, claim: () => Promise<(() => Promise<void>) | undefined>): Promise<number> {
  let errors = 0;
  const failed = (error: unknown) => { errors++; console.error('Monitoring step failed', { name: error instanceof Error ? error.name : 'unknown' }); };
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (Date.now() < deadline) {
      let job;
      // Nothing was claimed, so another try would only repeat the same query.
      try { job = await claim(); } catch (error) { return failed(error); }
      if (!job) return;
      try { await job(); } catch (error) { failed(error); }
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
