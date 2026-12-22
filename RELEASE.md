# Releasing Kinglet

This is the end-to-end checklist for publishing a Kinglet release. Feature work
lands on `next`; a release is cut from a short-lived `release/vX.Y.Z` branch,
merged to `next`, then merged to `main` and tagged. Pushing the tag runs
[`.github/workflows/docker.yml`](./.github/workflows/docker.yml) (verify, then
publish the multi-arch image after `release` environment approval).
[`.github/workflows/npm-publish.yml`](./.github/workflows/npm-publish.yml) is
dispatched manually for `@kinglet/mcp` and `@kinglet/sdk-node`. Packagist picks
up `rushlightlab/kinglet` from the tag, the GitHub Release is created manually
with `docs/release-notes-next.md` as its body, and
[`kinglet-site`](https://github.com/rushlightlab/kinglet-site) is pinned and
promoted separately.

Replace `X.Y.Z` with the new version (for example `0.6.0`), `X.Y` with its
minor (for example `0.6`), and `PREV` with the previous version (for example
`0.5.0`).

## Before you start

- You can push to `rushlightlab/kinglet` and `rushlightlab/kinglet-site`, and
  `gh` is authenticated (`gh auth status`).
- Git signing is configured (`tag.gpgsign = true` with an SSH signing key).
  Release tags are annotated and signed; the tag name must be
  `vMAJOR.MINOR.PATCH`.
- `next` is green and up to date (`git switch next && git pull --ff-only`).
- Pick the version using semver: new features → minor bump (`0.5.0` → `0.6.0`),
  fixes only → patch bump (`0.6.0` → `0.6.1`).
- The `release` environment requires reviewer approval. The Docker publish job
  and each npm publish run stop there until approved in the GitHub UI or via the
  API (see [Approve a release deployment](#approve-a-release-deployment)).
- `kinglet-site` is a separate repository. Pin its docs to the new version, but
  promote its `main` only after the images and npm packages are published.

## 1. Write the release notes

Update [`docs/release-notes-next.md`](./docs/release-notes-next.md) on `next`
(or on the release branch before cutting it) so the file is the exact GitHub
Release body for `vX.Y.Z`:

- Start with a one-paragraph summary of what changed, including any required
  upgrade warning. **Do not repeat a `## Kinglet X.Y.Z` heading** — the release
  title is already the version.
- Use the same top-level structure as recent releases: `## Highlights`,
  `## Upgrade notes` (with a `## Security and limits` section when useful), and
  `## Images and packages`.
- In `## Images and packages`, list the GHCR image tags including the minor and
  `latest` plus architectures, both npm packages, and the Packagist release.
- Keep historical references to `PREV` in upgrade notes; only bump the current
  release references.

The GitHub Release title is always the exact tag, for example `v0.6.0` (not
`Kinglet 0.6.0`). To correct a published release after the fact:

```bash
gh release edit vX.Y.Z --repo rushlightlab/kinglet \
  --title "vX.Y.Z" --notes-file docs/release-notes-next.md
```

After editing a published release body, refresh the docs site with
`gh workflow run docs-release.yml --repo rushlightlab/kinglet` (or let the next
site build pick up the new release).

## 2. Cut the release branch and bump versions

```bash
git switch next
git pull --ff-only
git switch -c release/vX.Y.Z
```

Update these files in one commit (`Release X.Y.Z`):

- `package.json`, `apps/api/package.json`, `apps/web/package.json`,
  `packages/config/package.json`, `packages/mcp/package.json`,
  `packages/sdk-node/package.json` → `"version": "X.Y.Z"`
- `apps/api/src/version.ts` → `APP_VERSION = "X.Y.Z"`
- `packages/sdk-php/src/Client.php` → `VERSION = 'X.Y.Z'`
- `apps/web/src/components/settings/KeysCard.tsx` → the generated MCP client
  config uses `@kinglet/mcp@X.Y.Z`
- `e2e/mcp-keys.spec.ts` → expected `@kinglet/mcp@X.Y.Z`
- `README.md` → pinned image tag example and the `git tag` examples
- `deploy/docker-compose.tls.yml` → `ghcr.io/rushlightlab/kinglet:X.Y.Z`
- `packages/mcp/README.md` → all MCP client setup examples
- `docs/release-notes-next.md` → final `X.Y.Z` release body

Run `git grep -n "PREV"` (for example `git grep -n "0.5.0"`) to catch
stragglers. Leave historical upgrade text and old release notes alone. The
lockfile normally does not need updating for a version-only bump.

## 3. Verify locally

```bash
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

When the release changed the toolchain or container files, also run:

```bash
docker build -t kinglet:release-check .
```

## 4. Merge through `next` and `main`

```bash
git add -A
git commit -m "Release X.Y.Z"
git push -u origin release/vX.Y.Z
```

1. Open a PR from `release/vX.Y.Z` into `next` titled `Release X.Y.Z`; wait for
   the `build`, `e2e`, and `docker` checks, then squash-merge it (deleting the
   release branch is fine).
2. Open a PR from `next` into `main` titled `Release X.Y.Z`; wait for CI, then
   merge it with a merge commit (`--merge`). **Never use `--delete-branch` on
   the `next` → `main` PR** — it would delete `next`.

Confirm `origin/main` contains the release commit before tagging.

## 5. Tag and publish

```bash
git switch main
git pull --ff-only
git tag -s vX.Y.Z -m "Kinglet vX.Y.Z"
git verify-tag vX.Y.Z
git push origin vX.Y.Z
```

The tag must point at the `main` merge commit. Pushing `vX.Y.Z` triggers the
**Docker** workflow: `verify` checks the tag is on `main`, installs, builds, and
typechecks; `publish` waits for approval from the `release` environment, then
pushes multi-arch `:X.Y.Z`, `:X.Y`, and `:latest` images with provenance and an
SBOM.

Watch and approve the deployment:

```bash
gh run list --repo rushlightlab/kinglet --workflow Docker --limit 1
gh run watch --repo rushlightlab/kinglet <run-id> --exit-status
# If it is waiting for approval:
gh api repos/rushlightlab/kinglet/actions/runs/<run-id>/pending_deployments
```

Approve using the JSON `environment_ids`/`state`/`comment` payload documented in
[Approve a release deployment](#approve-a-release-deployment). Wait for both
jobs to succeed, then verify the image:

```bash
docker manifest inspect ghcr.io/rushlightlab/kinglet:X.Y.Z
docker manifest inspect ghcr.io/rushlightlab/kinglet:X.Y
```

Publish both npm packages from the tag (the workflow reads the version from each
package manifest and verifies the commit is on `main`):

```bash
gh workflow run npm-publish.yml --repo rushlightlab/kinglet --ref vX.Y.Z \
  -f package=@kinglet/mcp -f tag=latest
gh workflow run npm-publish.yml --repo rushlightlab/kinglet --ref vX.Y.Z \
  -f package=@kinglet/sdk-node -f tag=latest
```

Each run waits at the `release` environment; approve both, wait for success, and
verify:

```bash
npm view @kinglet/mcp version
npm view @kinglet/sdk-node version
```

Create and publish the GitHub Release (title is the exact tag):

```bash
gh release create vX.Y.Z --repo rushlightlab/kinglet \
  --title "vX.Y.Z" --notes-file docs/release-notes-next.md --latest
```

Publishing the release triggers `.github/workflows/docs-release.yml` (changelog
refresh). Packagist picks up the root `rushlightlab/kinglet` package from the
`vX.Y.Z` tag automatically. Verify all of it:

```bash
gh release view vX.Y.Z --repo rushlightlab/kinglet
gh run list --repo rushlightlab/kinglet --limit 5
curl -fsS https://repo.packagist.org/p2/rushlightlab/kinglet.json \
  | grep -o '"version":"vX.Y.Z"'
```

## 6. Pin and promote `kinglet-site`

Do this once the image and npm packages are published. On `kinglet-site` `next`:

1. Find every occurrence of the previous version:
   `git grep -n "PREV"`.
2. Update image tags and `@kinglet/mcp@PREV` configs in docs, the
   `PackageManagers.astro` comment, the `src/pages/index.astro` fallback
   version, and rename the `upgrading.mdx` heading from the next-release label
   to `## X.Y.Z`. Leave historical references to older versions intact.
3. Do **not** hand-edit `src/content/docs/changelog.md` or
   `src/data/releases.json`; both are generated from GitHub Releases during
   builds. If a local test build changes them, revert them before committing.
4. Run `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, and
   `pnpm build`.
5. Commit `Pin the docs to X.Y.Z`, push `next`, then open a PR from `next` into
   `main` titled `Docs X.Y.Z` and merge it after CI is green.
6. Verify the live site's landing version badge and `/changelog/` show the new
   release. If needed, trigger a docs rebuild with
   `gh workflow run docs-release.yml --repo rushlightlab/kinglet`.

## Approve a release deployment

The `release` environment requires reviewer approval. Find the pending
environment id for a run and approve it:

```bash
gh api repos/rushlightlab/kinglet/actions/runs/<run-id>/pending_deployments
# Review the response: environment.id (often the same id for every run),
# current_user_can_approve should be true.
gh api --method POST \
  repos/rushlightlab/kinglet/actions/runs/<run-id>/pending_deployments \
  --input - <<'EOF'
{"environment_ids":[<environment-id>],"state":"approved","comment":"Release vX.Y.Z"}
EOF
```

The Docker `publish` job and each npm `publish` job can need their own approval.
Poll `gh run view <run-id> --json status,conclusion,jobs` until all jobs finish.

## Troubleshooting and gotchas

- **Docker build fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`:** the newer
  package versions need `pnpm-workspace.yaml` in the build stage before
  `pnpm install --frozen-lockfile`. Keep its `minimumReleaseAgeExclude` list in
  sync, and keep the Dockerfile pnpm bootstrap version aligned with
  `packageManager` in `package.json`.
- **pnpm reports packages awaiting approval:** do not run `pnpm approve`
  automatically. New build-script/skill approvals are a supply-chain decision;
  leave them unapproved unless the user asks.
- **Protected refs:** `next` requires a PR and the `build` check; admins can
  bypass this when explicitly asked, but prefer the PR flow. Tag creation is
  also restricted to admins.
- **Release already published and notes need a fix:** edit the release with
  `gh release edit vX.Y.Z --title "vX.Y.Z" --notes-file docs/release-notes-next.md`,
  then refresh the docs site. Never move or force-push a tag after a release
  exists.
- **Multi-repo T3 sessions:** `pull_request_create` may not know which checkout
  to use in a multi-repo workspace; run `gh pr create` from the correct repo
  directory instead.
- **npm workflow fails:** check that `--ref` is the tag or `main`, the package
  version was bumped in its `package.json`, and the `release` environment
  approval happened. The `NPM_TOKEN` fallback is a release-environment secret;
  trusted publishing is preferred.
