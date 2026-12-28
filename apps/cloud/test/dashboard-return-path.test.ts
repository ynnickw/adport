import { describe, expect, it } from 'vitest';
import { projectSwitchPath, safeDashboardReturnPath, safeReturnPath } from '@/lib/auth/return-path';

describe('dashboard return destinations', () => {
  it('preserves the chosen plan and billing interval', () => {
    expect(safeDashboardReturnPath('/dashboard/billing?plan=premium&billing=annual')).toBe('/dashboard/billing?plan=premium&billing=annual');
    expect(safeReturnPath('/account-selection?selection_id=fixture')).toBe('/account-selection?selection_id=fixture');
  });

  it.each(['https://other.example/dashboard', '//other.example/dashboard', '/onboarding', '/login', '/dashboard-elsewhere', null])('prevents external destinations and onboarding loops from %s', value => {
    expect(safeDashboardReturnPath(value)).toBe('/dashboard');
  });
});

describe('local return paths', () => {
  it.each(['/.//other.example/dashboard', '/a/..//other.example', '/%2e//other.example', '/\t/other.example'])('stays on this site for %s', value => {
    expect(safeReturnPath(value)).toBe('/dashboard');
    expect(safeDashboardReturnPath(value)).toBe('/dashboard');
  });
});

describe('project switch destinations', () => {
  it.each([
    ['/dashboard/projects?filter=active', '/dashboard/projects?filter=active'],
    ['/dashboard/reports?range=custom&from=2026-11-01&to=2026-11-30', '/dashboard/reports?range=custom&from=2026-11-01&to=2026-11-30'],
    ['/dashboard/billing?billing=annual&projectId=previous&view=plans&intent=members', '/dashboard/billing?billing=annual&view=plans'],
    ['/dashboard/approvals?projectId=previous&review=change', '/dashboard/approvals'],
    ['/dashboard/alerts?projectId=previous&alert=one', '/dashboard/alerts'],
    ['/dashboard/accounts?selection_id=previous&error=verify', '/dashboard/accounts'],
  ])('switches %s to %s', (current, next) => {
    expect(projectSwitchPath(current)).toBe(next);
  });

  it('resumes the next project without carrying the previous project’s setup state', () => {
    const path = projectSwitchPath('/onboarding?step=agent&selection_id=previous&connected=google&return_to=%2Fdashboard%2Fconnections%3Fconnected%3Dgoogle');
    const url = new URL(path, 'https://adport.invalid');
    expect(url.pathname).toBe('/onboarding');
    expect([...url.searchParams]).toEqual([['resume', '1'], ['return_to', '/dashboard/connections']]);
  });

  it.each(['https://other.example/onboarding', '//other.example/onboarding', '/dashboard/\\other.example', '/login'])('rejects unsafe destinations: %s', value => {
    expect(projectSwitchPath(value)).toBe('/dashboard');
  });

  it('sanitizes a nested setup return path', () => {
    expect(projectSwitchPath('/onboarding?return_to=https%3A%2F%2Fother.example')).toBe('/onboarding?resume=1&return_to=%2Fdashboard');
  });
});
