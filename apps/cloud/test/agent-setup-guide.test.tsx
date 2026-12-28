import { describe, expect, it } from 'vitest';
import { AGENT_SETUPS, cursorInstallUrl } from '@/app/dashboard/agents/agent-setup-guide';

describe('Codex setup shared by onboarding and Agent access', () => {
  it.each(['https://app.adport.dev', 'http://127.0.0.1:3111'])('copies only the add command for %s', baseUrl => {
    const setup = AGENT_SETUPS.find(entry => entry.id === 'codex')!;
    expect(setup.command(baseUrl)).toBe(`codex mcp add adport --url ${baseUrl}/mcp`);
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
