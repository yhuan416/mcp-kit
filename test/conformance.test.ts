import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineTool } from "../src/tool.js";
import { buildServiceInfo } from "../src/info/index.js";
import {
  assertConformant,
  checkServiceInfo,
  checkToolDefinitions,
} from "../src/testing/conformance.js";

const good = defineTool({
  name: "echo",
  description: "Echo",
  inputSchema: z.object({}),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async () => ({ ok: true, response: {} }),
});

describe("conformance checks", () => {
  it("accepts a conformant tool set", () => {
    const issues = checkToolDefinitions([good]);
    expect(issues.filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("flags missing descriptions and schemas", () => {
    const bad = defineTool({
      name: "bad",
      description: " ",
      inputSchema: z.object({}),
      handler: async () => ({ ok: true, response: {} }),
    });
    const issues = checkToolDefinitions([bad], { requireServiceInfo: false });
    expect(issues.map((issue) => issue.code)).toContain("TOOL_DESCRIPTION_MISSING");
  });

  it("checks info/1 fields and secret keys", () => {
    const info = buildServiceInfo({
      service: "demo",
      version: "1",
      deployment: { runtime: "node", uptimeSeconds: 1 },
    });
    expect(checkServiceInfo(info)).toEqual([]);

    const bad = { ...info, contract: "info/0", deployment: { token: "secret" } };
    const issues = checkServiceInfo(bad);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["INFO_CONTRACT", "INFO_SECRET_KEY"]),
    );
  });

  it("finds secret keys nested in info sections", () => {
    const info = buildServiceInfo({
      service: "demo",
      version: "1",
      deployment: { runtime: "node", nested: { token: "secret" } },
    });
    const issues = checkServiceInfo(info);
    expect(issues.map((issue) => issue.code)).toContain("INFO_SECRET_KEY");
  });

  it("finds secret keys in arrays and extra fields", () => {
    const info = buildServiceInfo({
      service: "demo",
      version: "1",
      extra: { items: [{ access_token: "secret" }, { safe: true }] },
    });
    const issues = checkServiceInfo(info);
    expect(issues.map((issue) => issue.code)).toContain("INFO_SECRET_KEY");
  });

  it("throws on error-level issues", () => {
    expect(() => assertConformant([{ level: "error", code: "X", message: "bad" }])).toThrow();
  });
});
