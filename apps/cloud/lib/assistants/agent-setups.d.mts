export interface AgentSetup {
  id: 'chatgpt' | 'codex' | 'claude-code' | 'claude' | 'cursor' | 'mcp' | 'grok-build' | 'muse' | 'dots' | 'grok-bot' | 'gemini-cli' | 'hermes' | 'openclaw' | 'claude-duet' | 'claude-cowork' | 'deepseek' | 'kimi' | 'manus' | 'cue' | 'rakazo' | 'perplexity' | 'nanoclaw' | 'paperclip';
  name: string;
  provider: 'openai' | 'anthropic' | 'cursor' | 'mcp';
  label: string;
  instructions: string;
  nextStep: string;
  docsUrl: string;
  command: (baseUrl: string) => string;
  open?: { label: string; href: string };
}

export const AGENT_SETUPS: AgentSetup[];
export const ADPORT_CLOUD_URL: string;
export const CHATGPT_PLUGIN_URL: string;
export const CLAUDE_PLUGIN_URL: string;
export function cursorInstallUrl(baseUrl: string): string;
