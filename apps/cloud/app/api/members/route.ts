import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import {
  changeOrganizationMemberRole,
  listOrganizationMembers,
  removeOrganizationMember,
} from '@/lib/organizations/tenant-admin';
import { apiError, HttpError, isSameOrigin, noStoreJson, parseInput, readInput } from '@/lib/http';
import { sendMemberInvitation } from '@/lib/organizations/member-invitations';
import { enforceRateLimit } from '@/lib/repository';

const roleSchema = z.enum(['admin', 'member', 'viewer']);
const inviteSchema = z.object({ organizationId: z.string().uuid(), email: z.string().trim().email().max(320), role: roleSchema });
const updateSchema = z.object({ organizationId: z.string().uuid(), userId: z.string().uuid(), role: roleSchema });
const removeSchema = updateSchema.omit({ role: true });

export async function GET(request: Request) {
  try {
    const organizationId = parseInput(z.string().uuid(), new URL(request.url).searchParams.get('organization_id'));
    const principal = await sessionPrincipal(organizationId);
    return noStoreJson({ members: await listOrganizationMembers(principal.organizationId) });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) throw new HttpError('Invalid request origin.', 403);
    const input = await readInput(request, inviteSchema, 'Enter an email address and choose a project role.');
    const principal = await sessionPrincipal(input.organizationId);
    if (!principal.userId) throw new HttpError('Sign in to send an invitation.', 401);
    if (!await enforceRateLimit(`workspace:${principal.userId}`, 30)) throw new HttpError('Too many changes. Try again in a minute.', 429);
    await sendMemberInvitation({ actorUserId: principal.userId, scope: 'project', targetId: principal.organizationId, email: input.email, role: input.role });
    return noStoreJson({ invitationSent: true, status: 'pending' }, 201);
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const input = await readInput(request, updateSchema);
    const principal = await sessionPrincipal(input.organizationId);
    await changeOrganizationMemberRole(principal, input.userId, input.role);
    return noStoreJson({ updated: true });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const input = await readInput(request, removeSchema);
    const principal = await sessionPrincipal(input.organizationId);
    await removeOrganizationMember(principal, input.userId);
    return noStoreJson({ removed: true });
  } catch (error) {
    return apiError(error);
  }
}
