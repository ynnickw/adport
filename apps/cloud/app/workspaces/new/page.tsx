import { redirect } from 'next/navigation';
import { signOut } from '@/app/dashboard/actions';
import { createOrganizationAction } from '@/app/dashboard/projects/actions';
import { Button, Input } from '@/components/ui/controls';
import { BrandLockup } from '@/components/connections/logos';
import { AuthFrame } from '@/components/ui/ui';
import { WorkspaceForm } from '@/components/organizations/workspace-form';
import { listProjectAccess } from '@/lib/organizations/workspaces';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';

export const metadata = { title: 'Create an organization' };

export default async function NewWorkspacePage() {
  const { data } = await verifiedUser(await createClient());
  if (!data.user) redirect('/?return_to=%2Fworkspaces%2Fnew');
  if ((await listProjectAccess(data.user.id)).length) redirect('/dashboard');

  return <AuthFrame label="Create an organization">
    <BrandLockup size="large" />
    <h1>No projects yet</h1>
    <p>Create an organization to get started, or accept an invitation to join one.</p>
    <WorkspaceForm action={createOrganizationAction} label="Create organization" pendingLabel="Creating…">
      <label>Organization name<Input name="name" required maxLength={120} /></label>
    </WorkspaceForm>
    <form action={signOut}><Button type="submit" className="link-button">Sign out</Button></form>
  </AuthFrame>;
}
