alter table public.organization_onboarding
  drop constraint organization_onboarding_selected_agent_check,
  add constraint organization_onboarding_selected_agent_check
    check (selected_agent in (
      'chatgpt', 'codex', 'claude-code', 'claude', 'cursor', 'mcp',
      'grok-build', 'muse', 'dots', 'grok-bot', 'gemini-cli', 'hermes',
      'openclaw', 'claude-duet', 'claude-cowork', 'deepseek', 'kimi', 'manus',
      'cue', 'rakazo', 'perplexity', 'nanoclaw', 'paperclip'
    ));
