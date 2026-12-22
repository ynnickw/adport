-- Keep first verification distinct from recent successful reads. Old grants have no known last read.
alter table private.mcp_oauth_refresh_tokens add column last_read_at timestamptz;
alter table public.api_keys add column last_read_at timestamptz;
comment on column private.mcp_oauth_refresh_tokens.last_read_at is 'Latest successful nonempty MCP account list or report for this authorization scope.';
comment on column public.api_keys.last_read_at is 'Latest successful nonempty MCP account list or report for this key.';
