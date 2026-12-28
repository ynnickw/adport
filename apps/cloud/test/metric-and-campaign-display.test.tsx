// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Metric } from '@/components/ui/ui';
import { CampaignTable } from '@/components/dashboard/campaign-table';
import type { ReportRow } from '@adport/core';

afterEach(cleanup);

it('preserves the exact value while providing break opportunities for large metrics', () => {
  const value = '€123,456,789,012.12';
  const { container } = render(<Metric label="Spend" value={value} icon="€" caption="In EUR" foot="Selected currency" />);
  const metric = container.querySelector<HTMLElement>('.metric-value')!;
  expect(metric.textContent).toBe(value);
  expect(metric.style.getPropertyValue('--metric-value-length')).toBe(String(value.length));
  expect(metric.querySelectorAll('wbr')).toHaveLength(3);
});

it('keeps ordinary campaigns simple and lets long campaign names expand without truncating their text', () => {
  const longName = 'InternationalBrandSearchCampaignWithoutSpaces'.repeat(5);
  const rows = ['Short campaign', longName].map((name, id): ReportRow => ({
    provider: 'google', accountId: 'fixture', entity: { level: 'campaign', id: String(id), name }, currency: 'EUR', metrics: {},
  }));
  render(<CampaignTable rows={rows} />);
  expect(screen.getByText('Short campaign').closest('details')).toBeNull();
  const long = screen.getByText(longName);
  expect(long.closest('summary')).not.toBeNull();
  const details = long.closest('details')!;
  expect(details.open).toBe(false);
  details.open = true;
  expect(details.textContent).toBe(longName);
});
