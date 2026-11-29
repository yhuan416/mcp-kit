import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import type {
  DirStats,
  HeaderSource,
  InfoEndpointSpec,
  InfoSection,
  ResolvePublicUrlOptions,
  ServiceInfo,
} from "./types.js";

export const INFO_CONTRACT = "info/1";

export const DEFAULT_LABELS: Record<string, string> = {
  runtime: "Runtime",
  platform: "Platform",
  transport: "Transport",
  publicUrl: "Public URL",
  listen: "Listen",
  startedAt: "Started at",
  uptimeSeconds: "Uptime",
  image: "Image",
  nodeEnv: "NODE_ENV",
  ui: "Web UI",
  auth: "Auth",
  mode: "Mode",
  bodyBytes: "Request body limit",
  tools: "Tools",
  endpoints: "Endpoints",
  path: "Path",
  desc: "Description",
  cacheTtlDays: "Cache TTL (days)",
  retainBytes: "Retention per connection",
  segmentBytes: "Segment size",
  flushMs: "Flush interval",
};

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return String(bytes);
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (!days && !hours) parts.push(`${secs}s`);
  return parts.join(" ");
}

export function dirStats(
  dir: string,
  options: number | { maxEntries?: number } = {},
): DirStats | null {
  if (!dir) return null;
  const maxEntries = Math.max(
    1,
    typeof options === "number" ? Number(options) || 5000 : Number(options?.maxEntries) || 5000,
  );
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const truncated = names.length > maxEntries;
  let files = 0;
  let sizeBytes = 0;
  for (const name of names.slice(0, maxEntries)) {
    try {
      const stat = statSync(join(dir, name));
      if (!stat.isFile()) continue;
      files += 1;
      sizeBytes += stat.size;
    } catch {
      // ignore transient entries
    }
  }
  return { path: dir, entries: names.length, files, sizeBytes, truncated };
}

function headerValue(req: HeaderSource | undefined, name: string): string | undefined {
  if (!req) return undefined;
  const headers = req.headers;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function normalizeBaseUrl(value: string | undefined): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    // invalid URL
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  // Return the normalized form (preserve path, drop trailing slashes).
  return `${url.origin}${trimTrailingSlashes(url.pathname)}`;
}

const HOST_HEADER =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::([0-9]{1,5}))?$/;

function validHost(value: string | undefined): string | undefined {
  const host = String(value ?? "").trim();
  if (!host) return undefined;
  const match = HOST_HEADER.exec(host);
  if (!match) return undefined;
  // Port must be a number in the 0-65535 range.
  if (match[1] !== undefined && Number(match[1]) > 65535) return undefined;
  return host;
}

/** Resolve the address shown on /info. Explicit > env > Host header > fallback. */
export function resolvePublicUrl(options: ResolvePublicUrlOptions = {}): string | undefined {
  const explicit = normalizeBaseUrl(options.publicUrl);
  if (explicit) return explicit;

  const envUrl = normalizeBaseUrl(options.envUrl);
  if (envUrl) return envUrl;

  const host = validHost(headerValue(options.req, "host"));
  if (host) {
    const forwarded = headerValue(options.req, "x-forwarded-proto");
    const proto = forwarded?.split(",")[0]?.trim().toLowerCase() === "https" ? "https" : "http";
    return `${proto}://${host}`;
  }

  return normalizeBaseUrl(options.fallback);
}

export function negotiateInfoFormat(req: HeaderSource, url: URL): "json" | "html" {
  const format = url.searchParams.get("format");
  if (format === "json" || format === "html") return format;
  const accept = headerValue(req, "accept") ?? "";
  return accept.includes("text/html") ? "html" : "json";
}

function labelOf(labels: Record<string, string> | undefined, key: string): string {
  return labels?.[key] ?? DEFAULT_LABELS[key] ?? key;
}

function isSkippable(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function formatValue(key: string, value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") {
    if (key.endsWith("Bytes")) return formatBytes(value);
    if (key.endsWith("Ms")) return `${value} ms`;
    if (key.endsWith("Days")) return `${value} days`;
    if (key === "uptimeSeconds" || key.endsWith("Seconds")) return formatUptime(value);
    if (key === "baudMax") return `${value.toLocaleString("en-US")} baud`;
    return String(value);
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "[unserializable]";
    }
  }
  return String(value);
}

function renderRows(section: InfoSection, labels?: Record<string, string>): string {
  const rows: string[] = [];
  for (const [key, value] of Object.entries(section)) {
    if (isSkippable(value)) continue;
    rows.push(
      `<tr><th>${escapeHtml(labelOf(labels, key))}</th><td>${escapeHtml(
        formatValue(key, value),
      )}</td></tr>`,
    );
  }
  return rows.join("\n");
}

