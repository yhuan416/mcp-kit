import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";

import { buildHttpAllowlist, isLoopback } from "../env.js";
import { defaultLogger } from "../logger.js";
import type { Logger } from "../types.js";
import type { InfoEndpoint, ServiceInfo } from "../info/index.js";
import { createTokenAuthorizer, type Authorize, type BearerAuthConfig } from "./auth.js";
import { mimeType, resolveInside, sendFile } from "./files.js";

export type { Authorize, BearerAuthConfig } from "./auth.js";
export { bearerToken, createTokenAuthorizer } from "./auth.js";
export { sendFile, mimeType, resolveInside } from "./files.js";

export interface FilesOptions {
  /** URL prefix, default `/files`. */
  path?: string;
  /** Resolve a single, opaque file id to an absolute path. */
  resolve: (id: string) => string | null | undefined | Promise<string | null | undefined>;
  /** Optional download filename. Defaults to the id. */
  downloadName?: (id: string) => string;
  /** Require the configured auth for downloads. Defaults to true. */
  auth?: boolean;
}

export interface StaticOptions {
  /** URL prefix, default `/static`. */
  path?: string;
  root: string;
  /** Optional extension allowlist, e.g. [".png", ".css"]. */
  extensions?: string[];
  cacheControl?: string;
  /** Require auth. Defaults to false (UI assets only). */
  auth?: boolean;
}

export interface HttpServerOptions {
  createServer: () => McpServer;
  name?: string;
  path?: string;
  healthPath?: string;
  readyPath?: string;
  infoPath?: string;
  health?: unknown | ((req: IncomingMessage) => unknown | Promise<unknown>);
  ready?: unknown | ((req: IncomingMessage) => unknown | Promise<unknown>);
  info?:
    InfoEndpoint | ServiceInfo | string | ((req: IncomingMessage) => unknown | Promise<unknown>);
  auth?: BearerAuthConfig | Authorize;
  bodyLimit?: number;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  files?: FilesOptions;
  static?: StaticOptions;
  /** Directory containing index.html; mounted at `/`. */
  webDir?: string;
  /** Extra whitelisted assets served from webDir. */
  vendor?: Record<string, { file: string; type: string }>;
  /** App-specific `/api/*` handler. */
  apiHandler?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean> | boolean;
  mcp?: {
    legacy?: "stateless" | "reject";
    responseMode?: "auto" | "sse" | "json";
  };
  logger?: Logger;
  onError?: (error: unknown) => void;
}

export interface HttpServerHandle {
  server: http.Server;
  close(): Promise<void>;
}

const MIB = 1024 * 1024;

function jsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (!res.headersSent) {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  }
  res.end(JSON.stringify({ ok: false, error: { code, message } }));
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  if (!res.headersSent) {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  }
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function hostAllowed(req: IncomingMessage, allowedHosts: string[] | undefined): boolean {
  if (!allowedHosts?.length) return true;
  const host = header(req, "host");
  if (!host) return false;
  const hostname = host.replace(/:\d+$/, "");
  return allowedHosts.includes(host) || allowedHosts.includes(hostname);
}

function originAllowed(req: IncomingMessage, allowedOrigins: string[] | undefined): boolean {
  if (!allowedOrigins?.length) return true;
  const origin = header(req, "origin");
  if (!origin) return true; // non-browser clients usually omit Origin
  return allowedOrigins.includes(origin);
}

function normalizeAuthorize(auth: BearerAuthConfig | Authorize | undefined): Authorize | undefined {
  if (!auth) return undefined;
  return typeof auth === "function" ? auth : createTokenAuthorizer(auth);
}

function infoValue(info: HttpServerOptions["info"]): unknown {
  return typeof info === "function" && !("handle" in info) ? info : info;
}

/**
 * Create a Node HTTP server for MCP plus the standard ops endpoints.
 * The returned server is not listening; use `runHttp` for the default
 * lifecycle.
 */
