import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineTool } from "../src/tool.js";
import { buildServiceInfo } from "../src/info/index.js";
import type { ToolDefinition } from "../src/types.js";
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

  it("flags inputSchema without a Standard Schema validate function", () => {
    const annotations = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
    const base = { name: "broken", description: "Broken", annotations };
    const schemaCases = [
      { "~standard": {} }, // `{"~standard": {}}` is not a Standard Schema
      { "~standard": { version: 1, vendor: "test" } },
      { "~standard": { validate: true } },
      { "~standard": { validate: "not-a-function" } },
      {},
    ];
    for (const inputSchema of schemaCases) {
      const tool = { ...base, inputSchema } as unknown as ToolDefinition;
      const issues = checkToolDefinitions([tool], { requireServiceInfo: false });
      expect(
        issues.some((issue) => issue.level === "error" && issue.code === "TOOL_SCHEMA_MISSING"),
      ).toBe(true);
    }
  });

  it("accepts a Standard Schema with a validate function", () => {
    const issues = checkToolDefinitions([good], { requireServiceInfo: false });
    expect(issues.some((issue) => issue.code === "TOOL_SCHEMA_MISSING")).toBe(false);
  });

  it("reports each missing annotation hint", () => {
    const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
    const full = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
    for (const hint of hints) {
      const annotations = { ...full } as Record<string, unknown>;
      delete annotations[hint];
      const tool = { ...good, annotations } as unknown as ToolDefinition;
      const issues = checkToolDefinitions([tool], { requireServiceInfo: false });
      const hintIssues = issues.filter((issue) => issue.code === "TOOL_ANNOTATIONS_MISSING");
      expect(hintIssues).toHaveLength(1);
      expect(hintIssues[0]?.level).toBe("warn");
      expect(hintIssues[0]?.message).toContain(hint);
    }
  });

  it("reports non-boolean annotation hints", () => {
    const tool = {
      ...good,
      annotations: {
        readOnlyHint: "yes",
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    } as unknown as ToolDefinition;
    const issues = checkToolDefinitions([tool], { requireServiceInfo: false });
    const hintIssues = issues.filter((issue) => issue.code === "TOOL_ANNOTATIONS_MISSING");
    expect(hintIssues).toHaveLength(1);
    expect(hintIssues[0]?.message).toContain("readOnlyHint");
  });

  it("reports every annotation hint when annotations are missing", () => {
    const tool = { ...good, annotations: undefined } as unknown as ToolDefinition;
    const issues = checkToolDefinitions([tool], { requireServiceInfo: false });
    expect(issues.filter((issue) => issue.code === "TOOL_ANNOTATIONS_MISSING")).toHaveLength(4);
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

  it("matches expanded secret key names", () => {
    const info = buildServiceInfo({ service: "demo", version: "1" });
    const keys = [
      "auth_token",
      "auth-token",
      "authToken",
      "bearer_token",
      "bearer-token",
      "bearerToken",
      "secret_key",
      "secret-key",
      "secretKey",
      "credential",
      "credentials",
    ];
    for (const key of keys) {
      const issues = checkServiceInfo({ ...info, [key]: "x" });
      expect(
        issues.some((issue) => issue.level === "error" && issue.code === "INFO_SECRET_KEY"),
        key,
      ).toBe(true);
    }
  });

  it("throws on error-level issues", () => {
    expect(() => assertConformant([{ level: "error", code: "X", message: "bad" }])).toThrow();
  });
});
