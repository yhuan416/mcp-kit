import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { buildServer } from "../src/server.js";
import { defineTool } from "../src/tool.js";
import { ok } from "../src/result.js";
import { createInfoEndpoint } from "../src/info/index.js";
import { runHttp, type RunHttpOptions, type RunningHttpServer } from "../src/http/index.js";

const echo = defineTool({
  name: "echo",
  description: "Echo a message",
  inputSchema: z.object({ msg: z.string() }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async ({ msg }) => ok({ echo: msg }),
});

const contextTool = defineTool({
  name: "context",
  description: "Return the request context",
  inputSchema: z.object({}),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async (_args, ctx) =>
    ok({
      transport: ctx.transport,
      clientId: ctx.auth?.clientId,
      principal: ctx.principal,
      requestId: ctx.requestId,
      protocolVersion: ctx.protocolVersion,
      method: ctx.http?.method,
      path: ctx.http?.path,
      hasSignal: ctx.signal instanceof AbortSignal,
    }),
});

const dirs: string[] = [];
const servers: RunningHttpServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mcp-kit-http-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function start(extra: Partial<RunHttpOptions> = {}): Promise<string> {
  const options: RunHttpOptions = {
    createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
    name: "kit-http-test",
    host: "127.0.0.1",
    port: 0,
    handleSignals: false,
    auth: { token: "secret", clientId: "tester" },
    info: createInfoEndpoint({
      service: "kit-http-test",
      version: "0.1.0",
      fallbackPublicUrl: "http://127.0.0.1",
    }),
    ...extra,
  };
  const running = await runHttp(options);
  servers.push(running);
  return `http://127.0.0.1:${running.port}`;
}

function bearer(token = "secret") {
  return { authorization: `Bearer ${token}` };
}

describe("HTTP ops endpoints", () => {
  it("serves /health without auth", async () => {
    const base = await start({ health: { ok: true, service: "kit-http-test" } });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: "kit-http-test" });
  });

  it("serves /info as JSON and HTML without auth and without secrets", async () => {
    const base = await start();
    const json = await fetch(`${base}/info`);
    expect(json.status).toBe(200);
    const info = await json.json();
    expect(info).toMatchObject({ contract: "info/1", service: "kit-http-test" });
    expect(JSON.stringify(info)).not.toContain("secret");

    const html = await fetch(`${base}/info?format=html`);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(await html.text()).toContain("kit-http-test");
  });

  it("requires auth for /mcp", async () => {
    const base = await start();
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });

  it("serves MCP modern and legacy clients", async () => {
    const base = await start();
    for (const versionNegotiation of [{ mode: "auto" as const }, undefined]) {
      const client = new Client(
        { name: "kit-test-client", version: "0.1.0" },
        {
          capabilities: {},
          ...(versionNegotiation ? { versionNegotiation } : {}),
        },
      );
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: bearer() },
      });
      await client.connect(transport);
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      expect(tools).toContain("echo");
      const result = await client.callTool({ name: "echo", arguments: { msg: "hi" } });
      expect(String((result.content[0] as { text: string }).text)).toContain("hi");
      await client.close();
    }
  });

  it("downloads files by opaque id with auth and Range", async () => {
    const dir = tempDir();
    const file = join(dir, "dump.bin");
    writeFileSync(file, "0123456789");
    const base = await start({
      files: {
        resolve: (id) => (id === "dump.bin" ? file : null),
      },
    });

    const denied = await fetch(`${base}/files/dump.bin`);
    expect(denied.status).toBe(401);

    const full = await fetch(`${base}/files/dump.bin`, { headers: bearer() });
    expect(full.status).toBe(200);
    expect(await full.text()).toBe("0123456789");
    expect(full.headers.get("content-disposition")).toContain("dump.bin");

    const range = await fetch(`${base}/files/dump.bin`, {
      headers: { ...bearer(), range: "bytes=2-4" },
    });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("234");
  });

  it("rejects a disallowed Host", async () => {
    const base = await start({ allowedHosts: ["example.com"] });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(403);
  });

  it("rejects non-loopback binds without auth", async () => {
    await expect(
      runHttp({
        createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
        host: "0.0.0.0",
        port: 0,
        handleSignals: false,
      }),
    ).rejects.toThrow(/without auth/);
  });

  it("propagates auth and HTTP context to tools", async () => {
    const base = await start({
      createServer: () =>
        buildServer({
          name: "kit-http-test",
          version: "0.1.0",
          tools: [echo, contextTool],
        }),
    });
    const client = new Client(
      { name: "context-client", version: "0.1.0" },
      { capabilities: {}, versionNegotiation: { mode: "auto" } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: bearer() },
    });
    await client.connect(transport);
    const result = await client.callTool({ name: "context", arguments: {} });
    const body = JSON.parse(String((result.content[0] as { text: string }).text));
    expect(body.response).toMatchObject({
      transport: "http",
      clientId: "tester",
      principal: "tester",
      protocolVersion: "2026-07-28",
      method: "POST",
      path: "/mcp",
      hasSignal: true,
    });
    await client.close();
  });

  it("enforces the body limit", async () => {
    const base = await start({ bodyLimit: 64 });
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer() },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "echo", arguments: { msg: "x".repeat(200) } },
      }),
    });
    expect(response.status).toBe(413);
  });
});
