import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildHttpAllowlist,
  envBool,
  envInt,
  envList,
  isLoopback,
  maskSecret,
  readSecret,
  safeEqual,
} from "../src/env.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mcp-kit-env-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readSecret", () => {
  it("prefers the direct value", () => {
    expect(readSecret("TOKEN", { env: { TOKEN: "a", TOKEN_FILE: "/nope" } })).toBe("a");
  });

  it("reads NAME_FILE and trims it", () => {
    const dir = tempDir();
    const file = join(dir, "token");
    writeFileSync(file, "  secret\n");
    expect(readSecret("TOKEN", { env: { TOKEN_FILE: file } })).toBe("secret");
  });

  it("throws for missing or empty files", () => {
    const dir = tempDir();
    const empty = join(dir, "empty");
    writeFileSync(empty, "   ");
    expect(() => readSecret("TOKEN", { env: { TOKEN_FILE: join(dir, "missing") } })).toThrow();
    expect(() => readSecret("TOKEN", { env: { TOKEN_FILE: empty } })).toThrow();
  });

  it("treats pure-whitespace values as unset", () => {
    expect(readSecret("TOKEN", { env: { TOKEN: "   " } })).toBeUndefined();
    expect(readSecret("TOKEN", { env: { TOKEN: " \t\n " } })).toBeUndefined();
  });

  it("treats pure-whitespace values as unset and falls back to NAME_FILE", () => {
    const dir = tempDir();
    const file = join(dir, "token");
    writeFileSync(file, "  secret-from-file\n");
    expect(readSecret("TOKEN", { env: { TOKEN: "   ", TOKEN_FILE: file } })).toBe(
      "secret-from-file",
    );
  });
});

describe("env helpers", () => {
  it("parses int, bool, and list", () => {
    const env = { PORT: "8787", FLAG: "yes", LIST: "a, b,a" };
    expect(envInt("PORT", { env })).toBe(8787);
    expect(envBool("FLAG", { env })).toBe(true);
    expect(envList("LIST", { env })).toEqual(["a", "b"]);
    expect(envInt("MISSING", { env, fallback: 1 })).toBe(1);
    expect(envInt("BLANK", { env: { BLANK: "   " }, fallback: 2 })).toBe(2);
  });

  it("rejects invalid values", () => {
    expect(() => envInt("PORT", { env: { PORT: "abc" } })).toThrow();
    expect(() => envBool("FLAG", { env: { FLAG: "maybe" } })).toThrow();
  });

  it("envBool treats blank values as unset (fallback)", () => {
    expect(envBool("FLAG", { env: { FLAG: "   " }, fallback: true })).toBe(true);
    expect(envBool("FLAG", { env: { FLAG: " \t\n " }, fallback: false })).toBe(false);
    expect(envBool("FLAG", { env: { FLAG: "   " } })).toBeUndefined();
    expect(envBool("FLAG", { env: { FLAG: " true " }, fallback: false })).toBe(true);
    expect(envBool("FLAG", { env: { FLAG: "   \n" }, fallback: true })).toBe(true);
  });

  it("envList and envInt keep blank handling unchanged", () => {
    expect(envList("LIST", { env: { LIST: "   " }, fallback: ["x"] })).toEqual(["x"]);
    expect(envInt("PORT", { env: { PORT: "   " }, fallback: 42 })).toBe(42);
  });
});

describe("security helpers", () => {
  it("masks secrets", () => {
    expect(maskSecret(undefined)).toBe("");
    expect(maskSecret("short")).toBe("****");
    expect(maskSecret("abcdefghijkl")).toBe("abcd…ijkl");
  });

  it("compares safely", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  it("detects loopback hosts", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("0.0.0.0")).toBe(false);
  });
});

describe("buildHttpAllowlist", () => {
  it("defaults to loopback host/origin with a known port", () => {
    const allow = buildHttpAllowlist({ host: "127.0.0.1", port: 8787 });
    expect(allow.allowedHosts).toContain("127.0.0.1:8787");
    expect(allow.allowedOrigins).toContain("http://127.0.0.1:8787");
  });

  it("brackets bare IPv6 loopback hosts", () => {
    const allow = buildHttpAllowlist({ host: "::1", port: 8787 });
    expect(allow.allowedHosts).toContain("[::1]:8787");
    expect(allow.allowedHosts).not.toContain("::1:8787");
    expect(allow.allowedOrigins).toContain("http://[::1]:8787");
    expect(allow.allowedOrigins).not.toContain("http://::1:8787");
  });

  it("does not default for port 0", () => {
    expect(buildHttpAllowlist({ host: "127.0.0.1", port: 0 })).toEqual({});
  });

  it("honors explicit env lists", () => {
    const allow = buildHttpAllowlist({
      host: "0.0.0.0",
      port: 8787,
      envPrefix: "MY_SERVICE",
      env: { MY_SERVICE_HTTP_ALLOWED_HOSTS: "a.example,b.example" },
    });
    expect(allow.allowedHosts).toEqual(["a.example", "b.example"]);
  });

  it("trims trailing underscores from the prefix", () => {
    const allow = buildHttpAllowlist({
      host: "0.0.0.0",
      port: 8787,
      envPrefix: "MY_SERVICE___",
      env: { MY_SERVICE_HTTP_ALLOWED_HOSTS: "a.example" },
    });
    expect(allow.allowedHosts).toEqual(["a.example"]);
  });
});
