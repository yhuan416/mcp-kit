import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export interface MCPClientOptions {
  env?: Record<string, string>;
  stderr?: "pipe" | "inherit" | "ignore";
  timeout?: number;
  clientName?: string;
}

export interface ToolCallResult {
  isError: boolean;
  data: unknown;
}

/** Parse the kit's text envelope from an MCP tool result. */
export function parseToolResult(result: {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}): ToolCallResult {
  const text = (result.content ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = { text };
  }
  return { isError: result.isError === true, data };
}

/** Minimal stdio client for smoke tests. */
export class MCPClient {
  private readonly transport: StdioClientTransport;
  private readonly connectTimeout?: number;
  readonly client: Client;

  constructor(command: string, args: string[] = [], options: MCPClientOptions = {}) {
    this.connectTimeout = options.timeout;
    this.transport = new StdioClientTransport({
      command,
      args,
      ...(options.env ? { env: options.env } : {}),
      stderr: options.stderr ?? "pipe",
    });
    this.client = new Client(
      { name: options.clientName ?? "mcp-kit-smoke", version: "0.1.0" },
      { capabilities: {} },
    );
  }

  async start(): Promise<Client> {
    await this.client.connect(
      this.transport,
      this.connectTimeout === undefined ? undefined : { timeout: this.connectTimeout },
    );
    return this.client;
  }

  async listTools(): Promise<Awaited<ReturnType<Client["listTools"]>>["tools"]> {
    return (await this.client.listTools()).tools;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    const result = await this.client.callTool({ name, arguments: args });
    return parseToolResult(result);
  }

  async close(): Promise<void> {
    await this.client.close();
    await this.transport.close();
  }
}
