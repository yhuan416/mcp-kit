# Release and repository settings

This document covers the GitHub-side workflow and the settings that cannot live
in the repository.

## Workflows

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `CI` | push to `master`, pull request | Node 22/24: typecheck, lint, test, build, pack, production audit |
| `CodeQL` | push to `master`, PR, weekly | JavaScript/TypeScript security analysis |
| `Release` | tag `vX.Y.Z`, manual | Verify, build, and publish to npm |
| Dependabot | weekly | npm and GitHub Actions updates |

All workflows use least-privilege `permissions` and CI cancels superseded runs.

## First publish

The package is scoped and `publishConfig.access` is `public`.

1. Create a repository/environment secret `NPM_TOKEN` with an npm automation
   token that can publish `@yhuan416/*`.
2. Create an environment named `npm` in **Settings → Environments** and add
   required reviewers if you want a manual publish gate.
3. Bump `package.json` and `package-lock.json`, merge to `master`.
4. Tag and push:

```bash
git tag v0.1.0
git push origin v0.1.0
```

The `Release` workflow checks that the tag equals `package.json.version`, runs
all checks, and publishes with `--provenance`.

You can also run the workflow manually with `dry_run: true` to validate the
release path without publishing.

## Trusted publishing (recommended after the first publish)

After the package exists on npm:

1. npmjs.com → package → Settings → Trusted publishing.
2. Add GitHub Actions as the publisher, repository `yhuan416/mcp-kit`, workflow
   `release.yml`, environment `npm` if used.
3. Remove `NPM_TOKEN` from the workflow/secret once OIDC publishing works.

Until then, keep `NPM_TOKEN` limited to the `npm` environment.

## Branch protection / rulesets

Configure a ruleset for `master`:

- Require a pull request before merging (1 approval).
- Require status checks:
  - `CI / test (22)`
  - `CI / test (24)`
  - `CodeQL / Analyze (javascript-typescript)`
- Require branches to be up to date before merging.
- Require conversation resolution.
- Block force pushes.
- Block deletions.
- Do not allow bypassing the ruleset.

Configure a tag ruleset for `v*`:

- Restrict creation/update/deletion to maintainers.
- This prevents an accidental tag from triggering a publish.

## Repository settings

- **Actions → General**: allow GitHub Actions; default `GITHUB_TOKEN`
  permissions = read-only.
- **Code security**: enable Dependabot alerts, Dependabot security updates,
  secret scanning, and push protection.
- **Branches**: enable automatic deletion of merged head branches.
- **Environments**: create `npm` with required reviewers if publishing should
  be manual.

## Checklist before the first release

- [ ] CI green on `master` (Node 22 and 24).
- [ ] CodeQL green.
- [ ] `NPM_TOKEN` secret set (or trusted publishing configured).
- [ ] `npm` environment created (optional gate).
- [ ] `master` ruleset requires the checks above.
- [ ] `v*` tag ruleset restricts creation.
- [ ] Secret scanning and push protection enabled.
- [ ] `package.json` version matches the tag.
- [ ] `CHANGELOG.md` updated.