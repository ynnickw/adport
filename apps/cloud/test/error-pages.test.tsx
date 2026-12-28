// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DashboardError from '@/app/dashboard/error';
import GlobalError from '@/app/global-error';

afterEach(cleanup);

it.each([['Reload view', GlobalError], ['Try again', DashboardError]])('%s loads the view from the server again', (name, Page) => {
  const props = { error: new Error('failed'), retry: vi.fn(), reset: vi.fn() };
  // The root error page renders its own html element.
  render(<Page {...props} />, { container: document });
  fireEvent.click(screen.getByRole('button', { name }));
  expect(props.retry).toHaveBeenCalledOnce();
  expect(props.reset).not.toHaveBeenCalled();
});
