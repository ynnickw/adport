# Google Tag Manager

Check which tags run on your site, prepare tracking changes as drafts, and publish them only after a separate approval.

## Connect

Google Tag Manager has its own connection, separate from Google Ads. It does not use an ad account slot.

<!-- tabs -->

### Adport Cloud

Only project owners and admins can connect it.

1. **Open Accounts → Analytics & tracking** and choose Google Tag Manager.
2. **Sign in with Google** and approve all requested permissions.
3. **Choose the Tag Manager accounts** your project may use, then save.

Access covers every container in an account you choose. If a client should stay separate, check that its containers are in their own account.

### Command line

1. **Enable the Tag Manager API** (`tagmanager.googleapis.com`) in your own Google Cloud project.
2. **Create an OAuth client** of type **Desktop app**.
3. **Set the client secret** as `GTM_CLIENT_SECRET` in your shell.
4. **Connect:**

   ```sh
   adport connect gtm
   ```

<!-- /tabs -->

## Try it

```prompt
List the tags in the live version of my container and the triggers that fire them.
```

```prompt
Prepare a draft tag for the sign-up form in a new workspace. Do not publish it.
```

```prompt
Show all unpublished changes in this workspace and any conflicts.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Containers | Details, public ID, installation snippet | Not available |
| Workspaces | Pending changes and conflicts | Create |
| Tags, triggers, variables | Full configuration | Create and update drafts |
| Versions | Saved versions and the live version | Save and publish |

- **Adport cannot install Tag Manager** on your website or add missing data-layer events. Someone with access to the site must do that.
- **There are no traffic or conversion numbers** here. For those, use [GA4](google-analytics.md) or your ad platform.
- **You cannot delete** containers, tags, triggers or variables, or manage users.
- **Google Ads conversion actions** are created with the [Google Ads tools](google-conversions.md).

### Tools that read

| Tool | What it does |
| --- | --- |
| `gtm_list_containers`, `gtm_get_container` | Show containers and their public ID |
| `gtm_get_installation_snippet` | Shows the code to install the container |
| `gtm_list_workspaces`, `gtm_get_workspace` | Show workspaces |
| `gtm_workspace_status` | Shows pending changes and conflicts, and the `workspace_hash` you need to save a version |
| `gtm_list_tags`, `gtm_get_tag` | Show tags and their fingerprint |
| `gtm_list_triggers`, `gtm_get_trigger` | Show triggers and their fingerprint |
| `gtm_list_variables`, `gtm_get_variable` | Show variables and their fingerprint. Not their values on the live site |
| `gtm_list_versions`, `gtm_get_version` | Show saved versions |
| `gtm_get_live_version` | Shows what is published now |

### Tools that change

| Tool | What it does |
| --- | --- |
| `gtm_create_workspace` | Creates a draft workspace |
| `gtm_create_tag`, `gtm_update_tag` | Create or change a tag in a draft |
| `gtm_create_trigger`, `gtm_update_trigger` | Create or change a trigger in a draft |
| `gtm_create_variable`, `gtm_update_variable` | Create or change a variable in a draft |
| `gtm_create_version` | Saves the whole workspace as a version. Does not publish |
| `gtm_publish_version` | Publishes a saved version to the live site |

## Publish changes

Drafts do not affect your site. Going live takes two more approvals, one to save a version and one to publish it.

1. **Review the whole draft** with `gtm_workspace_status`.
2. **Save a version** with `gtm_create_version`. Pass the returned hash as `expected_workspace_hash`.
3. **Test the version** with Tag Manager's preview mode and Tag Assistant.
4. **Publish** with `gtm_publish_version`. Pass the version's fingerprint as `expected_fingerprint`, and the current live version as `expected_live_version_id`. Use `0` if nothing was ever published.

> [!WARNING]
> A version contains all changes in the workspace, including those of your colleagues. Google replaces the workspace afterwards. Read the complete draft before you approve.

If a tag, the workspace or the live version changes after your review, Adport stops. Read it again and make a new preview.

## Technical details

<!-- accordion -->

### Credentials and permissions

Instead of connecting, you can set `GTM_CLIENT_ID`, `GTM_CLIENT_SECRET` and `GTM_REFRESH_TOKEN` for the CLI and local MCP server.

Adport Cloud uses its Google application with a separate callback, `/api/oauth/gtm/callback`. It requests `tagmanager.edit.containers`, `tagmanager.edit.containerversions` and `tagmanager.publish`. These also cover reading. Google has approved them for Adport's production app.

Adport does not request permission to delete containers or manage users.

### Disconnecting

Disconnecting deletes the access stored by Adport. To revoke it at Google, use your Google account settings. That can also remove Google Ads access, because both use the same app.

### How changes are checked

- **Previews** only read the current configuration. `serverValidated` is false, because Tag Manager has no test mode for changes.
- **Updates** need the latest `expected_fingerprint` of the tag, trigger or variable.
- **Configuration fields** use the names of the Google Tag Manager API v2, in camelCase.
- **Long lists** return `nextPageToken`. Pass it as `page_token` to get the next page.

### Limits

Google allows 25 requests in 100 seconds and 10,000 requests per day for each Google Cloud project. Adport says so when the quota is used up. A request without an answer ends after 30 seconds. If that was a change, check the workspace before you try again. See Google's [limits and quotas](https://developers.google.com/tag-platform/tag-manager/api/v2/limits-quotas).

See the [package reference](../../packages/gtm/README.md). To set up Tag Manager for your own hosted installation, see [platform sign-in](cloud-onboarding.md#google-tag-manager).

<!-- /accordion -->
