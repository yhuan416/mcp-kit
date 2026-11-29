# Changelog

## 0.2.1 - 2026-11-29

Robustness patch: no new features.

Fixed:

- `InfoEndpoint.handle` returns `500 SERIALIZATION_ERROR` when response
  serialization fails instead of throwing.
- The `service_info` tool computes `publicUrl` from the HTTP request context
  (`ctx.http`), matching `GET /info`.
- `/ready` HEAD responses no longer fail on unserializable readiness payloads.
- `dirStats` tolerates `null` options.
- Non-`http(s)`/invalid `publicUrl` values are never emitted in
  `deployment.publicUrl`; `Host` header ports are range-checked (0-65535).
- `runHttp` removes its temporary listen-time `error` listener after a
  successful `listen`.
- `jsonError` / `jsonRpcError` send `Cache-Control: no-store`.
- `close()` runs `onShutdown` in a `finally`, even when `handle.close()`
  rejects.
- File downloads: removed an unreachable `500` branch; stream errors destroy
  the stream and response; reading stops when the client disconnects;
  `416` responses include `X-Content-Type-Options: nosniff`.
- `envBool` treats blank/whitespace-only values as unset (falls back to
  `fallback`).
- `readSecret` treats a pure-whitespace `NAME` as unset and still consults
  `NAME_FILE`.

Changed:

- **`fallbackPublicUrl` no longer falls back blindly.** An invalid
  `fallbackPublicUrl` (non-`http(s)`, credentials, query, fragment, or
  malformed) is treated as not configured and never appears in
  `deployment.publicUrl`; it is no longer appended raw when nothing else
  resolves. Public URLs are
  normalized (WHATWG `URL`, trailing slashes removed); invalid `publicUrl` /
  `publicUrlEnv` values fall through to the next source. (Behavior change.)
- `runHttp` non-loopback guard accepts an explicit `auth.allowAnonymous: true`
  in addition to top-level `allowAnonymous: true`; only explicit `true`
  counts, and an empty `auth` object still requires auth.
- **Conformance checks are stricter.** `checkToolDefinitions` now requires
  `inputSchema` to be a Standard Schema with a `~standard.validate` function
  (`TOOL_SCHEMA_MISSING`), and requires all four annotation hints
  (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) to be
  present and boolean, emitting one `TOOL_ANNOTATIONS_MISSING` warning per
  missing/non-boolean hint; downstream CI conformance runs may see new
  warnings/errors. (Behavior change.)
- Conformance secret-key scan expands the recognized secret key names
  (`auth_token`, `bearer_token`, `secret_key`, `credentials`).

## 0.2.0

Second review pass: security hardening plus a few behavior/type corrections.

Security:

- Missing/blank token is now a configuration error unless `allowAnonymous: true`.
- Anonymous requests no longer inherit the configured `clientId`/`scopes`.
- Invalid `Authorization` headers are rejected even when anonymous access is on.
- Custom `auth` callbacks are validated at runtime (must return `AuthInfo` or `false`).
- `allowedHosts` / `allowedOrigins` now enforce both sides when either is set.
- `resolvePublicUrl` only accepts `http`/`https`, validates Host, and strips
  trailing slashes.
- Static files reject symlinks escaping the root; stream errors destroy the
  response; `X-Content-Type-Options: nosniff` is set.
- `packResult` / `writeJson` return a serialization error frame instead of
  throwing; `onError` hooks cannot crash the request path.

Behavior / API:

- `dirStats` accepts `(dir, number | { maxEntries })`, returns `path`, counts all
  directory entries, and defaults to 5000 (matching the internal implementation).
- `RunStdioOptions` no longer exposes unused `queue`/`key`/`principal`.
- `runStdio` handles uncaught exceptions/unhandled rejections by default
  (`handleProcessErrors: false` opts out).
- Plain-object `/info` responses now honor HTML negotiation.
- `outputSchema` tools also return `structuredContent` when the response is an
  object.
- Per-tool `cache` is deprecated/no-op; use `buildServer({ cacheHints })`.
- `port: 0` HTTP servers now build the loopback allowlist after binding.
- HEAD health/ready and 405 responses include complete headers.
- `envInt` treats whitespace as absent; queues no longer pass prior values to
  tasks.

Packaging / release:

- `prepack` builds `dist`; `SECURITY.md` ships in the package.
- Release workflow uses OIDC only (no `NPM_TOKEN` fallback).
- Migration notes cover `invokeTool`, `auth`, `createHttpServer`, `MCPClient`,
  `dirStats`, and info section changes.

## 0.1.1

Hardening pass against the internal `mcp-kit` and `serial-hub-mcp` implementations.

- HTTP: return `405` with `Allow` for wrong methods; pass every method to
  `/api/*`; reject encoded path separators in file ids; support token-configured
  `allowAnonymous`; add bounded graceful shutdown (`shutdownTimeoutMs`).
- HTTP: `createHttpServer().close()` now closes the listening server, not just
  the MCP handler; info strings get `Vary`/`Cache-Control`/`Content-Length`.
- Tools: codepoint ordering and duplicate-name rejection in `registerTools`.
- Env: correct Host/Origin defaults for bare IPv6 loopback hosts.
- Info: protect `contract`/`service`/`version` from `extra`/`dynamic`; allow
  async `InfoEndpoint.handle`; tolerate unserializable section values.
- Conformance: detect secret keys nested in info sections.
- Testing: honor `MCPClient` connect timeout instead of passing an ignored
  transport option.
- CI: tolerate npm's duplicate-publish error after a successful upload.

## 0.1.0

Initial extraction of the shared MCP server base from `serial-hub-mcp`.

- Core: `buildServer`, `runStdio`, `defineTool`, `registerTools`, `invokeTool`,
  result envelope, serial and keyed queues, structured logger.
- Ops: `createHttpServer` / `runHttp`, `/mcp`, `/health`, `/ready`, `/info`,
  Bearer auth, Host/Origin allowlists, body limits, file downloads, static/UI
  mounting, app API hook, graceful shutdown.
- Info: `info/1` contract, `service_info` tool, JSON/HTML rendering, labels,
  unit formatting, directory stats, public URL resolution.
- Env: `readSecret` (`NAME_FILE`), int/bool/list parsing, masking, constant-time
  compare, loopback allowlist defaults.
- Testing: stdio `MCPClient`, result parser, conformance checks.
- Contracts and migration guide under `docs/`.
