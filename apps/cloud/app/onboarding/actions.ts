'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { WorkspaceActionState } from '@/app/dashboard/projects/actions';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { enforceRateLimit } from '@/lib/repository';
import { saveSetupWorkspaceNames } from '@/lib/organizations/workspaces';
import { HttpError } from '@/lib/http';

const name = z.string().trim().min(1).max(120);
const names = z.object({ projectId: z.uuid(), organizationName: name, projectName: name });

export async function saveWorkspaceNamesAction(_state: WorkspaceActionState, form: FormData): Promise<WorkspaceActionState> {
  const tenant = await requireDashboardTenant();
  const input = names.safeParse(Object.fromEntries(form));
  if (!input.success) return { error: 'Enter both names using up to 120 characters each.' };
  if (tenant.organizationId !== input.data.projectId) return { error: 'Switch back to this project before saving its setup.' };
  try {
    if (!await enforceRateLimit(`workspace:${tenant.userId}`, 30)) throw new HttpError('Too many changes. Try again in a minute.', 429);
    await saveSetupWorkspaceNames(tenant.userId, input.data.projectId, input.data);
  } catch (error) {
    if (error instanceof HttpError) return { error: error.message };
    console.error('Workspace setup names could not be saved.');
    return { error: 'Workspace names could not be saved. Try again.' };
  }
  revalidatePath('/dashboard', 'layout');
  revalidatePath('/onboarding');
  return { success: 'Workspace names saved.' };
}
