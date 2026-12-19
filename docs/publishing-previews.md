---
title: Publishing Preview Versions
summary: Publish an opt-in variant of a package without moving npm's latest tag or taking the next release number.
read_when:
  - publishing or testing a preview of a package
---

# Publishing Preview Versions

Publish a preview interactively from a feature worktree, with npm 2FA and an explicit tag other than `latest`. Stable releases go through [the CI release workflow](releasing.md).

The package policy disallows tokens and permits interactive 2FA publishing. A local preview carries no provenance attestation, and `npm audit signatures` passes without one. The stable versions and their attestations stay unchanged.

## Version and tag

Use `<baseline>-preview.<topic>.<revision>`, where the baseline is the stable version the preview modifies:

- `0.11.0-preview.topics.0` — first topics preview based on `0.11.0`.
- `0.11.0-preview.topics.1` — another iteration on that baseline.

Use a short lowercase topic and start the revision at zero. A published version is immutable: increment the revision for each publish. Leave the committed version and the pending changesets of the package unchanged.

SemVer sorts this version below `0.11.0`, and ordinary stable ranges exclude prereleases. Install it with an exact version or a dist-tag.

The npm tag is a separate, movable pointer:

- `preview` — the shared preview channel.
- `preview-topics` — a topic channel, when several previews coexist.

Publishing with `--tag preview` moves only `preview`. Always pass the tag.

## Prepare

Run from the repository root on the feature branch. Commit the changes to test first: the cleanup restores the manifest and the lockfile to `HEAD`, so the worktree must be clean.

```bash
git status --short
npm view alignfirst dist-tags --json
npm pkg get version dependencies --workspace alignfirst
```

Check that the branch holds the intended stable baseline and the feature changes. Choose the baseline from the code being published, which may differ from the newest registry version.

Every runtime dependency must already be on npm at a version that satisfies the declared range. Check the internal dependencies explicitly:

```bash
npm view '@alignfirst/docmap@~0.11.2' version
```

When a dependency also needs unreleased changes, stop: this procedure publishes one package, and wiring a dependency preview requires a coordinated release.

Authenticate as an npm owner with publishing rights and 2FA. Run `npm login` when `npm whoami` fails or shows the wrong account.

## Build and publish

Set the four values at the top for the selected package, then run this Bash block from the repository root. It checks and builds before it changes the version, then restores the manifest and the lockfile on success or failure.

```bash
(
  set -e
  PACKAGE=alignfirst
  VERSION=0.11.0-preview.topics.0
  TAG=preview
  MANIFEST=packages/alignfirst/package.json

  test -z "$(git status --porcelain)" || {
    echo "Commit or set aside worktree changes first."
    exit 1
  }
  case "$TAG" in
    preview|preview-*) ;;
    *) echo "Use preview or preview-<topic>."; exit 1 ;;
  esac

  LATEST_BEFORE=$(npm view "$PACKAGE@latest" version)
  npm view "$PACKAGE" dist-tags --json

  npm ci
  npm run clear
  npm run build
  npm run lint
  npm test

  trap 'git restore -- "$MANIFEST" package-lock.json' EXIT
  npm version "$VERSION" --no-git-tag-version --ignore-scripts --workspace "$PACKAGE"
  npm pkg delete scripts --workspace "$PACKAGE"
  npm run release:smoke
  npm publish --workspace "$PACKAGE" --tag "$TAG" --dry-run

  # Inspect the package contents above. Publishing may open a browser for 2FA.
  read -r -p "Publish $PACKAGE@$VERSION under $TAG? Type yes: " CONFIRM
  test "$CONFIRM" = yes
  npm publish --workspace "$PACKAGE" --tag "$TAG"

  npm view "$PACKAGE" dist-tags --json
  echo "latest before publish: $LATEST_BEFORE"
)
git status --short
```

`release:smoke` installs the tarballs of `docmap`, `workspace` and `alignfirst` together, and `pi-jobs` alone. It does not check that their registry dependencies exist. Another package needs its own installation check. `npm test` runs only the light OpenClaw unit suites: for an OpenClaw package, also run the relevant parts of `npm run test:openclaw`.

Confirm that the tag points to the new version and that `latest` is unchanged. Registry metadata can lag for several minutes: retry the lookup before treating a missing version as a failed publish. When a stable release ran meanwhile, compare with that release rather than reverting its tag.

When the block is interrupted before its cleanup, restore the temporary files. The subshell does not keep `MANIFEST`, so set it again:

```bash
MANIFEST=packages/alignfirst/package.json # The path selected for publishing.
git restore -- "$MANIFEST" package-lock.json
```

Run no `changeset` command in this procedure. The preview version is never committed, so the release workflow keeps comparing the stable manifests of `main` with npm.

## Test the published package

Test an exact version. Without the installed CLI, run it through `npx`, outside this monorepo:

```bash
npx -y alignfirst@0.11.0-preview.topics.0 --version
```

A package runner that launches a prerelease keeps it, even with an installed CLI that redirects runner calls to the store.

With the installed CLI, set `cliVersion` to the preview version, in a project or for the machine. The store fetches the preview on first use. `alignfirst setup guide pin` describes the pins.

A `cliVersion` pin to another version blocks a preview launched through `npx`. Test in a project without a pin, or set the pin to the preview.

## End the test

Remove the `cliVersion` pins and restore the dependency pins changed for the test. The default release then runs again.

Merge the feature and its changeset through the normal release process. CI publishes the next stable version: the preview tarball is never promoted to `latest`.
