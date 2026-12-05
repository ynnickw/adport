// Operator-only configuration for a separate self-managed installation.
// No browser action, API key, or request can call this command.
import postgres from 'postgres';

const [id, ...flags] = process.argv.slice(2);
if (!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) || flags.some(flag => flag !== '--apply') || flags.length > 1) {
  throw new Error('Usage: provision-self-managed.mjs <organization-group-id> [--apply]');
}
if (process.env.ADPORT_DEPLOYMENT_MODE !== 'self-managed' || process.env.VERCEL) throw new Error('Run this from your own self-managed installation only.');
const base = new URL(process.env.ADPORT_CLOUD_BASE_URL ?? '');
if (base.hostname === 'adport.dev' || base.hostname.endsWith('.adport.dev')) throw new Error('This command is not available for Adport Cloud.');
if (process.env.STRIPE_SECRET_KEY || process.env.STRIPE_WEBHOOK_SECRET) throw new Error('Self-managed installations must not use hosted billing credentials.');
const adminUrl = process.env.ADPORT_SELF_MANAGED_ADMIN_DB_URL;
if (!adminUrl || !process.env.SUPABASE_DB_URL) throw new Error('Set the admin and runtime connection URLs for your own installation.');
const adminTarget = new URL(adminUrl), runtimeTarget = new URL(process.env.SUPABASE_DB_URL);
if (!['postgres:', 'postgresql:'].includes(adminTarget.protocol) || adminTarget.host !== runtimeTarget.host || adminTarget.pathname !== runtimeTarget.pathname) {
  throw new Error('The administrative connection must target the same database host, port and database as this installation.');
}
const sql = postgres(adminUrl, { max: 1, prepare: false, connection: { application_name: 'adport-self-managed-provision' } });
try {
  await sql.begin(async tx => {
    const [row] = await tx`select company.default_project_id, subscription.plan, subscription.status, subscription.billing_provider,
      subscription.provider_customer_id, subscription.provider_subscription_id
      from public.organization_groups company join public.organization_subscriptions subscription on subscription.organization_id = company.id
      where company.id = ${id} for update of company, subscription`;
    if (!row) throw new Error('Organization not found; sign up and create a workspace on your installation first.');
    if (row.billing_provider || row.provider_customer_id || row.provider_subscription_id) throw new Error('Refusing to modify an organization with hosted billing history.');
    if (row.plan === 'enterprise' && row.status === 'active') {
      console.log('Self-managed organization already configured.');
      return;
    }
    console.log(JSON.stringify({ organizationId: id, current: row.plan, new: 'enterprise', applies: flags.includes('--apply') }));
    if (!flags.includes('--apply')) return;
    await tx`update public.organization_subscriptions set plan = 'enterprise', status = 'active' where organization_id = ${id}`;
    await tx`insert into public.audit_events (organization_id, event, provider, tool, account_id, summary)
      values (${row.default_project_id}, 'settings_updated', 'cloud', 'self_managed_provision', '-', 'Operator configured self-managed capacity')`;
    console.log('Self-managed capacity configured. Authentication, permissions, approvals and policies are unchanged.');
  });
} finally {
  await sql.end();
}
