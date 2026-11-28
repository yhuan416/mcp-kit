import type {
  AuthInfo,
  CallToolResult,
  ClientCapabilities,
  Implementation,
  InputRequiredResult,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from "@modelcontextprotocol/server";

export type {
  AuthInfo,
  CallToolResult,
  ClientCapabilities,
  Implementation,
  InputRequiredResult,
  StandardSchemaWithJSON,
  ToolAnnotations,
};

export type TransportKind = "stdio" | "http";

/** W3C trace context carried in the MCP `_meta` envelope. */
export interface TraceContext {
  traceparent?: string;
  tracestate?: string;
  baggage?: string;
}

/** Minimal structured logger. The default writes to stderr, never stdout. */
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child?(bindings: Record<string, unknown>): Logger;
}

export interface ToolHttpContext {
  method: string;
  path: string;
  headers: Headers;
}

/**
 * Normalized request context passed to every tool handler.
 *
 * `ctx` is additive: existing handlers written as `(args) => ...` keep working.
 */
export interface ToolContext {
  transport: TransportKind;
  requestId: string;
  auth?: AuthInfo;
  /** Stable identity used for per-tenant queues/state. Derived from auth by default. */
  principal?: string;
  protocolVersion?: string;
  clientCapabilities?: ClientCapabilities;
  clientInfo?: Implementation;
  signal?: AbortSignal;
  logger: Logger;
  trace?: TraceContext;
  http?: ToolHttpContext;
}

export interface ToolError {
  code: string;
  message: string;
  details?: unknown;
  retryable?: boolean;
}

export interface AssertFailure {
  path?: string;
  actual?: unknown;
  expected?: unknown;
}

export interface AssertResult {
  matched: boolean;
  failures: AssertFailure[];
}

export type ToolPayload =
  | {
      ok: true;
      response: unknown;
      meta?: Record<string, unknown>;
    }
  | {
      ok: false;
      error: ToolError | { message: string };
      assert?: AssertResult;
      meta?: Record<string, unknown>;
    };

/**
 * A handler may return the kit envelope, or a raw MCP result when it needs
 * protocol features the kit does not wrap yet (for example MRTR).
 */
export type ToolReturn = ToolPayload | CallToolResult | InputRequiredResult;

/** @deprecated Reserved; per-tool cache hints are not implemented by the kit. */
export interface ToolCacheHint {
  ttlMs?: number;
  scope?: "public" | "private";
}

export interface ToolDefinition<TArgs = Record<string, unknown>> {
  name: string;
  title?: string;
  description: string;
  inputSchema: StandardSchemaWithJSON;
  outputSchema?: StandardSchemaWithJSON;
  annotations?: ToolAnnotations;
  /** Defined but not registered with MCP; callable through `invokeTool`. */
  hidden?: boolean;
  /** @deprecated Reserved; per-tool cache hints are not implemented. */
  cache?: ToolCacheHint;
  handler: (args: TArgs, ctx: ToolContext) => ToolReturn | Promise<ToolReturn>;
}

export interface Queue {
  run<T>(key: string | undefined, fn: () => Promise<T> | T): Promise<T>;
}

export type QueueKey<TArgs = Record<string, unknown>> = (
  args: TArgs,
  ctx: ToolContext,
) => string | undefined;
