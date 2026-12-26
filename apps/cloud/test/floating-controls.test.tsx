// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ActionPopover } from '@/components/ui/action-popover';
import { Button, Input } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { FilterButtons } from '@/components/ui/list-controls';
import { Select } from '@/components/ui/select';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('uses one anchored action panel with initial focus, Escape, and outside dismissal', () => {
  render(<><ActionPopover label="Manage Google Ads" triggerLabel="Manage">
    {close => <><Input data-autofocus aria-label="Connection nickname" /><Button type="button" onClick={close}>Done</Button></>}
  </ActionPopover><Button type="button">Outside</Button></>);
  const trigger = screen.getByRole('button', { name: 'Manage Google Ads' });
  fireEvent.click(trigger);
  const panel = screen.getByRole('dialog', { name: 'Manage Google Ads' });
  const input = within(panel).getByRole('textbox');
  expect(document.activeElement).toBe(input);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(trigger.getAttribute('aria-controls')).toBe(panel.id);
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not open the keyboard of a touch screen together with a panel', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
  render(<ActionPopover label="Rename" triggerLabel="Rename">{() => <Input data-autofocus="fine-pointer" aria-label="File name" />}</ActionPopover>);
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Rename' }));
});

it('focuses a dialog on touch screens instead of its first button, and a control that asks for the focus', () => {
  const close = HTMLDialogElement.prototype.close, showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
  try {
    const { rerender } = render(<Dialog key="plain" title="Invite" onClose={() => {}}><Input aria-label="Email" /></Dialog>);
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Invite' }));
    rerender(<Dialog key="marked" title="Remove" onClose={() => {}}><Button type="button" data-autofocus>Cancel</Button></Dialog>);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  } finally { cleanup(); Object.assign(HTMLDialogElement.prototype, { close, showModal }); }
});

it('keeps the open filter in view when the row is wider than the screen', () => {
  const scrollTo = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('aria-pressed') === 'true' ? new DOMRect(400, 0, 100, 40) : new DOMRect(0, 0, 300, 40);
  });
  HTMLElement.prototype.scrollTo = scrollTo;
  try {
    render(<FilterButtons label="Status" value="rejected" onChange={() => {}} options={[{ value: 'all', label: 'All' }, { value: 'rejected', label: 'Rejected' }]} />);
    expect(screen.getByRole('group', { name: 'Status' })).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledWith({ left: 300, behavior: 'instant' });
  } finally { Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo'); }
});

it('uses listbox keyboard movement without submitting the form or choosing disabled options', () => {
  const { container } = render(<form><Select aria-label="Platform" name="platform" defaultValue="google" options={[
    { value: 'google', label: 'Google Ads' }, { value: 'meta', label: 'Meta Ads', disabled: true }, { value: 'apple', label: 'Apple Ads' },
  ]} /></form>);
  const trigger = screen.getByRole('combobox', { name: 'Platform: Google Ads' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const option = screen.getByRole('option', { name: 'Apple Ads' });
  expect(trigger.getAttribute('aria-activedescendant')).toBe(option.id);
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(new FormData(container.querySelector('form')!).get('platform')).toBe('apple');
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.reset(container.querySelector('form')!);
  expect(screen.getByRole('combobox', { name: 'Platform: Google Ads' })).toBe(trigger);
});

it('anchors menus to the trigger even when the viewport forces them to open above and shift left', () => {
  render(<ActionPopover label="Manage" triggerLabel="Manage">{() => <Button>Done</Button>}</ActionPopover>);
  const trigger = screen.getByRole('button', { name: 'Manage' });
  const x = window.innerWidth - 64;
  const y = window.innerHeight - 45;
  trigger.getBoundingClientRect = () => new DOMRect(x, y, 48, 32);
  fireEvent.click(trigger);
  const panel = screen.getByRole('dialog');
  expect(panel.style.bottom).not.toBe('');
  expect(panel.style.top).toBe('');
  expect(panel.style.transformOrigin).toBe(`${x + 24 - Number.parseFloat(panel.style.left)}px bottom`);
});
