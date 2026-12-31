import { PiArrowUpRight, PiArrowRight } from 'react-icons/pi';
import { DashboardLink } from '@/components/dashboard/dashboard-navigation';
import { DashboardPageHeader } from '@/components/ui/ui';
import { canAdminister, requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { dashboardPage } from '../load';
import { IntegrationIdentity } from './identity';
import { SlackReports } from './slack';
import styles from './integrations.module.css';

export const metadata = { title: 'Integrations' };
export default dashboardPage('/dashboard/integrations', metadata.title, IntegrationsPage);

const guides = 'https://www.adport.dev/integrations/';
const apps = {
  shopify: {
    name: 'Shopify', description: 'Check advertised products and discount codes, or draft a paused campaign.',
    href: '/shopify', action: 'Open Shopify',
  },
  discord: {
    name: 'Discord', description: 'Use /adport for setup help. Daily reports require your own bot and scheduler.',
    href: 'https://discord.com/discovery/applications/1586737858348191846', action: 'Add to Discord',
    guide: guides + 'discord#setup',
  },
  teams: {
    name: 'Microsoft Teams', description: 'Check spend with a read-only key. Scheduled channel reports use Teams Workflows.',
    href: '/teams', action: 'Open report', guide: 'https://github.com/ynnickw/adport-integrations/blob/main/integrations/reporting/README.md#cloud-installation-entry-points',
  },
  n8n: {
    name: 'n8n', description: 'Schedule reports and send the results to your next workflow step.',
    href: guides + 'n8n', action: 'Setup guide',
  },
  supabase: {
    name: 'Supabase', description: 'Sync daily ad metrics to your Postgres database with an Edge Function.',
    href: guides + 'supabase', action: 'Setup guide',
  },
};

function AppRow({ id }: { id: keyof typeof apps }) {
  const app = apps[id];
  return <div className={'settings-row ' + styles.row}>
    <IntegrationIdentity id={id} name={app.name}>{app.description}</IntegrationIdentity>
    <div className={'settings-row-actions ' + styles.actions}>
      {'guide' in app && <a className="link-button settings-link" href={app.guide} target="_blank" rel="noreferrer"
        aria-label={app.name + ' setup guide'}>Setup guide</a>}
      <a href={app.href} target="_blank" rel="noreferrer" className="button secondary small"
        aria-label={app.action + ' (' + app.name + ')'}>{app.action} <PiArrowUpRight aria-hidden="true" /></a>
    </div>
  </div>;
}

async function IntegrationsPage({ searchParams }: { searchParams?: Promise<Record<string, unknown>> } = {}) {
  const tenant = await requireDashboardTenant();
  if (!canAdminister(tenant)) return <main className="page">
    <DashboardPageHeader title="Integrations" />
    <p>Only project owners and admins can manage integrations.</p>
  </main>;
  const slack = await SlackReports({ project: tenant.organizationId, status: (await searchParams)?.slack });
  return <main className="page settings-page">
    <DashboardPageHeader title="Integrations" action={
      <DashboardLink className="link-button settings-link" href="/dashboard/developer">API keys <PiArrowRight aria-hidden="true" /></DashboardLink>
    } />
    <section className="settings-section" aria-labelledby="messaging">
      <div className="settings-section-head"><h2 id="messaging">Messaging</h2></div>
      {slack}
      <AppRow id="discord" />
      <AppRow id="teams" />
    </section>
    <section className="settings-section" aria-labelledby="automation">
      <div className="settings-section-head"><h2 id="automation">Automation &amp; data</h2></div>
      <AppRow id="shopify" />
      <AppRow id="n8n" />
      <AppRow id="supabase" />
    </section>
  </main>;
}
