# Projects and roles

In Adport Cloud, an organization is your company or agency. A project is one brand, client, department or region inside it.

Each project has its own connections, enabled ad accounts, limits, approvals, findings and history. An assistant that is allowed to use one project cannot read another.

## Set up a project for each client

1. **Create the project.** Open **Settings → Projects**.
2. **Connect the client's ad platforms** and enable the right accounts.
3. **Set the limits** for this client under **Policies**.
4. **Invite the people** who work on it.

You can create as many projects as you need. They share the ad accounts and editor seats of your [plan](https://www.adport.dev/pricing).

## Roles

| Role | Projects they see | Can change ads | Manages |
| --- | --- | --- | --- |
| Owner | All | Yes | Billing, owners and admins, and everything an admin manages |
| Admin | All | Yes | Projects, members and viewers |
| Member | Assigned only | Yes, with an editing seat | Nothing beyond their work |
| Viewer | Assigned only | No | Nothing |

- **Approvals can be stricter.** A project can let [only owners and admins approve ad changes](approving-changes.md#approve-in-adport-instead). Members then prepare them.
- **Viewers are free** and do not use an editing seat.
- **An editor uses one seat,** even in several projects.
- **Different roles per project:** a person can be a member in one project and a viewer in another. Set this on each project's **Project team** page.

## Give an assistant the right access

An assistant acts with the permissions of the person who signed in. During sign-in, choose whole organizations or single projects.

- **A whole organization** also covers projects you join later.
- **Removed from a project:** the person's assistant loses access to it too, and API keys they created there stop working.
- **Disconnect an assistant** under **AI assistants**. You can always disconnect your own. Owners and admins can also disconnect a teammate's.

## Archive a project

Archiving releases the project's ad accounts, so they no longer count toward your plan. The history is kept.

If you restore the project, select its accounts again.

> [!WARNING]
> Archiving does not pause campaigns. They keep running on the ad platform.

For the exact behavior, see [Organizations and projects](cloud/organizations-and-projects.md).
