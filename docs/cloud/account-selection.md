# Account selection

Signing in to a platform does not give an assistant access to all your ad accounts. You choose the accounts afterwards, and only those reach Adport.

## How it works

1. **Sign in.** An owner or admin connects a platform and gives consent in a popup.
2. **Adport finds the accounts** once and opens the selection page.
3. **Choose accounts:** single ones, all or none. If there is only one, Adport shows its details without a list.
4. **Save.** Adport keeps only the selected accounts and deletes the list it found.

Accounts you did not select cannot be listed, enabled, reported on or changed. To select others later, authorize the platform again.

## Import or enable

| Button | Effect |
| --- | --- |
| **Add and enable N accounts** | Imports the accounts and lets assistants use them |
| **Import without enabling** | Imports new accounts as disabled. Accounts that were already enabled stay enabled |

The page shows how many accounts your organization can still enable across all projects. If you choose too many, nothing is saved. Choose fewer, or import without enabling.

> [!NOTE]
> The platform may have granted Adport more access than you selected. The selection is a limit in Adport. It does not revoke anything at the platform.

## If the popup does not open

- **Popups blocked:** use the link to continue in the same tab. It stays visible while the popup is open.
- **Main window closed:** choose **Continue** in the popup after signing in.
- **Selection expired:** the list of accounts is valid for 30 minutes. Authorize the platform again.

If you refuse consent or the check fails, you return to Adport with the error.

## Finish the setup

After you enable an account, Adport opens the panel to connect your assistant. Setup is complete when an account is connected and enabled, and your chosen assistant has read real data in this project.

| Counts as real data | Does not count |
| --- | --- |
| An `accounts_list` or `report` call over hosted MCP that succeeds and returns data | Signing in, listing tools, opening the dashboard, failed or partial reads, test data |

**Set up later** keeps a short checklist on Overview. You can hide it in your browser. **Connect assistant** always opens the same panel.

## Operator setup

1. **Apply the migration** `supabase/migrations/20260831152537_provider_account_selection.sql`.
2. **Deploy the application** after it.

The migration adds a nullable column and a private snapshot table. Existing accounts and enabled selections do not change. To review accounts that were imported earlier, authorize the platform again.

### Links to the assistant listings

If `ADPORT_CLOUD_BASE_URL` is `https://app.adport.dev`, the setup links to Adport's published ChatGPT and Claude plugins. Other installations can set their own approved listing:

| Variable | Allowed address |
| --- | --- |
| `ADPORT_APPROVED_CHATGPT_LISTING_URL` | HTTPS on `chatgpt.com` |
| `ADPORT_APPROVED_CLAUDE_LISTING_URL` | HTTPS on `claude.ai` |

With an invalid value, users see the manual setup.

## Technical details

<!-- accordion -->

### Account list and saving

- **The list of found accounts** is an encrypted snapshot in a private table with RLS. It is bound to the user, organization, connection and sign-in. It expires after 30 minutes, and expired data is deleted every 10 minutes.
- **Saving** checks the session, the role and the IDs against the snapshot. Clients cannot submit account details.
- **It works once.** If two people save at the same time, one goes after the other. A new sign-in makes older snapshots invalid, and a late callback cannot change a newer connection.
- **Limits:** the server locks the organization's shared allowance first. If the limit is reached, accounts, Page choices and the snapshot all stay unchanged.
- **Older API clients** that leave out `enableAccess` only import.

### Until you save

While a selection is open, the platform cannot be used in Adport Cloud. MCP and REST list only saved accounts. They do not search the platform again.

Old audit records follow the normal retention rules. The selection page also works during onboarding and returns you to where you started.

### Popup

The popup measures 540 × 740 pixels, or less on small screens. It shows the platform's real consent page, not an iframe. Some browsers open a tab instead.

- **Message to the main window:** a `BroadcastChannel` with a random name for each attempt carries only the next address on the same site. It never contains OAuth codes or tokens.
- **Allowed addresses:** account selection, onboarding, and the two pages for connections and accounts.
- **Protection:** the popup has no opener, and `Cross-Origin-Opener-Policy: same-origin` stays on. The channel name is stored in the single-use OAuth transaction. State, PKCE and callback addresses do not change.
- **Time limit:** the main window listens for ten minutes.

### Setup status

- **Verification** is stored on the assistant's credential and survives token refreshes. Expired or revoked access does not count. The credential must belong to the signed-in user and the chosen assistant in this project.
- **The assistant's name** is used only for display, never for permissions. API keys and unknown clients appear as **Other assistant**.
- **Set up later** is saved as `skipped_at`, separately from `completed_at`. Hiding the checklist is saved for each user and project in the browser.

### What was tested

- **Automated tests** cover partial and empty selections, encryption, access by tenant, user and role, invented IDs, expiry, replay, new sign-ins and saving at the same time. They also cover a single account for all 11 platforms that existed then.
- **In a browser,** a test user selected one of two test accounts on a local installation. Only that account was saved, and the old selection page no longer worked.
- **Not used:** production accounts, credentials or campaigns.

<!-- /accordion -->
