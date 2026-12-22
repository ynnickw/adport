import 'server-only';
import { AdportError, alertDeleteSchema, alertSaveSchema, scheduledReportDeleteSchema, scheduledReportSaveSchema, type MonitoringService, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { requireScope } from '../auth/principal';
import { getOrganizationEntitlement } from '../billing/plans';
import { billingUpgradePath, PlanLimitError } from '../billing/plan-limit';
import type { TenantPrincipal } from '../types';
import { deleteAlert, deleteSchedule, describeAlertChanges, describeScheduleChanges, findAlert, findSchedule, listAlerts, listSchedules, requireMonitoringCapacity, resolveAlert, resolveSchedule, saveAlert, saveSchedule, type PlatformScope } from './store';

const preview = (summary: string, changes: string[]): WritePreview => ({ summary, changes, coercions: [], budgetDeltas: [], serverValidated: true });

/** The assistant-facing side of alerts and schedules. It has no access to any ad platform. */
export class ProjectMonitoring implements MonitoringService {
  constructor(private readonly principal: TenantPrincipal) {}

  get scopeId() { return this.principal.organizationId; }

  async listAlerts(providers: PlatformScope) {
    requireScope(this.principal, 'tools:read');
    const { items, used, plan, emailReady } = await listAlerts(this.scopeId, providers);
    return { alerts: items.map(({ recipientIds: _ids, ...alert }) => alert), limit: { used, max: plan.maxAlerts, check_every_hours: plan.alertCheckHours }, email_ready: emailReady };
  }

  async listSchedules(providers: PlatformScope) {
    requireScope(this.principal, 'tools:read');
    const { items, used, plan, emailReady } = await listSchedules(this.scopeId, providers);
    return { schedules: items.map(({ recipientIds: _ids, ...schedule }) => schedule), limit: { used, max: plan.maxScheduledReports }, email_ready: emailReady };
  }

  async previewWrite(op: WriteOperation, providers: PlatformScope): Promise<WritePreview> {
    this.authorize(op);
    return withUpgradeLink(async () => {
      switch (op.tool) {
        case 'alert_save': {
          const resolved = await resolveAlert(this.principal, alertSaveSchema.parse(op.payload), providers), { existing, rule } = resolved;
          await requireMonitoringCapacity('alerts', this.principal, db(), existing?.id ?? null, rule.enabled && !existing?.enabled);
          const { plan } = await getOrganizationEntitlement(this.scopeId);
          return preview(`${existing ? 'Update' : 'Create'} alert "${rule.name}"`, describeAlertChanges(resolved, plan.alertCheckHours));
        }
        case 'alert_delete': {
          const rule = await findAlert(this.scopeId, alertDeleteSchema.parse(op.payload).alert_id, providers);
          return preview(`Delete alert "${rule.name}"`, ['Its incident history is deleted too. No campaign is changed.']);
        }
        case 'scheduled_report_save': {
          const resolved = await resolveSchedule(this.principal, scheduledReportSaveSchema.parse(op.payload), providers), { existing, schedule } = resolved;
          await requireMonitoringCapacity('scheduled_reports', this.principal, db(), existing?.id ?? null, schedule.enabled && !existing?.enabled);
          return preview(`${existing ? 'Update' : 'Create'} scheduled report "${schedule.name}"`, describeScheduleChanges(resolved));
        }
        case 'scheduled_report_delete': {
          const schedule = await findSchedule(this.scopeId, scheduledReportDeleteSchema.parse(op.payload).schedule_id, providers);
          return preview(`Delete scheduled report "${schedule.name}"`, ['No further reports are sent from this schedule.']);
        }
        default: throw new AdportError('UNKNOWN_TOOL', `Unknown monitoring action ${op.tool}.`);
      }
    });
  }

  async applyWrite(op: WriteOperation, providers: PlatformScope): Promise<WriteResult> {
    this.authorize(op);
    return withUpgradeLink(async () => {
      switch (op.tool) {
        case 'alert_save': return { applied: true, resourceIds: [(await saveAlert(this.principal, alertSaveSchema.parse(op.payload), providers)).id] };
        case 'scheduled_report_save': return { applied: true, resourceIds: [(await saveSchedule(this.principal, scheduledReportSaveSchema.parse(op.payload), providers)).id] };
        case 'alert_delete': {
          const { alert_id } = alertDeleteSchema.parse(op.payload);
          await deleteAlert(this.principal, alert_id, providers);
          return { applied: true, resourceIds: [alert_id] };
        }
        case 'scheduled_report_delete': {
          const { schedule_id } = scheduledReportDeleteSchema.parse(op.payload);
          await deleteSchedule(this.principal, schedule_id, providers);
          return { applied: true, resourceIds: [schedule_id] };
        }
        default: throw new AdportError('UNKNOWN_TOOL', `Unknown monitoring action ${op.tool}.`);
      }
    });
  }

  private authorize(op: WriteOperation) {
    requireScope(this.principal, 'tools:write');
    if (op.accountId !== this.scopeId) throw new AdportError('INVALID_INPUT', 'This belongs to another project.');
  }
}

async function withUpgradeLink<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (!(error instanceof PlanLimitError)) throw error;
    const url = new URL(billingUpgradePath(error.details), env().ADPORT_CLOUD_BASE_URL).href;
    throw new AdportError('PLAN_LIMIT', `${error.message} ${url}`, { upgrade_url: url });
  }
}
