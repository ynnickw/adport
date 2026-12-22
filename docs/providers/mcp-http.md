# Hosted MCP over HTTP

How the hosted Adport endpoint answers MCP requests, for developers who build a client or investigate a connection.

## Requests

The endpoint is stateless. There is no lasting session, and each request is answered on its own.

| Request | Answer |
| --- | --- |
| `POST` with a valid token | The MCP response |
| `GET` or `DELETE` with a valid token | `405 Method Not Allowed` with `Allow: POST` |
| Any request without a valid token | The usual bearer challenge |

The tools and safety rules are the same as in the CLI and the local server. The local server uses stdio and has no HTTP mode.

## Protocol versions

| Version | Behavior |
| --- | --- |
| `2026-07-28` | Checks metadata and headers, reports version errors, and sends progress for the current request. Progress can use SSE |
| `2025` versions (legacy) | JSON answers with stateless validation by the MCP SDK |

## When tools change

Each request sees the tools and UI resources that the caller may use at that moment. The server cannot announce changes later, so it advertises `listChanged: false` and `resources.subscribe: false`.

After you change tool access, refresh the tool list in your client or reconnect. A client that subscribes to changes anyway gets an empty confirmation and a completed response, not an open stream. Galleries and asset tools still update through their normal calls.

## Technical details

<!-- accordion -->

### Why there are no open streams

An open subscription would wait for updates that a stateless server cannot send. Earlier production logs show `GET` and `POST` requests to `/mcp` that reached the 300-second function limit. Tests reproduced this for unsupported idle `GET` requests, and for subscriptions that clients opened because of the old capability settings.

This does not explain every earlier `POST` timeout. Live checks must state how long they observed. An HTTP 200 or a short log without errors does not prove overall reliability.

### Cleanup

- **Unsupported methods** do not load a project or its platforms.
- **Legacy servers** close after the response is ready, also for notifications and errors.
- **A failed cleanup** cannot turn a finished tool result into an error or allow a replay. It writes one fixed diagnostic message without private details.

### What was tested

Automated tests use the real Cloud route and the installed MCP SDK, with test sign-in and external requests blocked. They cover:

- `GET` and `DELETE`, sign-in, both protocol versions and version errors
- tool discovery, read-only access and resource delivery
- finished subscriptions, SSE progress and legacy cleanup

They do not replace a check in Claude or ChatGPT in a browser, or a real change on an ad platform.

### References

[Streamable HTTP specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) and [TypeScript SDK HTTP guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md).

<!-- /accordion -->
