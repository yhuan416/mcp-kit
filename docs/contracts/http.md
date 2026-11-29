# HTTP and auth contract

`runHttp` exposes one MCP endpoint plus a small set of operational endpoints.

## Endpoints

| Path             | Method          | Auth         | Purpose                                  |
| ---------------- | --------------- | ------------ | ---------------------------------------- |
| `/mcp`           | POST/GET/DELETE | Bearer       | MCP Streamable HTTP                      |
| `/health`        | GET/HEAD        | none         | Liveness; cheap, no dependency checks    |
| `/ready`         | GET/HEAD        | none         | Optional readiness; `503` when not ready |
| `/info`          | GET/HEAD        | none         | `info/1` JSON or HTML                    |
| `/files/<id>`    | GET/HEAD        | Bearer       | Opaque file download, supports Range     |
| `/static/<path>` | GET/HEAD        | configurable | Optional static directory                |
| `/api/*`         | app-defined     | Bearer       | Optional app API                         |
| `/`              | GET/HEAD        | none         | Optional static web UI                   |

`/health`, `/ready`, and `/info` must never include secrets.

## Authentication

```ts
import { readSecret } from "@yhuan416/mcp-kit/env";

const token = readSecret("MY_SERVICE_HTTP_TOKEN");
if (!token) throw new Error("MY_SERVICE_HTTP_TOKEN is required");

await runHttp({
  createServer,
  auth: { token, clientId: "local" },
});
```

- Token is compared in constant time.
- A missing/blank token is a startup error unless `allowAnonymous: true` is set
  explicitly.
- `auth.token` may be replaced by `auth: (req) => AuthInfo | false` for custom
  verification. The callback must return an `AuthInfo` object or `false`; a
  boolean `true` is rejected.
- `authorize: (req) => boolean` is kept as a compatibility alias; `true` maps
  to an anonymous `AuthInfo`. Prefer `auth` for new code.
- Validated `AuthInfo` is attached to the request and appears in
  `ctx.auth` / `ctx.principal`.
- **Loopback binds may run without auth. Non-loopback binds require auth unless
  `allowAnonymous: true` is set explicitly.**
- With `allowAnonymous: true`, requests **without an `Authorization` header**
  are admitted as anonymous. Requests that do carry an `Authorization` header
  are still verified: empty, malformed, or invalid tokens are rejected with
  `401`, and a request with a valid token is authenticated normally. Anonymous
  requests receive a fixed `AuthInfo` — `clientId: "anonymous"`, `scopes: []`,
  empty `token`; they never inherit the configured `clientId` or `scopes`.
  `allowAnonymous` may be set top-level or as `auth.allowAnonymous` (only an
  explicit `true` counts). Use it only for genuinely public deployments.

Prefer `NAME_FILE` for container secrets:

```bash
MY_SERVICE_HTTP_TOKEN_FILE=/run/secrets/mcp_token
```

## Host and Origin

For loopback binds with a known port, the kit generates a default allowlist:

```text
Host:   127.0.0.1:8787, localhost:8787, [::1]:8787
Origin: http://127.0.0.1:8787, http://localhost:8787, http://[::1]:8787
```

Override with:

```bash
MY_SERVICE_HTTP_ALLOWED_HOSTS=example.com,10.0.0.5:8787
MY_SERVICE_HTTP_ALLOWED_ORIGINS=https://app.example.com
```

Requests with a disallowed Host/Origin receive `403`. Requests without an
`Origin` header pass (non-browser MCP clients usually omit it).

**Matching is hostname-based; ports are not part of hostname matching**
(comparison is case-insensitive):

- `Host` matching ignores ports on both sides: `example.com`,
  `example.com:8787`, and `example.com:9999` match allowlist entry
  `example.com`, whatever port the request uses, and a port inside an
  `allowedHosts` entry is ignored. The loopback defaults list ports for
  readability, but matching does not require them.
- An `Origin` is checked by hostname against the allowed hostnames; an
  `Origin` whose hostname does not match is rejected.
- Exception: when `allowedOrigins` is set explicitly, the `Origin` value
  itself must match one of the listed origins exactly (scheme, hostname, and
  port as listed; no trailing slash); only the separate `Host` check and
  `allowedOrigins`-derived hostnames are port-insensitive.

If only one of `allowedHosts` / `allowedOrigins` is configured, the other is
enforced from the same hostnames: `allowedHosts` entries provide hostnames
directly, `allowedOrigins` entries are reduced to their hostname, and ports
are not part of that hostname matching.

## Status codes

| Status | Meaning                  |
| ------ | ------------------------ |
| `200`  | Success                  |
| `206`  | Partial content (Range)  |
| `400`  | Bad request/path         |
| `401`  | Missing or invalid token |
| `403`  | Host/Origin rejected     |
| `404`  | Unknown path or file     |
| `405`  | Method not allowed       |
| `413`  | Request body too large   |
| `415`  | Unsupported content type |
| `416`  | Invalid Range            |
| `500`  | Unexpected server error  |
| `503`  | Readiness check failed   |

MCP routes use JSON-RPC error bodies. Non-MCP routes use:

```json
{ "ok": false, "error": { "code": "NOT_FOUND", "message": "not found" } }
```

## Body limit

Default: 4 MiB. Override with `bodyLimit`. POSTs over the limit receive `413`
before parsing or creating a server instance.

## File downloads

Never accept a filesystem path from the URL. Use an opaque id and a resolver:

```ts
files: {
  resolve: (id) => lookupDump(id) ?? null,
  downloadName: (id) => `dump-${id}.bin`,
}
```

The resolver must return an absolute path inside your controlled storage, or
`null`. The id is a single URL segment: encoded separators (`%2F`, `%5C`) are
rejected. The handler supports `HEAD`, `Range`, `Content-Disposition`, and
`Accept-Ranges`.

## Static files and UI

```ts
webDir: new URL("./web/", import.meta.url).pathname,
vendor: {
  "/vendor/xterm.js": { file: "vendor/xterm.js", type: "text/javascript" },
},
static: {
  path: "/static",
  root: "/srv/assets",
  extensions: [".png", ".css"],
},
```

- `/` serves `webDir/index.html`.
- Vendor assets are an explicit whitelist, not a directory listing.
- `static` resolves paths inside `root` and rejects traversal.
- UI assets are unauthenticated by default; put data behind `/api/*`.

## App API

```ts
apiHandler: async (req, res, url) => {
  if (url.pathname === "/api/status") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }
  return false;
};
```

`/api/*` uses the same auth as `/mcp`. The handler is called for every HTTP
method; return `false` for unhandled routes and let the handler send `405` when a
method is not supported.

## Lifecycle

- `runHttp` installs SIGINT/SIGTERM handlers by default.
- Pass `handleSignals: false` when embedding or testing.
- Shutdown closes the HTTP server (waiting up to `shutdownTimeoutMs`, default
  5000 ms, then forcing open connections closed), the MCP handler, and then
  calls `onShutdown`.
- `createHttpServer` returns a non-listening server plus `close()`; `close()`
  is idempotent and closes the server when it is listening.

## Creating a server per request

MCP 2026-07-28 is stateless. `createServer` is called for each request/probe:

```ts
const manager = createManager();

await runHttp({
  createServer: () => buildServer({ name, version, tools: buildTools(manager) }),
});
```

Keep shared state in `manager`, not in module globals.
