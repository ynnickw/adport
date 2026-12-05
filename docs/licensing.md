# Licensing and attribution

Adport uses a mixed open-source model. Both licenses are open-source licenses; neither limits use to noncommercial purposes.

| Source | License |
| --- | --- |
| Reusable provider packages, core, CLI and stdio MCP in [`packages/`](../packages) | [Apache-2.0](../LICENSE) |
| Hosted dashboard, REST API, remote MCP and server integrations in [`apps/cloud/`](../apps/cloud) | [AGPL-3.0-only](../apps/cloud/LICENSE) |
| Cloud database migrations and local Supabase configuration in [`supabase/`](../supabase) | [AGPL-3.0-only](../supabase/LICENSE) |
| Website, plugin and repository tooling | [Apache-2.0](../LICENSE), except separately licensed material |

The Cloud application consumes the Apache-licensed packages, not the reverse. The `private` field in its npm manifest prevents publication; the Cloud source remains open. Operators can run a modified or unmodified Cloud deployment under its license. When offering a modified AGPL program to users over a network, follow the corresponding-source requirements in section 13 of the AGPL.

## Existing grants

Versions published before this mixed-license distribution remain under the terms originally granted. The combined Cloud distribution preserves prior Apache-2.0 grants, notices and attribution for previously published contributions, including the [Apache license text](../apps/cloud/LICENSE-APACHE-2.0) and [Cloud notice](../apps/cloud/NOTICE). No previously granted license is revoked; new contributions to Cloud-covered paths use the AGPL boundary. See the [contribution guide](../CONTRIBUTING.md).

## Third-party material

- The [Stageshow kit](../packages/stage/kit/LICENSE) is distributed under its MIT license. The bundled brand icon sets have their own [license files](../packages/stage/kit/brands).
- The bundled Overpass fonts include their [SIL Open Font License](../website/fonts/OFL.txt) in the website and [Cloud deployment](../apps/cloud/app/fonts/OFL.txt).
- Advertising and analytics provider marks belong to their respective owners. They identify connected platforms, not endorsement. See [provider brand assets](maintainers/provider-brand-assets.md) for sources and guidelines.
- Third-party dependencies retain their own licenses.

The source licenses do not convey advertising-network API access, platform approval, hosted credentials or commercial Cloud service access. Follow each provider's authorization requirements. See [self-hosting](self-hosting.md) for the supported deployment choices.
