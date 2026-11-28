# Contributing

Thanks for taking a look. This package is intentionally small: it standardizes
the operational and interface pieces that production MCP servers repeatedly
need, without re-implementing the MCP SDK.

## Development

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

## Rules

- Keep the public API typed and documented.
- Add a test for every behavior change.
- Do not add a dependency for something that can be done with Node built-ins.
- Do not put secrets, internal hosts, or service-specific names in this repo.
- Protocol-level features belong in the MCP SDK; put them here only when they
  are a convention shared by multiple servers.

## Contracts

Changes to `docs/contracts/*` are API changes. Call them out in the PR and add a
changelog entry.