import type { IncomingMessage } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/server";

import { safeEqual } from "../env.js";

export interface BearerAuthConfig {
  token?: string;
  clientId?: string;
  scopes?: string[];
  /** Allow requests without a valid token. Defaults to false when a token is set. */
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

export function authInfoFor(config: BearerAuthConfig): AuthInfo {
  return {
    token: "",
    clientId: config.clientId ?? "anonymous",
    scopes: config.scopes ?? [],
  };
}

/** Build a constant-time Bearer token authorizer. */
export function createTokenAuthorizer(config: BearerAuthConfig): Authorize {
  const token = config.token;
  if (!token) {
    if (config.allowAnonymous === false) {
      throw new Error("createTokenAuthorizer: token is required unless allowAnonymous is true");
    }
    return () => authInfoFor(config);
  }

  return (req) => {
    const presented = bearerToken(req);
    if (presented !== undefined && safeEqual(presented, token)) {
      return {
        ...authInfoFor(config),
        token: presented,
      };
    }
    if (config.allowAnonymous) return authInfoFor(config);
    return false;
  };
}
