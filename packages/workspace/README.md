# @alignfirst/workspace

The TypeScript kernel behind `alignfirst workspace` and `alignfirst dev`. It prepares isolated Git worktrees and optionally manages named ports, run files, project commands and dev services. Consumers use the AlignFirst CLI; they need no JavaScript wrapper, local kernel dependency or `package.json`.

## Use

```sh
npx -y alignfirst workspace --guide
npx -y alignfirst workspace setup -c feat/42 --from main
npx -y alignfirst workspace list --json
npx -y alignfirst dev setup
npx -y alignfirst dev
npx -y alignfirst dev down
npx -y alignfirst workspace teardown
npx -y alignfirst workspace remove ../project-feat-42
```

Ordinary `bunx alignfirst` honors the Node bin shebang when Node is installed and runs on Bun when Node is absent. For explicit Bun execution, use `bunx --bun alignfirst`. The kernel runtime does not change project command toolchains. Python monorepos, Rust and Node projects use the same manifest and script ABI, including per-command cwd/env.

## Baseline and manifest

Before setup, prepare usable effective plans, untracked by the product repository, and selected runtime storage. Project-local runtime lives in `.data`: the kernel owns `.data/logs/` and `.data/workspace-registry/`, which must be ignored and untracked, and the project owns the rest, including tracked or seeded files. A single `.data` ignore rule covers both owned subfolders, including a linked worktree's registry link. A clone that still holds `.local-wt/workspace-registry` stays on `.local-wt` until upgraded with `alignfirst setup guide upgrade-data-dir`. Companion runtime uses `<companion>/.data/workspace-registry` and `<companion>/.data/worktrees/<id>`, and creates no checkout directory or runtime links. Project-local plans must exist and be ignored; companion plans resolve directly. Linked worktrees share main's effective plans and usable untracked `.local` when present. Tracked `.local` remains branch-local. Setup never provisions missing plans or changes companion selection.

Without a manifest, readiness is synchronous and protocol-ready. No install/build, application seeding, ports or services are implied. `--full` and dev startup require declared services.

One selected `alignfirst.json` or `.jsonc` holds `schemaVersion: 1`, optional URI-valued `$schema`, nested `conventions`, `plans`, the deprecated `assistantInstructionsFile`, `workspace` and `devServer`. Project-selected recipes are branch-local; companions may supply the complete document. Sections never merge across sources. JSON is strict; JSONC allows comments/trailing commas. Ambiguity, unknown properties and unsupported schemas fail without fallback. The sole project range is `devServer.ports`.

Commands/scripts own stack-specific preparation, pure idempotent transformations, summaries and cleanup. `ALIGNFIRST_WORKSPACE_CONTEXT` supplies phase-limited JSON while stdin remains available for transformations. Every phase includes absolute `runtimeDir`, with optional `configurationDir` and `companionDir`. Spawn services use log-regex readiness and may opt into `error: { preset: "node" }` startup heuristics; a custom log expression combines with the preset using OR. Command services own their readiness. The per-repository environment cap accepts a number or `{ env, default }`; zero/omission means unlimited. Only real startup resolves invocation overrides; no dotenv is loaded. Managed environments require a spawn process. See the [workspace setup topic](https://github.com/paleo/alignfirst/blob/main/packages/alignfirst/templates/setup/topics/workspace.md) for the complete manifest, interpolation restrictions, Python examples and ABI.

## Ownership and recovery

External tools run setup inside their checkout, then teardown before their own deletion. `dev down` stops; teardown also purges and releases identity/ports while retaining files and Git state. Remove adds protected Git deletion and preserves branches, then deletes only verified target runtime. Listing retains orphan identities; explicit prune cleans resources and runtime, including runtime-only orphans after teardown and external Git deletion. Companion mode uses one direct shared registry and separate path-derived runtime directories. Placement changes require cleanup under the old selection; there is no placement-history recovery.

Existing targets use their current recipe. Missing manifest-backed targets run main's purge recipe when declared, selecting resources by recorded name/labels or durable sidecars. Without one, cleanup releases the target without purge and reports it on the diagnostic stream (stderr in the CLI). Failed stop/purge retains retry state after PIDs exit and prevents replacement startup. Force never bypasses protected paths or failed cleanup.

Workspace storage is version 4 with storage ownership, required merged-family recipe provenance and external runtime owners; dev/startup storage remains version 1. Old/unknown state is rejected before mutation. Existing wrappers, settings or slot registries require [the clean-break upgrade runbook](https://github.com/paleo/alignfirst/blob/main/docs/upgrading-multi-stack-workspaces.md), including all-worktree resource accounting. Never delete registry files instead of cleaning resources.

The complete editor schema ships with AlignFirst. Future breaking majors use sequential in-memory conversion retained through the CLI major, without rewriting committed files.

## Maintainer checks

From the repository root, run the complete `npm run build`, then `npm run test:integration --workspace @alignfirst/workspace`. Filtered integration files require the same build. Preflight checks provisioning only; rebuild after source changes. Integration files run in parallel; each file allocates ports from its own 10-port block from 47100.

For kernel internals and accepted limitations, see [Workspace Architecture](https://github.com/paleo/alignfirst/blob/main/docs/workspace-architecture.md).
