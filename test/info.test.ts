import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildServiceInfo,
  createServiceInfoTool,
  dirStats,
  negotiateInfoFormat,
  renderInfoHtml,
  resolvePublicUrl,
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
