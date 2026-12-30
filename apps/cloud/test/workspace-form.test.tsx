// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceForm } from '@/components/organizations/workspace-form';
import { MemberAccessFields } from '@/components/organizations/member-access-fields';
import { UpgradeProvider } from '@/components/billing/upgrade-context';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { InviteProfileField } from '@/components/organizations/invite-profile-field';
import { MemberRoleField } from '@/components/organizations/team-access-guide';
import { ToastProvider } from '@/components/ui/toast';
import type { WorkspaceActionState } from '@/app/dashboard/projects/actions';

const billing = vi.hoisted(() => ({ checkout: vi.fn(async () => ({})) }));
vi.mock('@/app/dashboard/billing/actions', () => ({ startProjectSubscriptionForm: billing.checkout }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('preserves the draft on a failed save and exposes a single busy action', async () => {
  let respond!: (result: WorkspaceActionState) => void;
  const action = vi.fn((_state: WorkspaceActionState, form: FormData) => {
    expect(form.get('name')).toBe('New name');
    return new Promise<WorkspaceActionState>(resolve => { respond = resolve; });
  });
  render(<WorkspaceForm action={action}><label>Name<input name="name" defaultValue="Existing name" /></label></WorkspaceForm>);
  const name = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'New name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const pending = await screen.findByRole('button', { name: 'Saving…' });
  expect(pending).toHaveProperty('disabled', true);
  expect(pending.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(pending);
  expect(action).toHaveBeenCalledOnce();
  await act(async () => respond({ error: 'Try another name' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Try another name');
  expect(name).toHaveProperty('value', 'New name');
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', false);
});

it('submits a selected existing profile by email and clears it only after confirmed success', async () => {
  const fetch = vi.fn(async () => Response.json({ profiles: [
    { displayName: 'Alex Rivera', email: 'alex@example.invalid', avatarUrl: 'https://avatars.githubusercontent.com/u/100', alreadyHasAccess: false },
    { displayName: 'Alex Smith', email: 'smith@example.invalid', avatarUrl: null, alreadyHasAccess: true },
  ] }));
  vi.stubGlobal('fetch', fetch);
  let respond!: (result: WorkspaceActionState) => void;
  const action = vi.fn((_state: WorkspaceActionState, form: FormData) => {
    expect(form.get('email')).toBe('alex@example.invalid');
    return new Promise<WorkspaceActionState>(resolve => { respond = resolve; });
  });
  render(<ToastProvider><WorkspaceForm action={action} label="Invite" resetOnSuccess>
    <InviteProfileField scope="organization" targetId="organization" />
  </WorkspaceForm></ToastProvider>);
  const email = screen.getByRole('textbox', { name: 'Name or email' });
  fireEvent.change(email, { target: { value: 'Alex' } });
  const profile = await screen.findByRole('button', { name: /Alex Rivera/ });
  expect(profile.querySelector('img')?.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/100');
  expect(screen.getByText('Already has access')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Alex Smith/ })).toBeNull();
  expect(fetch).toHaveBeenCalledWith('/api/members/search', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ scope: 'organization', targetId: 'organization', query: 'Alex' }),
  }));
  fireEvent.keyDown(email, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(profile);
  fireEvent.click(profile);
  fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
  expect(email).toHaveProperty('value', 'alex@example.invalid');
  await act(async () => respond({ success: 'Member added.' }));
  expect(await screen.findByText('Member added.')).toBeTruthy();
  expect(email).toHaveProperty('value', '');
});

it('opens role guidance from keyboard focus and dismisses it without closing the dialog', () => {
  render(<dialog open><MemberRoleField scope="organization" options={[{ value: 'member', label: 'Member' }]} /></dialog>);
  const trigger = screen.getByRole('button', { name: 'Organization roles and project access' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  act(() => trigger.focus());
  const details = screen.getByRole('tooltip');
  expect(details.closest('dialog')).toBe(screen.getByRole('dialog'));
  expect(details.textContent).toContain('Manages billing');
  expect(details.textContent).toContain('Free and read-only');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  fireEvent(trigger, escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(screen.getByRole('dialog')).toHaveProperty('open', true);
});

const roles = [{ value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }];
const projects = ['One', 'Two', 'Three'].map(name => ({ id: name.toLowerCase(), name }));

it('keeps checkout and Escape in the plan dialog apart from the invitation behind it', async () => {
  const invite = vi.fn(async () => ({}));
  const available = { monthly: true, annual: true };
  render(<UpgradeProvider value={{ planId: 'free', canManageBilling: true, projectId: 'one',
    billingOptions: { hasSubscription: false, portalAvailable: false, available: { pro: available, growth: available, business: available } } }}>
    <DialogTrigger label="Invite member" title="Invite a teammate">
      <WorkspaceForm action={invite} label="Send invitation">
        <InviteProfileField scope="organization" targetId="organization" />
        <MemberAccessFields roles={roles} projects={projects} initialRole="viewer" initialProjectIds={['one']} seatAvailable={false} requiredSeats={2} />
      </WorkspaceForm>
    </DialogTrigger>
  </UpgradeProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite member' }));
  const email = screen.getByRole('textbox', { name: 'Name or email' });
  fireEvent.change(email, { target: { value: 'new@example.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Compare plans' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Subscribe to Pro' })); });
  expect(billing.checkout).toHaveBeenCalledExactlyOnceWith('one', 'pro', 'monthly', {}, expect.any(FormData));
  expect(invite).not.toHaveBeenCalled();

  fireEvent(screen.getByRole('dialog', { name: 'More editing seats' }), new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog', { name: 'More editing seats' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Invite a teammate' })).toBeTruthy();
  expect(email).toHaveProperty('value', 'new@example.invalid');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send invitation' })); });
  expect(invite).toHaveBeenCalledOnce();
});

it('stays open when a file picker inside it is cancelled', () => {
  const close = vi.fn();
  render(<Dialog title="Settings" onClose={close}><input type="file" aria-label="Logo" /></Dialog>);
  fireEvent(screen.getByLabelText('Logo'), new Event('cancel', { bubbles: true }));
  expect(close).not.toHaveBeenCalled();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
});

it('starts the next invitation with the initial role and projects', async () => {
  const invitations: unknown[] = [];
  const invite = async (_state: WorkspaceActionState, form: FormData) => {
    invitations.push([form.get('role'), form.getAll('projectIds')]);
    return { success: 'Invitation sent.' };
  };
  render(<ToastProvider><WorkspaceForm action={invite} label="Send invitation" resetOnSuccess>
    <MemberAccessFields roles={roles} projects={projects} initialRole="member" initialProjectIds={['one']} seatAvailable />
  </WorkspaceForm></ToastProvider>);
  const send = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send invitation' })); });
  fireEvent.click(screen.getByRole('combobox'));
  fireEvent.click(screen.getByRole('option', { name: 'Viewer' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
  await send();
  fireEvent.click(screen.getByRole('checkbox', { name: 'One' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Three' }));
  await send();
  await send();
  expect(invitations).toEqual([['viewer', ['one', 'two']], ['member', ['three']], ['member', ['one']]]);
});
