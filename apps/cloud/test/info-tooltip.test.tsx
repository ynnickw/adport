// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InfoTooltip } from '@/components/ui/info-tooltip';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

function enter(element: HTMLElement) { fireEvent.pointerEnter(element, { pointerType: 'mouse' }); }
function leave(element: HTMLElement) { fireEvent.pointerLeave(element, { pointerType: 'mouse' }); }
function advance(ms: number) { act(() => { vi.advanceTimersByTime(ms); }); }

function tooltips() {
  render(<><section data-tooltip-group><InfoTooltip label="Spend">Spend details</InfoTooltip><InfoTooltip label="Clicks">Click details</InfoTooltip></section><section data-tooltip-group><InfoTooltip label="Other">Other details</InfoTooltip></section></>);
  return { spend: screen.getByRole('button', { name: 'Spend' }), clicks: screen.getByRole('button', { name: 'Clicks' }), other: screen.getByRole('button', { name: 'Other' }) };
}

it('waits for intentional mouse hover, cancels accidental hover, and skips delay and motion for nearby tooltips', () => {
  const { spend, clicks } = tooltips();
  enter(spend);
  advance(399);
  expect(screen.queryByRole('tooltip')).toBeNull();
  leave(spend);
  advance(500);
  expect(screen.queryByRole('tooltip')).toBeNull();
  enter(spend);
  advance(400);
  expect(screen.getByRole('tooltip').textContent).toBe('Spend details');
  expect(screen.getByRole('tooltip').hasAttribute('data-instant')).toBe(false);
  leave(spend);
  enter(clicks);
  expect(screen.getByRole('tooltip').textContent).toBe('Click details');
  expect(screen.getByRole('tooltip').hasAttribute('data-instant')).toBe(true);
  expect(spend.hasAttribute('aria-describedby')).toBe(false);
  expect(clicks.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  leave(clicks);
  advance(151);
  expect(screen.queryByRole('tooltip')).toBeNull();
  enter(spend);
  expect(screen.getByRole('tooltip').textContent).toBe('Spend details');
  leave(spend);
  advance(451);
  enter(clicks);
  expect(screen.queryByRole('tooltip')).toBeNull();
  advance(400);
  expect(screen.getByRole('tooltip').textContent).toBe('Click details');
});

it('opens immediately on focus and click, dismisses on Escape, and does not warm an unrelated group', () => {
  const { spend, other } = tooltips();
  fireEvent.focus(spend);
  expect(screen.getByRole('tooltip').hasAttribute('data-instant')).toBe(true);
  fireEvent.keyDown(spend, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  enter(other);
  advance(399);
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(other);
  expect(screen.getByRole('tooltip').textContent).toBe('Other details');
  fireEvent.blur(other);
  expect(screen.queryByRole('tooltip')).toBeNull();
  advance(500);
  expect(screen.queryByRole('tooltip')).toBeNull();
});
