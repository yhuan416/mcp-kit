# Tool contract

Every MCP tool is defined once with `defineTool` and registered with
`registerTools` (or `buildServer`). The same definition is used by the MCP
transport, HTTP APIs, and tests.

## Definition

```ts
const tool = defineTool({
  name: "search",
  title: "Search",
  description: "Search indexed documents. Read-only and safe to retry.",
  inputSchema: z.object({ query: z.string().min(1) }),
  outputSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  hidden: false,
  handler: async (args, ctx) => ({ ok: true, response: { items: [] } }),
});
```

## Naming

- Prefer `lower_snake_case`: `serial_open`, `device_list`, `log_query`.
- Allowed characters in MCP: `A-Z a-z 0-9 _ - .`; max 128.
- Names must be stable. Renaming a tool is a breaking change for agents and
  stored prompts.
- When a tool name is generic (`open`, `read`), the server name is the
  namespace. Do not add a redundant prefix inside a single-purpose server.

## Description

A description must answer:

1. what the tool does;
2. whether it mutates state;
3. units and ranges for numeric arguments;
4. whether it is safe to retry.

Keep the first sentence short; clients often show only one line.

## Input schema

- `inputSchema` is required. Use `z.object({})` for no-argument tools.
- The schema is a [Standard Schema](https://standardschema.dev/) (zod 4, Valibot,
  ArkType, or `fromJsonSchema`).
- Prefer explicit `describe()` on fields that are not self-explanatory.
- Never accept secrets as tool arguments. Read them from the environment.
- Use `*_id` for opaque identifiers, `*_ms` for millisecond values, and
  `*_bytes` for byte counts.

## Output schema

`outputSchema` is optional. When provided, return a response that matches it;
if the response is a plain object, the kit also exposes it as
`structuredContent`. The text envelope remains available for compatibility.

## Annotations

Set all four hints:

| Hint              | Meaning                               |
| ----------------- | ------------------------------------- |
| `readOnlyHint`    | Does not modify state                 |
| `destructiveHint` | May delete/overwrite data             |
| `idempotentHint`  | Repeating with the same input is safe |
| `openWorldHint`   | Interacts with external systems       |

Missing annotations are a conformance warning.

## Hidden tools

`hidden: true` keeps a tool callable through `invokeTool` (for a web UI, HTTP
API, or tests) but does not register it with MCP. Use it for operations that are
too dangerous or too low-level for an agent.

## Handler context

```ts
handler: async (args, ctx) => {
  ctx.transport;      // "stdio" | "http"
  ctx.requestId;      // JSON-RPC request id
  ctx.auth;           // validated AuthInfo, when HTTP auth is configured
  ctx.principal;      // stable tenant/user identity
  ctx.protocolVersion;
  ctx.clientCapabilities;
  ctx.signal;         // request cancellation
  ctx.logger;
  ctx.trace;          // traceparent/tracestate/baggage
  ctx.http;           // method/path/headers for HTTP requests
  return { ok: true, response: ... };
};
```

`ctx` is additive: existing handlers written as `(args) => ...` keep working.

## Queues

Use a queue when the underlying resource is not concurrency-safe:

- `serialQueue()` — one global lane;
- `keyedSerialQueue()` — one lane per key, concurrent across keys.

```ts
const queue = keyedSerialQueue();

buildServer({
  name: "serial-hub",
  version: "1.0.0",
  tools,
  queue,
  key: (args, ctx) => `${ctx.principal ?? "anon"}:${args.connection_id}`,
});
```

Always include the principal in the key when the server serves multiple users.

## Determinism

`registerTools` sorts tools by name (codepoint order) before registration and
rejects duplicate visible names. Do not rely on registration order for
`tools/list`.

## Cache hints

Per-tool `cache` is reserved and currently ignored. Use the SDK's list/read cache
hints on the server instead:

```ts
buildServer({
  ...,
  cacheHints: { "tools/list": { ttlMs: 30_000, cacheScope: "public" } },
});
```

## Conformance

```ts
import { checkToolDefinitions, assertConformant } from "@yhuan416/mcp-kit/conformance";

const issues = checkToolDefinitions(tools);
assertConformant(issues, { allowWarnings: true });
```

The check covers names, descriptions, schemas, annotations, duplicates, and the
presence of `service_info`.
