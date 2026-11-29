import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

import { defineTool } from "../tool.js";
import type { ToolDefinition } from "../types.js";
import { INFO_CONTRACT, negotiateInfoFormat, renderInfoHtml, resolvePublicUrl } from "./page.js";
import type {
  BuildServiceInfoOptions,
  HeaderSource,
  InfoEndpoint,
  InfoSection,
  ServiceInfo,
} from "./types.js";

export type {
  BuildServiceInfoOptions,
  DirStats,
  HeaderSource,
  InfoEndpoint,
  InfoEndpointSpec,
  InfoIntegration,
  InfoSection,
  InfoSnippet,
  ResolvePublicUrlOptions,
  ServiceInfo,
} from "./types.js";
export {
  DEFAULT_LABELS,
  INFO_CONTRACT,
  dirStats,
  escapeHtml,
  formatBytes,
  formatUptime,
  negotiateInfoFormat,
  renderInfoHtml,
  resolvePublicUrl,
} from "./page.js";

function section(value: InfoSection | (() => InfoSection) | undefined): InfoSection | undefined {
  return typeof value === "function" ? value() : value;
}

function readChangelog(path: string | undefined, lines: number): string | undefined {
  if (!path || !existsSync(path)) return undefined;
  try {
    return readFileSync(path, "utf8").split(/\r?\n/).slice(0, lines).join("\n");
  } catch {
    return undefined;
  }
}

/** Build the stable `info/1` payload. Pure apart from the optional changelog file. */
export function buildServiceInfo(options: BuildServiceInfoOptions): ServiceInfo {
  const service = options.service || "mcp";
  const version = options.version || "unknown";
  const info: ServiceInfo = {
    contract: INFO_CONTRACT,
    service,
    version,
  };

  if (options.summary) info.summary = options.summary;
  if (options.build) info.build = options.build;
  if (options.git) info.git = options.git;
  if (options.labels) info.labels = options.labels;

  const deployment = section(options.deployment);
  const storage = section(options.storage);
  const limits = section(options.limits);
  if (deployment) info.deployment = deployment;
  if (storage) info.storage = storage;
  if (limits) info.limits = limits;

  const endpoints =
    typeof options.endpoints === "function" ? options.endpoints() : options.endpoints;
  if (endpoints) info.endpoints = endpoints;

  const integration =
    typeof options.integration === "function" ? options.integration() : options.integration;
  if (integration) info.integration = integration;

  const changelog = readChangelog(options.changelogPath, options.changelogLines ?? 20);
  if (changelog) {
    info.changelog = changelog;
    info.changelog_path = options.changelogPath;
  }

  if (options.extra) Object.assign(info, options.extra);
  if (options.dynamic) Object.assign(info, options.dynamic());

  // These fields define the contract and are not overridable by extra/dynamic.
  info.contract = INFO_CONTRACT;
  info.service = service;
  info.version = version;

  return info;
}

export interface CreateServiceInfoToolOptions extends BuildServiceInfoOptions {
  name?: string;
  description?: string;
}

/** The MCP `service_info` tool. It returns exactly what `buildServiceInfo` returns. */
export function createServiceInfoTool(
  options: CreateServiceInfoToolOptions,
): ToolDefinition<Record<string, never>> {
  return defineTool({
    name: options.name ?? "service_info",
    description:
      options.description ??
      "Return service identity, version, endpoints, deployment, storage, limits, and integration hints. HTTP GET /info returns the same data.",
    inputSchema: z.object({}),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async () => ({ ok: true, response: buildServiceInfo(options) }),
  });
}

export interface CreateInfoEndpointOptions extends CreateServiceInfoToolOptions {
  /** Explicit public URL. */
  publicUrl?: string;
  /** Environment variable read for the public URL. */
  publicUrlEnv?: string;
  /** Used when no explicit URL, env value, or Host header is available. */
  fallbackPublicUrl?: string;
  /** Epoch milliseconds. Defaults to creation time. */
  startedAt?: number;
  toolName?: string;
}

/**
 * Create the `/info` endpoint and the matching `service_info` tool from one
 * data source.
 */
export function createInfoEndpoint(options: CreateInfoEndpointOptions): InfoEndpoint & {
  tool(): ToolDefinition<Record<string, never>>;
} {
  const startedAt = options.startedAt ?? Date.now();

  const build = (source?: HeaderSource): ServiceInfo => {
    const publicUrl = resolvePublicUrl({
      publicUrl: options.publicUrl,
      envUrl: options.publicUrlEnv ? process.env[options.publicUrlEnv] : undefined,
      req: source,
      fallback: options.fallbackPublicUrl,
    });

    const dynamicDeployment: InfoSection = {
      runtime: `node ${process.version}`,
      platform: `${process.platform} ${process.arch}`,
      startedAt: new Date(startedAt).toISOString(),
      uptimeSeconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
      ...(publicUrl ? { publicUrl } : {}),
    };

    const explicitDeployment =
      typeof options.deployment === "function" ? options.deployment() : options.deployment;

    return buildServiceInfo({
      service: options.service,
      version: options.version,
      summary: options.summary,
      build: options.build,
      git: options.git,
      deployment: { ...dynamicDeployment, ...(explicitDeployment ?? {}) },
      storage: options.storage,
      limits: options.limits,
      endpoints: options.endpoints,
      integration: options.integration,
      labels: options.labels,
      changelogPath: options.changelogPath,
      changelogLines: options.changelogLines,
      extra: options.extra,
      dynamic: options.dynamic,
    });
  };

  const tool = () =>
    defineTool({
      name: options.toolName ?? options.name ?? "service_info",
      description:
        options.description ??
        "Return service identity, version, endpoints, deployment, storage, limits, and integration hints. HTTP GET /info returns the same data.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (_args, ctx) => ({ ok: true, response: build(ctx.http) }),
    });

  return {
    contract: INFO_CONTRACT,
    version: options.version,
    build: () => build(),
    tool,
    handle(req: IncomingMessage, res: ServerResponse): void {
      const url = new URL(req.url ?? "/", "http://localhost");
      const info = build(req as HeaderSource);
      const format = negotiateInfoFormat(req as HeaderSource, url);

      if (format === "html") {
        const html = renderInfoHtml(info);
        res.writeHead(200, {
          vary: "Accept",
          "cache-control": "no-store",
          "content-type": "text/html; charset=utf-8",
          "content-length": Buffer.byteLength(html),
        });
        res.end(req.method === "HEAD" ? undefined : html);
        return;
      }

      let body: string;
      try {
        body = JSON.stringify(info);
      } catch {
        const errorBody = JSON.stringify({
          ok: false,
          error: { code: "SERIALIZATION_ERROR", message: "response is not serializable" },
        });
        res.writeHead(500, {
          vary: "Accept",
          "cache-control": "no-store",
          "content-type": "application/json; charset=utf-8",
          "content-length": Buffer.byteLength(errorBody),
        });
        res.end(req.method === "HEAD" ? undefined : errorBody);
        return;
      }
      res.writeHead(200, {
        vary: "Accept",
        "cache-control": "no-store",
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    },
  };
}
