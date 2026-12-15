---
title: Companion Directories
summary: Logical file-family selection, the companion registry and the workspace-aware configuration report shared by AlignFirst and its assistant commands.
read_when:
  - changing project or companion configuration discovery
  - changing alignfirst config --json or its in-process readers
  - debugging effective work files or a separate session tree
  - preparing a companion-backed project for workspace use
---

# Companion Directories

A companion holds selected AlignFirst files outside a product repository. Protocols and Docmap can leave repository files untouched. Workspace runtime can also live in the companion. Project-local shared directories and user commands retain their normal write behavior; companion placement is not a write sandbox. See `npx -y alignfirst setup guide companion` for the user-facing procedure and [the upgrade runbook](upgrading-multi-stack-workspaces.md) for retired settings.

## Registry and matching

`~/.alignfirst/companions/registry.json` is a fixed path, with no environment override. A symlink at `~/.alignfirst/companions` can relocate the registry and relative companion directories together.

```json
{
  "projects": {
    "~/projects/team-app": {
      "dir": "projects_team-app",
      "items": { "alignfirst": "companion", ".plans": "project", "_sessions": "companion" },
      "assistant": { "profile": "claude-work" }
    }
  }
}
```

Keys identify real main-worktree paths, absolute or `~/`. Linked worktrees share the main selection; arbitrary parent directories and Git remotes do not select projects. Existing paths compare by real path, absent ones by resolved path. Bare/non-Git directories have no companion match.

An entry requires `dir`, `assistant`, or both. A relative dir resolves against the real companions directory; `~/` uses real home; absolute values remain absolute. `~` alone and `~otheruser` are invalid. A profile-only entry relocates no files and creates no companion/session tree. The registry validates a nonblank profile; `alignfirst code` owns named-profile resolution.

The registry tolerates unknown/obsolete properties with value-free stderr warnings, redacting dynamic project keys. Reads never rewrite it. Register/unregister preserve raw unknown fields and unrelated entries. Unreadable/malformed/invalid recognized registry data fails layout resolution. The obsolete `paths`/`root` layouts and filename-key selection require manual conversion; they supply no fallback semantics. The former keys `aligndev` and `items._aligndev` still read, silently, as `assistant` and `items._sessions`; the new key wins when both are present. A write renames the former keys of the entry it writes and leaves the other entries untouched. `--item _aligndev=…` is refused with a message naming `_sessions`. This compatibility ends with version 1.

`companion register` refuses home/companions roots and unsafe project/other-companion overlaps. It retains existing profile selection. Without `--create-dir`, a missing companion is reported rather than created. Explicit `--dir` cannot redirect an existing registration silently. A selection that moves the workspace storage requires the current storage to hold no resources, under the same rule as unregister; register holds that storage's runtime lock until the registry write. Unregister removes dir/items/defaultLocation while preserving profile selection and unrelated raw properties. A transient `removalClaim: { pid, token }` serializes admission against workspace setup/start. It lives in this registry, outside the removable directory. Live claims never expire by age; a dead claim can be recovered after fresh state inspection. The companion-registry lock is never held while acquiring a runtime lock; only register nests it inside one. Unregister refuses active/failed resources, live preparation/startup/deletion ownership and incomplete disposal, including force. This also protects companion cleanup recipes when runtime is project-local. Clean retained logs/data may remain; plain unregister reports their absolute paths and that automatic discovery is being removed. Authorized directory deletion runs before registration removal, outside locks; failure retains selection for retry. Doctor reports unmatched keys, shared/nested companions and missing explicitly selected items.

Companion-registry writers publish a complete ownership token atomically and wait up to ten seconds for normal lock release. An abandoned or incomplete `registry.json.lock` is preserved and causes a timeout, regardless of its age or recorded PID. Explicit recovery requires first quiescing every process that can write or wait on this companion registry, including paused publishers and older CLI binaries. A dead recorded PID alone is insufficient. Only then may an operator remove the abandoned lock and retry. This policy applies to the companion-registry lock; workspace runtime locks retain their separate recovery rules.

## Logical items and resolution

The logical items are `alignfirst`, `.alignfirst-instructions`, `assistantInstructionsFile`, `workspaceRuntime`, `docs`, `.plans` and `_sessions`. Ordinary settings are project/companion/auto; `_sessions` accepts companion/auto only. An explicit item overrides the registration's optional `defaultLocation`; otherwise the built-in default is auto. A profile-only registration cannot set placement. The retired `DEVELOPERS.md` item has no selection semantics.

| Selection | Location |
| --- | --- |
| project | Project copy, present or absent |
| companion | Companion copy, present or absent |
| auto | Existing companion copy, else existing project copy, else companion creation destination |

Without a companion every item uses the current project root. Discovery uses the current Git worktree root even from nested cwd; non-Git project settings use caller cwd and never search arbitrary parents.

