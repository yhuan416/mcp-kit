# @yhuan416/mcp-kit

Operational and interface conventions for production MCP servers.

This is **not** another MCP SDK wrapper. The official SDK already owns transports,
tool registration, and protocol negotiation. `mcp-kit` standardizes the parts every
real deployment ends up rebuilding:

- a stable tool + result envelope;
- `/health`, `/ready`, and self-describing `/info`;
- Bearer auth, Host/Origin validation, body limits, and safe file downloads;
- environment/secret conventions;
- deterministic tool ordering and optional per-key queues;
- a small conformance suite other servers can run in CI.

The package is extracted from [serial-hub-mcp](https://github.com/yhuan416/serial-hub-mcp),
where these pieces were previously vendored as `src/sdk`.

## Requirements

- Node.js **>= 22**
- MCP SDK **v2** (`@modelcontextprotocol/server` 2.x)
- `zod` **>= 4.2** (peer dependency)

## Install

```bash
npm install @yhuan416/mcp-kit
```

`@modelcontextprotocol/node` is an optional peer for the HTTP entry point.
`@modelcontextprotocol/client` is an optional peer for the testing helpers.

## Quick start: stdio

```ts
import { z } from "zod";
import { buildServer, defineTool, ok, runStdio } from "@yhuan416/mcp-kit";

const echo = defineTool({
  name: "echo",
  description: "Echo a message",
  inputSchema: z.object({ message: z.string() }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async ({ message }) => ok({ message }),
});

runStdio(() => buildServer({ name: "my-server", version: "1.0.0", tools: [echo] }), {
  name: "my-server",
});
```

## Quick start: HTTP + ops endpoints

```ts
import { runHttp } from "@yhuan416/mcp-kit/http";
import { createInfoEndpoint } from "@yhuan416/mcp-kit/info";
import { readSecret } from "@yhuan416/mcp-kit/env";

const token = readSecret("MY_SERVER_HTTP_TOKEN");
if (!token) throw new Error("MY_SERVER_HTTP_TOKEN is required");

const info = createInfoEndpoint({
  service: "my-server",
  version: "1.0.0",
  publicUrlEnv: "MY_SERVER_PUBLIC_URL",
  endpoints: {
    mcp: { path: "/mcp", auth: "Bearer", desc: "MCP endpoint" },
    health: { path: "/health", auth: "none", desc: "Liveness" },
    info: { path: "/info", auth: "none", desc: "Self-description" },
  },
});

await runHttp({
  createServer: () => buildServer({ name: "my-server", version: "1.0.0", tools: [echo] }),
  name: "my-server",
  host: "127.0.0.1",
  port: 8787,
  auth: { token },
  info,
});
```

- `/mcp` — MCP Streamable HTTP, Bearer auth.
- `/health` — unauthenticated liveness, no secrets.
- `/ready` — optional readiness checks.
- `/info` — JSON for scripts, HTML for humans, same data as `service_info`.
- `/files/<id>` — resolver-based downloads with Range support.
- `/api/*` — optional app API, same auth as `/mcp`.
- `/` — optional static web UI.

## Modules

| Import | Contents |
| --- | --- |
| `@yhuan416/mcp-kit` | `buildServer`, `runStdio`, `defineTool`, `registerTools`, `invokeTool`, result helpers, queues, env helpers, logger |
| `@yhuan416/mcp-kit/http` | `createHttpServer`, `runHttp`, auth, files, static/UI mounting |
| `@yhuan416/mcp-kit/info` | `buildServiceInfo`, `createServiceInfoTool`, `createInfoEndpoint`, HTML rendering, formatting |
| `@yhuan416/mcp-kit/env` | `readSecret`, `envInt/Bool/List`, `maskSecret`, `safeEqual`, HTTP allowlists |
| `@yhuan416/mcp-kit/testing` | `MCPClient`, `parseToolResult` |
| `@yhuan416/mcp-kit/conformance` | `checkToolDefinitions`, `checkServiceInfo`, `assertConformant` |

## Contracts

- [Design overview](docs/design.md)
- [Tool contract](docs/contracts/tools.md)
- [Result and error contract](docs/contracts/result.md)
- [Service info contract (`info/1`)](docs/contracts/info.md)
- [HTTP and auth contract](docs/contracts/http.md)
- [Environment contract](docs/contracts/env.md)
- [Security baseline](docs/security.md)
- [Migrating a vendored `src/sdk`](docs/migration.md)
- [Release and repository settings](docs/release.md)

## Design rules

1. **Business failures are results, not JSON-RPC errors.**
   A failed tool call returns `isError: true` with an error envelope.
2. **Secrets never appear in `/info`, logs, or tool output.**
   Read them from `NAME` or `NAME_FILE`; mask them when echoing.
3. **HTTP binds loopback by default.**
   Non-loopback binds require auth unless explicitly allowed.
4. **The server is stateless per request.**
   Keep shared state in injected managers/stores, not module globals.
5. **Tool order is deterministic.**
   Registration sorts by name.

## Status

`0.2.x` — core and ops surface. Async protocol features (Tasks, Events,
webhooks) are intentionally out of scope for this package version.

## License

MIT