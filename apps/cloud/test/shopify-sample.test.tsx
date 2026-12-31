// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Workspace } from '@/app/shopify/workspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps both sample scenarios offline and clears stale findings', () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  render(<Workspace shop="" project="" demo />);
  const check = screen.getByRole('button', { name: 'Check sample ads' });
  fireEvent.click(check);
  expect(screen.getByText('3 ads to review')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Sample store'), { target: { value: 'fixed' } });
  expect(screen.queryByText('3 ads to review')).toBeNull();
  fireEvent.click(check);
  expect(screen.getByText('0 ads to review')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('offers a separate sample when no supported account is connected', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ accounts: [], partial: false }));
  vi.stubGlobal('fetch', request);
  render(<Workspace project="project" shop="demo.myshopify.com" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check sample ads' }));
  expect(screen.getByText('3 ads to review')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(request.mock.calls[0]![1].body).action).toBe('load');
});
