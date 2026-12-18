---
title: Releasing
summary: How the packages reach npm from CI, with trusted publishing and provenance.
read_when:
  - releasing packages to npm
  - adding, renaming or retiring a package
  - changing the release workflow, the required checks or the npm publishing access
---

# Releasing

Stable releases publish from GitHub Actions through npm trusted publishing (OIDC), without an npm token. A preview from a feature branch follows [Publishing Preview Versions](publishing-previews.md).

## Flow

The jobs live in `.github/workflows/release.yml`.

| Stage | Waits for | Does |
| --- | --- | --- |
| Feature PR | A review | Carries a [changeset](writing-a-changeset.md). It is squash-merged into `main`. |
| `version` job | A push to `main` | Opens or updates the **release: version packages** PR, which applies the pending changesets. |
| Version Packages PR | **Approve and run**, then a merge | Its CI passes without building; see [Required checks](#required-checks). The merge pushes the new versions to `main`. |
| `check` job | A push to `main` | Lists the versions absent from the registry (`scripts/release-pending.mjs`). |
| `publish` job | A pending version, then one approval in the `release` environment | Runs `npm run ci:publish`, which checks the packages and runs `changeset publish`. Pushes the tags and creates the GitHub releases. |
| `verify` job | The 15-minute timer of the `verify` environment | Installs the published versions and requires a valid signature and a provenance attestation for each. |

The `version` job pushes the PR branch, `changeset-release/main`, with the default `GITHUB_TOKEN`. This is why the CI run of that PR waits for a click on **Approve and run**.

A push that publishes nothing, such as a feature merge, leaves `check` with no pending version, so no approval is requested.

npm attaches provenance only when the repository and the package are both public and no `provenance` config overrides the default. When a condition fails, npm logs it at verbose level and the publish stays green. The `verify` job guards against that.

The `publish` job installs npm `12.2.0`, which supports trusted publishing. npm 12 blocks the lifecycle scripts of dependencies by default, and `allowScripts` in the root manifest approves the reviewed ones per version. Locally, run that npm with `npx --yes --package=npm@12.2.0 npm <command>` rather than upgrading a global installation.

## Required checks

The ruleset `main` requires the checks `test (24)`, `test (26)` and `node-22`. On the Version Packages PR, these jobs skip every step and pass. The comment at the top of `.github/workflows/ci.yml` gives the rule for a new step.

## Verifying provenance

In any project that depends on these packages:

```bash
npm audit signatures
```

Each package must report a verified registry signature and a verified attestation. The attestation links the tarball to the `main` commit and the workflow run that built it.

The command exits 0 when a package has no attestation at all. To check that one exists, read it:

```bash
npm view <package>@<version> dist.attestations.provenance.predicateType
```

## Trusted-publisher bindings

Each package is bound to the repository `paleo/alignfirst`, the workflow `release.yml` and the environment `release`. Renaming the workflow file or the environment breaks every binding. Inspect or remove a binding as the package owner:

```bash
npm trust list <package>
npm trust revoke <package>
```

## Adding a package name

A trusted publisher binds to an existing package, so a name the registry has never seen cannot publish from CI. Bootstrap it by hand, as the npm owner, on the commit that introduces the name, before that commit reaches `main`.

1. Publish the current version of every unpublished name. `changeset publish` skips the names the registry already serves. `npm pkg delete` rewrites the manifests, so restore them afterwards:

   ```bash
   npm run clear && npm run build && npm run lint && npm run test
   npm pkg delete scripts --workspaces
   npx changeset publish
   git checkout -- package.json packages/*/package.json
   ```

   These tarballs carry no provenance. Deprecate each one, so that consumers first see the release CI publishes:

   ```bash
   npm deprecate <package>@<bootstrap-version> "Bootstrap publish, use <next-version> or later"
   ```

   npm prefers a deprecated version whose `engines` accepts the running Node over a newer version whose `engines` rejects it. On a Node below the `engines.node` floor, `npx` then runs the bootstrap tarball. Keep the `engines.node` floor of each package as low as its code allows.

2. Register the trusted publisher and require 2FA for the new name. Use npm CLI 11.19 or later: earlier CLIs omit the `permissions` field the registry requires, and fail with `400 Bad Request`.

   ```bash
   for pkg in <package>; do
     npm trust github "$pkg" --repo paleo/alignfirst --file release.yml --env release --allow-publish
     npm access set mfa=publish "$pkg"
   done
   npm trust list <package>   # spot-check
   ```

   To register every package again, such as after renaming the workflow, loop over `$(npm query .workspace | node -p 'JSON.parse(require("fs").readFileSync(0)).map((p) => p.name).join(" ")')`.

3. When the new name replaces an older one, deprecate the older one:

   ```bash
   npm deprecate <old-package> "Renamed to <package>"
   ```

Once the bootstrap commit reaches `main`, `check` reports nothing pending. The first release CI asks to approve is the next Version Packages PR.

## Retiring a package

A package merged into another ends with an npm deprecation.

1. When its users need an upgrade notice, publish a final release that holds only a dependency-free bin. The bin prints the notice and exits 1, whatever the arguments. Its manifest has no `dependencies` and no `engines`. npm thus resolves it on every Node, also once deprecated, and never falls back to an older version such as a bootstrap tarball.
2. Once that release is published, an owner deprecates the package:

   ```bash
   npm deprecate <package> "Merged into <target-package>"
   ```

3. The package leaves the workspace. Its published versions stay on npm.

## Owner setup

A fresh repository needs this setup once. It requires the owner's npm account and the admin rights on the repository.

1. Create the `release` environment with a required reviewer and deployments restricted to `main`. Self-review stays allowed, so the owner approves their own releases:

   ```bash
   gh api -X PUT repos/paleo/alignfirst/environments/release --input - <<'JSON'
   {
     "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true },
     "reviewers": [{ "type": "User", "id": 5991775 }]
   }
   JSON
   gh api -X POST repos/paleo/alignfirst/environments/release/deployment-branch-policies -f name=main
   ```

2. Create the `verify` environment. It carries the wait timer only:

   ```bash
   gh api -X PUT repos/paleo/alignfirst/environments/verify -F wait_timer=15
   ```

3. Enable **Allow GitHub Actions to create and approve pull requests** in Settings → Actions → General → Workflow permissions. The `version` job needs it to open the Version Packages PR with the default `GITHUB_TOKEN`.

## Two-factor authentication and tokens

Every package requires 2FA and disallows tokens. Trusted publishing satisfies the 2FA requirement, so the OIDC flow is unaffected. [Adding a package name](#adding-a-package-name) applies the setting to each new name with `npm access set mfa=publish`.

In the npmjs.com UI, `mfa=publish` is the option "Require two-factor authentication and disallow bypass 2fa tokens (recommended)".

The command prints nothing on success, and the setting cannot be read back: `GET /-/package/<pkg>/access` returns `405`. To check it, use Settings → Publishing access on npmjs.com.
