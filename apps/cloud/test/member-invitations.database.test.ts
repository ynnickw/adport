import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { closeDbForTests, db } from '@/lib/db';
import { admin, describeDatabase } from './fixtures/supabase';
import { acceptMemberInvitation, cancelMemberInvitation, listPendingInvitations, previewMemberInvitation, sendMemberInvitation } from '@/lib/organizations/member-invitations';
import { resolveMembership } from '@/lib/repository';
import { changeDefaultProject, createProject, listProjectAccess, saveOrganizationMember } from '@/lib/organizations/workspaces';

const send = vi.hoisted(() => vi.fn(async (_email: string, _token: string, userId: string | null) => userId!));
vi.mock('@/lib/organizations/invitation-email', () => ({ sendMemberInvitationEmail: send }));

describeDatabase('member invitation acceptance', () => {
  const users: Array<{ userId: string; email: string }> = [];
  let targetId: string;
  const target = () => ({ scope: 'organization' as const, targetId });
  const request = () => ({ ...target(), actorUserId: users[0]!.userId });
  const token = () => send.mock.calls.at(-1)![1];

  beforeAll(async () => {
    for (let index = 0; index < 5; index++) {
      const email = `membership-invite-${randomUUID()}@example.test`;
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
      if (error || !data.user) throw error ?? new Error('Failed to create test account.');
      users.push({ userId: data.user.id, email });
    }
    targetId = (await resolveMembership(users[0]!.userId)).organizationId;
    await db()`update public.organization_subscriptions set plan = 'business', status = 'active' where organization_id = ${targetId}`;
  });

  afterAll(async () => {
    if (users.length) {
      await db()`delete from public.organizations where created_by in ${db()(users.map(user => user.userId))}`;
      for (const user of users) await admin.auth.admin.deleteUser(user.userId);
    }
    await closeDbForTests();
  });

  it('emails an existing account and grants ownership only to the accepting recipient', async () => {
    const recipient = users[1]!;
    await sendMemberInvitation({ ...request(), email: recipient.email, role: 'owner' });
    expect(send).toHaveBeenLastCalledWith(recipient.email, expect.any(String), recipient.userId);
    const link = token();
    await expect(resolveMembership(recipient.userId, targetId)).rejects.toThrow('access');
    expect(await listPendingInvitations(users[0]!.userId, target())).toMatchObject([{ email: recipient.email, role: 'owner' }]);
    expect(await previewMemberInvitation(link, recipient)).toMatchObject({ role: 'owner' });
    expect(await previewMemberInvitation(link, users[2]!)).toBeUndefined();
    await expect(acceptMemberInvitation(link, { ...recipient, email: users[2]!.email })).rejects.toThrow('unavailable');
    await expect(acceptMemberInvitation(link, users[2]!)).rejects.toThrow('unavailable');
    const outcomes = await Promise.allSettled([acceptMemberInvitation(link, recipient), acceptMemberInvitation(link, recipient)]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: targetId }]);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect((await resolveMembership(recipient.userId, targetId)).role).toBe('owner');
    expect(await listPendingInvitations(users[0]!.userId, target())).toEqual([]);
    await expect(acceptMemberInvitation(link, recipient)).rejects.toThrow('unavailable');
  });

  it('lets a pending invite take precedence when a self-serve email signup confirms', async () => {
    const email = `membership-invite-signup-${randomUUID()}@example.test`;
    const link = await admin.auth.admin.generateLink({ type: 'signup', email, password: 'Local-Invite-Test-Passw0rd!' });
    if (link.error) throw link.error;
    const recipient = { email, userId: link.data.user.id };
    users.push(recipient);
    await sendMemberInvitation({ ...request(), email, role: 'viewer', projectIds: [targetId] });

    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } });
    const confirmed = await client.auth.verifyOtp({ type: 'signup', token_hash: link.data.properties.hashed_token });
    expect(confirmed.error).toBeNull();
    expect(confirmed.data.user?.id).toBe(recipient.userId);
    expect(await listProjectAccess(recipient.userId)).toEqual([]);
    await expect(acceptMemberInvitation(token(), recipient)).resolves.toBe(targetId);
    expect(await listProjectAccess(recipient.userId)).toMatchObject([{ id: targetId, role: 'viewer' }]);
  });

  it('keeps the current role until an ownership promotion is accepted', async () => {
    const recipient = users[2]!;
    await saveOrganizationMember({ actorUserId: users[0]!.userId, organizationId: targetId,
      userId: recipient.userId, role: 'member', projectIds: [targetId] });
    await expect(saveOrganizationMember({ actorUserId: users[0]!.userId, organizationId: targetId,
      userId: recipient.userId, role: 'owner', projectIds: [], existingOnly: true })).rejects.toThrow('must accept');
    await sendMemberInvitation({ ...request(), promoteUserId: recipient.userId, role: 'owner' });
    expect((await resolveMembership(recipient.userId, targetId)).role).toBe('member');
    expect(await listPendingInvitations(users[0]!.userId, target())).toMatchObject([{ previousRole: 'member' }]);
    await acceptMemberInvitation(token(), recipient);
    expect((await resolveMembership(recipient.userId, targetId)).role).toBe('owner');
  });

  it('rejects canceled invitations and invitations sent by a demoted owner', async () => {
    const recipient = users[3]!;
    await sendMemberInvitation({ ...request(), email: recipient.email, role: 'admin' });
    const canceledToken = token();
    const [pending] = await listPendingInvitations(users[0]!.userId, target());
    await cancelMemberInvitation(users[0]!.userId, pending!.id);
    await expect(acceptMemberInvitation(canceledToken, recipient)).rejects.toThrow('unavailable');

    await sendMemberInvitation({ ...target(), actorUserId: users[1]!.userId, email: recipient.email, role: 'owner' });
    await saveOrganizationMember({ actorUserId: users[0]!.userId, organizationId: targetId, userId: users[1]!.userId, role: 'admin', projectIds: [] });
    await expect(acceptMemberInvitation(token(), recipient)).rejects.toThrow('Only an organization owner');
    await expect(resolveMembership(recipient.userId, targetId)).rejects.toThrow('access');
    const [outstanding] = await listPendingInvitations(users[0]!.userId, target());
    await cancelMemberInvitation(users[0]!.userId, outstanding!.id);
  });

  it('releases a failed delivery for retry without granting access', async () => {
    const recipient = users[4]!;
    const invitation = { ...request(), email: recipient.email, role: 'viewer' as const, projectIds: [targetId] };
    send.mockRejectedValueOnce(new Error('mail unavailable'));
    await expect(sendMemberInvitation(invitation)).rejects.toThrow('email could not be sent');
    expect(await listPendingInvitations(users[0]!.userId, target())).toEqual([]);
    await expect(resolveMembership(recipient.userId, targetId)).rejects.toThrow('access');
    await sendMemberInvitation(invitation);
    await expect(acceptMemberInvitation(token(), recipient)).resolves.toBe(targetId);
    expect((await resolveMembership(recipient.userId, targetId)).role).toBe('viewer');
  });

  it('records an organization invitation on the new default if the default changes during delivery', async () => {
    const actorUserId = users[0]!.userId;
    const recipient = users[3]!;
    const newDefaultProjectId = await createProject(actorUserId, targetId, 'Replacement while inviting');
    const change = { actorUserId, organizationId: targetId, currentDefaultProjectId: targetId, newDefaultProjectId };
    send.mockImplementationOnce(async (_email, _token, recipientId) => {
      await changeDefaultProject(change);
      return recipientId!;
    });
    try {
      await expect(sendMemberInvitation({ ...request(), email: recipient.email, role: 'admin' })).resolves.toBe(true);
      const [invitation] = await listPendingInvitations(actorUserId, target());
      expect(await db()`select organization_id from public.audit_events where tool = 'member_invite' and account_id = ${invitation!.id}`)
        .toEqual([{ organizationId: newDefaultProjectId }]);
      await cancelMemberInvitation(actorUserId, invitation!.id);
    } finally {
      await changeDefaultProject({ ...change, currentDefaultProjectId: newDefaultProjectId, newDefaultProjectId: targetId });
      await db()`delete from public.organizations where id = ${newDefaultProjectId}`;
    }
  });

  it('accepts a token with a distinct SAML identity only for the invited email and group', async () => {
    const email = `saml-invite-${randomUUID()}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error || !data.user) throw error;
    users.push({ userId: data.user.id, email });
    const separate = await admin.auth.admin.createUser({ email: `separate-${email}`, email_confirm: true });
    if (separate.error || !separate.data.user) throw separate.error;
    users.push({ userId: separate.data.user.id, email: `separate-${email}` });
    const recipient = { userId: separate.data.user.id, email, samlGroup: targetId };
    await sendMemberInvitation({ ...request(), email, role: 'viewer', projectIds: [targetId] });
    const link = token();
    await expect(previewMemberInvitation(link, { ...recipient, samlGroup: randomUUID() })).resolves.toBeUndefined();
    await expect(previewMemberInvitation(link, { ...recipient, email: 'other@example.test' })).resolves.toBeUndefined();
    await expect(previewMemberInvitation(link, { ...recipient, samlGroup: undefined })).resolves.toBeUndefined();
    await expect(previewMemberInvitation(link, recipient)).resolves.toMatchObject({ role: 'viewer' });
    await expect(acceptMemberInvitation(link, recipient)).resolves.toBe(targetId);
    await expect(resolveMembership(data.user.id, targetId)).rejects.toThrow('access');
    await expect(resolveMembership(recipient.userId, targetId)).resolves.toMatchObject({ role: 'viewer' });
  });

  it('gives a person who signs in through company SSO no organization of their own while an invitation waits', async () => {
    const operator = postgres(process.env.SUPABASE_DB_URL!, { max: 1, onnotice() {} });
    const domain = `${randomUUID()}.example.test`;
    const signIn = async (email: string) => {
      const userId = randomUUID();
      users.push({ userId, email });
      await operator`insert into auth.users (id, email, is_sso_user, email_confirmed_at, raw_user_meta_data) values (${userId}, ${email}, true, now(), '{}'::jsonb)`;
      return userId;
    };
    const invite = async (email: string) => {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
      if (error || !data.user) throw error;
      users.push({ userId: data.user.id, email });
      await sendMemberInvitation({ ...request(), email, role: 'viewer', projectIds: [targetId] });
    };
    const connected = `invited@${domain}`;
    const elsewhere = `invited@other-${domain}`;
    await invite(connected);
    const link = token();
    await invite(elsewhere);
    await operator`insert into private.saml_connections (domain, provider_id, organization_group_id) values (${domain}, ${randomUUID()}, ${targetId})`;

    const userId = await signIn(connected);
    expect(await listProjectAccess(userId)).toEqual([]);
    await acceptMemberInvitation(link, { userId, email: connected, samlGroup: targetId });
    expect(await listProjectAccess(userId)).toMatchObject([{ id: targetId, role: 'viewer' }]);
    expect(await listProjectAccess(await signIn(`uninvited@${domain}`))).toMatchObject([{ role: 'owner' }]);
    expect(await listProjectAccess(await signIn(elsewhere))).toMatchObject([{ role: 'owner' }]);
    await operator.end();
  });
});
