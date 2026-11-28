import { describe, expect, it } from "vitest";

import { normalizeError, packResult, ToolCallError } from "../src/result.js";

describe("result envelope", () => {
  it("packs a success result as text and isError=false", () => {
    const result = packResult({ ok: true, response: { value: 1 } }, 12) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(false);
    expect(result.content[0]).toMatchObject({ type: "text" });
    const body = JSON.parse(result.content[0]!.text);
    expect(body).toMatchObject({ ok: true, response: { value: 1 }, durationMs: 12 });
  });

  it("packs a business failure with isError=true", () => {
    const result = packResult(
      { ok: false, error: { code: "NOT_FOUND", message: "missing" } },
      1,
    ) as { isError?: boolean; content: Array<{ type: string; text: string }> };
    expect(result.isError).toBe(true);
    const body = JSON.parse(result.content[0]!.text);
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("passes raw MRTR results through", () => {
    const raw = {
      resultType: "input_required" as const,
      requestState: "opaque",
    };
    expect(packResult(raw)).toBe(raw);
  });

  it("returns a serialization error frame for circular values", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const result = packResult({ ok: true, response: circular }, 1) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("SERIALIZATION_ERROR");
  });

  it("normalizes ToolCallError with assertion failures", () => {
    const error = new ToolCallError("ASSERTION_FAILED", "mismatch", {
      retryable: false,
      assertFailures: [{ path: "a.b", actual: 1, expected: 2 }],
    });
    const normalized = normalizeError(error);
    expect(normalized.ok).toBe(false);
    if (normalized.ok) throw new Error("expected failure");
    expect(normalized.error.code).toBe("ASSERTION_FAILED");
    expect(normalized.assert?.failures[0]).toMatchObject({ path: "a.b", actual: 1, expected: 2 });
  });

  it("normalizes unknown errors", () => {
    const normalized = normalizeError("boom");
    if (normalized.ok) throw new Error("expected failure");
    expect(normalized.error).toMatchObject({ code: "INTERNAL", message: "boom" });
  });
});
