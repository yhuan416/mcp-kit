# Changelog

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