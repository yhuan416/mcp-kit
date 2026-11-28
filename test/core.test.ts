import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

import { buildServer } from "../src/server.js";
import { defineTool, invokeTool } from "../src/tool.js";
import { ok } from "../src/result.js";
import type { ToolContext } from "../src/types.js";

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

const hidden = defineTool({
  name: "hidden_tool",
  description: "Not exposed over MCP",
  hidden: true,
  inputSchema: z.object({ value: z.string() }),
  handler: async ({ value }) => ok({ value }),
});

const ctx: ToolContext = {
  transport: "stdio",
  requestId: "1",
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

describe("core tool contract", () => {
  it("registers visible tools in deterministic order and hides hidden tools", async () => {
    const server = buildServer({
      name: "kit-core-test",
      version: "0.1.0",
      tools: [hidden, echo],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const client = new Client({ name: "core-client", version: "0.1.0" }, { capabilities: {} });
    await client.connect(clientTransport);

    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(["echo"]);

    const result = await client.callTool({ name: "echo", arguments: { msg: "hi" } });
    expect(result.isError).toBe(false);
    expect((result.content[0] as { text: string }).text).toContain("hi");

    const invalid = await client.callTool({ name: "echo", arguments: {} });
    expect(invalid.isError).toBe(true);
    expect((invalid.content[0] as { text: string }).text.toLowerCase()).toContain("invalid");

    await client.close();
    await server.close();
  });

  it("invokes hidden tools directly through invokeTool", async () => {
    const result = await invokeTool(hidden, { value: "x" }, ctx);
    expect(result).toMatchObject({ ok: true, response: { value: "x" } });
  });

  it("registers tools in codepoint order and rejects duplicates", async () => {
    const zTool = defineTool({
      name: "z_tool",
      description: "z",
      inputSchema: z.object({}),
      handler: async () => ok({}),
    });
    const aTool = defineTool({
      name: "a_tool",
      description: "a",
      inputSchema: z.object({}),
      handler: async () => ok({}),
    });
    const upperTool = defineTool({
      name: "M_tool",
      description: "M",
      inputSchema: z.object({}),
      handler: async () => ok({}),
    });
    const server = buildServer({ name: "order", version: "0", tools: [zTool, aTool, upperTool] });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "order-client", version: "0" }, { capabilities: {} });
    await client.connect(clientTransport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "M_tool",
      "a_tool",
      "z_tool",
    ]);
    await client.close();
    await server.close();

    expect(() => buildServer({ name: "dup", version: "0", tools: [aTool, aTool] })).toThrow(
      /duplicate tool name/,
    );
  });

  it("adds structuredContent when outputSchema is present", async () => {
    const structured = defineTool({
      name: "structured_tool",
      description: "Structured output",
      inputSchema: z.object({}),
      outputSchema: z.object({ value: z.number() }),
      handler: async () => ok({ value: 1 }),
    });
    const server = buildServer({ name: "structured", version: "0", tools: [structured] });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "structured-client", version: "0" }, { capabilities: {} });
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "structured_tool", arguments: {} });
    expect(result.structuredContent).toEqual({ value: 1 });
    expect(result.isError).toBe(false);
    await client.close();
    await server.close();
  });

  it("uses INVALID_ARGUMENT for direct invokeTool validation", async () => {
    await expect(invokeTool(hidden, {}, ctx)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});
