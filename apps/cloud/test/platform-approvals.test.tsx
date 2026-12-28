// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewWrite, type WriteOperation, type WritePreview } from '@adport/core';
import { ApprovalTicket } from '@/app/dashboard/approvals/approval-ticket';
import { PROVIDER_LABELS } from '@/lib/connections/providers';
import type { PendingOperationRow } from '@/lib/repository';
import recorded from './fixtures/platform-previews.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

// Recorded from the test suites of the platform packages: the previews with the most platform wording in them.
const previews = recorded as unknown as Array<{ op: WriteOperation; preview: WritePreview }>;
const READ_ONLY = ['ga4', 'gsc', 'matomo', 'posthog'];

function ticket({ op, preview }: { op: WriteOperation; preview: WritePreview }) {
  const operation: PendingOperationRow = {
    id: 'proposal', provider: op.provider, operationHash: '', operation: { tool: op.tool, accountId: op.accountId, kind: op.kind },
    preview: { ...preview, review: reviewWrite(op, preview) }, accounts: { [`${op.provider}:${op.accountId}`]: { name: 'Kestrel Bikes', currency: 'EUR' } },
    createdBy: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 600_000), consumedAt: null, dashboardApproval: 'ready',
  };
  const { container } = render(<ApprovalTicket operation={operation} projectId="project" canApprove />);
  const details = container.querySelector('.ticket-details')!, card = container.querySelector('.ticket')!.cloneNode(true) as HTMLElement;
  card.querySelector('.ticket-details')!.remove();
  // Each value on its own line, so that neighbours do not join into a new word.
  const visible = [...card.querySelectorAll('h2, h3, dt, dd li, dd strong, dd span, li, p, .ticket-target strong')].map(node => node.textContent ?? '');
  return { visible, details };
}

it('has previews of every platform that can change something', () => {
  const expected = Object.keys(PROVIDER_LABELS).filter(provider => !READ_ONLY.includes(provider));
  expect([...new Set(previews.map(({ op }) => op.provider))].sort()).toEqual(expected.sort());
});

describe('a person can read the approval of every platform', () => {
  it.each(previews.map(item => [item.op.tool, item] as const))('%s', (_, item) => {
    const { visible, details } = ticket(item);
    expect(screen.getByText(PROVIDER_LABELS[item.op.provider as keyof typeof PROVIDER_LABELS])).toBeTruthy();
    expect(screen.getByText('Kestrel Bikes')).toBeTruthy();
    for (const text of visible.map(line => line.replace(/https?:\S+|\{\w+\}/g, ''))) {
      expect(text, 'raw data').not.toMatch(/[[{]"|\{\}|\bundefined\b|\[object/);
      expect(text, 'a request').not.toMatch(/\b(?:POST|PUT|PATCH|DELETE) \/?\w/);
      expect(text, 'a platform constant or field name').not.toMatch(/\b[A-Z]+_[A-Z_]+\b|\b[a-z]+_[a-z_]+\b(?!=)/);
      expect(text, 'a machine amount').not.toMatch(/\bmicros\b/i);
      expect(text, 'a checksum').not.toMatch(/\b[a-f0-9]{32,}\b/i);
    }
    // The heading alone is never the whole approval.
    expect(document.querySelector('.ticket-body > :is(.ticket-fields, .ticket-diff, .ticket-statements, .ticket-group)')).toBeTruthy();
    // Nothing of the plan is lost: the technical details keep every line as it is.
    expect([...details.querySelectorAll('.ticket-lines li')].map(line => line.textContent)).toEqual(item.preview.changes);
  });
});

it('shows the bid of an ad set that is as high as its budget', () => {
  const { op, preview } = previews.find(item => item.op.tool === 'meta_create_ad_set')!, [budget] = preview.budgetDeltas;
  const review = reviewWrite(op, preview), bid = { label: 'Cost per result', after: budget!.toMicros, format: 'money' as const };
  // Also when the plan lists the bid but leaves the budget to the large amount.
  for (const fields of [review.fields, review.fields.filter(field => field.format !== 'money')]) {
    const { visible } = ticket({ op, preview: { ...preview, review: { ...review, fields: [...fields, bid] } } });
    expect(visible.filter(text => text === 'Cost per result')).toHaveLength(1);
    expect(visible.filter(text => text === 'Daily budget')).toHaveLength(0);
    cleanup();
  }
  // With several amounts, each one is listed.
  const cap = { target: 'new ad set "Buyers" lifetime budget', toMicros: 90_000_000 };
  const { visible } = ticket({ op, preview: { ...preview, budgetDeltas: [budget!, cap], review: { ...review, fields: [bid] } } });
  expect(visible).toEqual(expect.arrayContaining(['Cost per result', expect.stringMatching(/daily budget$/), expect.stringMatching(/lifetime budget$/)]));
});
