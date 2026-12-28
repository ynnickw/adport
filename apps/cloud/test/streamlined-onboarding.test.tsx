// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SetupChecklist } from '@/components/dashboard/setup-checklist';
import { ProjectSwitcher } from '@/components/organizations/project-switcher';
import { WorkspaceNamesForm } from '@/app/onboarding/workspace-names-form';
import { OnboardingFlow } from '@/app/onboarding/onboarding-flow';
import type { AssistantConnectionStatus } from '@/lib/assistants/assistant-connection';
import type { OAuthProviderView } from '@/app/dashboard/connections/provider-connections';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
const saveNames = vi.hoisted(() => vi.fn(async (_state: unknown, _form: FormData) => ({ success: 'Workspace names saved.' })));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/app/dashboard/projects/actions', () => ({ selectProjectAction: vi.fn(), createProjectAction: vi.fn(), createOrganizationAction: vi.fn() }));
vi.mock('@/app/onboarding/actions', () => ({ saveWorkspaceNamesAction: saveNames }));
vi.mock('@/components/support/support-widget', () => ({ SupportLauncher: () => null }));
vi.mock('@/components/assistants/assistant-connect', () => ({ AssistantConnect: ({ onStatusChange }: { onStatusChange(status: AssistantConnectionStatus): void }) =>
  <button onClick={() => onStatusChange({ authorized: true, verified: true, hasAccounts: true, clientName: 'Fixture' })}>Simulate verified read</button>,
}));
const providers: OAuthProviderView[] = (['google', 'meta', 'apple', 'microsoft', 'linkedin', 'tiktok'] as const).map(id => ({ id, available: true }));
const props = { organizationId: 'project', projectName: 'Northstar', setupKind: 'first_project' as const, projectSwitcher: null,
  initialStep: 'welcome' as const, initialAgent: null, baseUrl: 'https://app.example.invalid', providers, connections: [], accounts: [],
  maxActiveAccounts: 3, organizationActiveCount: 0, returnTo: '/dashboard/agents' };
const savedGoogleAccount = {
  accountsSaved: true,
  connectedProvider: 'google',
  resuming: true,
  connections: [{ provider: 'google', status: 'connected' as const, externalLabel: null, lastError: null, connectedAt: '2026-11-30', lastVerifiedAt: null }],
  accounts: [{ provider: 'google', accountId: 'fixture-account', name: 'Paid search', currency: 'EUR', status: null, enabled: true }],
  organizationActiveCount: 1,
};

beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ updated: true }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('starts with platforms and lets owners edit names without leaving setup', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  const project = { id: 'project', name: 'General', logoPath: null, organizationName: 'My organization', organizationId: 'company',
    organizationLogoPath: null, role: 'owner' as const, organizationRole: 'owner' as const, defaultProjectId: 'project', archivedAt: null };
  render(<OnboardingFlow {...props} initialStep="connect" projectSwitcher={<ProjectSwitcher projects={[project]} currentProjectId="project"
    editNames={<WorkspaceNamesForm organizationName={project.organizationName} projectName={project.name} projectId={project.id} />} />} />);
  expect(screen.getByRole('heading', { name: 'Connect a platform' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Project setup progress' }).querySelector('[aria-current="step"]')?.textContent).toContain('Platform');
  const trigger = screen.getByRole('button', { name: /Switch organization or project/ });
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!;
  // jsdom does not implement the popover API.
  vi.spyOn(menu, 'matches').mockReturnValue(false);
  fireEvent.click(within(menu).getByText('Edit workspace names'));
  const organizationName = screen.getByRole('textbox', { name: 'Organization name' });
  const projectName = screen.getByRole('textbox', { name: 'First project name' });
  expect(organizationName).toHaveProperty('value', 'My organization');
  expect(projectName).toHaveProperty('value', 'General');
  fireEvent.change(organizationName, { target: { value: 'Northstar Studio' } });
  fireEvent.change(projectName, { target: { value: 'Paid media' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save names' }));
  await waitFor(() => expect(saveNames).toHaveBeenCalledOnce());
  expect(Object.fromEntries(saveNames.mock.calls[0]![1])).toEqual({
    projectId: 'project', organizationName: 'Northstar Studio', projectName: 'Paid media',
  });
});

it('starts at searchable platform selection without writing progress on page load', () => {
  render(<OnboardingFlow {...props} />);
  expect(screen.getByRole('heading', { name: 'Connect a platform' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Project setup progress' }).querySelector('[aria-current="step"]')?.textContent).toContain('Platform');
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a platform' }), { target: { value: 'Apple' } });
  expect(screen.getByRole('link', { name: 'Connect Apple Ads' }).getAttribute('href')).toContain('organization_id=project');
  expect(screen.queryByRole('link', { name: 'Connect Google Ads' })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['first_project', 'new_project'] as const)('connects another platform directly after enabling an account in %s setup', async setupKind => {
  render(<OnboardingFlow {...props} {...savedGoogleAccount} setupKind={setupKind} initialStep="accounts" accountsEnabled />);
  expect(screen.getByRole('heading', { name: 'Connect your assistant' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Connect another platform' })).toBeNull();
  const progress = screen.getByRole('list', { name: 'Project setup progress' });
  fireEvent.click(within(progress).getByRole('button', { name: 'Platform complete' }));

  const heading = await screen.findByRole('heading', { name: 'Connect a platform' });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/onboarding');
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ organizationId: 'project', currentStep: 'connect', selectedAgent: 'chatgpt', setupKind });
  expect(window.location.pathname + window.location.search).toBe('/onboarding?return_to=%2Fdashboard%2Fagents&resume=1&step=connect');
  expect(within(screen.getByRole('listitem', { name: 'Google Ads' })).getByText('Connected')).toBeTruthy();
  const nextProvider = new URL(screen.getByRole('link', { name: 'Connect Apple Ads' }).getAttribute('href')!, props.baseUrl);
  expect(nextProvider.searchParams.get('organization_id')).toBe(props.organizationId);
  expect(nextProvider.searchParams.get('return_to')).toBe('/onboarding?return_to=%2Fdashboard%2Fagents&resume=1');
});

it('names the route back to platforms after accounts are imported without enabling access', async () => {
  render(<OnboardingFlow {...props} {...savedGoogleAccount} initialStep="accounts"
    accounts={savedGoogleAccount.accounts.map(account => ({ ...account, enabled: false }))} organizationActiveCount={0} />);
  expect(screen.getByRole('heading', { name: 'Enable account access' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Connect another platform' }));
  expect(await screen.findByRole('link', { name: 'Connect Apple Ads' })).toBeTruthy();
});

it('keeps the current step after a save error and resumes the assistant step on success', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'Could not save setup' }, { status: 503 }));
  render(<OnboardingFlow {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect assistant first' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('heading', { name: 'Connect a platform' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Connect assistant first' }));
  expect(await screen.findByRole('heading', { name: 'Connect your assistant' })).toBeTruthy();
  const progress = screen.getByRole('list', { name: 'Project setup progress' });
  expect(progress.querySelector('[aria-current="step"]')?.textContent).toContain('Assistant');
  expect(window.location.pathname + window.location.search).toBe('/onboarding?return_to=%2Fdashboard%2Fagents&step=agent');
  expect(screen.getByRole('button', { name: 'Skip assistant setup' })).toHaveProperty('disabled', false);
  expect(router.replace).not.toHaveBeenCalled();
});

it('separates leaving setup from completing it after a verified read', async () => {
  const view = render(<OnboardingFlow {...props} initialStep="agent" />);
  fireEvent.click(screen.getByRole('button', { name: 'Skip assistant setup' }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard/agents'));
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ organizationId: 'project', currentStep: 'agent', selectedAgent: 'chatgpt', setupKind: 'first_project', skip: true });
  view.unmount();
  render(<OnboardingFlow {...props} initialStep="agent" />);
  fireEvent.click(screen.getByRole('button', { name: 'Simulate verified read' }));
  fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toEqual({ organizationId: 'project', currentStep: 'complete', selectedAgent: 'chatgpt', setupKind: 'first_project', complete: true });
});

it('can continue with an existing connection before a test read', async () => {
  render(<OnboardingFlow {...props} initialStep="agent" initialAssistantStatus={{ authorized: true, verified: false, hasAccounts: true, clientName: 'Fixture' }} />);
  expect(screen.getByRole('heading', { name: 'Your assistant is connected' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Continue to dashboard' }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard/agents'));
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ organizationId: 'project', currentStep: 'agent', selectedAgent: 'chatgpt', setupKind: 'first_project', skip: true });
});

it('links the setup checklist to the assistant step', () => {
  render(<SetupChecklist userId="user" projectId="project" projectName="Northstar" />);
  expect(screen.getByRole('link', { name: 'Connect assistant' }).getAttribute('href')).toContain('step=agent');
});