export function createHttpServer(options: HttpServerOptions): HttpServerHandle {
  if (typeof options.createServer !== "function") {
    throw new Error("createHttpServer: createServer is required");
  }

  const name = options.name ?? "mcp";
  const mcpPath = options.path ?? "/mcp";
  const healthPath = options.healthPath === undefined ? "/health" : options.healthPath;
  const readyPath = options.readyPath ?? "/ready";
  const infoPath = options.infoPath === undefined ? "/info" : options.infoPath;
  const bodyLimit = options.bodyLimit ?? 4 * MIB;
  const logger = options.logger ?? defaultLogger;
  const authorize = normalizeAuthorize(options.auth);

  const mcpHandler = createMcpHandler(options.createServer, {
    legacy: options.mcp?.legacy ?? "stateless",
    ...(options.mcp?.responseMode ? { responseMode: options.mcp.responseMode } : {}),
    maxRequestBodySize: bodyLimit,
    onerror: (error) => {
      logger.error("MCP handler error", { error: error.message });
      options.onError?.(error);
    },
  });
  const nodeHandler = toNodeHandler(mcpHandler, {
    maxRequestBodySize: bodyLimit,
    onerror: (error) => options.onError?.(error),
  });

  const authenticate = async (req: IncomingMessage): Promise<AuthInfo | undefined | false> => {
    if (!authorize) return undefined;
    const auth = await authorize(req);
    if (auth) {
      (req as IncomingMessage & { auth?: AuthInfo }).auth = auth;
      return auth;
    }
    return false;
  };

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      jsonRpcError(res, 400, -32700, "bad url");
      return;
    }

    try {
      if (!hostAllowed(req, options.allowedHosts)) {
        jsonError(res, 403, "FORBIDDEN_HOST", "host not allowed");
        return;
      }
      if (!originAllowed(req, options.allowedOrigins)) {
        jsonError(res, 403, "FORBIDDEN_ORIGIN", "origin not allowed");
        return;
      }

      if (
        healthPath &&
        (req.method === "GET" || req.method === "HEAD") &&
        url.pathname === healthPath
      ) {
        const value =
          typeof options.health === "function"
            ? await options.health(req)
            : (options.health ?? { ok: true, service: name });
        if (req.method === "HEAD") {
          res.writeHead(200);
          res.end();
          return;
        }
        writeJson(res, 200, value);
        return;
      }

      if (
        options.ready &&
        readyPath &&
        (req.method === "GET" || req.method === "HEAD") &&
        url.pathname === readyPath
      ) {
        const value =
          typeof options.ready === "function" ? await options.ready(req) : options.ready;
        const ok =
          value !== false &&
          (typeof value !== "object" || value === null || (value as { ok?: boolean }).ok !== false);
        if (req.method === "HEAD") {
          res.writeHead(ok ? 200 : 503);
          res.end();
          return;
        }
        writeJson(res, ok ? 200 : 503, value === false ? { ok: false } : value);
        return;
      }

      if (
        infoPath &&
        options.info &&
        (req.method === "GET" || req.method === "HEAD") &&
        url.pathname === infoPath
      ) {
        const info = options.info;
        if (typeof info === "object" && info !== null && "handle" in info) {
          (info as InfoEndpoint).handle(req, res);
          return;
        }
        const value =
          typeof info === "function" && !("handle" in info) ? await info(req) : infoValue(info);
        if (typeof value === "string") {
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          res.end(req.method === "HEAD" ? undefined : value);
          return;
        }
        if (req.method === "HEAD") {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end();
          return;
        }
        writeJson(res, 200, value);
        return;
      }

      // Opaque file downloads (safe resolver based).
      const filesPath = options.files?.path ?? "/files";
      if (
        options.files &&
        (req.method === "GET" || req.method === "HEAD") &&
        (url.pathname === filesPath || url.pathname.startsWith(`${filesPath}/`))
      ) {
        if (options.files.auth !== false) {
          const auth = await authenticate(req);
          if (auth === false) {
            jsonError(res, 401, "UNAUTHORIZED", "Unauthorized");
            return;
          }
        }
        const raw = url.pathname.slice(filesPath.length).replace(/^\/+/, "");
        if (!raw || raw.includes("/")) {
          jsonError(res, 404, "NOT_FOUND", "file not found");
          return;
        }
        let id: string;
        try {
          id = decodeURIComponent(raw);
        } catch {
          jsonError(res, 400, "BAD_REQUEST", "bad file id");
          return;
        }
        const file = await options.files.resolve(id);
        if (!file) {
          jsonError(res, 404, "NOT_FOUND", "file not found");
          return;
        }
        sendFile(req, res, file, {
          downloadName: options.files.downloadName?.(id) ?? id,
        });
        return;
      }

      // Static directory (optional, resolved inside root).
      if (
        options.static &&
        (req.method === "GET" || req.method === "HEAD") &&
        (url.pathname === (options.static.path ?? "/static") ||
          url.pathname.startsWith(`${options.static.path ?? "/static"}/`))
      ) {
        if (options.static.auth) {
          const auth = await authenticate(req);
          if (auth === false) {
            jsonError(res, 401, "UNAUTHORIZED", "Unauthorized");
            return;
          }
        }
        const prefix = options.static.path ?? "/static";
        const relative = url.pathname.slice(prefix.length).replace(/^\/+/, "");
        if (!relative) {
          jsonError(res, 404, "NOT_FOUND", "not found");
          return;
        }
        const file = resolveInside(options.static.root, relative);
        if (!file) {
          jsonError(res, 400, "BAD_PATH", "path escapes root");
          return;
        }
        if (
          options.static.extensions?.length &&
          !options.static.extensions.some((ext) => file.toLowerCase().endsWith(ext.toLowerCase()))
        ) {
          jsonError(res, 404, "NOT_FOUND", "not found");
          return;
        }
        sendFile(req, res, file, {
          cacheControl: options.static.cacheControl,
          contentType: mimeType(file),
        });
        return;
      }

      // Optional UI entry and whitelisted vendor assets.
      if (options.webDir && (req.method === "GET" || req.method === "HEAD")) {
        if (url.pathname === "/" || url.pathname === "/index.html") {
          sendFile(req, res, join(options.webDir, "index.html"), {
            contentType: "text/html; charset=utf-8",
            cacheControl: "no-cache",
          });
          return;
        }
        const asset = options.vendor?.[url.pathname];
        if (asset) {
          sendFile(req, res, join(options.webDir, asset.file), {
            contentType: asset.type,
            cacheControl: "no-cache",
          });
          return;
        }
      }

      if (
        options.apiHandler &&
        url.pathname.startsWith("/api/") &&
        (req.method === "GET" || req.method === "POST" || req.method === "DELETE")
      ) {
        const auth = await authenticate(req);
        if (auth === false) {
          jsonError(res, 401, "UNAUTHORIZED", "Unauthorized");
          return;
        }
        const handled = await options.apiHandler(req, res, url);
        if (!handled && !res.headersSent) {
          jsonError(res, 404, "NOT_FOUND", `not found: ${url.pathname}`);
        }
        return;
      }

      if (url.pathname !== mcpPath) {
        jsonRpcError(res, 404, -32601, `not found: ${url.pathname}`);
        return;
      }

      const auth = await authenticate(req);
      if (auth === false) {
        jsonRpcError(res, 401, -32001, "Unauthorized");
        return;
      }

      await nodeHandler(req, res);
    } catch (error) {
      logger.error("HTTP request failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) {
        jsonRpcError(res, 500, -32603, error instanceof Error ? error.message : String(error));
      } else {
        res.end();
      }
    }
  };

  const server = http.createServer((req, res) => void handler(req, res));

  return {
    server,
    async close() {
      await mcpHandler.close();
    },
  };
}

