import type { ServiceInfo } from "../info/types.js";
import type { ToolDefinition } from "../types.js";

export interface ConformanceIssue {
  level: "error" | "warn";
  code: string;
  message: string;
}

const TOOL_NAME = /^[a-z][a-z0-9_-]{0,127}$/;
const SECRET_KEY = /^(token|password|secret|api[_-]?key|private[_-]?key)$/i;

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
    if (!tool.inputSchema?.["~standard"]) {
      issues.push({
        level: "error",
        code: "TOOL_SCHEMA_MISSING",
        message: `${tool.name}: inputSchema must be a Standard Schema`,
      });
    }
    if (!tool.annotations) {
      issues.push({
        level: "warn",
        code: "TOOL_ANNOTATIONS_MISSING",
        message: `${tool.name}: add readOnly/destructive/idempotent/openWorld annotations`,
      });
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

function checkSecretKeys(
  section: Record<string, unknown> | undefined,
  path: string,
  issues: ConformanceIssue[],
  depth = 0,
): void {
  if (!section || depth > 5) return;
  for (const [key, value] of Object.entries(section)) {
    if (SECRET_KEY.test(key)) {
      issues.push({
        level: "error",
        code: "INFO_SECRET_KEY",
        message: `${path}.${key}: /info must not expose secret fields`,
      });
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      checkSecretKeys(value as Record<string, unknown>, `${path}.${key}`, issues, depth + 1);
    }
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
  checkSecretKeys(info.deployment, "deployment", issues);
  checkSecretKeys(info.storage, "storage", issues);
  checkSecretKeys(info.limits, "limits", issues);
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
