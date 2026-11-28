import { describe, expect, it } from "vitest";

import { bearerToken, createTokenAuthorizer, anonymousAuthInfo } from "../src/http/auth.js";

const req = (authorization?: string) =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as never;

describe("createTokenAuthorizer", () => {
  it("requires a token unless anonymous access is explicitly enabled", () => {
    expect(() => createTokenAuthorizer({})).toThrow(/allowAnonymous: true/);
    expect(() => createTokenAuthorizer({ token: "   " })).toThrow(/allowAnonymous: true/);
  });

  it("does not inherit clientId or scopes for anonymous requests", () => {
    const authorize = createTokenAuthorizer({
      token: "secret",
      clientId: "user",
      scopes: ["admin"],
      allowAnonymous: true,
    });
    expect(authorize(req(undefined))).toEqual(anonymousAuthInfo());
    expect(authorize(req("Bearer wrong"))).toBe(false);
    expect(authorize(req("Bearer secret"))).toMatchObject({
      clientId: "user",
      scopes: ["admin"],
      token: "secret",
    });
  });
});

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
