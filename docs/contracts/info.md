# Service info contract (`info/1`)

A deployed MCP service should explain itself: what it is, which version is
running, where data lives, what limits apply, and how to connect.

The same data is used by:

- `GET /info` (JSON for scripts, HTML for humans);
- the MCP `service_info` tool.

## Shape

```json
{
  "contract": "info/1",
  "service": "serial-hub-mcp",
  "version": "0.3.4",
  "summary": "Serial port MCP server and hub",
  "build": "2026-11-28T10:00:00Z",
  "git": "abc1234",
  "deployment": {},
  "storage": {},
  "limits": {},
  "endpoints": {},
  "integration": {},
  "labels": {},
  "changelog": "..."
}
```

`contract` is required and currently `"info/1"`. Add fields freely; do not
rename or change the meaning of the core fields. The kit re-applies
`contract`, `service`, and `version` after `extra`/`dynamic`, so those three
cannot be overridden by service data.

## Sections

The page uses five sections; omit a section if it does not apply.

| Section | Answers | Examples |
| --- | --- | --- |
| `deployment` | What is running, where, since when | `runtime`, `platform`, `transport`, `publicUrl`, `listen`, `startedAt`, `uptimeSeconds`, `image`, `auth` |
| `storage` | Where data lives, how big, retention | directory paths, file counts, `cacheTtlDays` |
| `limits` | Hard limits and caps | `bodyBytes`, `tools`, `retainBytes`, `segmentBytes`, `flushMs` |
| `endpoints` | Paths, auth, purpose | `{ "/mcp": { path, auth, desc } }` |
| `integration` | How to connect | `{ hint, snippets: [{ title, code }] }` |

Optional `changelog` carries the top lines of a changelog file.

## Units

Use raw numbers with a unit suffix; the renderer formats them.

| Suffix | Unit | JSON | Page |
| --- | --- | --- | --- |
| `*Bytes` | bytes | `4194304` | `4.0 MiB` |
| `*Ms` | milliseconds | `500` | `500 ms` |
| `*Seconds` | seconds | `2337` | `38m` |
| `*Days` | days | `7` | `7 days` |
| `baudMax` | baud | `5000000` | `5,000,000 baud` |

Do not pre-format values into strings in new code.

## Public URL

`deployment.publicUrl` is resolved in this order:

1. explicit `publicUrl`;
2. `publicUrlEnv` environment variable;
3. the request `Host` header (plus `X-Forwarded-Proto`);
4. `fallbackPublicUrl`.

Every source must be a valid `http`/`https` URL. Values with credentials
(`user:pass@`), a query string, or a fragment are rejected, and an invalid
value is treated as not configured: it is skipped in favor of the next source
and never appears in `deployment.publicUrl`. `fallbackPublicUrl` is not a raw
fallback: it is validated the same way, so an invalid value means no
`deployment.publicUrl` at all. A `Host` header port outside 0-65535 makes that
source invalid. Valid values are normalized (WHATWG `URL`: origin + path, with
trailing slashes on the path removed).

Do not build it from `os.hostname()`: in a container that is a meaningless
container id.

## Content negotiation

| Request | Response |
| --- | --- |
| `GET /info` with `Accept: */*` | JSON |
| `GET /info` with `Accept: text/html` | HTML |
| `GET /info?format=json` | JSON |
| `GET /info?format=html` | HTML |

Responses set `Vary: Accept`, `Cache-Control: no-store`, and `Content-Length`.

## Labels

JSON keys stay English and stable. HTML labels default to English and can be
overridden:

```ts
createInfoEndpoint({
  service: "my-service",
  version: "1.0.0",
  labels: { localStore: "Local store" },
});
```

## Security

`/info` and `service_info` are unauthenticated:

- never include tokens, passwords, private keys, or connection strings;
- report where a secret comes from (for example `MY_SERVICE_HTTP_TOKEN`), never
  its value;
- directory paths are fine; sensitive filenames are not;
- the HTML renderer escapes all values.

## Example

```ts
const info = createInfoEndpoint({
  service: "my-service",
  version: "1.0.0",
  summary: "A production MCP service",
  publicUrlEnv: "MY_SERVICE_PUBLIC_URL",
  startedAt: STARTED_AT,
  endpoints: {
    mcp: { path: "/mcp", auth: "Bearer", desc: "MCP endpoint" },
    health: { path: "/health", auth: "none", desc: "Liveness" },
    info: { path: "/info", auth: "none", desc: "Self-description" },
  },
  deployment: { transport: "http" },
  limits: { bodyBytes: 4 * 1024 * 1024 },
  integration: {
    snippets: [
      { title: "MCP client", code: '{"type":"http","url":"http://host:8787/mcp"}' },
    ],
  },
});

await runHttp({ createServer, info });
tools.push(info.tool());
```