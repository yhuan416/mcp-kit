import {
  BAGGAGE_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  TRACEPARENT_META_KEY,
  TRACESTATE_META_KEY,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";

import { defaultLogger } from "./logger.js";
import { isRawMcpResult, normalizeError, packResult, ToolCallError } from "./result.js";
import type {
  AuthInfo,
  Logger,
  Queue,
  QueueKey,
  ToolContext,
  ToolDefinition,
  ToolReturn,
} from "./types.js";

const TOOL_NAME = /^[A-Za-z0-9._-]+$/;

export type InferToolArgs<TSchema extends ToolDefinition["inputSchema"]> = TSchema extends {
  "~standard": { types?: { output: infer TOutput } };
}
  ? TOutput
  : Record<string, unknown>;

export interface DefineToolOptions<TSchema extends ToolDefinition["inputSchema"]> extends Omit<
  ToolDefinition<InferToolArgs<TSchema>>,
  "inputSchema" | "handler"
> {
  inputSchema: TSchema;
  handler: (args: InferToolArgs<TSchema>, ctx: ToolContext) => ToolReturn | Promise<ToolReturn>;
}

export function defineTool<TSchema extends ToolDefinition["inputSchema"]>(
  options: DefineToolOptions<TSchema>,
): ToolDefinition<InferToolArgs<TSchema>> {
  if (!options.name || typeof options.name !== "string") {
    throw new Error("defineTool: name is required");
  }
  if (options.name.length > 128 || !TOOL_NAME.test(options.name)) {
    throw new Error(
      `defineTool: invalid tool name "${options.name}" (use A-Z, a-z, 0-9, _, -, .; max 128)`,
    );
  }
  if (!options.description || typeof options.description !== "string") {
    throw new Error(`defineTool(${options.name}): description is required`);
  }
  if (typeof options.handler !== "function") {
    throw new Error(`defineTool(${options.name}): handler is required`);
  }
  const standard = options.inputSchema?.["~standard"];
  if (!standard || typeof standard.validate !== "function") {
    throw new Error(`defineTool(${options.name}): inputSchema must be a Standard Schema`);
  }
  return options as ToolDefinition<InferToolArgs<TSchema>>;
}

export interface RegisterToolsOptions {
  queue?: Queue;
  key?: QueueKey<any>;
  logger?: Logger;
  /** Map an authenticated request to a stable tenant/user identity. */
  principal?: (auth: AuthInfo | undefined) => string | undefined;
}

/** Convert the SDK's ServerContext into the stable kit context. */
export function toToolContext(
  source: ServerContext,
  options: RegisterToolsOptions = {},
): ToolContext {
  const envelope = source.mcpReq.envelope as Record<string, unknown> | undefined;
  const meta = source.mcpReq._meta as Record<string, unknown> | undefined;
  const auth = source.http?.authInfo;
  const request = source.http?.req;
  const logger = options.logger ?? defaultLogger;
  const requestId = String(source.mcpReq.id);

  const context: ToolContext = {
    transport: source.http ? "http" : "stdio",
    requestId,
    logger: logger.child?.({ requestId }) ?? logger,
    signal: source.mcpReq.signal,
  };

  if (auth) context.auth = auth;
  const principal = options.principal?.(auth) ?? auth?.clientId;
  if (principal) context.principal = principal;

  const protocolVersion = envelope?.[PROTOCOL_VERSION_META_KEY];
  if (typeof protocolVersion === "string") context.protocolVersion = protocolVersion;

  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY];
  if (capabilities && typeof capabilities === "object") {
    context.clientCapabilities = capabilities as ToolContext["clientCapabilities"];
  }

  const clientInfo = envelope?.[CLIENT_INFO_META_KEY];
  if (clientInfo && typeof clientInfo === "object") {
    context.clientInfo = clientInfo as ToolContext["clientInfo"];
  }

  if (meta) {
    const trace = {
      ...(typeof meta[TRACEPARENT_META_KEY] === "string"
        ? { traceparent: meta[TRACEPARENT_META_KEY] as string }
        : {}),
      ...(typeof meta[TRACESTATE_META_KEY] === "string"
        ? { tracestate: meta[TRACESTATE_META_KEY] as string }
        : {}),
      ...(typeof meta[BAGGAGE_META_KEY] === "string"
        ? { baggage: meta[BAGGAGE_META_KEY] as string }
        : {}),
    };
    if (Object.keys(trace).length > 0) context.trace = trace;
  }

  if (request) {
    let path = "/";
    try {
      path = new URL(request.url).pathname;
    } catch {
      // keep "/"
    }
    context.http = {
      method: request.method,
      path,
      headers: request.headers,
    };
  }

  return context;
}

async function parseInput<TArgs>(tool: ToolDefinition<TArgs>, args: unknown): Promise<TArgs> {
  const result = await tool.inputSchema["~standard"].validate(args ?? {});
  if ("issues" in result && result.issues?.length) {
    throw new ToolCallError("INVALID_ARGUMENT", `Invalid arguments for ${tool.name}`, {
      details: result.issues,
    });
  }
  const parsed = "value" in result ? result.value : (args ?? {});
  return (parsed ?? {}) as TArgs;
}

/**
 * Execute a tool through the same path used by MCP, HTTP APIs, and tests:
 * Standard Schema validation, optional queueing, and handler invocation.
 */
export async function invokeTool<TArgs = Record<string, unknown>>(
  tool: ToolDefinition<TArgs>,
  args: unknown,
  ctx: ToolContext,
  options: Pick<RegisterToolsOptions, "queue" | "key"> = {},
): Promise<ToolReturn> {
  const parsed = await parseInput(tool, args);
  const run = () => tool.handler(parsed, ctx);
  const key = options.key?.(parsed, ctx);
  return options.queue ? options.queue.run(key, run) : run();
}

/** Register visible tools on an MCP server in deterministic (name) order. */
export function registerTools(
  server: McpServer,
  tools: ToolDefinition<any>[],
  options: RegisterToolsOptions = {},
): number {
  const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const seen = new Set<string>();
  let count = 0;

  for (const tool of sorted) {
    if (tool.hidden) continue;
    if (!tool.name || typeof tool.handler !== "function") {
      throw new Error(`registerTools: invalid tool definition ${tool?.name}`);
    }
    if (seen.has(tool.name)) {
      throw new Error(`registerTools: duplicate tool name "${tool.name}"`);
    }
    seen.add(tool.name);

    server.registerTool(
      tool.name,
      {
        ...(tool.title ? { title: tool.title } : {}),
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      },
      async (args, context) => {
        const started = Date.now();
        try {
          const payload = await invokeTool(tool, args, toToolContext(context, options), {
            queue: options.queue,
            key: options.key,
          });
          const structuredContent =
            tool.outputSchema &&
            !isRawMcpResult(payload) &&
            payload.ok === true &&
            payload.response !== null &&
            typeof payload.response === "object" &&
            !Array.isArray(payload.response)
              ? (payload.response as Record<string, unknown>)
              : undefined;
          return packResult(
            payload,
            Date.now() - started,
            structuredContent ? { structuredContent } : {},
          );
        } catch (error) {
          return packResult(normalizeError(error), Date.now() - started);
        }
      },
    );
    count += 1;
  }

  return count;
}
