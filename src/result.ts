import type {
  AssertFailure,
  AssertResult,
  CallToolResult,
  InputRequiredResult,
  ToolError,
  ToolPayload,
  ToolReturn,
} from "./types.js";

const DEFAULT_ERROR_CODE = "INTERNAL";

export class ToolCallError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly retryable?: boolean;
  readonly assertFailures?: AssertFailure[];

  constructor(
    code: string,
    message: string,
    options: {
      details?: unknown;
      retryable?: boolean;
      assertFailures?: AssertFailure[];
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ToolCallError";
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable;
    this.assertFailures = options.assertFailures;
  }
}

export function ok<T>(response: T, meta?: Record<string, unknown>): ToolPayload {
  return meta ? { ok: true, response, meta } : { ok: true, response };
}

export function fail(
  code: string,
  message: string,
  options: { details?: unknown; retryable?: boolean } = {},
): ToolPayload {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(options.details === undefined ? {} : { details: options.details }),
      ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeAssert(value: unknown): AssertResult | undefined {
  if (!Array.isArray(value)) return undefined;
  return {
    matched: false,
    failures: value.map((item) => {
      const failure = asRecord(item) ?? {};
      return {
        path: typeof failure.path === "string" ? failure.path : undefined,
        actual: failure.actual,
        expected: failure.expected,
      };
    }),
  };
}

export interface NormalizedFailure {
  ok: false;
  error: ToolError;
  assert?: AssertResult;
  meta?: Record<string, unknown>;
}

/** Convert any thrown value into the kit failure envelope. */
export function normalizeError(error: unknown): NormalizedFailure {
  const record = asRecord(error);
  const message =
    error instanceof Error
      ? error.message
      : typeof record?.message === "string"
        ? record.message
        : String(error);

  const code =
    error instanceof ToolCallError
      ? error.code
      : typeof record?.code === "string"
        ? record.code
        : DEFAULT_ERROR_CODE;

  const assert =
    error instanceof ToolCallError
      ? normalizeAssert(error.assertFailures)
      : normalizeAssert(record?.assertFailures);

  const toolError: ToolError = {
    code,
    message,
    ...(record?.details === undefined ? {} : { details: record.details }),
    ...(typeof record?.retryable === "boolean" ? { retryable: record.retryable } : {}),
  };

  return {
    ok: false,
    error: toolError,
    ...(assert ? { assert } : {}),
  };
}

export function isRawMcpResult(value: ToolReturn): value is CallToolResult | InputRequiredResult {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.resultType === "input_required" || Array.isArray(record.content);
}

/**
 * Pack a handler return value into an MCP tool result.
 *
 * Complete results use the kit envelope as text content. Business failures set
 * `isError` instead of turning into JSON-RPC errors. Raw MCP results (including
 * MRTR `input_required`) are passed through untouched.
 */
export interface PackResultOptions {
  /** Optional structured payload for tools that declare an outputSchema. */
  structuredContent?: Record<string, unknown>;
}

export function packResult(
  payload: ToolReturn,
  durationMs?: number,
  options: PackResultOptions = {},
): CallToolResult | InputRequiredResult {
  if (isRawMcpResult(payload)) return payload;

  const envelope = {
    ...payload,
    ...(durationMs === undefined ? {} : { durationMs }),
  };

  let text: string;
  try {
    text = JSON.stringify(envelope, null, 2);
  } catch {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: false,
            error: {
              code: "SERIALIZATION_ERROR",
              message: "result is not JSON-serializable",
            },
          }),
        },
      ],
      isError: true,
    };
  }

  return {
    content: [{ type: "text", text }],
    isError: payload.ok === false,
    ...(options.structuredContent ? { structuredContent: options.structuredContent } : {}),
  };
}
