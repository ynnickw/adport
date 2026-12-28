import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ session: vi.fn(), update: vi.fn(), capture: vi.fn(), status: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/organizations/onboarding', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/organizations/onboarding')>(), updateOnboardingState: mocks.update }));
vi.mock('@/lib/assistants/assistant-connection', () => ({ getAssistantConnectionStatus: mocks.status }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: mocks.capture }));
import { GET, POST } from '@/app/api/onboarding/route';
import { HttpError } from '@/lib/http';
const organizationId = '11111111-1111-4111-8111-111111111111';
const request = (body: object) => new Request('https://app.adport.test/api/onboarding', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organizationId, ...body }) });
const principal = { organizationId, userId: 'user', role: 'owner', scopes: [] };
beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue(principal); mocks.update.mockResolvedValue(undefined); });

describe('skippable project setup', () => {
  it('keeps the current step when leaving setup and distinguishes skips from completion', async () => {
    const response = await POST(request({ currentStep: 'accounts', skip: true, setupKind: 'new_project' }));
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(principal, expect.objectContaining({ currentStep: 'accounts', skip: true }));
    expect(mocks.capture).toHaveBeenCalledWith(principal, expect.objectContaining({ complete: false, skipped: true, setup_kind: 'new_project' }));
  });
  it.each([{ currentStep: 'complete' }, { currentStep: 'complete', skip: true, complete: true }, { currentStep: 'accounts', complete: true }])('rejects ambiguous completion: %j', async body => {
    expect((await POST(request(body))).status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('uses the project that the page shows, not the one selected in another tab, and retains admin enforcement', async () => {
    expect((await POST(request({ currentStep: 'connect', organizationId: undefined }))).status).toBe(400);
    expect(mocks.session).not.toHaveBeenCalled();
    mocks.update.mockRejectedValue(new HttpError('Owner or admin access is required.', 403));
    expect((await POST(request({ currentStep: 'connect', skip: true }))).status).toBe(403);
    expect(mocks.session).toHaveBeenCalledWith(organizationId);
    expect(mocks.update).toHaveBeenCalledWith(principal, { currentStep: 'connect', skip: true });
    expect(mocks.capture).not.toHaveBeenCalled();
  });
  it('checks the assistant of the project that the page shows', async () => {
    mocks.status.mockResolvedValue({ verified: true });
    expect((await GET(new Request(`https://app.adport.test/api/onboarding?organization_id=${organizationId}&agent=claude`))).status).toBe(200);
    expect(mocks.session).toHaveBeenCalledWith(organizationId);
    expect(mocks.status).toHaveBeenCalledWith(principal, 'claude');
  });
});
