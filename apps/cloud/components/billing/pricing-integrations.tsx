import { AgentLogo } from '@/app/dashboard/agents/agent-setup-guide';

export function PricingConnectors() {
  return <><span className="pricing-connector pricing-connector-chatgpt"><AgentLogo provider="openai" /><span>ChatGPT <small>Plugin</small></span></span><span className="pricing-connector pricing-connector-claude"><AgentLogo provider="anthropic" /><span>Claude <small>Connector</small></span></span><span className="pricing-connector pricing-connector-mcp"><AgentLogo provider="mcp" /><span>Any MCP client <small>Other AI agents</small></span></span></>;
}
