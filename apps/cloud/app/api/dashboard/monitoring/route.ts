import { z } from 'zod';
import { alertDeleteSchema, alertSaveSchema, scheduledReportDeleteSchema, scheduledReportSaveSchema } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { describeProviderError } from '@/lib/connections/provider-errors';
import { env } from '@/lib/env';
import { apiError, noStoreJson } from '@/lib/http';
import { availableAccounts, deleteAlert, deleteSchedule, leaveMonitoring, saveAlert, saveSchedule } from '@/lib/monitoring/store';
import { enforceRateLimit, recordAudit } from '@/lib/repository';
import { createTenantRuntime } from '@/lib/runtime/runtime';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save_alert'), alert: alertSaveSchema.strict() }).strict(),
  z.object({ action: z.literal('delete_alert'), ...alertDeleteSchema.shape }).strict(),
  z.object({ action: z.literal('save_report'), report: scheduledReportSaveSchema.strict() }).strict(),
  z.object({ action: z.literal('delete_report'), ...scheduledReportDeleteSchema.shape }).strict(),
  z.object({ action: z.literal('leave'), kind: z.enum(['alert', 'report']), id: z.uuid() }).strict(),
  z.object({ action: z.literal('campaigns'), provider: z.string().min(1).max(40), ad_account_id: z.string().min(1).max(200) }).strict(),
]);
const fail = (error: string, status = 400) => noStoreJson({ error }, status);

export async function POST(request: Request) {
  if (request.headers.has('authorization') || request.headers.get('origin') !== new URL(env().ADPORT_CLOUD_BASE_URL).origin) return fail('Sign in to continue.', 403);
  const project = z.uuid().safeParse(new URL(request.url).searchParams.get('projectId'));
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !project.success) return fail('Check the values and try again.');
  const input = parsed.data;
  try {
    const principal = await sessionPrincipal(project.data);
    if (!principal.userId || principal.organizationId !== project.data) return fail('Project access required.', 403);
    if (!await enforceRateLimit(`monitoring:${project.data}:${principal.userId}`, 60)) return fail('Try again in a minute.', 429);
    if (input.action === 'leave') {
      const left = await leaveMonitoring(input.kind, input.id, principal.userId, project.data);
      return left ? noStoreJson({ message: 'You no longer receive these emails.' }) : fail('It no longer exists. Refresh the page.', 404);
    }
    if (principal.role === 'viewer' || !principal.scopes.includes('tools:write')) return fail('Project write access required.', 403);
    if (input.action === 'campaigns') {
      const account = (await availableAccounts(project.data)).find(item => item.provider === input.provider && item.accountId === input.ad_account_id);
      if (!account) return fail('This account is not enabled in the project.', 404);
      try {
        const runtime = await createTenantRuntime(principal);
        const report = await runtime.ctx.providers.get(account.provider).report({ accountIds: [account.accountId], level: 'campaign', metrics: ['spend'], dateRange: 'last_30_days', limit: 500 });
        const campaigns = new Map(report.rows.map(row => [row.entity.id, row.entity.name || row.entity.id]));
        return noStoreJson({ campaigns: [...campaigns].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)), truncated: report.truncated === true });
      } catch (error) { return fail(describeProviderError(error, account.provider), 502); }
    }
    const result = input.action === 'save_alert' ? await saveAlert(principal, input.alert)
      : input.action === 'delete_alert' ? await deleteAlert(principal, input.alert_id)
        : input.action === 'save_report' ? await saveSchedule(principal, input.report) : await deleteSchedule(principal, input.schedule_id);
    await recordAudit(principal, { event: 'settings_updated', provider: 'monitoring',
      tool: { save_alert: 'alert_save', delete_alert: 'alert_delete', save_report: 'scheduled_report_save', delete_report: 'scheduled_report_delete' }[input.action],
      accountId: project.data, summary: result.summary });
    return noStoreJson({ message: `${result.summary}.` });
  } catch (error) { return apiError(error); }
}
