import {
  McpServer,
  type ServerCapabilities,
  type McpServerOptions,
} from "@modelcontextprotocol/server";
import { serveStdio, type ServeStdioOptions } from "@modelcontextprotocol/server/stdio";

import { defaultLogger } from "./logger.js";
import { registerTools, type RegisterToolsOptions } from "./tool.js";
import type { Logger, ToolDefinition } from "./types.js";

export { McpServer };

export interface BuildServerOptions extends RegisterToolsOptions {
  name: string;
  version: string;
  tools: ToolDefinition<any>[];
  capabilities?: ServerCapabilities;
  /** v2 list/read cache hints, e.g. `{ "tools/list": { ttlMs: 30_000, cacheScope: "public" } }`. */
  cacheHints?: McpServerOptions["cacheHints"];
}

/** Assemble an MCP server with the kit's tool registration rules. */
export function buildServer(options: BuildServerOptions): McpServer {
  const { name, version, tools, capabilities, cacheHints, ...registerOptions } = options;
  const serverOptions: McpServerOptions = {
    capabilities: capabilities ?? { tools: {} },
    ...(cacheHints ? { cacheHints } : {}),
  };
  const server = new McpServer({ name, version }, serverOptions);
  registerTools(server, tools, registerOptions);
  return server;
}

export interface RunStdioOptions {
  name?: string;
  logger?: Logger;
  onShutdown?: () => Promise<void> | void;
  /** `serve` keeps 2025-era clients working; `reject` is modern-only. */
  legacy?: ServeStdioOptions["legacy"];
  /** Set false when embedding or testing. Defaults to true. */
  handleSignals?: boolean;
  /** Log and clean up on uncaughtException/unhandledRejection. Defaults to true. */
  handleProcessErrors?: boolean;
}

export interface StdioHandle {
  close(): Promise<void>;
}

/**
 * Serve MCP over stdio from a server factory.
 *
 * The factory may be called more than once (connection plus discovery probe),
 * so it must return a fresh McpServer each time.
 */
export function runStdio(
  createServer: () => McpServer,
  options: RunStdioOptions = {},
): StdioHandle {
  const logger = options.logger ?? defaultLogger;
  const name = options.name ?? "mcp";
  let closed = false;

  const handle = serveStdio(createServer, {
    legacy: options.legacy ?? "serve",
    onerror: (error) => logger.error("stdio server error", { error: error.message }),
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await handle.close();
    } finally {
      await options.onShutdown?.();
    }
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

  const onUncaught = (error: unknown) => {
    logger.error("uncaughtException", {
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
    void close()
      .catch(() => undefined)
      .finally(() => process.exit(1));
  };

  const onUnhandled = (error: unknown) => {
    logger.error("unhandledRejection", {
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  };

  if (options.handleSignals !== false) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  if (options.handleProcessErrors !== false) {
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onUnhandled);
  }

  logger.info("MCP server started", { transport: "stdio", name });

  return {
    close: async () => {
      if (options.handleSignals !== false) {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
      }
      if (options.handleProcessErrors !== false) {
        process.off("uncaughtException", onUncaught);
        process.off("unhandledRejection", onUnhandled);
      }
      await close();
    },
  };
}
