# Claude Directory plugin submission

Manage the Adport plugin bundle in the [Claude Directory developer portal](https://claude.ai/directory/manage). The hosted Adport MCP connector has its own submission.

## Listing

- **Name:** Adport
- **Repository:** https://github.com/ynnickw/adport
- **Plugin path:** `plugins/adport`
- **Homepage:** https://adport.dev
- **Support:** https://adport.dev/support
- **Description:** Safely analyze and manage paid media across connected advertising platforms.

## Gate

1. Run `claude --plugin-dir ./plugins/adport` and exercise account listing, reporting, preview, explicit approval, and apply.
2. Run `claude plugin validate ./plugins/adport --profile directory --strict`.
3. Confirm the remote OAuth flow returns to Claude Code and grants Reader workspaces read-only tools.
4. Confirm approved paid workspaces receive write tools and every mutation still uses the two-call policy gate.
5. Push the fix to the tracked branch and check for new commits in the existing plugin submission. Verify the scanned commit and its result in the Versions tab before requesting publication.
