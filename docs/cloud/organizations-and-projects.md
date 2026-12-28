# Organizations and projects

An organization is your company or agency, with its team and subscription. A project is one brand, client, department or region, with its own accounts and history.

This page explains the exact behavior for operators and developers. For everyday use, see [projects and roles](../projects-and-roles.md).

| Belongs to the organization | Belongs to each project |
| --- | --- |
| Subscription and billing | Connections and encrypted credentials |
| Team and roles | Selected ad accounts |
| Shared limit for ad accounts and members | Limits, approvals, findings and audit events |

A new project does not add another paid allowance.

## Roles

| Role | Projects | Can manage |
| --- | --- | --- |
| Owner | All, including future ones | Billing, owners and admins, and everything an admin can |
| Admin | All, including future ones | Projects, members and viewers. Not themselves, other admins or owners |
| Member | Only assigned ones | Nothing in the organization. Can change ads with an editing seat |
| Viewer | Only assigned ones | Nothing. Read-only and free |

- **In a project,** everyone sees the same accounts, reports, approvals and history. The role decides what they can do.
- **Members can approve ad changes,** unless the project limits this to [owners and admins](../approving-changes.md#approve-only-in-adport).
- **Project admins** manage the team and settings of their project.
- **Roles from the organization** are shown in the project team and changed under Organization settings.
- **The last owner** cannot be removed or demoted.

The Organization page shows the projects of each person and explains each role when you invite someone or change access.

### Change access from the organization

- **Add or remove projects:** projects the person already has keep their role. New ones get the selected role.
- **Select another role:** it replaces the role in every project.
- **Project admins** can only be changed or removed by an owner.

## Remove someone

| Action | What happens to their assistant access | What happens to API keys they created |
| --- | --- | --- |
| Remove from a project | Tokens and unused authorization codes for that single project are revoked. Access through **All projects** loses this project at once. Other projects stay | Keys for that project are revoked |
| Add to the project again | They must authorize the single project again | Revoked keys stay revoked |
| Change from admin to member or viewer | Assistants keep the new role's access | Keys are revoked where the person is no longer an owner or admin |
| Remove from the organization | All project access and MCP tokens are revoked | All keys are revoked |

An API key works without a person, so it stops when its creator can no longer manage the project. Each revoked key appears in the project's history. Before you remove someone, replace the keys your scripts still use.

> [!NOTE]
> Keys whose creator lost access before Adport added this rule keep working. The **Developer** page marks them, so an owner or admin can revoke them.

## Archive or delete a project

- **Archiving** blocks assistants and releases the project's active accounts. The audit history is kept.
- **Restoring** a project means selecting its accounts again.
- **Deleting** is permanent and works for single projects.
- **The default project** cannot be archived. It cannot be deleted while other projects exist. Deleting it deletes the organization and ends a paid subscription immediately.

## Leave an organization

Open **Settings → Organization → Your membership → Leave organization**. You lose access to its projects, and no data is deleted.

- **Assistant connections** that include the organization are revoked. Reconnect with the organizations you still want. Separate connections to other organizations do not change. API keys you created in this organization are revoked.
- **The last owner** must add another owner first.
- **Afterwards,** Adport opens another project you can access, or offers to create an organization.

## Assistant access

### Choose the projects

When you authorize an assistant, **All projects** of the current organization is preselected. You can choose a single project instead.

| Access | What it covers |
| --- | --- |
| All projects | Every project you can access in this organization, now and later |
| Single project | Only that project. API keys work the same way |

Existing connections never get more access on their own. To move a single-project connection to all projects, authorize it once more.

With several projects, the assistant finds them with `projects_list` and passes `project_id` to other tools. Every call checks membership, role, editing seat, enabled accounts and limits again. Removed or archived projects disappear at once.

### Disconnect an assistant

Open **AI assistants** and select **Disconnect**. The assistant loses access at once and has to be authorized again.

| Connection | Who can disconnect it |
| --- | --- |
| Your own | You, in every role |
| A teammate's, for a single project | Owners and admins of the project |
| A teammate's, for all projects | Owners and admins of the organization |
| A teammate's, for several organizations | Only that person |

Members and viewers see only their own connections.

### Choose the tools

Open **AI assistants → Tool access** to choose a profile and the platforms for a connection.

| Profile | Tools |
| --- | --- |
| Standard | The default for new connections, with your connected platforms preselected. If no platform is connected yet, all platforms are selected |
| Reporting | Only tools that read |
| Full | Also advanced tools, such as experiments, conversion uploads and audience management |

Older connections keep Full with all platforms until their owner changes it. Generic raw API tools are never available through hosted MCP.

### If a tool is missing

1. **Ask your assistant to call `capabilities_list`** with a platform and keywords, such as `lookalike` or `offline conversions`. It explains what is missing and gives you a link to manage tool access. It does not turn on tools.
2. **Change the profile or platform** and save.
3. **Refresh the tools** in the assistant, or reconnect if nothing changes.

A newly connected platform needs no new authorization if it is already selected under Tool access.

## Logos

Owners and admins can add, replace or remove a project's logo in its Settings on the Projects page. The organization's logo is under Organization details.

- **Files:** PNG, JPG or WebP up to 2 MB. Adport scales them to fit 256 × 256 pixels without cropping.
- **Where they appear:** in project lists and the project switcher. The switcher shows the project's logo with the organization's logo as a small badge. Without a project logo, you see its initial.

## Operator setup

### Migrations

Apply these before you deploy the matching application version:

| Migration | Needed for |
| --- | --- |
| `20261031144325_agency_organizations_and_projects.sql` | Organizations and projects. Apply it to staging first |
| `20261102134510_workspace_logos.sql` | Logos |
| `20261102134658_mcp_organization_project_access.sql` | Assistant access to all projects. Do not fill the new empty columns for existing grants |
| `20261224090000_settings_changes_through_adport.sql` | Changing limits only through the application. It can be applied before or after the application |
| `20261224110000_plan_sets_history_retention.sql` | Keeping history for as long as the plan includes. It can be applied before or after the application |
| `20261228160000_support_messages_author_access.sql` | Showing a support message only to its author. It can be applied before or after the application |
| `20261228161000_deletable_logins_and_released_seats.sql` | Deleting the login of a person who created something in an organization they left. It also releases editing seats of people without an editing role |
| `20261228173000_report_readings.sql` | Continuing a scheduled report that ran out of time |
| `20261228174000_refused_media_uploads.sql` | Showing that a platform refused an upload |
| `20261228180000_drop_unused_database_objects.sql` | Reading the selected assistant in onboarding. It also removes unused tables, indexes and access rules. It changes nothing and stops with an error if `public.deletion_requests` or `private.synthetic_reviewer_workspaces` still holds rows. Check and delete those rows, then run it again |
| `20261228190000_keep_dismissed_findings_and_expire_assistant_logins.sql` | Keeping dismissed and applied findings, and deleting old assistant logins every night. It can be applied before or after the application |
| `20261228191000_saml_invitations_without_extra_workspace.sql` | Accepting an invitation through company SSO without getting an extra organization. It can be applied before or after the application |
| `20261228192000_support_message_sender_email.sql` | Sending a delayed support message again, also when its sender has left the project |
| `20261228193000_missing_results_of_report_readings.sql` | Saying in a scheduled report that ran out of time which results are missing |

> [!WARNING]
> Release the application and the database schema together. The new application does not work with the old schema. If you roll back the application, keep the new schema and data. Older dashboards do not show additional projects.

### Invitations

Keep `/auth/callback` and its `return_to` query variations in the redirect list of Supabase Auth. Invitation emails use it to open `/auth/invite`, where new users set a password. No extra redirect address is needed for ad platforms or MCP.

### Release checks

1. **Run** the build, tests, type check, database advisors and HTTP integration tests.
2. **Test the rules:** tenant RLS, account and member limits of the organization, activation at the same time, archiving, owner protection, canceled subscriptions and revoked memberships.
3. **Test in the browser:** creating and switching projects, client access, consent, and a new invitation through the local mailbox with a password.
4. **Test on staging:** repeat the submitted Claude and Codex reviewer workflows, and confirm that the MCP tool list has not changed.

Each platform decides about its directory listing. Do not replace or resubmit a listing automatically for this release.

## Technical details

<!-- accordion -->

### Database names

| Name | Meaning |
| --- | --- |
| `public.organizations` | Projects, the boundary between tenants |
| `public.organization_groups` | Organizations |
| `public.organization_group_memberships` | Roles in an organization |
| `TenantPrincipal.organizationId`, HTTP `organizationId` | A project, for historical reasons |

Keeping the old names means that encrypted credentials, foreign keys, pending changes, API keys and OAuth grants did not have to be rewritten.

The migration creates one organization for each existing tenant. The original ID stays as the default project and the billing anchor, and added projects use that subscription. It only adds to the schema, so credentials and MCP grants stay valid. Tool names, inputs, annotations, UI resources, addresses and client registrations do not change.

### Project selection

The project selector in the dashboard is an HTTP-only preference, checked against current membership on every request. It cannot redirect an MCP or API-key connection. A platform sign-in stays with the project where it started, even if you switch projects in another tab.

### Invitation page

`/auth/invite` accepts Supabase's implicit invitation session, removes the credentials from the address at once and verifies the user. The server checks the project membership again before it saves the project selection.

### Logo storage

Uploads are decoded and stored as PNG with transparency and without metadata. The Storage bucket `workspace-logos` is private, and every read checks membership. Owners and admins also manage logos of archived projects. Members and viewers can read only logos of their active projects and organizations.

Changes are in the audit log. Replacing or removing a logo deletes the old file. Deleting a project deletes its logo and, for the default project, the organization's logo.

<!-- /accordion -->

## Company sign-in

Business and Enterprise include [SAML single sign-on](saml.md) with assisted setup.
