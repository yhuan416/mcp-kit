# Release and repository settings

This document covers the GitHub-side workflow and the settings that cannot live
in the repository.

## Workflows

| Workflow   | Trigger                        | Purpose                                                          |
| ---------- | ------------------------------ | ---------------------------------------------------------------- |
| `CI`       | push to `master`, pull request | Node 22/24: typecheck, lint, test, build, pack, production audit |
| `CodeQL`   | push to `master`, PR, weekly   | JavaScript/TypeScript security analysis                          |
| `Release`  | tag `vX.Y.Z`, manual           | Verify, build, and publish to npm                                |
| Dependabot | weekly                         | npm and GitHub Actions updates                                   |

All workflows use least-privilege `permissions` and CI cancels superseded runs.

## Trusted publishing

The release workflow is set up for npm trusted publishing (OIDC). It uses
`id-token: write` and npm >= 11.5.1; Node 24 on the runner provides it.
`NPM_TOKEN` is only a fallback for the very first publish before the trusted
publisher exists.

Configure the trusted publisher once, with 2FA:

```bash
npm trust github @yhuan416/mcp-kit \
  --file release.yml \
  --repo yhuan416/mcp-kit \
  --env npm \
  --allow-publish -y
```

This binds the package to:

- repository `yhuan416/mcp-kit`
- workflow `.github/workflows/release.yml`
- environment `npm`

If npm refuses because the package does not exist yet, publish `0.1.0` once with
a granular/automation token, then run the command above for all later releases.

Do not keep an `NPM_TOKEN` secret after OIDC publishing works.

## Release

1. Bump `package.json`, `package-lock.json`, and `CHANGELOG.md`.
2. Merge to `master` through a PR.
3. Tag and push:

```bash
git tag v0.1.0
git push origin v0.1.0
```

The `Release` workflow checks that the tag equals `package.json.version`, runs
typecheck/lint/test/build/pack, skips an already-published version, publishes
with provenance, and creates a GitHub Release.

Run a dry-run first:

```bash
gh workflow run release.yml --field dry_run=true
```

## Branch protection / rulesets

Configure a ruleset for `master`:

- Require a pull request before merging (0 approvals is fine for a solo maintainer).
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
- [ ] Trusted publisher configured (`npm trust github ...`), or `NPM_TOKEN` fallback set for the first publish.
- [ ] `npm` environment created (optional gate).
- [ ] `master` ruleset requires the checks above.
- [ ] `v*` tag ruleset restricts creation.
- [ ] Secret scanning and push protection enabled.
- [ ] `package.json` version matches the tag.
- [ ] `CHANGELOG.md` updated.
