# Meta Page selection

After signing in to Meta, you choose Facebook Pages separately from ad accounts. A project can read only the Pages you select.

## Choose Pages

1. **Connect Meta** and approve access on Facebook.
2. **Select the ad accounts** for the project.
3. **Select the Pages.** None is selected at first, even if Meta returns only one.
4. **Save.**

If a Page is missing, choose **Edit settings** on Facebook to check which Pages and permissions you gave Adport.

## What a selected Page allows

- **It lets** the project's Page tools read the Page.
- **It does not** link the Page to an ad account, publish anything, start campaigns or enable ad accounts.
- **Without a selected Page,** the project cannot read any Page, even if Meta allows more.

| Tool | Behavior |
| --- | --- |
| `meta_list_pages` | Lists only the selected Pages |
| `meta_page_engagement` | Refuses all other Pages |
| Tools that create ads | Refuse a Page that Facebook listed when you did not select it |

## When Facebook lists no Pages

Facebook often lists no Pages after the sign-in. You can still create ads. Give your assistant the ID of the Page, or let it look up which Pages your existing ads run under. Meta checks during the preview whether the ad account may advertise for that Page.

This applies to the hosted dashboard. The local command line has no Page selection.

## Connect again

Signing in to Meta again clears the Page selection, so select the Pages again. Connections made before Page selection existed must sign in again to use Page tools. Their ad accounts keep working.

## Technical details

<!-- accordion -->

### How the selection is stored

- **Finding Pages:** the callback reads `me/accounts`. ID, name and category go into the short-lived, encrypted selection snapshot. Page tokens are never sent to the browser.
- **Saving:** Adport accepts only Page IDs from the snapshot, which is bound to the user, the organization and the sign-in. It saves `selectedPageIds` in the encrypted Meta credential together with the ad accounts, then uses up the snapshot.
- **History:** the audit event lists the selected Page IDs.

### Rollout

No database migration is needed, and older snapshots stay readable.

### Meta app review

The recording for Meta's review must show Facebook's consent, this Page selection, real Page reads and the campaign workflow that creates only paused campaigns. The selection does not replace Meta's own consent screen.

<!-- /accordion -->
