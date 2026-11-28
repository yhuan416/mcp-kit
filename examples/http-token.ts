import { z } from "zod";

import { buildServer, defineTool, ok } from "../src/index.js";
import { runHttp } from "../src/http/index.js";
import { createInfoEndpoint } from "../src/info/index.js";

const echo = defineTool<{ message: string }>({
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

const info = createInfoEndpoint({
  service: "http-token-example",
  version: "0.1.0",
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
  createServer: () => buildServer({ name: "http-token-example", version: "0.1.0", tools: [echo] }),
  name: "http-token-example",
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 8787),
  auth: {
    token: process.env.MCP_HTTP_TOKEN ?? "change-me",
    clientId: "local",
  },
  info,
});
