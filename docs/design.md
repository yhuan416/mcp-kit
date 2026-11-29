# Design overview

How `@yhuan416/mcp-kit` is put together, and why. Read this first; the
per-surface contracts live next to it:

- [Tool contract](contracts/tools.md)
- [Result and error contract](contracts/result.md)
- [Service info contract (`info/1`)](contracts/info.md)
- [HTTP and auth contract](contracts/http.md)
- [Environment contract](contracts/env.md)
- [Security baseline](security.md)
- [Migration guide](migration.md)

The contracts are normative. This page explains the shape behind them and
records why the current trade-offs were chosen, so a future change does not
have to reverse-engineer them.

## 1. Purpose

This is **not** another MCP SDK wrapper. The official SDK owns transports,
protocol negotiation, and the actual `registerTool` calls. `mcp-kit` builds the
conventions on top that every real deployment ends up rebuilding anyway:

| In scope                                                          | Out of scope                                      |
| ----------------------------------------------------------------- | ------------------------------------------------- |
| Tool definition, result/error envelope, handler context           | Transports, protocol negotiation (SDK's job)      |
| `/health`, `/ready`, `/info`                                      | Async protocol features (Tasks, Events, webhooks) |
| Bearer auth, Host/Origin checks, body limits, downloads           | Domain logic, device abstractions                 |
| Environment and secret conventions                                | UI frameworks, routers, ORMs                      |
| Deterministic tool order, per-key queues                          | Per-tool `cache` (deprecated; use SDK `cacheHints`) |
| Conformance checks other servers run in CI                        | Application routing and CORS policy               |

The deciding question for a new feature: **does every deployment rebuild it?**
If yes it belongs here; if only one service needs it, it belongs in that
service.

## 2. Layers and entry points

```
service (e.g. serial-hub-mcp)
        |  depends on the kit, never vendors sdk code
+-------+-------------------------------------------------+
| @yhuan416/mcp-kit/http          ops surface: listen, auth, routes, files, static |
| @yhuan416/mcp-kit/info          self-description: info/1 assembly + HTML        |
| @yhuan416/mcp-kit               core: tool, result, queue, server, logger       |
| @yhuan416/mcp-kit/env           environment, secrets, allowlist derivation      |
| @yhuan416/mcp-kit/testing       MCPClient, parseToolResult                      |
| @yhuan416/mcp-kit/conformance   checkToolDefinitions, checkServiceInfo          |
+-------+-------------------------------------------------+
        |
@modelcontextprotocol/server 2.x + zod 4 (peer dependencies)
```

- `package.json` defines six `exports` keys: the root `.` plus five subpaths
  (`/http`, `/info`, `/env`, `/testing`, `/conformance`). The root re-exports
  `env`, so `readSecret` is reachable from either entry.
- `@modelcontextprotocol/node` and `@modelcontextprotocol/client` are **optional
  peers**: a stdio-only server does not install the HTTP surface, and a server
  without tests does not install the client.

## 3. Core abstractions

```
defineTool({ name, description, inputSchema, outputSchema?, annotations?, hidden?, handler })
        |
        +-- registerTools(tools, { queue?, key?, principal?, logger? })
        |      skips hidden tools, sorts visible ones by name, rejects duplicate visible names
        |
        +-- buildServer({ name, version, tools, cacheHints? })
                |
runStdio(...) / runHttp(...) / invokeTool(tool, args, ctx, { queue?, key? })
```

**Handler contract.** A handler returns the result envelope (`ok(...)` or
`fail(...)`) or throws `ToolCallError`. `annotations` is optional at the type
level, but conformance warns unless all four hints are present and boolean.

**Envelope packing.** The envelope is produced by the handler; the kit does not
rewrite successful payloads. On the MCP path `packResult` adds `durationMs`,
converts thrown errors into an `INTERNAL` envelope (or a `SERIALIZATION_ERROR`
frame if the payload cannot be serialized), marks `isError`, and attaches
`structuredContent` when a declared `outputSchema` matches a plain-object
response. Two documented exceptions: raw MCP results (for example
multi-round-trip `input_required`) pass through untouched, and the SDK validates
`inputSchema` before the kit runs, so schema failures surface as
`isError: true` without `ok`.

`invokeTool` is the direct-call surface (HTTP API, web UI, tests). It runs the
same parse + queue + handler path but returns the handler's value as-is and lets
`ToolCallError` reject, so callers can branch on validation errors instead of
parsing an envelope.

**Handler context.** `ctx` only ever grows: `transport`, `requestId`, `auth`,
`principal`, `protocolVersion`, `clientCapabilities`, `clientInfo`, `signal`,
`logger`, `trace`, `http` (`method`, `path`, `headers`). Handlers written as
`(args) => ...` keep working. `principal` defaults to `auth.clientId` when an
auth callback supplies one.

**`hidden: true`** keeps a tool callable through `invokeTool` while excluding it
from `tools/list`; the kit never routes hidden tools on its own, the
application's `apiHandler` decides which ones to expose.

**Queues are explicit.** `serialQueue()` is one lane that ignores the key;
`keyedSerialQueue()` runs different keys concurrently and serializes the same
key (a missing or empty key shares a `__global__` lane). A failing task rejects
for its caller but does not block the lane. Keys must include `ctx.principal`
when the server serves more than one user, otherwise tenants share a lane; the
kit states that rule but does not enforce it.

**Determinism.** Visible tools are sorted with plain code-unit comparison
(`a.name < b.name`) before registration, and duplicate visible names throw, so
`tools/list` is reproducible. Hidden tools take no part in either step.

## 4. HTTP surface

```
request -> URL parse -> Host allowlist -> Origin allowlist -> route
        -> per-route auth (where the route has one)
        -> for /mcp only: SDK body limit
        -> handler
```

| Route          | Present when            | Auth                          | Notes                                              |
| -------------- | ----------------------- | ----------------------------- | -------------------------------------------------- |
| `/mcp`         | always                  | required                      | exact path match, `path ?? "/mcp"`, Streamable HTTP |
| `/health`      | unless disabled         | none                          | `healthPath ?? "/health"`, `""` disables it        |
| `/ready`       | `ready` option set      | none                          | 200/503, HEAD safe                                 |
| `/info`        | `info` option set       | none                          | JSON or HTML via `Accept` / `?format=`             |
| `/files/<id>`  | `files` option set      | required unless `files.auth === false` | resolver-based, Range/416, nosniff        |
| `/static`      | `static` option set     | only if `static.auth`         | `resolveInside`, extension allowlist               |
| `/`            | `webDir` option set     | none                          | optional UI, `no-cache`                            |
| `/api/*`       | `apiHandler` set        | required                      | `/api` without a slash does not match              |

Design choices worth keeping:

1. **Every error is machine-readable.** Kit routes answer
   `{ ok: false, error: { code, message } }`; JSON-RPC routes answer
   `{ jsonrpc, error, id }`; SDK-level failures (bad `Accept`, oversized body,
   invalid arguments) use its own JSON-RPC or `isError` shapes. No HTML error
   pages. Host, Origin and method guards answer `ok: false` even on `/mcp`,
   because they run before routing.
2. **Ops endpoints are public by design.** `/health`, `/ready` and `/info` never
   authenticate, so they must never carry secrets. That is an application duty:
   the kit passes these payloads through and only provides
   `checkServiceInfo`/conformance for catching leaked key names.
3. **Response headers are per route, not global.** JSON bodies carry
   `cache-control: no-store` and `content-length`; `/info` adds
   `vary: accept`; downloads carry `content-length` and
   `x-content-type-options: nosniff` (plus `cache-control` when configured);
   405 responses carry `allow`.
4. **Body limits belong to the SDK.** Only `/mcp` is size-limited (default 4 MiB,
   answer `413`). `/api/*`, `/files` and static routes are the application's
   responsibility.
5. **Download failure semantics are explicit.** The response head is written
   before piping, so a read failure can only destroy the stream and the
   response. There is no "upgrade to 500" path, and a client disconnect stops
   reading the file.
6. **Listen-time errors are not swallowed.** The temporary `error` listener
   exists only for the `listen()` phase and is removed on success.

## 5. Self-description (`info/1`)

- Five sections plus an optional changelog: `deployment`, `storage`, `limits`,
  `endpoints`, `integration` (hint + snippets); `changelog` /
  `changelog_path` are optional top-level fields.
- `createInfoEndpoint` fills `deployment.runtime`, `platform`, `startedAt`,
  `uptimeSeconds` and `publicUrl`. Fields such as `transport`, `listen`, `auth`
  and `image` are application-supplied, and `contract`, `service`, `version` are
  enforced last.
- Values are raw numbers with unit suffixes (`*Bytes`, `*Ms`, `*Seconds`,
  `*Days`, plus the `baudMax` special case). The renderer formats; the JSON stays
  machine-precise.
- `publicUrl` precedence: explicit `publicUrl` -> `publicUrlEnv` -> request
  `Host` (+ `X-Forwarded-Proto`) -> `fallbackPublicUrl`. All four apply the same
  acceptance rules (http/https only, no credentials, no query, no fragment, Host
  port 0-65535), and an invalid value is skipped in favor of the next source.
  The three configured sources share `normalizeBaseUrl`; the Host source is
  validated by the Host header pattern instead, so its output is not
  byte-identical (default ports, trailing dots).
- One object, two outlets: with `createInfoEndpoint`, `GET /info` and the
  `service_info` tool call the same `build(source)`, so the address an agent sees
  matches the page an operator opens. The standalone `createServiceInfoTool`
  helper does not resolve a request-derived `publicUrl`.

## 6. Security model

| Rule                              | Mechanism                                                                 |
| --------------------------------- | ------------------------------------------------------------------------- |
| Loopback by default               | `runHttp` binds `127.0.0.1` unless configured                             |
| Non-loopback requires auth        | Guard accepts a non-empty token, an auth function (or legacy `authorize`), or an explicit `allowAnonymous: true` (top-level or `auth.allowAnonymous`); an empty `auth: {}` is rejected |
| Anonymous is not a downgrade      | Anonymous is granted only when the `Authorization` header is absent; an empty, malformed or wrong token is still 401 |
| Anonymous identity is fixed       | `clientId: "anonymous"`, `scopes: []`, empty token; configured client id/scopes are never inherited |
| Constant-time comparison          | `safeEqual` uses `timingSafeEqual` on UTF-8 bytes (with a length pre-check) |
| Secrets only from the environment | `readSecret` supports `NAME_FILE`; `NAME` wins, a blank `NAME` falls through to the file, a missing or empty file is an error |
| Host/Origin                       | Host matching ignores ports and case; when `allowedOrigins` is set explicitly the `Origin` string must match an entry exactly (scheme, host, port) |
| Path traversal                    | `resolveInside` canonicalizes with `realpath`; unresolvable paths fall back to a lexical check and are still `stat`-ed before serving |

Notes that the table cannot express:

- `isLoopback` recognizes exactly `127.0.0.1`, `localhost`, `::1` and `[::1]`.
  `LOCALHOST`, `127.0.0.2` and `0.0.0.0` are non-loopback.
- Loopback binds run without auth unless the service configures it.
- `/files` does not use `resolveInside`: the resolver owns the id-to-path
  mapping, so it must not be reachable from user input.
- `resolveInside` resolves existing symlinks, but the check and the later
  `stat`/read are not atomic; it prevents accidental escapes, not a
  hostile-filesystem race.

## 7. Testing strategy

Three conceptual layers (one flat `test/` directory, nine files):

| Layer      | Examples                                                                 | Purpose                             |
| ---------- | ------------------------------------------------------------------------ | ----------------------------------- |
| Unit       | env blank/file fallbacks, queue does not forward previous results, result serialization, conformance rules | Lock pure-function behavior         |
| Contract   | anonymous vs wrong token, `allowedHosts` + `Origin` combinations, `/info` negotiation, HEAD headers, 416 | Docs and implementation agree       |
| End-to-end | real HTTP server + `fetch` + client abort; core tests drive the SDK client over `InMemoryTransport` | Lifecycle, streams, real networking |

Rule for new tests: every fix ships with at least one **negative** case that
would have failed before the fix. Happy paths alone do not count.

`MCPClient` (stdio) ships as a helper for downstream services but is not yet
covered end-to-end here.

## 8. Decision log (0.2.1 hardening)

| Issue                                                   | Decision                                      | Why not the alternative                                  |
| ------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------- |
| `fallbackPublicUrl` overrode the validated result       | Remove the second fallback; validate it too   | "Validate then fall back" still needs source bookkeeping and is easy to regress |
| `publicUrl` with credentials/query/fragment             | Treat as unconfigured, try the next source    | Sanitizing and returning it produces a plausible-looking wrong address |
| Host allowlist and ports                                | Document that ports are not matched           | Enforcing the port would break existing `127.0.0.1:8787` configs |
| Unreachable 500 branch in `pipeFile`                    | Delete it; the semantic is "only destroy"     | Reordering stream creation and headers would change Range/404 ordering for little gain |
| Conformance too permissive                              | Tighten checks, keep issue shape and severity | Changing the issue shape breaks downstream CI parsers    |
| `readSecret` receiving whitespace                       | Treat as unset and still consult `NAME_FILE`  | Throwing would break deployments that keep blank placeholders |
| `service_info` and `/info` disagreeing on `publicUrl`   | Handler uses `ctx.http`; stdio falls back naturally | Adding a parameter to the tool would change the API shape |
| When anonymous access is granted                        | Only when there is no `Authorization` header  | Admitting a wrong token would turn 401 into silent anonymity |

## 9. Invariants

New services and future changes should be checked against these:

1. Over MCP, a tool call yields an envelope; the documented exceptions are SDK
   schema failures and raw MCP results.
2. `tools/list` is stable and has no duplicate names.
3. `/health`, `/ready` and `/info` need no token; keeping secrets out of them is
   the service's duty, checked by conformance.
4. Every non-loopback bind has an explicit auth story, because the guard refuses
   anything else.
5. `/info`'s `publicUrl`, when present, is a valid base URL and matches
   `service_info` (for `createInfoEndpoint`).
6. A failed download never hangs a connection; a client disconnect stops
   reading.
7. Environment values read through the kit helpers fail at startup instead of
   running degraded.
8. The same handler runs on all three paths; only the packaging differs (MCP
   packs the envelope and adds `durationMs`, `invokeTool` returns or throws
   as-is).

## 10. Evolution

- **Async features are out of scope.** Tasks, Events and message-queue
  transports belong to the tool-invocation layer; when the specification
  settles they get their own layer rather than half-finished hooks here.
- **`0.2.x` accepts fixes and documentation only.** API shape changes wait for
  `0.3.0`.
- **Success criterion:** `serial-hub-mcp` (and later services) drop their
  vendored `src/sdk` and the duplicated code disappears.
