import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildServiceInfo,
  createInfoEndpoint,
  createServiceInfoTool,
  dirStats,
  negotiateInfoFormat,
  renderInfoHtml,
  resolvePublicUrl,
  type ServiceInfo,
} from "../src/info/index.js";
import type { ToolContext } from "../src/types.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mcp-kit-info-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ctx: ToolContext = {
  transport: "stdio",
  requestId: "1",
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

describe("buildServiceInfo", () => {
  it("builds the info/1 skeleton and evaluates dynamic sections", () => {
    const info = buildServiceInfo({
      service: "demo",
      version: "1.2.3",
      summary: "demo service",
      deployment: () => ({ runtime: "node", uptimeSeconds: 3 }),
      limits: { bodyBytes: 4194304 },
      endpoints: { mcp: { path: "/mcp", auth: "Bearer" } },
      dynamic: () => ({ tools: 2 }),
      extra: { custom: true },
    });
    expect(info).toMatchObject({
      contract: "info/1",
      service: "demo",
      version: "1.2.3",
      tools: 2,
      custom: true,
    });
    expect(info.deployment).toMatchObject({ runtime: "node", uptimeSeconds: 3 });
    expect(info.endpoints).toMatchObject({ mcp: { path: "/mcp", auth: "Bearer" } });
  });

  it("does not let extra/dynamic override contract fields", () => {
    const info = buildServiceInfo({
      service: "demo",
      version: "1",
      extra: { contract: "bad", service: "bad", version: "bad" },
      dynamic: () => ({ contract: "worse", service: "worse", version: "worse" }),
    });
    expect(info).toMatchObject({ contract: "info/1", service: "demo", version: "1" });
  });

  it("reads the changelog head", () => {
    const dir = tempDir();
    const file = join(dir, "CHANGELOG.md");
    writeFileSync(file, "# Changes\n\n- a\n- b\n");
    const info = buildServiceInfo({
      service: "demo",
      version: "1",
      changelogPath: file,
      changelogLines: 2,
    });
    expect(info.changelog).toBe("# Changes\n");
    expect(info.changelog_path).toBe(file);
  });
});

describe("service_info tool", () => {
  it("returns the same payload", async () => {
    const tool = createServiceInfoTool({ service: "demo", version: "1" });
    const result = await tool.handler({}, ctx);
    expect(result).toMatchObject({ ok: true, response: { contract: "info/1", service: "demo" } });
  });
});

describe("info rendering", () => {
  it("escapes HTML and renders sections", () => {
    const html = renderInfoHtml(
      buildServiceInfo({
        service: "<demo>",
        version: "1",
        deployment: { runtime: "<node>" },
        endpoints: { mcp: { path: "/mcp", auth: "Bearer" } },
        integration: { snippets: [{ title: "curl", code: "curl <url>" }] },
      }),
    );
    expect(html).toContain("&lt;demo&gt;");
    expect(html).toContain("&lt;node&gt;");
    expect(html).toContain("curl &lt;url&gt;");
    expect(html).not.toContain("<demo>");
  });

  it("negotiates format from query and Accept", () => {
    const req = { headers: { accept: "text/html" } };
    expect(negotiateInfoFormat(req, new URL("http://x/info"))).toBe("html");
    expect(negotiateInfoFormat(req, new URL("http://x/info?format=json"))).toBe("json");
    expect(negotiateInfoFormat({ headers: { accept: "*/*" } }, new URL("http://x/info"))).toBe(
      "json",
    );
  });

  it("resolves public URL precedence", () => {
    expect(resolvePublicUrl({ publicUrl: "https://explicit", envUrl: "https://env" })).toBe(
      "https://explicit",
    );
    expect(resolvePublicUrl({ envUrl: "https://env" })).toBe("https://env");
    expect(
      resolvePublicUrl({
        req: { headers: { host: "example.com", "x-forwarded-proto": "https" } },
      }),
    ).toBe("https://example.com");
    expect(resolvePublicUrl({ fallback: "http://127.0.0.1:8787" })).toBe("http://127.0.0.1:8787");
  });

  it("rejects unsafe public URL inputs", () => {
    expect(
      resolvePublicUrl({ req: { headers: { host: "javascript://evil.example" } } }),
    ).toBeUndefined();
    expect(resolvePublicUrl({ req: { headers: { host: "evil.example/path" } } })).toBeUndefined();
    expect(
      resolvePublicUrl({
        req: { headers: { host: "example.com", "x-forwarded-proto": "javascript" } },
      }),
    ).toBe("http://example.com");
    expect(resolvePublicUrl({ publicUrl: "https://explicit/" })).toBe("https://explicit");
    expect(resolvePublicUrl({ fallback: "http://127.0.0.1:8787///" })).toBe(
      "http://127.0.0.1:8787",
    );
  });

  it("summarizes directory size and counts all entries", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.txt"), "12345");
    mkdirSync(join(dir, "sub"));
    expect(dirStats(dir)).toMatchObject({
      path: dir,
      entries: 2,
      files: 1,
      sizeBytes: 5,
      truncated: false,
    });
    expect(dirStats(dir, { maxEntries: 1 })).toMatchObject({ truncated: true });
    expect(dirStats(join(dir, "missing"))).toBeNull();
  });
});

