import { describe, expect, it } from "vitest";

import { bearerToken } from "../src/http/auth.js";

const req = (authorization?: string) =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as never;

describe("bearerToken", () => {
  it("parses the Bearer scheme case-insensitively", () => {
    expect(bearerToken(req("Bearer abc"))).toBe("abc");
    expect(bearerToken(req("bearer   abc"))).toBe("abc");
    expect(bearerToken(req("BEARER\tabc"))).toBe("abc");
  });

  it("rejects missing, empty, and malformed headers", () => {
    expect(bearerToken(req(undefined))).toBeUndefined();
    expect(bearerToken(req("Bearer"))).toBeUndefined();
    expect(bearerToken(req("Bearer   "))).toBeUndefined();
    expect(bearerToken(req("Basic abc"))).toBeUndefined();
  });

  it("handles long whitespace without regex backtracking", () => {
    const token = bearerToken(req(`Bearer ${" ".repeat(100_000)}abc`));
    expect(token).toBe("abc");
  });
});
