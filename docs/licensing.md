# Licensing and attribution

The packages, command line and MCP server are Apache-2.0. The dashboard is AGPL-3.0. Both are open-source licenses, and both allow commercial use.

## Which license applies

| Source | License |
| --- | --- |
| Reusable provider packages, core, CLI and stdio MCP in [`packages/`](../packages) | [Apache-2.0](../LICENSE) |
| Hosted dashboard, REST API, remote MCP and server integrations in [`apps/cloud/`](../apps/cloud) | [AGPL-3.0-only](../apps/cloud/LICENSE) |
| Cloud database migrations and local Supabase configuration in [`supabase/`](../supabase) | [AGPL-3.0-only](../supabase/LICENSE) |
| Plugin and repository tooling | [Apache-2.0](../LICENSE), except separately licensed material |

- **Direction:** the dashboard uses the Apache-licensed packages, not the other way round.
- **npm:** the `private` field in the dashboard's manifest only prevents publishing it to npm. The source is open.
- **Running it:** you can run the dashboard as it is or modified, under its license.

> [!IMPORTANT]
> If you offer a modified version of an AGPL program to users over a network, section 13 of the AGPL requires you to offer them its source.

## Existing grants

Versions published before this split keep the terms they were published under. No license is revoked.

The dashboard keeps the earlier Apache-2.0 grants, notices and attribution, including the [Apache license text](../apps/cloud/LICENSE-APACHE-2.0) and the [Cloud notice](../apps/cloud/NOTICE). New contributions to its paths are AGPL-3.0. See the [contribution guide](../CONTRIBUTING.md).

## Third-party material

- The Overpass fonts bundled with the Cloud deployment include their [SIL Open Font License](../apps/cloud/app/fonts/OFL.txt).
- Advertising and analytics provider marks belong to their respective owners. They identify connected platforms, not endorsement. See [provider brand assets](maintainers/provider-brand-assets.md) for sources and guidelines.
- Third-party dependencies retain their own licenses.

## What the licenses do not include

The source code does not come with access to an ad platform's API, a platform's approval, hosted credentials or the Adport Cloud service. Follow each platform's requirements. See [self-hosting](self-hosting.md) for the ways to run Adport.
