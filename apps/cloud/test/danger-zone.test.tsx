// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DangerZone } from '@/app/dashboard/team/danger-zone';
import { ToastProvider } from '@/components/ui/toast';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openDialog(isDefaultProject: boolean) {
  render(<ToastProvider><DangerZone organizationId="project" isDefaultProject={isDefaultProject} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
}

it('mentions the subscription and the login only when the organization is deleted', () => {
  openDialog(false);
  expect(screen.getByRole('dialog').textContent).not.toMatch(/subscription|login is deleted/);
  cleanup();
  openDialog(true);
  expect(screen.getByRole('dialog').textContent).toMatch(/subscription ends immediately.*login is deleted too/);
});

it('stays open and says so when the login was not deleted', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ deleted: true, login_deletion_failed: true })));
  openDialog(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'DELETE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Permanently delete organization' }));
  expect((await screen.findByRole('alert')).textContent).toContain('could not delete your login');
  expect(screen.queryByRole('button', { name: 'Permanently delete organization' })).toBeNull();
});
