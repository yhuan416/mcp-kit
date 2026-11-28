# Environment contract

Use one service prefix for every variable, for example `SERIAL_HUB_MCP_` or
`MY_SERVICE_`. The kit provides parsing and secret helpers; the service decides
which variables it reads.

## Standard variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `<PREFIX>_HTTP_HOST` | `127.0.0.1` | Bind address |
| `<PREFIX>_HTTP_PORT` | `8787` | Bind port |
| `<PREFIX>_HTTP_PATH` | `/mcp` | MCP endpoint |
| `<PREFIX>_HTTP_TOKEN` | unset | Bearer token |
| `<PREFIX>_HTTP_TOKEN_FILE` | unset | File containing the token |
| `<PREFIX>_PUBLIC_URL` | unset | URL shown on `/info` |
| `<PREFIX>_HTTP_ALLOWED_HOSTS` | loopback defaults | Comma-separated Host allowlist |
| `<PREFIX>_HTTP_ALLOWED_ORIGINS` | loopback defaults | Comma-separated Origin allowlist |
| `<PREFIX>_HTTP_BODY_LIMIT` | `4194304` | Request body bytes |
| `<PREFIX>_HTTP_UI` | `1` | Enable the optional web UI |
| `<PREFIX>_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `<PREFIX>_DATA_DIR` | service-specific | Persistent data root |

## Secrets

`readSecret` implements the `NAME` / `NAME_FILE` convention:

```ts
import { readSecret } from "@yhuan416/mcp-kit/env";

const token = readSecret("MY_SERVICE_HTTP_TOKEN");
```

Rules:

- `NAME` wins over `NAME_FILE`.
- A missing `NAME_FILE` target or an empty file is an error, never a silent
  empty token.
- Docker/Kubernetes secrets should be mounted as files.
- Never log the value; use `maskSecret` when echoing.

## Parsing

```ts
import { envBool, envInt, envList } from "@yhuan416/mcp-kit/env";

const port = envInt("MY_SERVICE_HTTP_PORT", { fallback: 8787, min: 0, max: 65535 });
const ui = envBool("MY_SERVICE_HTTP_UI", { fallback: true });
const hosts = envList("MY_SERVICE_HTTP_ALLOWED_HOSTS");
```

Invalid values throw at startup. Do not silently fall back to a default when the
operator supplied a malformed value.

## Allowlists

```ts
import { buildHttpAllowlist } from "@yhuan416/mcp-kit/env";

const allow = buildHttpAllowlist({
  host: "127.0.0.1",
  port: 8787,
  envPrefix: "MY_SERVICE",
});
```

- Explicit `*_HTTP_ALLOWED_HOSTS` / `*_HTTP_ALLOWED_ORIGINS` win.
- Loopback host plus a known port generates loopback defaults.
- Port `0` (ephemeral) does not generate defaults.

## Rules

1. One prefix per service; do not mix prefixes.
2. Secrets come from env or files, never command-line arguments.
3. Validate numeric/boolean values at startup.
4. Document every variable in the service README.
5. `_FILE` variants are preferred in containers.