// @vitest-environment jsdom
import { fireEvent, render as renderComponent, screen, waitFor, cleanup, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogAccessManager } from '@/app/dashboard/accounts/catalog-access-manager';
import { ToastProvider } from '@/components/ui/toast';

const render = (ui: ReactElement) => renderComponent(ui, { wrapper: ToastProvider });

const project = 'b310e750-d001-4427-8184-09bd05920e01', account = { accountId: '123', name: 'QA TikTok', ready: true }, fetchMock = vi.fn();
const grants = Array.from({ length: 14 }, (_, index) => ({ scope: { accountId: '123', businessId: '456', resourceId: String(700 + index), kind: 'catalog' }, mode: 'read', hash: 'a'.repeat(64) }));
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);fetchMock.mockReset();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', ''); } });Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open'); } });
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') { const params = new URLSearchParams(_url.split('?')[1]);return Response.json({ grants, organizationId: params.get('organizationId'), account_id: params.get('account_id') }); }
    const args = JSON.parse(String(init.body));
    if (args.pending_operation_id) return Response.json({ result: { applied: true } });
    return Response.json({ arguments: { ...args, expected_access_hash: 'b'.repeat(64) }, result: { pending_operation_id: 'pending-one', preview: { review: { subject: 'QA <catalog>', fields: [{ label: 'Business Center', after: 'QA BC' }, { label: 'Project access', before: 'none', after: args.mode }] } } } });
  });
});
afterEach(() => { cleanup();vi.unstubAllGlobals(); });
async function open() { const summary = screen.getByText('TikTok catalog access').closest('summary')!;if (!summary.closest('details')!.open) fireEvent.click(summary);fireEvent.click(screen.getByRole('button', { name: 'Manage catalog access' }));await screen.findByText('Catalog 700'); }
function choose(field: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: new RegExp('^' + field + ':') }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}
describe('compact owner catalog access UI', () => {
  it('requires exact-source ownership and whole-transfer acknowledgements before reviewing migration', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);await open();
    choose('Resource', 'Transfer a catalog');
    fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '789' } });
    expect((screen.getByRole('button', { name: 'Review access' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /I own catalog/ }));fireEvent.click(screen.getByRole('checkbox', { name: /I authorize transferring/ }));fireEvent.click(screen.getByText('Review access'));
    await screen.findByText('Confirm access');
    const request = JSON.parse(fetchMock.mock.calls.find(call => call[1]?.method === 'POST')![1].body);
    expect(request).toMatchObject({ catalog_id: '789', bc_id: '456', resource_kind: 'catalog_migration', mode: 'migrate', acknowledge_source_ownership: true, acknowledge_shared_effects: true });
    fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '790' } });
    expect(screen.queryByText('Confirm access')).toBeNull();expect((screen.getByRole('checkbox', { name: /I own catalog/ }) as HTMLInputElement).checked).toBe(false);
  });
  it('defers reads until opened and expands its local list without remounting existing rows', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);expect(fetchMock).not.toHaveBeenCalled();expect(screen.queryByRole('dialog')).toBeNull();await open();
    const first = screen.getByText('Catalog 700');expect(screen.queryByText('Catalog 713')).toBeNull();fireEvent.click(screen.getByText('Load more'));expect(screen.getByText('Catalog 713')).toBeDefined();expect(screen.getByText('Catalog 700')).toBe(first);expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('reviews before saving, applies exact bound arguments and leaves the library/dialog mounted', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);await open();const dialog = screen.getByRole('dialog');
    fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '789' } });choose('Project access', 'Read and write');fireEvent.click(screen.getByText('Review access'));
    await screen.findByText('QA <catalog>');expect(dialog.querySelector('catalog')).toBeNull();expect(fetchMock.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);expect(JSON.parse(fetchMock.mock.calls.find(call => call[1]?.method === 'POST')![1].body)).not.toHaveProperty('pending_operation_id');
    fireEvent.click(screen.getByText('Confirm access'));await within(within(dialog).getByRole('status', { name: 'Notifications' })).findByText('Catalog access updated.');expect(screen.getByRole('dialog')).toBe(dialog);const writes = fetchMock.mock.calls.filter(call => call[1]?.method === 'POST');expect(writes).toHaveLength(2);expect(JSON.parse(writes[1]![1].body)).toEqual({ organizationId: project, account_id: '123', bc_id: '456', catalog_id: '789', mode: 'write', expected_access_hash: 'b'.repeat(64), pending_operation_id: 'pending-one' });
  });
  it('reviews and applies new-catalog delegation without a catalog ID and resets approval on resource changes', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);await open();fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });choose('Resource', 'New catalogs');expect(screen.queryByLabelText('Catalog ID')).toBeNull();expect(screen.getByRole('combobox', { name: 'Project access: Create and manage new catalogs' })).toBeTruthy();expect(screen.getByText(/Existing catalogs are excluded/)).toBeDefined();fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');
    const first = JSON.parse(fetchMock.mock.calls.find(call => call[1]?.method === 'POST')![1].body);expect(first).toEqual({ organizationId: project, account_id: '123', bc_id: '456', resource_kind: 'catalog_creation', mode: 'create' });fireEvent.click(screen.getByText('Confirm access'));await screen.findByText('Catalog access updated.');expect(JSON.parse(fetchMock.mock.calls.filter(call => call[1]?.method === 'POST')[1]![1].body)).toEqual({ ...first, expected_access_hash: 'b'.repeat(64), pending_operation_id: 'pending-one' });
    fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');choose('Resource', 'Existing catalog');expect(screen.queryByText('Confirm access')).toBeNull();expect(screen.getByLabelText('Catalog ID')).toBeDefined();
  });
  it('shows existing creation grants and can prepare their revocation without a ready advertiser', async () => {
    const normal = fetchMock.getMockImplementation()!;fetchMock.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.method === 'POST') return normal(url, init);return Response.json({ organizationId: project, account_id: '123', grants: [...grants, { scope: { accountId: '123', businessId: '456', resourceId: '456', kind: 'catalog_creation' }, mode: 'create', hash: 'a'.repeat(64) }] }); });
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[{ ...account, ready: false }]} />);await open();fireEvent.click(screen.getByText('Load more'));fireEvent.click(screen.getByRole('button', { name: /New catalogs.*Business Center/ }));expect(screen.queryByLabelText('Catalog ID')).toBeNull();choose('Project access', 'Revoke access');fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');expect(JSON.parse(fetchMock.mock.calls.find(call => call[1]?.method === 'POST')![1].body)).toEqual({ organizationId: project, account_id: '123', bc_id: '456', resource_kind: 'catalog_creation', mode: 'none' });
  });
  it('manages Reddit Business/catalog authority using opaque catalog IDs and exact platform-bound approval arguments', async () => {
    const business = '1e200a0b-4e98-32cc-dd47-3006e4c85bb2', reddit = { accountId: 'a2_qa', name: 'Reddit QA', ready: true };fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ provider: 'reddit', organizationId: project, account_id: reddit.accountId, grants: [] });const args = JSON.parse(String(init.body));return Response.json(args.pending_operation_id ? { result: { applied: true } } : { arguments: { ...args, expected_access_hash: 'b'.repeat(64) }, result: { pending_operation_id: 'reddit-pending', preview: { review: { fields: [{ label: 'Business', after: business }], subject: 'Reddit catalog' } } } });
    });render(<CatalogAccessManager provider="reddit" organizationId={project} projectName="Adport" accounts={[reddit]} />);fireEvent.click(screen.getByText('Reddit catalog access').closest('summary')!);fireEvent.click(screen.getByText('Manage catalog access'));await screen.findByText('No catalogs selected for this advertiser.');expect(fetchMock.mock.calls[0]![0]).toContain('provider=reddit');fireEvent.change(screen.getByLabelText('Business ID'), { target: { value: business.toUpperCase() } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: 'catalog_qa' } });choose('Project access', 'Read and write');fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');fireEvent.click(screen.getByText('Confirm access'));await screen.findByText('Catalog access updated.');const args = JSON.parse(fetchMock.mock.calls.filter(call => call[1]?.method === 'POST')[1]![1].body);expect(args).toEqual({ organizationId: project, provider: 'reddit', account_id: reddit.accountId, business_id: business, catalog_id: 'catalog_qa', mode: 'write', expected_access_hash: 'b'.repeat(64), pending_operation_id: 'reddit-pending' });expect(args).not.toHaveProperty('bc_id');
  });
  it('invalidates a prepared approval when the selected resource changes', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);await open();fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '789' } });fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '790' } });expect(screen.queryByText('Confirm access')).toBeNull();expect(screen.getByText('Review access')).toBeDefined();
  });
  it('keeps revocation available while granting is disabled for a disconnected advertiser', async () => {
    render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[{ ...account, ready: false }]} />);await open();const access = screen.getByRole('combobox', { name: 'Project access: Revoke access' });fireEvent.click(access);expect(screen.getByRole('option', { name: 'Read and write' }).getAttribute('aria-disabled')).toBe('true');fireEvent.keyDown(access, { key: 'Escape' });
    fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '789' } });fireEvent.click(screen.getByText('Review access'));await screen.findByText('Confirm access');const request = fetchMock.mock.calls.find(call => call[1]?.method === 'POST')!;expect(JSON.parse(request[1].body).mode).toBe('none');
  });
  it('rejects a mismatched project/resource preview and never submits its token', async () => {
    const normal = fetchMock.getMockImplementation()!;fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const response = await normal(url, init);if (init?.method !== 'POST') return response;const data = await response.json();return Response.json({ ...data, arguments: { ...data.arguments, organizationId: 'other-project' } });
    });render(<CatalogAccessManager organizationId={project} projectName="Adport" accounts={[account]} />);await open();fireEvent.change(screen.getByLabelText('Business Center ID'), { target: { value: '456' } });fireEvent.change(screen.getByLabelText('Catalog ID'), { target: { value: '789' } });fireEvent.click(screen.getByText('Review access'));await screen.findByRole('alert');expect(screen.queryByText('Confirm access')).toBeNull();expect(fetchMock.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
  });
  it('discards the old scope and aborts its load when the project changes', async () => {
    const view = render(<CatalogAccessManager key={project} organizationId={project} projectName="Adport" accounts={[account]} />);await open();const initialSignal = fetchMock.mock.calls[0]![1]?.signal as AbortSignal;
    view.rerender(<CatalogAccessManager key="new-project" organizationId="new-project" projectName="Other" accounts={[account]} />);expect(screen.queryByRole('dialog')).toBeNull();expect(initialSignal.aborted).toBe(true);await open();await waitFor(() => expect(fetchMock.mock.calls.at(-1)![0]).toContain('organizationId=new-project'));
  });
});
