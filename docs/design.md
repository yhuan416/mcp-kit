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

## 1. Purpose

This is **not** another MCP SDK wrapper. The official SDK owns transports,
protocol negotiation, and tool registration. `mcp-kit` standardizes the parts
every real deployment ends up rebuilding:

| In scope                                                | Out of scope                                       |
| ------------------------------------------------------- | -------------------------------------------------- |
| Tool definition, result/error envelope                  | Transports, protocol negotiation (SDK's job)       |
| `/health`, `/ready`, `/info`                            | Async protocol features (Tasks, Events, webhooks)  |
| Bearer auth, Host/Origin checks, body limits, downloads | Domain logic, device abstractions                  |
| Environment and secret conventions                      | UI frameworks, routers, ORMs                       |
| Deterministic tool order, per-key queues                | Per-tool `cache` (deprecated; use SDK `cacheHints`) |
| Conformance checks other servers run in CI              | Frameworks that own application routing            |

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

- Six subpath exports, split by responsibility, no import cycles between them.
- `@modelcontextprotocol/node` and `@modelcontextprotocol/client` are **optional
  peers**: a stdio-only server does not install the HTTP surface.

## 3. Core abstractions

```
defineTool({ name, description, inputSchema, outputSchema?, annotations, hidden?, handler })
        |
        +-- registerTools(tools, { queue, key, principal })   sort by name, reject duplicate visible names
        |
        +-- buildServer({ name, version, tools, cacheHints? })
                |
runStdio(...) / runHttp(...) / invokeTool(tool, args, ctx)   same handler, three entry points
```

- **One envelope everywhere.** `ok(response)`, `fail(code, message, opts)`, or
  `throw new ToolCallError(...)` all produce the result contract. `durationMs`
  is added by the kit.
- **Additive handler context.** `ctx` started as `(args) => ...` and grew fields
  over time; existing handlers keep working. See the tool contract for the full
  list.
- **`hidden: true`** keeps a tool callable through `invokeTool` (HTTP API, web
  UI, tests) without exposing it to agents. Use it for operations that are too
  dangerous or too low-level for a model.
- **Queues are explicit.** `serialQueue()` is one lane, `keyedSerialQueue()` is
  one lane per key. Keys must include `ctx.principal` when the server serves
  more than one user; otherwise tenants share a lane.
- **Determinism.** Tools are sorted before registration and duplicate visible
  names are rejected, so `tools/list` is reproducible and order never matters.

## 4. HTTP surface

```
request -> body limit -> Host allowlist -> Origin allowlist -> auth (/mcp, /api/*)
         |- /mcp        Streamable HTTP
         |- /health     liveness        GET/HEAD, no auth, no secrets
         |- /ready      readiness       GET/HEAD, may be 503
         |- /info       JSON or HTML    Accept or ?format=
         |- /files/<id> resolver downloads, Range/416, nosniff
         |- /api/*      app API, same auth as /mcp
         |- /           optional static UI (webDir + vendor)
```

Design choices worth keeping:

1. **Errors are always machine-readable.** Auth failures, 403s, 404s and 405s
   return `{ ok: false, error: { code, message } }`; JSON-RPC routes return
   `{ jsonrpc, error, id }`. No HTML error pages.
2. **Ops endpoints are public by design.** `/health`, `/ready` and `/info` are
   never authenticated, so they must never carry secrets. Everything that can
   leak data lives behind auth.
3. **Response headers are part of the contract.** `cache-control: no-store`,
   `content-length`, `vary: accept`, `x-content-type-options: nosniff`, and
   `allow` on 405.
4. **Download failure semantics are explicit.** The response head is written
   before piping, so a read failure can only destroy the response; there is no
   "upgrade to 500" path. A client disconnect stops reading the file.
5. **Listen-time errors are not swallowed.** The temporary `error` listener
   exists only for the `listen()` phase and is removed on success.

## 5. Self-description (`info/1`)

- Five sections plus an optional changelog: `deployment` (runtime, platform,
  transport, publicUrl, listen, startedAt, uptime, auth), `storage`, `limits`,
  `endpoints`, `integration` (hint + snippets).
- Values are raw numbers with unit suffixes (`*Bytes`, `*Ms`, `*Seconds`,
  `*Days`). The renderer formats; the JSON stays machine-precise.
- `publicUrl` precedence: explicit `publicUrl` -> `publicUrlEnv` -> request
  `Host` (+ `X-Forwarded-Proto`) -> `fallbackPublicUrl`. **Every source goes
  through the same validation** (http/https only, no credentials, no query, no
  fragment, Host port 0-65535). An invalid value is treated as unconfigured and
  skipped, never emitted raw.
- One object, two outlets: `GET /info` and the `service_info` tool call the same
  `build(source)`, so the address an agent sees matches the page an operator
  opens.

## 6. Security model

| Rule                                | Mechanism                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------- |
| Loopback by default                 | `runHttp` binds `127.0.0.1` unless configured                             |
| Non-loopback requires auth          | Guard accepts a non-empty token, an auth function, or explicit `allowAnonymous: true` |
| Anonymous is not a downgrade        | Only requests **without** an `Authorization` header are anonymous; empty/invalid tokens still get 401 |
| Anonymous identity is fixed         | `clientId: "anonymous"`, `scopes: []`; configured client id/scopes are never inherited |
| Constant-time comparison             | `safeEqual`                                                               |
| Secrets only from the environment   | `readSecret` supports `NAME_FILE`; a missing or empty file is an error   |
| Host/Origin                         | Hostname matching, ports ignored; configuring one side derives the other |
| Path traversal                      | `resolveInside` uses `realpath`, so symlinks cannot escape the root      |

## 7. Testing strategy

Three layers, all in `vitest`:

| Layer         | Examples                                                                 | Purpose                              |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------ |
| Unit          | env blank/file fallbacks, queue does not forward previous results, result serialization, conformance rules | Lock pure-function behavior          |
| Contract      | anonymous vs wrong token, `allowedHosts` + `Origin` combinations, `/info` negotiation, HEAD headers, 416 | Docs and implementation agree        |
| End-to-end    | real HTTP server + `fetch` + client abort, `MCPClient` over stdio        | Lifecycle, streams, real networking  |

Rule for new tests: every fix ships with at least one **negative** case that
would have failed before the fix. Happy paths alone do not count.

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

1. A tool always returns an envelope, never a bare object; thrown errors are
   packed into the envelope.
2. `tools/list` is stable and has no duplicate names.
3. `/health`, `/ready` and `/info` need no token and contain no secrets.
4. Every non-loopback bind can answer "why is this reachable?".
5. `/info`'s `publicUrl`, when present, is a valid base URL and matches
   `service_info`.
6. A failed download never hangs a connection; a client disconnect stops
   reading.
7. Invalid environment values fail at startup instead of running degraded.
8. The same handler behaves identically over MCP, the HTTP API, and tests.

## 10. Evolution

- **Async features are out of scope.** Tasks, Events and message-queue
  transports belong to the tool-invocation layer; when the specification
  settles they get their own layer rather than half-finished hooks here.
- **`0.2.x` accepts fixes and documentation only.** API shape changes wait for
  `0.3.0`.
- **Success criterion:** `serial-hub-mcp` (and later services) drop their
  vendored `src/sdk` and the duplicated code disappears.
