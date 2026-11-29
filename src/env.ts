import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";

export interface EnvOptions {
  env?: Record<string, string | undefined>;
}

export interface IntOptions extends EnvOptions {
  fallback?: number;
  min?: number;
  max?: number;
}

export interface BoolOptions extends EnvOptions {
  fallback?: boolean;
}

export interface ListOptions extends EnvOptions {
  fallback?: string[];
}

/**
 * Read a secret from `NAME`, or from the file named by `NAME_FILE`.
 * Missing or empty secret files are errors, never silently ignored.
 */
export function readSecret(name: string, options: EnvOptions = {}): string | undefined {
  if (!name) throw new Error("readSecret: name is required");
  const env = options.env ?? process.env;

  const direct = env[name];
  if (typeof direct === "string" && direct.trim().length > 0) return direct;

  const fileVar = `${name}_FILE`;
  const file = env[fileVar];
  if (!file) return undefined;

  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `readSecret: cannot read ${fileVar} (${file}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const value = text.trim();
  if (!value) throw new Error(`readSecret: ${fileVar} points to an empty file: ${file}`);
  return value;
}

export function envInt(name: string, options: IntOptions = {}): number | undefined {
  const env = options.env ?? process.env;
  const raw = env[name];
  const text = raw?.trim();
  if (text === undefined || text === "") return options.fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
  if (options.min !== undefined && value < options.min) {
    throw new Error(`${name} must be >= ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new Error(`${name} must be <= ${options.max}`);
  }
  return value;
}

export function envBool(name: string, options: BoolOptions = {}): boolean | undefined {
  const env = options.env ?? process.env;
  const raw = env[name];
  const text = raw?.trim();
  if (text === undefined || text === "") return options.fallback;
  const value = text.toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  throw new Error(`${name} must be a boolean (1/0, true/false, yes/no, on/off)`);
}

export function envList(name: string, options: ListOptions = {}): string[] | undefined {
  const env = options.env ?? process.env;
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return options.fallback;
  const values = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return values.length > 0 ? [...new Set(values)] : options.fallback;
}

/** Mask a secret for logs/tool output. Never returns the full value. */
export function maskSecret(value: string | undefined, visible = 4): string {
  if (!value) return "";
  if (value.length <= visible * 2) return "****";
  return `${value.slice(0, visible)}…${value.slice(-visible)}`;
}

/** Constant-time string comparison. */
export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopback(host: string | undefined): boolean {
  return host !== undefined && LOOPBACK.has(host);
}

export interface HttpAllowlistOptions extends EnvOptions {
  host?: string;
  port?: number;
  /** Environment prefix without a trailing underscore, e.g. "SERIAL_HUB_MCP". */
  envPrefix?: string;
}

export interface HttpAllowlist {
  allowedHosts?: string[];
  allowedOrigins?: string[];
}

/**
 * Build Host/Origin allowlists. Loopback binds with a known port default to
 * the loopback hostnames; explicit environment variables always win.
 */
function trimTrailingUnderscores(value: string | undefined): string {
  if (!value) return "";
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 95) end -= 1;
  return value.slice(0, end);
}

/** Bracket bare IPv6 hosts for use in Host headers and URLs. */
function formatUrlHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

export function buildHttpAllowlist(options: HttpAllowlistOptions = {}): HttpAllowlist {
  const env = options.env ?? process.env;
  const prefix = trimTrailingUnderscores(options.envPrefix);
  const hostKey = `${prefix}${prefix ? "_" : ""}HTTP_ALLOWED_HOSTS`;
  const originKey = `${prefix}${prefix ? "_" : ""}HTTP_ALLOWED_ORIGINS`;

  const explicitHosts = envList(hostKey, { env });
  const explicitOrigins = envList(originKey, { env });

  const port = Number(options.port);
  const canDefault = isLoopback(options.host) && Number.isFinite(port) && port > 0 && port < 65536;

  if (!canDefault && !explicitHosts && !explicitOrigins) {
    return {};
  }

  const urlHost = formatUrlHost(options.host ?? "");
  const hosts = canDefault
    ? [
        ...new Set([
          `${urlHost}:${port}`,
          `localhost:${port}`,
          `127.0.0.1:${port}`,
          `[::1]:${port}`,
        ]),
      ]
    : undefined;

  const origins = canDefault
    ? [
        ...new Set([
          `http://${urlHost}:${port}`,
          `http://localhost:${port}`,
          `http://127.0.0.1:${port}`,
          `http://[::1]:${port}`,
        ]),
      ]
    : undefined;

  const resolvedHosts = explicitHosts ?? hosts;
  const resolvedOrigins = explicitOrigins ?? origins;

  return {
    ...(resolvedHosts ? { allowedHosts: resolvedHosts } : {}),
    ...(resolvedOrigins ? { allowedOrigins: resolvedOrigins } : {}),
  };
}
