# Migrating a vendored `src/sdk`

`serial-hub-mcp` and similar projects previously copied a `src/sdk` directory.
This package is the extracted, versioned version of that code. The migration is
mostly deletion and import replacement.

## 1. Add the dependency

```bash
npm install @yhuan416/mcp-kit
npm install -D @modelcontextprotocol/client
```

Requirements:

- Node.js >= 22
- MCP SDK v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/node`)
- zod >= 4.2

Remove the old `@modelcontextprotocol/sdk` v1 dependency.

## 2. Delete vendored helpers

Remove these from the service when they match the kit:

- `src/sdk/server.js`
- `src/sdk/tool.js`
- `src/sdk/result.js`
- `src/sdk/service-info.js`
- `src/sdk/info-page.js`
- `src/sdk/http.js`
- `src/keyed_queue.js`
- `src/secrets.js`
- `src/http_allowlist.js`
- `test-utils/mcp_client.js`

Keep service-specific code: info data builders, stores, routers, tools, web API.

## 3. Replace imports

| Before                     | After                                          |
| -------------------------- | ---------------------------------------------- |
| `./sdk/server.js`          | `@yhuan416/mcp-kit`                            |
| `./sdk/tool.js`            | `@yhuan416/mcp-kit`                            |
| `./sdk/result.js`          | `@yhuan416/mcp-kit`                            |
| `./sdk/service-info.js`    | `@yhuan416/mcp-kit/info`                       |
| `./sdk/info-page.js`       | `@yhuan416/mcp-kit/info`                       |
| `./sdk/http.js`            | `@yhuan416/mcp-kit/http`                       |
| `./keyed_queue.js`         | `@yhuan416/mcp-kit` (`keyedSerialQueue`)       |
| `./secrets.js`             | `@yhuan416/mcp-kit/env` (`readSecret`)         |
| `./http_allowlist.js`      | `@yhuan416/mcp-kit/env` (`buildHttpAllowlist`) |
| `test-utils/mcp_client.js` | `@yhuan416/mcp-kit/testing`                    |

## 4. Entry points

stdio:

```ts
// before: runStdio(server, { name })
runStdio(() => buildServer({ name, version, tools, queue }), { name });
```

The factory may be called more than once (connection plus discovery probe), so
return a fresh server each time.

HTTP:

```ts
// before: runHttp({ createServer, ... })
import { readSecret } from "@yhuan416/mcp-kit/env";

const token = readSecret("SERVICE_HTTP_TOKEN");
if (!token) throw new Error("SERVICE_HTTP_TOKEN is required");

await runHttp({
  createServer: () => buildServer({ name, version, tools, queue }),
  auth: { token },
  info,
  files: { resolve: resolveDump },
  webDir: UI_DIR,
  apiHandler: createWebApi(...),
});
```

`runHttp` returns `{ server, port, close }`.

### API signature changes

| Old                                      | New                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------- |
| `invokeTool(tool, args, queue)`          | `invokeTool(tool, args, ctx, { queue, key })`                                       |
| `authorize: (req) => boolean`            | `auth: (req) => AuthInfo \| false` (a boolean is rejected)                          |
| `createHttpServer(opts)` → `http.Server` | `createHttpServer(opts)` → `{ server, close }`                                      |
| `MCPClient.callToolJson(name, args)`     | `MCPClient.callTool(name, args)`                                                    |
| `smoke()` helper                         | construct `MCPClient` and call `start()`                                            |
| `dirStats(dir, { maxEntries })`          | supported; returns `path`, `entries` (all names), `files`, `sizeBytes`, `truncated` |
| `createInfoEndpoint({ sections })`       | pass `deployment` / `storage` / `limits` directly                                   |

`createHttpServer` callers that called `.listen()` must use `.server.listen()`.

## 5. Tool handlers

Add the optional context when you need auth, tracing, cancellation, or tenant
identity:

```ts
handler: async (args, ctx) => {
  const key = `${ctx.principal ?? "anon"}:${args.connection_id}`;
  return doWork(args, key);
};
```

Existing `(args) => ...` handlers keep working.

## 6. Queue keys

If the service is multi-user, include the principal:

```ts
buildServer({
  ...,
  queue: keyedSerialQueue(),
  key: (args, ctx) => `${ctx.principal ?? "anon"}:${args.connection_id}`,
});
```

## 7. Info

Keep the service's data builder (`src/info.js`), but use the kit's builders:

```ts
import {
  createInfoEndpoint,
  dirStats,
  formatBytes,
  resolvePublicUrl,
} from "@yhuan416/mcp-kit/info";
```

Add `contract: "info/1"` by using `buildServiceInfo`/`createInfoEndpoint`.

## 8. Verify

1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. Run the conformance checks:

```ts
import {
  checkToolDefinitions,
  checkServiceInfo,
  assertConformant,
} from "@yhuan416/mcp-kit/conformance";

assertConformant(checkToolDefinitions(tools), { allowWarnings: true });
assertConformant(checkServiceInfo(info.build()));
```

5. Smoke-test both stdio and HTTP, including an unauthenticated `/health` and
   `/info`, and a 401 on `/mcp`.

## 0.2.0 → 0.2.1

Behavior differences in this patch release (no API renames):

- **`resolveInside` resolves symlinks with `realpath`.** Both the root and the
  candidate path are canonicalized; a symlinked entry inside the root is served
  as its real path, a symlink whose target escapes the root is rejected, and
  traversal attempts outside the root stay rejected.
- **`checkToolDefinitions` is stricter.** `inputSchema` must be a Standard
  Schema with a `~standard.validate` function (not just a `~standard` key;
  error `TOOL_SCHEMA_MISSING`), and all four annotation hints — `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint` — must be present and
  boolean; a missing or non-boolean hint is a `warn` (`TOOL_ANNOTATIONS_MISSING`),
  one issue per hint. Downstream services running conformance checks in CI may
  see new warnings or errors; add complete `annotations` with all four boolean
  hints to every tool.
