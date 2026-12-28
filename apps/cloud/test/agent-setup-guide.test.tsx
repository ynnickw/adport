import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentSetupGuide, cursorInstallUrl } from '@/app/dashboard/agents/agent-setup-guide';

describe('Codex setup shared by onboarding and Agent access', () => {
  it('renders login as a conditional fallback, outside the copied code block', () => {
    const html = renderToStaticMarkup(<AgentSetupGuide baseUrl="https://app.adport.dev" initialSelectedId="codex" />);
    expect(html).toContain('<code>codex mcp add adport --url https://app.adport.dev/mcp</code>');
    expect(html).toContain('Run this command in your terminal');
    expect(html).toContain('If sign-in has not started');
    expect(html).toContain('codex mcp login adport');
    expect(html).toContain('Copy Codex setup');
  });
});


describe('Cursor install payload', () => {
  it('encodes only the public server endpoint, with no key or config wrapper', () => {
    const link = new URL(cursorInstallUrl('https://app.adport.dev'));
    expect(link.protocol).toBe('cursor:');
    expect(link.hostname).toBe('anysphere.cursor-deeplink');
    expect(link.searchParams.get('name')).toBe('adport');
    expect(JSON.parse(atob(link.searchParams.get('config')!))).toEqual({ url: 'https://app.adport.dev/mcp' });
  });
});