`alignfirst` selects a family first, then its actual `alignfirst.json` or `alignfirst.jsonc` filename. Both in one selected location fail rather than establish precedence. An absent family has canonical `.json` creation destination. Project settings require `schemaVersion: 1`; strict JSON/JSONC differ only in syntax. Unknown nested/fixed fields fail, unlike tolerant global settings and registry data. There is no retired `.alignfirst.json` loader or `plans.folder` alias.

## CLI version pin

`cliVersion` holds the exact `alignfirst` version required to run. It lives in the selected configuration, for one project, and in `~/.alignfirst/settings.json`, for the machine. The project pin wins, and the check reads the global file only without a project pin. That global file is the single settings document of the machine, which also holds the assistant's `code` and `project` sections and the `sync` preferences. An unknown key warns through `warnUnknownSetting`. An invalid `cliVersion` is ignored with a warning, so the check runs as without a machine pin. A file that is not valid JSON blocks every command but the diagnosis ones, before the pin check. See [Settings](assistant-architecture.md#settings).

Layout resolution has two stages, both cached on the command context. `configSelectionOf` selects the configuration file without reading it; `layoutOf` then validates it and completes the layout. `assertPinnedVersion` reads the pin raw from the selected file between the two stages, so a mismatch precedes the validation errors of a newer configuration. A selection or parse failure yields no pin and is reported later by the command. `config`, `doctor` and `setup` skip the check; `doctor` and the `setup status` report show the pins. `workspace setup`, `workspace wait`, `workspace __finalize`, `dev setup`, `dev down` and `dev __expire` skip it too. Workspace setup, cross-worktree stops and the maximum-duration watchdog launch them with the caller's CLI in the target worktree, and a fresh worktree runs them before its dependencies are installed.

The selected `alignfirst.json`/`.jsonc` contains the complete configuration: the optional `cliVersion` pin, `conventions` (ticket and Git settings), `plans`, the deprecated `assistantInstructionsFile`, `workspace` and `devServer`. Sections are never merged across sources. Workspace recipes exist only when `workspace` or `devServer` is declared; a conventions-only file uses default preparation. One packaged editor schema covers the entire document. Optional `$schema` is validated URI metadata; it is neither fetched nor used to choose runtime validation. Future breaking majors require sequential in-memory converters retained throughout the CLI major; reads never rewrite committed settings.

The assistant guide is the optional `ASSISTANTS.md`. Its logical item chooses the root. Its location is always reported; a missing file is the creation destination. `doctor` never warns about a missing guide. `alignfirst assistant context` prints project guidance from the selected configuration, then the guide's UTF-8 content in an `<assistant-instructions scope="project" file="…">` block carrying its absolute path. A missing or blank guide leaves the guidance alone. An unreadable guide fails before printing a body; reads create nothing. Only this command follows the guide's symbolic links: it refuses, before any output, a guide whose real path leaves the real root. A missing guide is checked through its deepest existing folder, so a broken link leaves it missing. Other commands keep working with such a link. The command uses the invoked worktree's configuration, including from nested cwd. Invoke from main deliberately to read main's branch version. It prints no extra agent context, Docmap or protocols.

The configuration properties `assistantInstructionsFile` and `developerInstructions` are deprecated. They still name a guide under another name: a nonblank relative path, refused at layout resolution when it leaves the root lexically. The `setup status` report lists them as a `Legacy` signal routed to `alignfirst setup guide upgrade`. The `developerInstructions` registry item and `alignfirst developer-instructions` remain deprecated aliases. Each deprecated spelling emits a `console.warn` diagnostic on stderr. When both field or item names are present, `assistantInstructionsFile` wins; an invalid new value fails rather than falling back to the old one. Normalization is in memory only, with no file rewrites. `schemaVersion` remains 1. Reports use only `assistantInstructionsFile`, including in `config`, `companion.items`, `locations` and `selectionOrigins`.

`workspaceRuntime` uses companion storage only when its effective setting is companion. Project and auto always select project storage, independently of directory existence. The `resolveWorkspaceStorage(selection, target)` seam returns canonical identities, the runtime directory name, shared `registryDir` and target-specific `runtimeDir` without creating or claiming storage. Companion storage lives in `<companion>/.data`, or `<companion>/.local-wt` while that directory holds the only registry (legacy mode). Selected-registry ownership and generation-based runtime disposal protect the external layout. Each real worktree has a collision-safe path-derived runtime directory; all share the selected absolute registry and lock domain. No checkout runtime directory or registry symlink is created in companion mode. Teardown releases resources while retaining runtime data. Remove disposes it after Git deletion; prune also finds runtime-only orphans after an external owner deletes a torn-down checkout. List/status expose nullable runtime paths and ownership state without repairing registries.

`_sessions` identifies the plans-shaped directory beneath which session files are written. Explicit companion means `<companion>/.plans`; explicit auto follows effective plans. When unset, a companion default selects companion sessions; other defaults follow effective plans. A distinct session tree has its own `_archives/`; sync/archive/restore operate independently without crossing histories. Companion sessions with auto plans are rejected because creating the session tree could silently switch plans selection. Reads create no directories; writers create selected parents. Existence uses lstat so broken links remain errors in place.

