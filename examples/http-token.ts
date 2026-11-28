import { z } from "zod";

import { buildServer, defineTool, ok } from "../src/index.js";
import { runHttp } from "../src/http/index.js";
import { createInfoEndpoint } from "../src/info/index.js";
import { readSecret } from "../src/env.js";

const echo = defineTool({
  name: "echo",
  description: "Echo a message back",
  inputSchema: z.object({ message: z.string() }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async ({ message }) => ok({ message }),
});

const token = readSecret("MCP_HTTP_TOKEN");
if (!token) throw new Error("MCP_HTTP_TOKEN (or MCP_HTTP_TOKEN_FILE) is required");

const info = createInfoEndpoint({
  service: "http-token-example",
  version: "0.2.0",
  summary: "Minimal authenticated MCP HTTP server",
  endpoints: {
    mcp: { path: "/mcp", auth: "Bearer", desc: "MCP endpoint" },
    health: { path: "/health", auth: "none", desc: "Liveness" },
    info: { path: "/info", auth: "none", desc: "Self-description" },
  },
  integration: {
    snippets: [
      {
        title: "MCP client",
        code: '{"type":"http","url":"http://127.0.0.1:8787/mcp","headers":{"Authorization":"Bearer <token>"}}',
      },
    ],
  },
});

await runHttp({
  createServer: () => buildServer({ name: "http-token-example", version: "0.2.0", tools: [echo] }),
  name: "http-token-example",
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 8787),
  auth: { token, clientId: "local" },
  info,
});
