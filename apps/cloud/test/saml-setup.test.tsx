// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SamlSetup } from '@/components/organizations/saml-setup';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const props = { serviceUrl: 'https://example.supabase.co/auth/v1/sso/saml', organization: 'Example' };

it('shows provider-specific SAML values and sends a support request only after confirmation', async () => {
  const request = vi.fn().mockResolvedValue({ status: 201, json: async () => ({ notificationDelayed: false }) });
  vi.stubGlobal('fetch', request);
  render(<SamlSetup {...props} domains={[]} />);
  fireEvent.click(screen.getByText('Set up SAML'));
  for (const name of ['Google Workspace', 'Microsoft Entra ID', 'Other SAML provider', 'Okta']) {
    fireEvent.click(screen.getByText(name));
    expect(screen.getByText(props.serviceUrl + '/metadata')).toBeTruthy();
    expect(screen.getByText(props.serviceUrl + '/acs')).toBeTruthy();
    if (name !== 'Okta') fireEvent.click(screen.getByText('Back'));
  }
  expect(screen.getByText('Audience URI (SP Entity ID)')).toBeTruthy();
  // Enter in the domain field activates the first submit button of the form.
  expect(screen.getByLabelText('Company domain').closest('form')!.querySelector<HTMLButtonElement>('button:not([type="button"])')!.textContent).toContain('Request setup');
  fireEvent.change(screen.getByLabelText('Company domain'), { target: { value: 'not a domain' } });
  fireEvent.click(screen.getByText('Request setup'));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Company domain'), { target: { value: 'Example.com' } });
  fireEvent.click(screen.getByText('Request setup'));
  expect(await screen.findByText('Request sent')).toBeTruthy();
  expect(screen.queryByText(/is delayed/)).toBeNull();
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]![0]).toBe('/api/support');
  expect(JSON.parse(request.mock.calls[0]![1].body).message).toContain('Okta\nexample.com');
  expect(screen.queryByText('Connected')).toBeNull();

  request.mockResolvedValue({ status: 201, json: async () => ({ notificationDelayed: true }) });
  fireEvent.click(screen.getByText('Done'));
  fireEvent.click(screen.getByText('Set up SAML'));
  fireEvent.click(screen.getByText('Okta'));
  fireEvent.change(screen.getByLabelText('Company domain'), { target: { value: 'example.com' } });
  fireEvent.click(screen.getByText('Request setup'));
  expect(await screen.findByText(/is delayed/)).toBeTruthy();
});

it('lists connected domains and rejects a duplicate request', () => {
  render(<SamlSetup {...props} domains={['example.com']} />);
  expect(screen.getByText('Connected')).toBeTruthy();
  fireEvent.click(screen.getByText('Add domain'));
  fireEvent.click(screen.getByText('Google Workspace'));
  fireEvent.change(screen.getByLabelText('Company domain'), { target: { value: 'example.com' } });
  fireEvent.click(screen.getByText('Request setup'));
  expect(screen.getByRole('alert').textContent).toContain('already connected');
});
