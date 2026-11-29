# Security baseline

This document describes the defaults the kit provides and the responsibilities it
leaves to the service.

## Defaults

- HTTP binds `127.0.0.1` unless configured otherwise.
- Non-loopback binds require auth unless `allowAnonymous: true` is explicit.
- With `allowAnonymous: true`, only requests **without an `Authorization`
  header** are admitted as anonymous (fixed `clientId: "anonymous"`,
  `scopes: []`, never inheriting the configured `clientId`/`scopes`); requests
  carrying an empty, malformed, or invalid token are still rejected with `401`;
  only use it for public endpoints.
- Tokens are compared in constant time.
- `/health`, `/ready`, and `/info` are unauthenticated and must not contain
  secrets.
- The default body limit is 4 MiB.
- File downloads use an opaque-id resolver, not a URL path.
- Static paths are resolved inside a root and reject traversal.
- UI assets are served from an explicit vendor whitelist; no directory listing.
- Tool registration order is deterministic.

## Secrets

- Read secrets from `NAME` or `NAME_FILE` (`readSecret`).
- Never accept secrets as tool arguments.
- Never log secrets; use `maskSecret`.
- Never include secrets in `/info`, error messages, or tool responses.
- Prefer Kubernetes/Docker secret files over environment variables.
- Rotate tokens by restarting with a new `_FILE` value.

## Authentication and authorization

The kit provides Bearer token verification. If you need OAuth, per-tool scopes,
or multi-tenant policy, implement it in the `auth` callback or in the tool
handler using `ctx.auth` / `ctx.principal`.

- Do not use the same token for multiple tenants unless they are intended to
  share data.
- Include the principal in queue keys and any per-tenant storage key.
- Never trust `principal` from request headers; derive it from validated auth.

## HTTP

- Keep the default Host/Origin allowlist for loopback binds.
- Set explicit allowlists when binding to a network.
- Put `/api/*` behind the same auth as `/mcp`.
- Do not expose `/files` without auth unless the files are public.
- Set request body limits appropriate for the service.
- Terminate TLS at a trusted reverse proxy and forward
  `X-Forwarded-Proto`/`Host` correctly.

## Tool results

- Business errors are results, not JSON-RPC errors.
- Error messages should be actionable but must not leak secrets or file
  contents.
- Validate all inputs with a Standard Schema.
- Treat `details` as public; it is returned to the client.

## Async features

Tasks, Events, and webhooks are intentionally out of scope for `0.2.x`.
If you add them in the service:

- task ids must be unguessable and scoped to the principal;
- webhook payloads must be signed and verified;
- webhook handlers must be idempotent;
- subscriptions must be authorized per principal.

## Dependencies

- Node.js >= 22.
- MCP SDK v2 and zod 4 are peers; pin compatible versions.
- Run `npm audit` and keep the lockfile committed.
- Publish with npm provenance when the repository is public.

## Reporting

Please report security issues privately to the maintainer listed in
`package.json`, not in a public issue.
