import { z } from 'zod';
import { AdportError } from '../errors.js';
import { alertDeleteSchema, alertSaveSchema, alertsOutput, scheduledReportDeleteSchema, scheduledReportSaveSchema, scheduledReportsOutput, type MonitoringService } from '../monitoring.js';
import { defineTool, type AnyToolDefinition, type ToolContext } from './registry.js';
import { guardedWriteTool, platforms, serviceTarget } from './write.js';

function service(ctx: ToolContext): MonitoringService {
  if (!ctx.monitoring) throw new AdportError('NOT_CONNECTED', 'Alerts and scheduled reports need a hosted Adport project.');
  return ctx.monitoring;
}

const shared = { namespace: 'core', provider: 'monitoring', openWorld: false, contextTarget: (ctx: ToolContext) => serviceTarget('monitoring', service(ctx), ctx),
  catalog: { category: 'reporting', exposure: 'standard' } } as const;

/** Registered only by hosts that run a scheduler. */
export function monitoringTools(): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'alerts_list', namespace: 'core', catalog: shared.catalog, output: alertsOutput,
      description: 'List metric alerts with their current status, last checked value and evaluated dates, ongoing incident and last recovery.',
      input: z.object({}), annotations: { readOnly: true, openWorld: false },
      handler: async (_input, ctx) => service(ctx).listAlerts(platforms(ctx)),
    }),
    guardedWriteTool({ ...shared, name: 'alert_save', kind: 'update', payload: alertSaveSchema,
      description: 'Create or change an email alert on spend, CPA, ROAS or another normalized metric for one ad account or campaign. Emails once per incident and again on recovery. Never changes a campaign.' }),
    guardedWriteTool({ ...shared, name: 'alert_delete', kind: 'remove', payload: alertDeleteSchema, destructive: true,
      description: 'Delete an alert and its incident history. To stop it temporarily, use alert_save with enabled false.' }),
    defineTool({
      name: 'scheduled_reports_list', namespace: 'core', catalog: shared.catalog, output: scheduledReportsOutput,
      description: 'List emailed report schedules, their next delivery and the outcome of the last one.',
      input: z.object({}), annotations: { readOnly: true, openWorld: false },
      handler: async (_input, ctx) => service(ctx).listSchedules(platforms(ctx)),
    }),
    guardedWriteTool({ ...shared, name: 'scheduled_report_save', kind: 'update', payload: scheduledReportSaveSchema,
      description: 'Create or change a daily, weekly or monthly performance report emailed to project members.' }),
    guardedWriteTool({ ...shared, name: 'scheduled_report_delete', kind: 'remove', payload: scheduledReportDeleteSchema, destructive: true,
      description: 'Delete a report schedule. To stop it temporarily, use scheduled_report_save with enabled false.' }),
  ];
}
