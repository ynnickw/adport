import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AdportError } from '@adport/core';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/auth/saml', () => ({ verifiedUser: async () => ({ data: { user: null } }) }));
vi.mock('@/components/auth/auth-screen', () => ({
  AuthScreen: ({ error, message }: { error?: string; message?: string }) => <p>{error}{message}</p>,
}));
vi.mock('@/lib/auth/dashboard-tenant', () => ({
  canAdminister: () => true, requireDashboardTenant: async () => ({ organizationId: 'project', organizationName: 'Fixture', role: 'owner', projects: [] }),
}));
vi.mock('@/lib/assistants/synthetic-reviewer', () => ({ isSyntheticReviewer: () => false }));
vi.mock('@/lib/connections/assistant-access', () => ({ assistantAccess: async () => ({}) }));
vi.mock('@/lib/connections/account-selection', () => ({ getAccountSelection: vi.fn() }));
vi.mock('@/lib/repository', () => ({ listConnections: async () => [], listOrganizationAdAccounts: async () => [] }));
vi.mock('@/lib/billing/usage', () => ({
  getDashboardEntitlement: async () => ({ plan: { maxActiveAccounts: 2 } }), getOrganizationUsage: async () => ({ enabledAccounts: 0 }),
}));
vi.mock('@/lib/billing/plans', () => ({ getOrganizationEntitlement: async () => ({ plan: { id: 'free' } }) }));
vi.mock('@/lib/organizations/onboarding', () => ({ getOnboardingState: async () => ({ currentStep: 'connect' }) }));
vi.mock('@/lib/billing/billing-options', () => ({ upgradeBillingOptions: () => [] }));
vi.mock('@/lib/assistants/assistant-listings.server', () => ({ getAssistantListings: () => ({}) }));
vi.mock('@/app/dashboard/connections/connection-view', () => ({ connectionView: vi.fn(), platformOptions: () => [] }));
vi.mock('@/app/dashboard/connections/provider-connections', () => ({ ProviderConnections: () => null }));
vi.mock('@/app/dashboard/connections/add-provider-dialog', () => ({ AddProviderDialog: () => null }));
vi.mock('@/app/dashboard/accounts/account-access-manager', () => ({ AccountAccessManager: () => null }));
vi.mock('@/app/dashboard/accounts/catalog-access-manager', () => ({ CatalogAccessManager: () => null }));
vi.mock('@/app/account-selection/provider-account-picker', () => ({ ProviderAccountPicker: () => null }));
vi.mock('@/app/onboarding/onboarding-flow', () => ({ OnboardingFlow: ({ oauthError }: { oauthError?: string }) => <p>{oauthError}</p> }));
vi.mock('@/components/connections/pending-account-selections', () => ({ PendingAccountSelections: () => null }));
vi.mock('@/components/organizations/project-switcher', () => ({ ProjectSwitcher: () => null }));
vi.mock('@/components/product-analytics/product-analytics', () => ({ ProductAnalytics: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/support/support-widget', () => ({ SupportWidget: () => null, SupportLauncher: () => null }));
vi.mock('@/components/billing/upgrade-context', () => ({ UpgradeProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/ui/toast', () => ({ SuccessToast: ({ message }: { message?: string }) => <p>{message}</p>, ToastProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/dashboard/dashboard-navigation', () => ({ DashboardLink: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

import HomePage from '@/app/page';
import LoginPage from '@/app/login/page';
import OnboardingPage from '@/app/onboarding/page';
import AccountsPage from '@/app/dashboard/accounts/page';
import AnalyticsPage from '@/app/dashboard/analytics/page';
import ConnectionsPage from '@/app/dashboard/connections/page';
import { connectionErrorText, connectionFailedCode, verificationFailedCode } from '@/lib/connections/connection-error';
import { signUpErrorCode } from '@/lib/auth/login-notices';

type Page = (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
const connectionPages: Array<[string, Page]> = [
  ['platforms', ConnectionsPage], ['accounts', AccountsPage], ['analytics', AnalyticsPage], ['onboarding', OnboardingPage],
];
const loginPages: Array<[string, Page]> = [['home', HomePage], ['login', LoginPage]];
const render = async (page: Page, query: Record<string, string>) => renderToStaticMarkup(await page({ searchParams: Promise.resolve(query) }));

describe('notices from the address bar', () => {
  it.each([...connectionPages, ...loginPages])('never shows wording from the link on the %s page', async (_name, page) => {
    const html = await render(page, { error: 'Wording from a link', message: 'More wording', connected: 'Other wording' });
    expect(html).not.toMatch(/wording/i);
  });

  it.each(connectionPages)('explains a failed connection on the %s page', async (_name, page) => {
    expect(await render(page, { error: 'start' })).toContain('Could not start authorization. Try again from this project.');
    expect(await render(page, { error: 'verify.google.permission.403' }))
      .toContain('Google Ads was authorized, but account verification failed. Google Ads denied this request (HTTP 403).');
  });

  it.each(loginPages)('explains a failed sign-in on the %s page', async (_name, page) => {
    expect(await render(page, { error: 'link' })).toContain('Authentication link is invalid or expired');
    expect(await render(page, { error: 'constructor' })).toContain('Sign-in did not finish. Please try again.');
    expect(await render(page, { message: 'confirm_email' })).toContain('Check your email to confirm your account');
  });

  it('keeps the reason and status of a provider failure without its text', () => {
    const code = verificationFailedCode('meta', new AdportError('PROVIDER_ERROR', 'Meta Marketing API error (HTTP 401, code 190): secret-token is invalid'));
    expect(code).toMatch(/^verify\.meta\.\w+(\.401)?$/);
    expect(connectionErrorText(code)).toContain('Meta Ads was authorized, but account verification failed. Meta Ads ');
    expect(connectionErrorText(connectionFailedCode('tiktok'))).toBe('TikTok Ads connection failed. Please retry.');
  });

  it.each(['unknown_provider', 'connect.other', 'verify.google', 'verify.google.other', 'verify.google.permission.403 and more'])('ignores unknown parts of a code: %s', code => {
    expect(connectionErrorText(code)).toMatch(/^(The platform could not be connected\. Please retry\.|Google Ads was authorized, but account verification failed\. Google Ads denied this request\. )/);
  });

  it('gives sign-up failures a fixed reason', () => {
    expect(signUpErrorCode('weak_password')).toBe('weak_password');
    expect(signUpErrorCode('over_email_send_rate_limit')).toBe('rate_limit');
    expect(signUpErrorCode('user_already_exists')).toBe('signup');
    expect(signUpErrorCode(undefined)).toBe('signup');
  });
});