function renderSection(
  title: string,
  section: InfoSection | undefined,
  labels?: Record<string, string>,
): string {
  if (!section || typeof section !== "object" || Array.isArray(section)) return "";
  const rows = renderRows(section, labels);
  if (!rows) return "";
  return `<section><h2>${escapeHtml(title)}</h2><table>${rows}</table></section>`;
}

function renderEndpoints(
  endpoints: ServiceInfo["endpoints"],
  labels?: Record<string, string>,
): string {
  if (!endpoints) return "";
  const rows: string[] = [];
  for (const [name, value] of Object.entries(endpoints)) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      if (typeof value !== "string") continue;
    }
    const spec: InfoEndpointSpec =
      typeof value === "string" ? { path: value } : (value as InfoEndpointSpec);
    if (!spec || typeof spec !== "object") continue;
    if (isSkippable(spec.path) && isSkippable(spec.desc)) continue;
    rows.push(
      `<tr><th>${escapeHtml(name)}</th><td><code>${escapeHtml(spec.path ?? "")}</code>` +
        (spec.auth ? ` <span class="auth">${escapeHtml(spec.auth)}</span>` : "") +
        (spec.desc ? `<div class="desc">${escapeHtml(spec.desc)}</div>` : "") +
        `</td></tr>`,
    );
  }
  if (!rows.length) return "";
  return `<section><h2>${escapeHtml(labelOf(labels, "endpoints"))}</h2><table>${rows.join(
    "\n",
  )}</table></section>`;
}

function renderIntegration(info: ServiceInfo): string {
  const integration = info.integration;
  if (!integration) return "";
  const parts: string[] = [`<section><h2>Integration</h2>`];
  if (integration.hint) parts.push(`<p>${escapeHtml(integration.hint)}</p>`);
  for (const snippet of integration.snippets ?? []) {
    parts.push(
      `<h3>${escapeHtml(snippet.title)}</h3><pre><code>${escapeHtml(snippet.code)}</code></pre>`,
    );
  }
  parts.push(`</section>`);
  return parts.join("\n");
}

/** Render a self-contained HTML page (no external CSS/JS). */
export function renderInfoHtml(info: ServiceInfo): string {
  const labels = info.labels;
  const title = `${info.service} ${info.version}`;
  const sections = [
    renderSection("Deployment", info.deployment, labels),
    renderSection("Storage", info.storage, labels),
    renderSection("Limits", info.limits, labels),
    renderEndpoints(info.endpoints, labels),
    renderIntegration(info),
  ]
    .filter(Boolean)
    .join("\n");

  const changelog = info.changelog
    ? `<section><h2>Changelog</h2><pre><code>${escapeHtml(info.changelog)}</code></pre></section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light dark;--fg:#1f2328;--muted:#57606a;--bg:#fff;--panel:#f6f8fa;--border:#d0d7de;--accent:#0969da}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#8b949e;--bg:#0d1117;--panel:#161b22;--border:#30363d;--accent:#58a6ff}}
*{box-sizing:border-box}body{margin:0;padding:32px;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:980px;margin:0 auto}h1{font-size:28px;margin:0 0 4px}h1 small{font-size:15px;color:var(--muted);font-weight:400}
p.summary{margin:0 0 24px;color:var(--muted)}section{background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:16px 20px;margin:16px 0}
h2{font-size:16px;margin:0 0 12px}h3{font-size:14px;margin:16px 0 8px}table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-top:1px solid var(--border)}tr:first-child th,tr:first-child td{border-top:0}
th{width:220px;color:var(--muted);font-weight:500}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
pre{background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:12px;overflow:auto}
code{background:var(--bg);border:1px solid var(--border);border-radius:4px;padding:1px 5px}pre code{border:0;padding:0;background:none}
.auth{color:var(--accent);font-size:12px;margin-left:6px}.desc{color:var(--muted);font-size:12px}
footer{margin:28px 0 0;color:var(--muted);font-size:12px}
</style>
</head>
<body><main>
<h1>${escapeHtml(info.service)} <small>v${escapeHtml(info.version)}</small></h1>
${info.summary ? `<p class="summary">${escapeHtml(info.summary)}</p>` : ""}
${sections}
${changelog}
<footer>contract ${escapeHtml(info.contract)}${info.build ? ` · build ${escapeHtml(info.build)}` : ""}${info.git ? ` · ${escapeHtml(info.git)}` : ""}</footer>
</main></body></html>`;
}
