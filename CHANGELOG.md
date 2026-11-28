# Changelog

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