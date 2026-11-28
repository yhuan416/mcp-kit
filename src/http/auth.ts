import type { IncomingMessage } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/server";

import { safeEqual } from "../env.js";

export interface BearerAuthConfig {
  token?: string;
  clientId?: string;
  scopes?: string[];
  /**
   * Allow requests that have no Authorization header.
   * Defaults to false: a missing token is a configuration error unless this is
   * explicitly true. Requests with an invalid/empty Authorization header are
   * still rejected.
   */
  allowAnonymous?: boolean;
}

export type Authorize = (req: IncomingMessage) => AuthInfo | false | Promise<AuthInfo | false>;

export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") return undefined;
  const value = header.trim();
  if (value.length <= 6) return undefined;
  if (value.slice(0, 6).toLowerCase() !== "bearer") return undefined;
  const separator = value.charCodeAt(6);
  if (separator !== 32 && separator !== 9 && separator !== 10 && separator !== 13) {
    return undefined;
  }
  const token = value.slice(7).trim();
  return token || undefined;
}

/** AuthInfo for a verified token. */
export function authInfoFor(config: BearerAuthConfig): AuthInfo {
  return {
    token: "",
    clientId: config.clientId ?? "client",
    scopes: config.scopes ?? [],
  };
}

/** AuthInfo for an explicitly anonymous request. Never inherits scopes or clientId. */
export function anonymousAuthInfo(): AuthInfo {
  return { token: "", clientId: "anonymous", scopes: [] };
}

export function isAuthInfo(value: unknown): value is AuthInfo {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.token === "string" &&
    typeof record.clientId === "string" &&
    Array.isArray(record.scopes)
  );
}

/**
 * Build a constant-time Bearer token authorizer.
 *
 * Missing token configuration is an error unless `allowAnonymous: true`.
 * A request with a malformed or invalid Authorization header is rejected even
 * when anonymous access is enabled.
 */
export function createTokenAuthorizer(config: BearerAuthConfig): Authorize {
  const token = config.token?.trim();
  if (!token) {
    if (config.allowAnonymous !== true) {
      throw new Error("createTokenAuthorizer: token is required unless allowAnonymous: true");
    }
    return (req) => (req.headers.authorization === undefined ? anonymousAuthInfo() : false);
  }

  return (req) => {
    const header = req.headers.authorization;
    if (header === undefined) {
      return config.allowAnonymous ? anonymousAuthInfo() : false;
    }
    const presented = bearerToken(req);
    if (presented !== undefined && safeEqual(presented, token)) {
      return {
        ...authInfoFor(config),
        token: presented,
      };
    }
    // An invalid token is not silently downgraded to anonymous.
    return false;
  };
}
