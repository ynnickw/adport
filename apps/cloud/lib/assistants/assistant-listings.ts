import { ADPORT_CLOUD_URL, CHATGPT_PLUGIN_URL, CLAUDE_PLUGIN_URL } from '@/lib/assistants/agent-setups.mjs';

export type AssistantListings = Partial<Record<'chatgpt' | 'claude', string>>;

export function approvedAssistantListings(config: { chatgpt?: string; claude?: string; baseUrl?: string }): AssistantListings {
  const hosted = config.baseUrl?.replace(/\/+$/, '') === ADPORT_CLOUD_URL;
  const urls = {
    chatgpt: config.chatgpt || (hosted ? CHATGPT_PLUGIN_URL : undefined),
    claude: config.claude || (hosted ? CLAUDE_PLUGIN_URL : undefined),
  };
  const listings: AssistantListings = {};
  for (const id of ['chatgpt', 'claude'] as const) {
    const href = urls[id];
    if (!href) continue;
    try {
      const url = new URL(href);
      if (url.protocol === 'https:' && url.hostname === (id === 'chatgpt' ? 'chatgpt.com' : 'claude.ai')
        && !url.username && !url.password && !url.port && url.pathname !== '/') listings[id] = url.href;
    } catch { /* Invalid configuration must not hide working manual setup. */ }
  }
  return listings;
}
