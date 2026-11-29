import type { ServiceInfo } from "../info/types.js";
import type { ToolDefinition } from "../types.js";

export interface ConformanceIssue {
  level: "error" | "warn";
  code: string;
  message: string;
}

const TOOL_NAME = /^[a-z][a-z0-9_-]{0,127}$/;
const SECRET_KEY =
  /^(token|password|secret|api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|secret[_-]?key|credentials?)$/i;
const TOOL_ANNOTATION_HINTS = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;

export interface ConformanceOptions {
  /** Require a `service_info` tool. Defaults to true. */
  requireServiceInfo?: boolean;
}

/** Check tool definitions against the kit's tool contract. */
export function checkToolDefinitions(
  tools: ToolDefinition<any>[],
  options: ConformanceOptions = {},
): ConformanceIssue[] {
  const issues: ConformanceIssue[] = [];
  const names = new Set<string>();

  for (const tool of tools) {
    if (!tool?.name) {
      issues.push({ level: "error", code: "TOOL_NAME_MISSING", message: "tool has no name" });
      continue;
    }
    if (names.has(tool.name)) {
      issues.push({
        level: "error",
        code: "TOOL_NAME_DUPLICATE",
        message: `duplicate tool name: ${tool.name}`,
      });
    }
    names.add(tool.name);

    if (!TOOL_NAME.test(tool.name)) {
      issues.push({
        level: "warn",
        code: "TOOL_NAME_FORMAT",
        message: `${tool.name}: prefer lower_snake_case (A-Z, a-z, 0-9, _, -)`,
      });
    }
    if (!tool.description?.trim()) {
      issues.push({
        level: "error",
        code: "TOOL_DESCRIPTION_MISSING",
        message: `${tool.name}: description is required`,
      });
    }
    const standard = tool.inputSchema?.["~standard"];
    if (!standard || typeof standard.validate !== "function") {
      issues.push({
        level: "error",
        code: "TOOL_SCHEMA_MISSING",
        message: `${tool.name}: inputSchema must be a Standard Schema`,
      });
    }
    const annotations: Record<string, unknown> =
      tool.annotations && typeof tool.annotations === "object"
        ? (tool.annotations as Record<string, unknown>)
        : {};
    for (const hint of TOOL_ANNOTATION_HINTS) {
      if (typeof annotations[hint] !== "boolean") {
        issues.push({
          level: "warn",
          code: "TOOL_ANNOTATIONS_MISSING",
          message: `${tool.name}: annotations.${hint} must be a boolean`,
        });
      }
    }
  }

  if (options.requireServiceInfo !== false && !names.has("service_info")) {
    issues.push({
      level: "warn",
      code: "SERVICE_INFO_MISSING",
      message: "no service_info tool registered",
    });
  }

  return issues;
}

function scanSecretKeys(value: unknown, path: string, issues: ConformanceIssue[], depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanSecretKeys(item, `${path}[${index}]`, issues, depth + 1));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "labels") continue; // labels are display strings, not values
    if (SECRET_KEY.test(key)) {
      issues.push({
        level: "error",
        code: "INFO_SECRET_KEY",
        message: `${path}.${key}: /info must not expose secret fields`,
      });
    }
    scanSecretKeys(child, `${path}.${key}`, issues, depth + 1);
  }
}

/** Check an `info/1` payload for the parts that must stay stable. */
export function checkServiceInfo(info: ServiceInfo): ConformanceIssue[] {
  const issues: ConformanceIssue[] = [];
  if (info.contract !== "info/1") {
    issues.push({
      level: "error",
      code: "INFO_CONTRACT",
      message: `contract must be "info/1" (got ${String(info.contract)})`,
    });
  }
  if (!info.service) {
    issues.push({ level: "error", code: "INFO_SERVICE", message: "service is required" });
  }
  if (!info.version) {
    issues.push({ level: "error", code: "INFO_VERSION", message: "version is required" });
  }
  const uptime = info.deployment?.uptimeSeconds;
  if (uptime !== undefined && typeof uptime !== "number") {
    issues.push({
      level: "error",
      code: "INFO_UPTIME_TYPE",
      message: "deployment.uptimeSeconds must be a number",
    });
  }
  scanSecretKeys(info, "info", issues);
  return issues;
}

export function formatIssues(issues: ConformanceIssue[]): string {
  return issues
    .map((issue) => `${issue.level.toUpperCase()} ${issue.code}: ${issue.message}`)
    .join("\n");
}

/** Throw when any error-level issue is present. */
export function assertConformant(
  issues: ConformanceIssue[],
  options: { allowWarnings?: boolean } = {},
): void {
  const errors = issues.filter((issue) => issue.level === "error");
  const warnings = issues.filter((issue) => issue.level === "warn");
  if (errors.length || (!options.allowWarnings && warnings.length)) {
    throw new Error(`MCP conformance failed:\n${formatIssues([...errors, ...warnings])}`);
  }
}
