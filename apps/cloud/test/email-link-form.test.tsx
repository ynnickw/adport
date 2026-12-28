// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn(), reset: vi.fn() }));
vi.mock('@/app/login/email-link/actions', () => ({ requestEmailLink: mocks.request }));
vi.mock('@/app/login/sso/actions', () => ({ continueWithEmail: async (_state: unknown, form: FormData) => ({ email: form.get('email') }) }));
vi.mock('@/app/login/forgot-password/actions', () => ({ requestPasswordReset: mocks.reset }));
vi.mock('@/app/login/actions', () => ({ signIn: vi.fn(), signUp: vi.fn(), signInWithSocialProvider: vi.fn() }));
import { EmailLinkForm } from '@/app/login/email-link/email-link-form';
import EmailLinkPage from '@/app/login/email-link/page';
import ForgotPasswordPage from '@/app/login/forgot-password/page';
import { AuthScreen } from '@/components/auth/auth-screen';

beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

describe('returning without a password', () => {
  it('offers email-link sign in from the existing login screen and preserves the invitation', () => {
    const returnTo = '/auth/invite?project_id=fixture';
    const html = renderToStaticMarkup(<AuthScreen mode="signin" returnTo={returnTo} />);
    expect(html).toContain('/login/email-link?return_to=' + encodeURIComponent(returnTo));

    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('company SSO');
  });

  it('uses a safe return destination in the email-link page', async () => {
    const html = renderToStaticMarkup(await EmailLinkPage({ searchParams: Promise.resolve({ return_to: 'https://evil.example' }) }));
    expect(html).toContain('name="return_to" value="/dashboard"');
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('type="password"');
  });

  it('submits only email and destination, disables repeat submissions, and confirms delivery privately', async () => {
    let complete!: (value: { sent: boolean }) => void;
    mocks.request.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const { container } = render(<EmailLinkForm returnTo="/auth/invite?project_id=fixture" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'member@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send sign-in link' }));
    expect((await screen.findByRole('button', { name: 'Sending…' }) as HTMLButtonElement).disabled).toBe(true);
    const form = mocks.request.mock.calls[0]![1] as FormData;
    expect(form.get('email')).toBe('member@example.test');
    expect(form.get('return_to')).toBe('/auth/invite?project_id=fixture');
    expect(form.has('password')).toBe(false);
    complete({ sent: true });
    expect((await screen.findByRole('status')).textContent).toContain('If an account uses this address');
    expect(container.querySelector('form')).toBeNull();
  });

  it.each([
    [EmailLinkPage, mocks.request, 'Send sign-in link', 'sign-in link'],
    [ForgotPasswordPage, mocks.reset, 'Send reset link', 'password-reset link'],
  ])('keeps the address after an error and allows another request (%#)', async (page, request, label, confirmation) => {
    request.mockResolvedValueOnce({ error: 'Wait a minute and try again.' }).mockResolvedValueOnce({ sent: true });
    render(await page({ searchParams: Promise.resolve({ return_to: '/dashboard/team' }) }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'member@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect((await screen.findByRole('alert')).textContent).toBe('Wait a minute and try again.');
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(Object.fromEntries(request.mock.calls[1]![1])).toEqual({ email: 'member@example.test', return_to: '/dashboard/team' });
    expect((await screen.findByRole('status')).textContent).toContain(confirmation);
  });
});

it('moves from email to password and lets users change their address before signing in', async () => {
  render(<AuthScreen mode="signin" returnTo="/dashboard/team" />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'first@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByLabelText('Password')).toBeTruthy();
  fireEvent.click(screen.getByText('Change'));
  const field = screen.getByLabelText('Email') as HTMLInputElement;
  expect(field.value).toBe('first@example.test');
  fireEvent.change(field, { target: { value: 'other@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText('other@example.test')).toBeTruthy();
  mocks.request.mockResolvedValue({ sent: true });
  fireEvent.click(screen.getByText('Email sign-in link'));
  expect(await screen.findByText(/Check your email/)).toBeTruthy();
  const form = mocks.request.mock.calls[0]![1];
  expect(form.get('email')).toBe('other@example.test');
  expect(form.get('return_to')).toBe('/dashboard/team');
  expect(form.has('password')).toBe(false);
});

it.each(['signin', 'signup'] as const)('shows Google and Microsoft and keeps GitHub collapsed on %s', mode => {
  const { container } = render(<AuthScreen mode={mode} returnTo="/dashboard/team" />);
  for (const [name, provider] of [['Google', 'google'], ['Microsoft', 'azure']]) {
    const button = screen.getByRole('button', { name: `Continue with ${name}` });
    expect(button.closest('details')).toBeNull();
    const form = new FormData(button.closest('form')!);
    expect(Object.fromEntries(form)).toMatchObject({ provider, mode, return_to: '/dashboard/team' });
  }
  expect(container.querySelector('details:not([open]) input[value=github]')).toBeTruthy();
  expect(container.querySelector('input[type=password]')).toBeNull();
});
