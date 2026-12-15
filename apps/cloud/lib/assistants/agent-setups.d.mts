export interface AgentSetup {
  id: string;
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
