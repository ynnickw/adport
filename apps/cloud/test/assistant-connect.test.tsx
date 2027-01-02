import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AssistantConnect } from '@/components/assistants/assistant-connect';
import { AGENT_SETUPS, ADPORT_CLOUD_URL, CHATGPT_PLUGIN_URL, CLAUDE_PLUGIN_URL } from '@/lib/assistants/agent-setups.mjs';
import { approvedAssistantListings } from '@/lib/assistants/assistant-listings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe('assistant connection navigation', () => {
  it('exposes the selected assistant as the keyboard entry point and names its panel', () => {
    const html = renderToStaticMarkup(<AssistantConnect organizationId="project" baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent="codex" />);
    const selected = html.match(/id="([^"]+-tab-codex)"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="([^"]+)"[^>]*tabindex="0"/);
    expect(selected).not.toBeNull();
    expect(html.match(/role="tab"/g)).toHaveLength(7);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain(`id="${selected![2]}" role="tabpanel" aria-labelledby="${selected![1]}"`);
    expect(html).toContain('codex mcp add adport --url https://app.adport.test/mcp');
  });

  it.each(AGENT_SETUPS.filter(item => item.provider === 'mcp' && item.id !== 'mcp'))('restores $name with its own mark and remote setup', setup => {
    const html = renderToStaticMarkup(<AssistantConnect organizationId="project" baseUrl={ADPORT_CLOUD_URL} projectName="Marketing" initialAgent={setup.id} />);
    expect(html).toContain(`/assistants/${setup.id}.svg`);
    expect(html).toContain(`Connect ${setup.name}`);
    expect(html).toContain('https://app.adport.dev/mcp');
    expect(html).not.toContain('Open Cursor');
  });

  it('keeps ChatGPT manual setup available before its official connector is live', () => {
    const html = renderToStaticMarkup(<AssistantConnect organizationId="project" baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent="chatgpt" listings={approvedAssistantListings({})} />);
    expect(html).toContain('Copy URL');
  });

  it.each([['chatgpt', 'ChatGPT', CHATGPT_PLUGIN_URL], ['claude', 'Claude', CLAUDE_PLUGIN_URL]] as const)('links the hosted %s setup to the published Adport plugin', (initialAgent, name, url) => {
    const listings = approvedAssistantListings({ baseUrl: ADPORT_CLOUD_URL });
    const html = renderToStaticMarkup(<AssistantConnect organizationId="project" baseUrl={ADPORT_CLOUD_URL} initialAgent={initialAgent} projectName="Product marketing" listings={listings} />);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain(`Connect to ${name}`);
    if (initialAgent === 'claude') expect(html).toContain('13837440-use-plugins-in-claude');
    expect(html).not.toContain('Copy URL');
  });

  it('enables the official ChatGPT connector button once its approved URL is configured', () => {
    const url = 'https://chatgpt.com/plugins/approved-adport';
    const listings = approvedAssistantListings({ chatgpt: url });
    const html = renderToStaticMarkup(<AssistantConnect organizationId="project" baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent="chatgpt" listings={listings} />);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain('Connect to ChatGPT');
    expect(html).toContain('Connection guide');
    expect(html).not.toContain('Copy URL');
  });
});