export interface RunHttpOptions extends HttpServerOptions {
  host?: string;
  port?: number;
  /** Set false for tests and embedding. */
  handleSignals?: boolean;
  onShutdown?: () => Promise<void> | void;
  /** Allow non-loopback binds without auth. */
  allowAnonymous?: boolean;
  /** Environment prefix for allowlist defaults, e.g. `SERIAL_HUB_MCP`. */
  envPrefix?: string;
  logger?: Logger;
}

export interface RunningHttpServer {
  server: http.Server;
  port: number;
  close(): Promise<void>;
}

/**
 * Listen on an HTTP port and install graceful shutdown handlers.
 * Non-loopback binds require auth unless `allowAnonymous` is true.
 */
export async function runHttp(options: RunHttpOptions): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8787;
  const logger = options.logger ?? defaultLogger;

  if (!isLoopback(host) && !options.auth && !options.allowAnonymous) {
    throw new Error(
      `refusing to bind ${host} without auth; set auth or explicitly allowAnonymous: true`,
    );
  }

  const allowlist =
    options.allowedHosts || options.allowedOrigins
      ? {
          ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
          ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
        }
      : buildHttpAllowlist({ host, port, envPrefix: options.envPrefix });

  const handle = createHttpServer({
    ...options,
    ...allowlist,
    logger,
  });

  await new Promise<void>((resolve, reject) => {
    handle.server.once("error", reject);
    handle.server.listen(port, host, resolve);
  });

  const address = handle.server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;
  const mcpPath = options.path ?? "/mcp";

  logger.info("MCP server started", {
    transport: "http",
    host,
    port: boundPort,
    path: mcpPath,
  });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      handle.server.close(() => resolve());
    });
    await handle.close();
    await options.onShutdown?.();
  };

  const onSignal = () => {
    void close()
      .catch((error: unknown) => {
        logger.error("shutdown failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => process.exit(0));
  };

  if (options.handleSignals !== false) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }

  return {
    server: handle.server,
    port: boundPort,
    close: async () => {
      if (options.handleSignals !== false) {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
      await close();
    },
  };
}
