-- Add optional specialist/read category toolset filtering to MCP catalog settings and multi-org grants.
alter table private.mcp_tool_catalog_settings
  add column if not exists categories text[]
  check (categories <@ array['core','reporting','campaigns','creatives','audiences','experiments','measurement','administration']::text[]);

alter table private.mcp_oauth_organization_grants
  add column if not exists categories text[]
  check (categories <@ array['core','reporting','campaigns','creatives','audiences','experiments','measurement','administration']::text[]);
