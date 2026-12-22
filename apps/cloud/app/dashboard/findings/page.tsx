import { dashboardPage } from '../load';
import { Empty, DashboardPageHeader, formatDate, formatRelative } from '@/components/ui/ui';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { PostgresFindingsStore } from '@/lib/repository';
import { getAssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import { CopyButton } from '@/components/ui/copy-button';
import { Disclosure } from '@/components/ui/controls';
import { FindingActions } from './finding-actions';
import { applyPlanToPrincipal } from '@/lib/billing/plans';
import { FindingsTable } from './findings-table';

export const metadata = { title: 'Findings' };

export default dashboardPage('/dashboard/findings', metadata.title, FindingsPage);

async function FindingsPage() {
  const tenant = await requireDashboardTenant();
  const principal = await applyPlanToPrincipal({ ...tenant, scopes: ['tools:read', 'tools:write'] });
  const projectId = tenant.role !== 'viewer' && principal.scopes.includes('tools:write') ? tenant.organizationId : undefined;
  const findings = await new PostgresFindingsStore(tenant.organizationId).list();
  const assistant = findings.length === 0 ? await getAssistantConnectionStatus({ ...tenant, scopes: [] }).catch(() => undefined) : undefined;
  const prompt = 'Run an Adport audit of the enabled ad accounts in this project. Report findings only; don’t apply changes.';
  return (
    <main className="page">
      <DashboardPageHeader title="Findings" showDescription={false} action={projectId && <FindingActions projectId={projectId} />} />
      <section className="card">
        {findings.length === 0 ? (
          projectId ? <Empty title="No findings yet" copy="Run an audit to check your campaigns." /> : assistant?.authorized ? <div className="empty">
            <h2>No findings yet</h2><p>Run an audit in your assistant to see what needs attention.</p>
            <CopyButton className="finding-prompt" value={prompt} label="Copy audit prompt" />
            <Disclosure className="finding-prompt-details" label="View prompt">{prompt}</Disclosure>
          </div> : <Empty title="No findings yet" copy={assistant ? 'Connect an assistant to run an audit.' : 'Run an audit in your assistant to see findings.'} href="/dashboard/agents" action={assistant ? 'Connect assistant' : 'View assistants'} />
        ) : (
          <FindingsTable projectId={projectId} key={tenant.organizationId} findings={findings.map(({ proposedAction, id, title, detail, recommendation, severity, provider, accountId, entity, status, updatedAt }) =>
            ({ actionable: Boolean(proposedAction), id, title, detail, recommendation, severity, provider, accountId, entity, status, updatedAt, updatedLabel: formatRelative(updatedAt), updatedTitle: formatDate(updatedAt) }))} />
        )}
      </section>
    </main>
  );
}