describe("hardening", () => {
  // ---- helpers for InfoEndpoint.handle ----
  interface CaptureRes {
    statusCode: number;
    headersSent: boolean;
    writeHead(status: number, headers?: Record<string, unknown>): void;
    end(chunk?: Buffer | string): void;
  }

  function captureRes() {
    const chunks: Buffer[] = [];
    const headers: Record<string, unknown> = {};
    let statusCode = 200;
    const res: CaptureRes = {
      statusCode: 200,
      headersSent: false,
      writeHead(status, hdrs) {
        statusCode = status;
        res.statusCode = status;
        if (hdrs) Object.assign(headers, hdrs);
        res.headersSent = true;
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        }
      },
    };
    return {
      res: res as unknown as ServerResponse,
      statusCode: () => statusCode,
      headers,
      body: () => Buffer.concat(chunks).toString("utf8"),
    };
  }

  function infoReq(
    headers: Record<string, string> = {},
    url = "/info",
    method = "GET",
  ): IncomingMessage {
    return { url, method, headers } as unknown as IncomingMessage;
  }

  // 1) invalid fallbackPublicUrl must not leak into deployment.publicUrl
  it("drops an invalid fallbackPublicUrl instead of exposing it", () => {
    const endpoint = createInfoEndpoint({
      service: "x",
      version: "1",
      fallbackPublicUrl: "javascript://evil.example/path",
    });
    const info = endpoint.build();
    expect((info.deployment as Record<string, unknown> | undefined)?.publicUrl).toBeUndefined();
  });

  // 2) resolvePublicUrl rejects credentials / query / fragment / non-http(s)
  it("rejects URLs with credentials, query, fragment, or non-http(s) protocols", () => {
    // user:pass@
    expect(resolvePublicUrl({ publicUrl: "http://user:pass@example.com" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "http://user@example.com" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "https://user:pass@example.com/path" })).toBeUndefined();
    // ?token= (query)
    expect(resolvePublicUrl({ publicUrl: "https://example.com/?token=secret" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "https://example.com?token=secret" })).toBeUndefined();
    // #fragment
    expect(resolvePublicUrl({ publicUrl: "https://example.com/#fragment" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "https://example.com#fragment" })).toBeUndefined();
    // non-http(s) protocol
    expect(resolvePublicUrl({ publicUrl: "javascript://evil.example/path" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "ftp://example.com" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "data:text/plain,hi" })).toBeUndefined();
    expect(resolvePublicUrl({ publicUrl: "file:///etc/passwd" })).toBeUndefined();
  });

  it("normalizes non-canonical URLs instead of returning the raw input", () => {
    expect(resolvePublicUrl({ publicUrl: "http:example.com" })).toBe("http://example.com");
    expect(resolvePublicUrl({ publicUrl: "http:example.com" })).not.toBe("http:example.com");
    // path preserved, trailing slashes removed, output is the normalized form
    expect(resolvePublicUrl({ publicUrl: "http://example.com/base/" })).toBe(
      "http://example.com/base",
    );
    expect(resolvePublicUrl({ publicUrl: "HTTP://EXAMPLE.COM/Base" })).toBe(
      "http://example.com/Base",
    );
  });

  it("rejects Host headers with out-of-range ports", () => {
    expect(resolvePublicUrl({ req: { headers: { host: "example.com:99999" } } })).toBeUndefined();
    expect(resolvePublicUrl({ req: { headers: { host: "example.com:65536" } } })).toBeUndefined();
    expect(resolvePublicUrl({ req: { headers: { host: "example.com:65535" } } })).toBe(
      "http://example.com:65535",
    );
    expect(resolvePublicUrl({ req: { headers: { host: "example.com:8080" } } })).toBe(
      "http://example.com:8080",
    );
  });

  // 3) InfoEndpoint.handle must not throw on unserializable payloads
  it("returns 500 instead of throwing when JSON.stringify fails", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const endpoint = createInfoEndpoint({ service: "x", version: "1", extra: circular });
    const cap = captureRes();

    expect(() => endpoint.handle(infoReq(), cap.res)).not.toThrow();
    expect(cap.statusCode()).toBe(500);

    const parsed = JSON.parse(cap.body()) as { ok: boolean; error?: { code?: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error?.code).toBe("SERIALIZATION_ERROR");
  });

  // 4) service_info uses ctx.http so publicUrl matches /info
  it("service_info in an HTTP context produces the same publicUrl as /info", async () => {
    const endpoint = createInfoEndpoint({
      service: "x",
      version: "1",
      fallbackPublicUrl: "http://fallback.example",
    });
    const headers = { host: "api.example.com", "x-forwarded-proto": "https" };

    const cap = captureRes();
    endpoint.handle(infoReq(headers), cap.res);
    const infoBody = JSON.parse(cap.body()) as ServiceInfo;
    const infoPublicUrl = (infoBody.deployment as Record<string, unknown> | undefined)?.publicUrl;

    const httpCtx: ToolContext = {
      ...ctx,
      transport: "http",
      http: { method: "POST", path: "/mcp", headers: new Headers(headers) },
    };
    const result = (await endpoint.tool().handler({}, httpCtx)) as {
      ok: true;
      response: ServiceInfo;
    };
    const toolPublicUrl = (result.response.deployment as Record<string, unknown> | undefined)
      ?.publicUrl;

    expect(infoPublicUrl).toBe("https://api.example.com");
    expect(toolPublicUrl).toBe(infoPublicUrl);
  });

  // 5) dirStats(dir, null) must not throw at runtime
  it("dirStats tolerates null options at runtime", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.txt"), "12345");
    let result: ReturnType<typeof dirStats> | undefined;
    expect(() => {
      result = dirStats(dir, null as unknown as { maxEntries?: number });
    }).not.toThrow();
    expect(result).toMatchObject({ files: 1, sizeBytes: 5 });
  });
});
