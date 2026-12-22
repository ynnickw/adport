# Security policy

Adport handles advertising credentials and operations that can affect real spend. Report vulnerabilities privately.

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/ynnickw/adport/security/advisories/new) or email **yannick@adport.dev**. Include:

- the affected version or commit
- how Adport runs: local or Cloud
- the impact
- the shortest steps to reproduce it

> [!WARNING]
> Do not open a public issue. Use made-up identifiers, and leave out credentials and customer data.

We aim to acknowledge reports within 72 hours. We then coordinate the investigation, the fix and the public disclosure with you.

If you find an exposed credential, revoke or rotate it at the platform that issued it. Removing it from Git does not revoke it.

## Supported versions

Before 1.0, security fixes target the latest release. Upgrade to the latest patched version; older release lines are not maintained separately.

## Security boundaries

- Local credentials are stored under `${ADPORT_HOME:-~/.config/adport}/credentials.json` with mode `0600`. The local CLI and stdio MCP runtime communicate directly with configured providers and contain no telemetry.
- Cloud uses hosted OAuth, encrypted tenant credentials, account-scoped access, and persistent approvals and audit records. Its data handling is described in the [deployment model](docs/cloud/deployment-model.md) and [privacy policy](https://adport.dev/privacy).
- Advertising mutations use the shared preview/apply policy gate. Argument mismatch, expired approvals, protected accounts, and budget-cap violations must fail closed. See [write safety](docs/write-safety.md).
- Default tests use mocked provider APIs. Security testing must not change real campaigns, spend, provider permissions, or another tenant's data without explicit authorization.

The public-tree check is a repository hygiene guard, not a full secret scanner or security audit.