## Report and ownership

`project-layout.ts` owns parsing and resolution, cached per command. `alignfirst config --json` prints this report; the assistant commands build the same report in-process, through `readConfigReport` and `reportDirectory` (`src/commands/config.ts`):

```ts
interface ConfigReport {
  source: "project" | "companion" | null;
  config: ProjectConfig | null;
  assistant: { profile: string } | null;
  companion: {
    dir: string;
    exists: boolean;
    key: string;
    defaultLocation: ItemSetting;
    items: Record<ItemName, ItemSetting | SessionsSetting>;
  } | null;
  locations: Record<ItemName, ItemLocation>;
  selectionOrigins: Record<ItemName, "item" | "defaultLocation" | "builtin">;
  workspace: {
    location: ItemLocation;
    registryDir: string;
    runtimeDir: string;
    schemaVersion: number | null;
    portRange: { first: number; last: number } | null;
    hasDevServer: boolean;
  };
}
```

`alignfirst config --json <dir>...` reports several directories in one process, in the order given: `{ "reports": [{ path, report } | { path, error }] }`. `path` is absolute; a relative directory resolves against the working directory. `report` is the object above. A directory whose report fails yields `error` without failing the others, and the exit code stays 0. The project scan of `alignfirst project` reads the same per-directory reports.

`ItemLocation` carries an absolute `path`, `in: "project" | "companion"` and `exists`. `locations.alignfirst` and `workspace.location` identify the same selected merged file. `config` returns the full validated configuration with deprecated names normalized, including executable commands and literal environment settings. Keep credentials in environment variables or ignored files; authored literals may appear in reports and logs. Inspection executes no commands, reads no inherited environment values and creates no storage. An absent file reports canonical `.json` path, null schema/range and false dev capability; a conventions-only file reports schema version 1 with no range/services. Invalid/ambiguous/unsupported files fail rather than choose defaults. The report emits the new keys only.

Independent `assistant` profile selection is reported by config, doctor and project inventory without native agent/model resolution.

## Consumers

- **Context/conventions/tickets:** read selected settings and `.alignfirst-instructions/context.md`; display effective work-file paths, absolute when outside caller cwd. Guides append filenames to the reported ticket directory.
- **Plans/sync:** operate on effective plans and an optional separate session tree. Local directories, separately versioned shared plans and companion plans are supported. `plans setup` creates a relative link at the selected location only with its own authorization.
- **Docmap:** selected companion docs or project docs outside the caller's default `docs/` add an effective `--root` unless explicitly supplied. Explicit relative roots resolve from caller cwd. Standalone Docmap remains independent.
- **Coding launches:** run the `plans check` gate in-process before stale-session reconciliation, ticket/session writes or model discovery. Effective plans cannot be tracked by the product repository through logical/resolved aliases. Linked worktrees require main's real target and location selection. Historical status/help remain readable.
- **Child access:** `alignfirst code` creates a missing selected companion before launch. Claude Code, Codex and Antigravity normal modes pass it through `--add-dir`; Grok Build passes it only on a normal new session. Grok resumes keep their original folders. Pi retains ordinary OS access and project trust. Shared symlinks grant no permissions. A new child's prompt includes companion context when selected files exist; resumes retain native context.
- **Workspace host:** resolves plans directly without a recursive config subprocess. Setup checks readiness before Git creation and validates linked parity after sharing. Companion plans need no generated `.plans` link. Local runtime must be ignored and untracked; companion runtime needs no checkout ignore rule. Preparation publishes recipe/runtime/PID-token ownership before mutable work. Listing/cleanup do not require plans readiness, but safety metadata still validates.
- **Playbook:** preserves canonical project paths, explicit branches and selected workplaces. Both configured and default routes use `alignfirst workspace`. Work-files preparation is separately authorized before ticket reservation, capture, delegation or discussion recording. External owners use teardown before their deletion; remove never substitutes for external ownership.
- **Project inventory:** the recursive scan reports Git main worktrees as projects; work-files clones are skipped as `workFilesRepository`. Root settings outside a Git project, shared companions and range conflicts are issues. Port claims come only from validated `workspace.portRange`, whose source is the selected configuration's `devServer.ports`.

## Bootstrap and boundaries

Agents auto-read project instructions, not companion instruction files. `alignfirst code` supplies selected context to new coding children. Direct developers may opt into a global project-specific context line; companion registration alone installs none.

Before changing companion selection or runtime placement, account for resources and complete cleanup under the old selection. Manual edits can hide an arbitrary previous storage location; no global placement history discovers it. Preserve its absolute path for manual recovery. Moving a repository requires editing its main-path key with approval; remote matching and parent-directory inheritance are deliberately absent. Automatic bulk conversion and native permission-policy changes remain outside this feature.
