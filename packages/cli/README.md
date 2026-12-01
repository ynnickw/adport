# adport

The Adport CLI: manage advertising accounts from the terminal with previewed writes.

```sh
npm install -g adport
adport connect google
adport accounts --provider google
adport mcp
```

Requires Node.js 22.13 or newer. Local connections use your own provider applications and credentials. Every advertising mutation passes through the shared preview/apply policy engine.

[Quick start and MCP setup](https://github.com/ynnickw/adport#quick-start) · [Provider guides](https://github.com/ynnickw/adport/blob/main/docs/providers.md) · [Security](https://github.com/ynnickw/adport/blob/main/SECURITY.md)

Licensed under Apache-2.0.
