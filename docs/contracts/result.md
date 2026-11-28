# Result and error contract

The kit has one result envelope for every tool call, regardless of transport.

## Success

```json
{
  "ok": true,
  "response": { "value": 42 },
  "durationMs": 12
}
```

- `response` is the business payload. It may be any JSON value.
- `durationMs` is added by the kit.
- MCP `isError` is `false`.

## Failure

```json
{
  "ok": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "connection not found",
    "details": { "connection_id": "abc" },
    "retryable": false
  },
  "durationMs": 3
}
```

- Business failures use MCP `isError: true`; they are **not** JSON-RPC errors.
- Protocol-level failures (bad JSON, unsupported method) remain JSON-RPC errors.
- `message` is for humans and agents. Keep it actionable.
- `details` is optional structured data.
- `retryable` tells clients whether an immediate retry can succeed.

## Assertions

Operations that verify device/service state can attach assertion failures:

```json
{
  "ok": false,
  "error": { "code": "ASSERTION_FAILED", "message": "register mismatch" },
  "assert": {
    "matched": false,
    "failures": [{ "path": "registers.status", "actual": 0, "expected": 1 }]
  },
  "durationMs": 8
}
```

## Error codes

Use stable string codes. The kit ships these conventions; domains may add their
own prefixed codes.

| Code                  | Meaning                                      |
| --------------------- | -------------------------------------------- |
| `INVALID_ARGUMENT`    | Input failed schema or semantic validation   |
| `NOT_FOUND`           | Requested resource does not exist            |
| `ALREADY_EXISTS`      | Resource already exists                      |
| `FAILED_PRECONDITION` | Current state does not allow the operation   |
| `UNAUTHENTICATED`     | Missing or invalid credentials               |
| `PERMISSION_DENIED`   | Authenticated but not allowed                |
| `UNAVAILABLE`         | Dependency/transport temporarily unavailable |
| `DEADLINE_EXCEEDED`   | Operation exceeded its deadline              |
| `CANCELLED`           | Operation was cancelled                      |
| `ASSERTION_FAILED`    | Post-condition/assertion mismatch            |
| `INTERNAL`            | Unexpected server error                      |

## Helpers

```ts
import { ok, fail, ToolCallError } from "@yhuan416/mcp-kit";

return ok({ value: 1 });
return fail("NOT_FOUND", "missing", { details: { id } });

throw new ToolCallError("FAILED_PRECONDITION", "port is busy", {
  retryable: true,
  assertFailures: [{ path: "state", actual: "open", expected: "closed" }],
});
```

## Raw MCP results

A handler may return a raw MCP result when it needs protocol features the kit
does not wrap (for example multi-round-trip `input_required`). The kit passes it
through unchanged.

## Validation errors

The MCP SDK validates `inputSchema` before the kit handler runs. Those failures
are returned as MCP tool errors by the SDK, so their text may use the SDK's
format. Direct calls through `invokeTool` (HTTP API, tests, web UI) use the kit's
`INVALID_ARGUMENT` envelope.

## Text and structure

The envelope is returned as JSON text in `content[0].text`. This is intentional:
agents can read it, scripts can parse it, and clients that only support text
still work.

When a tool declares `outputSchema` and its response is a plain object, the kit
also sets `structuredContent` to that response. The text envelope remains for
compatibility.
