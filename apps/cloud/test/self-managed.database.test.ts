import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeDbForTests, db } from '@/lib/db';
import { admin, createTestUser, describeDatabase } from './fixtures/supabase';
import { resolveMembership } from '@/lib/repository';
import { applyPlanToPrincipal, getOrganizationEntitlement } from '@/lib/billing/plans';

describeDatabase('self-managed organization operator provisioning', () => {
  let user: string;
  let project: string;
  let company: string;
  beforeAll(async () => {
    user = (await createTestUser('self-managed')).id;
    project = (await resolveMembership(user)).organizationId;
    const row = await getOrganizationEntitlement(project);
    company = row.billingOrganizationId!;
  });
  afterAll(async () => {
    if (project) await db()`delete from public.organizations where id = ${project}`;
    if (user) await admin.auth.admin.deleteUser(user);
    await closeDbForTests();
  });
  it('requires explicit independent deployment and preserves existing role and policy boundaries', async () => {
    const run = (mode: string, flags: string[] = []) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ADPORT_DEPLOYMENT_MODE: mode, ADPORT_SELF_MANAGED_ADMIN_DB_URL: process.env.SUPABASE_DB_URL,
        ADPORT_CLOUD_BASE_URL: 'https://self-managed.example.test' };
      delete env.STRIPE_SECRET_KEY;
      delete env.STRIPE_WEBHOOK_SECRET;
      return spawnSync(process.execPath, ['scripts/provision-self-managed.mjs', company, ...flags], { env, encoding: 'utf8' });
    };
    expect(run('hosted', ['--apply']).status).not.toBe(0);
    expect(run('self-managed').status).toBe(0);
    expect((await getOrganizationEntitlement(project)).plan.id).toBe('free');
    expect(run('self-managed', ['--apply']).status).toBe(0);
    expect((await getOrganizationEntitlement(project)).plan.id).toBe('enterprise');
    const viewer = await applyPlanToPrincipal({ organizationId: project, userId: user, role: 'viewer', scopes: ['tools:read', 'tools:write'] });
    expect(viewer.scopes).toEqual(['tools:read']);
    const owner = await applyPlanToPrincipal({ organizationId: project, userId: user, role: 'owner', scopes: ['tools:read', 'tools:write'] });
    expect(owner.scopes).toContain('tools:write');
    const audit = await db()`select tool from public.audit_events where organization_id = ${project} and tool = 'self_managed_provision'`;
    expect(audit).toHaveLength(1);
    expect(run('self-managed', ['--apply']).status).toBe(0);
    expect(await db()`select tool from public.audit_events where organization_id = ${project} and tool = 'self_managed_provision'`).toHaveLength(1);
  });
});
