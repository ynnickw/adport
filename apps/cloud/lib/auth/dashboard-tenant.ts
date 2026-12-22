import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';
import { db } from '@/lib/db';
import type { TenantPrincipal } from '../types';
import { cookies, headers } from 'next/headers';
import { REQUEST_PATH_HEADER, safeReturnPath } from '@/lib/auth/return-path';
import { PROJECT_COOKIE } from './principal';
import { listProjectAccess, type ProjectAccess } from '../organizations/workspaces';
import { safeProfileAvatarUrl } from '@/lib/organizations/member-profiles';

export interface DashboardTenant {
  userId: string;
  userName: string;
  userAvatarUrl: string | null;
  email: string;
  organizationId: string;
  organizationName: string;
  role: NonNullable<TenantPrincipal['role']>;
  onboardingStep?: string | null;
  onboardingCompletedAt: Date | null;
  onboardingSkippedAt: Date | null;
  organizationGroupId: string;
  organizationGroupName: string;
  organizationGroupLogoPath: string | null;
  organizationRole: NonNullable<TenantPrincipal['role']>;
  projects: ProjectAccess[];
}

/**
 * Resolve the signed-in user's organization for dashboard rendering. Cached
 * per request so the layout and page share one Supabase round-trip. Redirects
 * to the sign-in screen when there is no session.
 */
export const requireDashboardTenant = cache(async (): Promise<DashboardTenant> => {
  const supabase = await createClient();
  const { data: auth } = await verifiedUser(supabase);
  if (!auth.user) redirect('/?return_to=' + encodeURIComponent(safeReturnPath((await headers()).get(REQUEST_PATH_HEADER))));
  const projects = await listProjectAccess(auth.user.id);
  const selected = (await cookies()).get(PROJECT_COOKIE)?.value;
  const project = projects.find(project => project.id === selected) ?? projects[0];
  if (!project) redirect('/workspaces/new');
  const memberships = await db()<Array<{
    organizationId: string;
    role: DashboardTenant['role'];
    organizationName: string;
    onboardingStep: string | null;
    onboardingCompletedAt: Date | null;
    onboardingSkippedAt: Date | null;
    userName: string | null;
    userAvatarUrl: string | null;
  }>>`
    select membership.organization_id, membership.role, organization.name as organization_name,
      onboarding.current_step as onboarding_step, onboarding.completed_at as onboarding_completed_at, onboarding.skipped_at as onboarding_skipped_at,
      profile.display_name as user_name, private.profile_avatar_url(membership.user_id) as user_avatar_url
    from private.project_memberships membership
    join public.organizations organization on organization.id = membership.organization_id
    left join public.organization_onboarding onboarding on onboarding.organization_id = organization.id
    left join public.profiles profile on profile.user_id = membership.user_id
    where membership.user_id = ${auth.user.id} and membership.organization_id = ${project.id}
    order by membership.created_at asc
    limit 1
  `;
  const membership = memberships[0];
  // Access may have changed since the switcher data was read. Select again
  // with fresh membership data instead of showing the departed project.
  if (!membership) redirect('/dashboard');
  return {
    userId: auth.user.id,
    userName: membership.userName?.trim() || auth.user.email?.split('@')[0] || 'Member',
    userAvatarUrl: safeProfileAvatarUrl(membership.userAvatarUrl),
    email: auth.user.email ?? '',
    organizationId: membership.organizationId,
    organizationName: membership.organizationName,
    role: membership.role as DashboardTenant['role'],
    onboardingStep: membership.onboardingStep,
    onboardingCompletedAt: membership.onboardingCompletedAt,
    onboardingSkippedAt: membership.onboardingSkippedAt,
    organizationGroupId: project.organizationId,
    organizationGroupName: project.organizationName,
    organizationGroupLogoPath: project.organizationLogoPath,
    organizationRole: project.organizationRole,
    projects,
  };
});

export function canAdminister(tenant: Pick<DashboardTenant, 'role'>): boolean {
  return tenant.role === 'owner' || tenant.role === 'admin';
}
