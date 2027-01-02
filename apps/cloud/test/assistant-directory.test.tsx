// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AssistantConnect } from '@/components/assistants/assistant-connect';
import { AGENT_SETUPS } from '@/lib/assistants/agent-setups.mjs';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

it('lets onboarding select every assistant and keeps the current choice when collapsed', () => {
  const fetchStatus = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetchStatus);
  const onSelectionChange = vi.fn();
  const view = render(<AssistantConnect organizationId="project" projectName="Ads" baseUrl="https://app.adport.dev" onSelectionChange={onSelectionChange} />);
  try {
    fireEvent.click(view.getByText('All assistants and MCP clients'));
    expect(view.getAllByRole('tab')).toHaveLength(AGENT_SETUPS.length);
    for (const setup of AGENT_SETUPS.slice(1)) {
      fireEvent.click(view.getByRole('tab', { name: setup.name }));
      expect(onSelectionChange).toHaveBeenLastCalledWith(setup.id);
      expect(fetchStatus).toHaveBeenLastCalledWith(expect.stringContaining('&agent=' + setup.id), expect.anything());
    }
    fireEvent.click(view.getByText('Show fewer assistants'));
    expect(view.getByRole('tab', { selected: true }).textContent).toBe('Any MCP client');
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});
