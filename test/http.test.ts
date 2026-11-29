import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { buildServer } from "../src/server.js";
import { defineTool } from "../src/tool.js";
import { ok } from "../src/result.js";
import { createInfoEndpoint } from "../src/info/index.js";
import {
  runHttp,
  sendFile,
  type RunHttpOptions,
  type RunningHttpServer,
} from "../src/http/index.js";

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
    shutdownTimeoutMs: 200,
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

  it("returns 500 for an unserializable health payload", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const base = await start({ health: circular });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(500);
    expect(await response.text()).toContain("SERIALIZATION_ERROR");
  });

  it("sets Content-Length on HEAD health", async () => {
    const base = await start({ health: { ok: true } });
    const response = await fetch(`${base}/health`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(Number(response.headers.get("content-length"))).toBeGreaterThan(0);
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

  it("negotiates HTML for a plain info object", async () => {
    const base = await start({
      info: { contract: "info/1", service: "plain-info", version: "1.0.0" },
    });
    const html = await fetch(`${base}/info`, { headers: { accept: "text/html" } });
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(await html.text()).toContain("plain-info");
    const json = await fetch(`${base}/info`, { headers: { accept: "application/json" } });
    expect(json.headers.get("content-type")).toContain("application/json");
    expect(await json.json()).toMatchObject({ contract: "info/1", service: "plain-info" });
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

  it("applies the loopback allowlist when the bound port is ephemeral", async () => {
    const base = await start();
    const response = await fetch(`${base}/health`, {
      headers: { origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });

  it("enforces Origin when only allowedHosts is configured", async () => {
    const base = await start({ allowedHosts: ["127.0.0.1"] });
    const denied = await fetch(`${base}/health`, {
      headers: { origin: "https://evil.example" },
    });
    expect(denied.status).toBe(403);
    const port = new URL(base).port;
    const allowed = await fetch(`${base}/health`, {
      headers: { origin: `http://127.0.0.1:${port}` },
    });
    expect(allowed.status).toBe(200);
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

  it("returns 405 with an Allow header for wrong methods", async () => {
    const base = await start();
    const response = await fetch(`${base}/health`, { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toContain("GET");
  });

  it("serves readiness and returns 503 when not ready", async () => {
    const ready = await start({ ready: { ok: true } });
    expect((await fetch(`${ready}/ready`)).status).toBe(200);
    const notReady = await start({ ready: () => ({ ok: false }) });
    expect((await fetch(`${notReady}/ready`)).status).toBe(503);
  });

  it("rejects encoded path separators in file ids", async () => {
    const dir = tempDir();
    const file = join(dir, "dump.bin");
    writeFileSync(file, "data");
    const base = await start({ files: { resolve: () => file } });
    const response = await fetch(`${base}/files/a%2Fb`, { headers: bearer() });
    expect(response.status).toBe(404);
  });

  it("survives an onError hook that throws", async () => {
    const base = await start({
      apiHandler: () => {
        throw new Error("boom");
      },
      onError: () => {
        throw new Error("hook failed");
      },
    });
    const response = await fetch(`${base}/api/item`, { headers: bearer() });
    expect(response.status).toBe(500);
    expect(await response.text()).toContain("Internal server error");
  });

  it("passes all HTTP methods to the app API handler", async () => {
    const base = await start({
      apiHandler: (req, res, url) => {
        if (req.method === "PUT" && url.pathname === "/api/item") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return true;
        }
        return false;
      },
    });
    const response = await fetch(`${base}/api/item`, { method: "PUT", headers: bearer() });
    expect(response.status).toBe(200);
  });

  it("serves a UI entry and whitelisted vendor assets", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "index.html"), "<h1>ui</h1>");
    mkdirSync(join(dir, "vendor"));
    writeFileSync(join(dir, "vendor", "app.js"), "console.log('ok')");
    const base = await start({
      webDir: dir,
      vendor: { "/vendor/app.js": { file: "vendor/app.js", type: "text/javascript" } },
    });
    const index = await fetch(`${base}/`);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain("ui");
    const asset = await fetch(`${base}/vendor/app.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("console.log");
    const post = await fetch(`${base}/`, { method: "POST" });
    expect(post.status).toBe(405);
  });

  it("rejects a static symlink that escapes the root", async () => {
    const root = tempDir();
    const outside = tempDir();
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "secret");
    symlinkSync(secret, join(root, "link.txt"));
    const base = await start({ static: { root, extensions: [".txt"] } });
    const response = await fetch(`${base}/static/link.txt`);
    expect(response.status).toBe(400);
  });

  it("sets X-Content-Type-Options on file responses", async () => {
    const dir = tempDir();
    const file = join(dir, "a.txt");
    writeFileSync(file, "ok");
    const base = await start({ static: { root: dir } });
    const response = await fetch(`${base}/static/a.txt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves a static directory with an extension allowlist", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.txt"), "ok");
    writeFileSync(join(dir, "a.bin"), "no");
    const base = await start({ static: { root: dir, extensions: [".txt"] } });
    const allowed = await fetch(`${base}/static/a.txt`);
    expect(allowed.status).toBe(200);
    const denied = await fetch(`${base}/static/a.bin`);
    expect(denied.status).toBe(404);
  });

  it("rejects an empty auth object instead of silently allowing anonymous", async () => {
    await expect(
      runHttp({
        createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
        host: "127.0.0.1",
        port: 0,
        handleSignals: false,
        auth: {},
      }),
    ).rejects.toThrow(/allowAnonymous: true/);
  });

  it("rejects a bad token even when anonymous access is enabled", async () => {
    const base = await start({
      auth: { token: "secret", clientId: "tester" },
      allowAnonymous: true,
    });
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });

  it("supports the legacy boolean authorize callback", async () => {
    const dir = tempDir();
    const file = join(dir, "legacy.bin");
    writeFileSync(file, "legacy");
    const base = await start({
      auth: undefined,
      authorize: (req) => req.headers.authorization === "Bearer legacy",
      files: { resolve: () => file },
    });
    expect((await fetch(`${base}/files/legacy.bin`)).status).toBe(401);
    const allowed = await fetch(`${base}/files/legacy.bin`, {
      headers: { authorization: "Bearer legacy" },
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe("legacy");
  });

  it("honors allowAnonymous for token-configured servers", async () => {
    const dir = tempDir();
    const file = join(dir, "public.bin");
    writeFileSync(file, "public");
    const base = await start({
      auth: { token: "secret", clientId: "tester" },
      allowAnonymous: true,
      files: { resolve: () => file },
    });
    const response = await fetch(`${base}/files/public.bin`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("public");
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

describe("hardening fixes", () => {
  it("allows a non-loopback bind with nested auth.allowAnonymous", async () => {
    const running = await runHttp({
      createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
      host: "0.0.0.0",
      port: 0,
      handleSignals: false,
      shutdownTimeoutMs: 200,
      auth: { allowAnonymous: true },
    });
    try {
      expect(running.server.listening).toBe(true);
      expect(running.port).toBeGreaterThan(0);
    } finally {
      await running.close();
    }
  });

  it("still rejects an empty auth object on a non-loopback bind", async () => {
    await expect(
      runHttp({
        createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
        host: "0.0.0.0",
        port: 0,
        handleSignals: false,
        auth: {},
      }),
    ).rejects.toThrow(/without auth/);
  });

  it("removes the listen-time error handler after listening", async () => {
    const running = await runHttp({
      createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
      host: "127.0.0.1",
      port: 0,
      handleSignals: false,
      shutdownTimeoutMs: 200,
      auth: { token: "secret" },
    });
    try {
      expect(running.server.listenerCount("error")).toBe(0);
      const onError = vi.fn();
      running.server.on("error", onError);
      running.server.emit("error", new Error("runtime boom"));
      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      await running.close();
    }
  });

  it("returns 416 with X-Content-Type-Options nosniff", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.txt"), "ok");
    const base = await start({ static: { root: dir } });
    const response = await fetch(`${base}/static/a.txt`, { headers: { range: "bytes=10-20" } });
    expect(response.status).toBe(416);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-range")).toBe("bytes */2");

    const invalid = await fetch(`${base}/static/a.txt`, { headers: { range: "bytes=-" } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends cache-control no-store on jsonError", async () => {
    const dir = tempDir();
    const file = join(dir, "dump.bin");
    writeFileSync(file, "data");
    const base = await start({ files: { resolve: () => file } });
    const response = await fetch(`${base}/files/dump.bin`);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
  });

  it("sends cache-control no-store on jsonRpcError", async () => {
    const base = await start();
    const response = await fetch(`${base}/definitely-not-a-route`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: null });
  });

  it("ready HEAD does not let an unserializable payload escape", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const base = await start({ ready: circular });
    const response = await fetch(`${base}/ready`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(Number(response.headers.get("content-length"))).toBeGreaterThanOrEqual(0);
  });

  it("destroys the response on a file stream error without hanging", async () => {
    const dir = tempDir();
    const file = join(dir, "vanish.txt");
    writeFileSync(file, "x".repeat(4096));

    const res = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    }) as Writable & { writeHead: (...args: unknown[]) => Writable };
    res.writeHead = () => res;
    const destroySpy = vi.fn();
    const originalDestroy = res.destroy.bind(res);
    res.destroy = ((...args: unknown[]) => {
      destroySpy(...args);
      return originalDestroy(...(args as []));
    }) as typeof res.destroy;

    const req = { headers: {}, method: "GET" } as IncomingMessage;

    sendFile(req, res as unknown as ServerResponse, file);
    // statSync already ran inside sendFile; remove the file before the async
    // open inside createReadStream so the read stream fails.
    rmSync(file, { force: true });

    await new Promise<void>((resolve) => {
      if (res.destroyed) {
        resolve();
        return;
      }
      res.once("close", () => resolve());
      const timer = setTimeout(resolve, 1000);
      timer.unref?.();
    });

    expect(destroySpy).toHaveBeenCalled();
    expect(res.destroyed).toBe(true);
  });

  it("stops reading when the client aborts", async () => {
    const dir = tempDir();
    const file = join(dir, "big.bin");
    writeFileSync(file, Buffer.alloc(4 * 1024 * 1024, 1));

    let sawServerClose = false;
    let notifyServerClose!: () => void;
    const serverClosed = new Promise<void>((resolve) => {
      notifyServerClose = () => {
        sawServerClose = true;
        resolve();
      };
    });

    const server = http.createServer((req, res) => {
      res.on("close", () => notifyServerClose());
      sendFile(req, res, file);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      await new Promise<void>((resolve) => {
        const req = http.get(`http://127.0.0.1:${port}/`, (res) => {
          res.on("error", () => {});
          // Abort immediately without consuming the body.
          res.destroy();
        });
        req.on("error", () => {});
        const timer = setTimeout(resolve, 1000);
        timer.unref?.();
        // resolve as soon as the abort has been issued and processed
        setImmediate(() => resolve());
      });

      await Promise.race([
        serverClosed,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          timer.unref?.();
        }),
      ]);
      expect(sawServerClose).toBe(true);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("runs onShutdown even when handle.close() throws", async () => {
    const onShutdown = vi.fn();
    const running = await runHttp({
      createServer: () => buildServer({ name: "kit-http-test", version: "0.1.0", tools: [echo] }),
      host: "127.0.0.1",
      port: 0,
      handleSignals: false,
      shutdownTimeoutMs: 200,
      auth: { token: "secret" },
      onShutdown,
    });

    const server = running.server;
    const originalClose = server.close.bind(server);
    server.close = ((...args: unknown[]) => {
      originalClose(...(args as []));
      throw new Error("close failed");
    }) as typeof server.close;

    try {
      await expect(running.close()).rejects.toThrow("close failed");
      expect(onShutdown).toHaveBeenCalledTimes(1);
    } finally {
      server.close = originalClose;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        if (!server.listening) resolve();
        else server.close(() => resolve());
      });
    }
  });
});
