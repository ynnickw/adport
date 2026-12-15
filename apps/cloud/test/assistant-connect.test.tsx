import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AssistantConnect } from '@/components/assistants/assistant-connect';
import { ADPORT_CLOUD_URL, CHATGPT_PLUGIN_URL, CLAUDE_PLUGIN_URL } from '@/lib/assistants/agent-setups.mjs';
import { approvedAssistantListings } from '@/lib/assistants/assistant-listings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe('assistant connection navigation', () => {
  it('exposes the selected assistant as the keyboard entry point and names its panel', () => {
    const html = renderToStaticMarkup(<AssistantConnect baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent="codex" />);
    const selected = html.match(/id="([^"]+-tab-codex)"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="([^"]+)"[^>]*tabindex="0"/);
    expect(selected).not.toBeNull();
    expect(html.match(/role="tab"/g)).toHaveLength(6);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain(`id="${selected![2]}" role="tabpanel" aria-labelledby="${selected![1]}"`);
    expect(html).toContain('codex mcp add adport --url https://app.adport.test/mcp');
    expect(html).not.toContain('<select');
  });

  it.each(['chatgpt', 'claude'])('keeps %s manual setup available before its official connector is live', initialAgent => {
    const html = renderToStaticMarkup(<AssistantConnect baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent={initialAgent} listings={approvedAssistantListings({})} />);
    expect(html).toContain('Copy URL');
    expect(html).not.toContain('from the official');
    expect(html).not.toContain('Set up manually');
  });

  it.each([['chatgpt', 'ChatGPT', CHATGPT_PLUGIN_URL], ['claude', 'Claude', CLAUDE_PLUGIN_URL]] as const)('links the hosted %s setup to the published Adport plugin', (initialAgent, name, url) => {
    const listings = approvedAssistantListings({ baseUrl: ADPORT_CLOUD_URL });
    const html = renderToStaticMarkup(<AssistantConnect baseUrl={ADPORT_CLOUD_URL} initialAgent={initialAgent} projectName="Product marketing" listings={listings} />);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain(`Add to ${name}`);
    if (initialAgent === 'claude') expect(html).toContain('13837440-use-plugins-in-claude');
    expect(html).not.toContain('Copy URL');
  });

  it.each([['chatgpt', 'ChatGPT', 'https://chatgpt.com/plugins/approved-adport'], ['claude', 'Claude', 'https://claude.ai/directory/approved-adport']] as const)('enables the official %s connector button once its approved URL is configured', (initialAgent, name, url) => {
    const listings = approvedAssistantListings({ [initialAgent]: url });
    const html = renderToStaticMarkup(<AssistantConnect baseUrl="https://app.adport.test" projectName="Product marketing" initialAgent={initialAgent} listings={listings} />);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain(`aria-label="Add Adport to ${name}"`);
    expect(html).toContain(`Add to ${name}`);
    expect(html).toContain('Connection guide');
    expect(html).not.toContain('Copy URL');
    expect(html).not.toContain('Set up manually');
  });
});
