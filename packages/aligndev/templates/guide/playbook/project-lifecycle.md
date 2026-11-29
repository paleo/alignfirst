# Runbook: Project lifecycle

Use this procedure to create a project, onboard a repository, or physically remove a project. Project-workspace creation and cleanup follow `{{GUIDE}} project-workspace-setup` and `{{GUIDE}} workspace-cleanup`.

## Constraints and scan root

Allowed parent directories, projects root, port bounds, and remote defaults come from the assistant's instructions and configured `projectsRoot`. Use unambiguous values from instructions, the request, or earlier messages in the session. Ask the user when a destination, port requirement, or policy remains unknown, or when instructions require confirmation or named-role approval before acting. When instructions permit the action and the user already said to proceed, continue without asking another person. `{{ALIGNDEV}} guide project` is the reference for the inventory commands used below.

{{#openclaw}}
`{{ALIGNDEV}} project` scans `{{PROJECTS_ROOT}}` by default. Omit `--root` when `{{PROJECTS_ROOT}}` covers the target; pass `--root <dir>` only for a target outside `{{PROJECTS_ROOT}}`.
{{/openclaw}}
{{#codingAgent}}
{{PROJECTS_ROOT_SETTING}} Pass `--root <dir>` (the instructed projects directory when one covers the target, else the project's parent directory, since `project` scans child directories) to every `{{ALIGNDEV}} project` command (`free-ports`, `doctor`, `list`, `status`, including `doctor` calls delegated to the agent) whenever `projectsRoot` is unset or does not cover the target.
{{/codingAgent}}

## Create a project

Creation may begin with a proposed PROJECT and no PROJECT_PATH.

Project creation is bootstrap work, not an AlignFirst protocol. Through the initial commit, every delegation to the agent uses a fresh session with a plain message. Never pass `--protocol`, even when `.plans/` exists or the bootstrap resembles development work.

Before creating a directory, run `{{ALIGNFIRST}} setup guide assistant-project` and read it. Use it throughout the bootstrap.

Before any filesystem, Git, port-allocation, plan, or delegation effect, settle the project name, allowed parent directory, stack, and port requirements (including that no ports are needed) from the conversation or unambiguous instructions, and honor any instruction requiring confirmation before creating a project. If any value or required confirmation is missing, ask once for everything missing and end the turn. For a new Node.js project whose user did not name an exact version, use the environment's current Node major for the version declaration without asking separately.

1. Settle the stack, allowed parent directory, project name, and port requirements from the conversation and assistant instructions.
2. Create the main-worktree directory under the selected parent directory and initialize its Git repository on `main`.
3. Once the directory contains its `.git` directory, retain the canonical path as PROJECT_PATH. When the project declares ports, run `{{ALIGNDEV}} project free-ports --size <port names × concurrent workspaces> --within <first>..<last>` (passing `--root` only when required by "Constraints and scan root") and retain the block; preparation through the setup guide writes it into `devServer.ports` in the selected `alignfirst.json` or `.jsonc`. Report the manifest path and block.
{{#thread}}
4. Complete `{{GUIDE}} work-files-setup` with the approved bootstrap scope, then run `{{ALIGNFIRST}} sync`. With an external ticket, run `{{ALIGNFIRST}} ticket {TICKET_ID} --next request.md` and append FILE_NAME to TICKET_DIR, exactly as printed, to get the path. Otherwise run `{{ALIGNFIRST}} ticket --side`; TICKET_ID is the reported `side-N`, and the path is `{TICKET_DIR}A1-request.md`. Write the complete creation request there from the starter and every later human message that supplied the gate's values. Record the project name, selected parent, stack, port requirements, and requested stopping point; never copy only the starter's task line. Then run `{{ALIGNFIRST}} sync`. You choose the identifier and write the request; the agent does neither. A later plans setup migrates this content when it replaces the directory with a symlink.
{{/thread}}
{{#conversation}}
4. From PROJECT_PATH, complete `{{GUIDE}} work-files-setup` with the approved bootstrap scope, then run `{{ALIGNFIRST}} sync`. With an external ticket, run `{{ALIGNFIRST}} ticket {TICKET_ID} --next request.md` from PROJECT_PATH and append FILE_NAME to TICKET_DIR, exactly as printed, to get the path. Otherwise run `{{ALIGNFIRST}} ticket --side` from PROJECT_PATH; TICKET_ID is the reported `side-N`, and the path is `{TICKET_DIR}A1-request.md`. Write the complete creation request there from this conversation, including every message that supplied the settled values. Record the project name, selected parent, stack, port requirements, and requested stopping point. Then run `{{ALIGNFIRST}} sync` from PROJECT_PATH. You choose the identifier and write the request; the agent does neither. A later plans setup migrates this content when it replaces the directory with a symlink.
{{/conversation}}
{{#thread}}
5. Before delegating the bootstrap, run `{{GUIDE}} code`. On a takeover turn, apply the pre-delegation race checkpoint in the playbook (`{{GUIDE}}`) immediately before `{{ALIGNDEV}} code new`. Then bootstrap directly from PROJECT_PATH through `{{ALIGNDEV}} code new --message`, with no protocol. Instruct it to run `{{ALIGNFIRST}} setup guide assistant-project` and follow it, prepare the assistant guide and the merged configuration with effective plans and selected runtime storage, then run `{{ALIGNDEV}} project doctor` before `{{ALIGNFIRST}} workspace setup`. Only project runtime needs ignored/untracked `.local-wt/`. Stop on unhealthy inventory. Recipes are optional; defaults are protocol-ready. Document separate install/build/test commands.
{{/thread}}
{{#conversation}}
5. Run `{{GUIDE}} code` when this session has not read it yet. Then bootstrap directly from PROJECT_PATH through `{{ALIGNDEV}} code new --message`, with no protocol. Instruct the agent to run `{{ALIGNFIRST}} setup guide assistant-project` and follow it, prepare the assistant guide and the merged configuration with effective plans and selected runtime storage, then run `{{ALIGNDEV}} project doctor` (with `--root` when required by "Constraints and scan root") before `{{ALIGNFIRST}} workspace setup`. Only project runtime needs ignored/untracked `.local-wt/`. Stop on unhealthy inventory. Recipes are optional; defaults are protocol-ready. Document separate install/build/test commands.
{{/conversation}}
6. Verify the project against the contract of `{{ALIGNFIRST}} setup guide assistant-project`, run `{{ALIGNFIRST}} sync` from PROJECT_PATH, and make its initial commit on `main` in PROJECT_PATH without asking for confirmation.
7. When a remote destination is known from the request, environment, or assistant instructions, configure it in PROJECT_PATH when needed and push `main` without asking for confirmation. When no destination is known, or the user requested a local-only project, leave the committed project local and report that no remote was configured.
8. After that commit and push when applicable, return to the normal working-session flow. Every subsequent branch change uses a linked project workspace.

The direct main-worktree bootstrap is the creation exception. It ends with the initial commit and the push when a remote destination is known. If the user then requests more changes without a ticket, return to the working-session flow: reserve `side-N`, create a linked workspace, and delegate from it.

## Onboard a repository

Onboarding prepares either a repository URL to clone or an existing local repository. Like creation, onboarding is bootstrap work: before the project is prepared, every delegation to the agent uses a fresh session with a plain message, never a protocol.

### Step 1 — Locate or clone, and inspect

Before any in-repository change:

1. For a repository URL not yet cloned locally, select the parent directory from unambiguous instructions or configured `projectsRoot` (ask the user when several qualify or none is known), clone the repository there, retain the clone's directory name as PROJECT and canonical path as PROJECT_PATH, and install dependencies and build as needed following its README.
2. For an existing local repository, retain its main worktree as PROJECT_PATH and directory name as PROJECT. Unless keeping the repository untouched through a companion, verify that the main worktree is clean and on its default branch; stop and report if it is dirty or on another branch.
3. Run `{{ALIGNFIRST}} config --json` and `{{ALIGNFIRST}} assistant-instructions` from PROJECT_PATH. When the selected configuration declares ports, run `{{ALIGNDEV}} project free-ports --size <port names × concurrent workspaces> --within <first>..<last>` (passing `--root` when required by "Constraints and scan root") and retain the block; preparation through the setup guide writes it into `devServer.ports` in the selected `alignfirst.json` or `.jsonc`.

### Step 2 — Check the AlignDev contract

The contract is the one `{{ALIGNFIRST}} setup guide assistant-project` lists: project context, usable work files outside the project's tracked tree, documentation, runtime commands, and an assistant guide. The workspace manifest is optional. Using the `{{ALIGNFIRST}} config --json` and `{{ALIGNFIRST}} assistant-instructions` check from PROJECT_PATH, the project is already prepared when `locations.assistantInstructionsFile` exists, `assistant-instructions` succeeds, and `{{GUIDE}} work-files-setup` passes without preparation: return to the normal working-session flow for the user's request. Otherwise, continue to Step 3.

### Step 3 — Confirm the preparation mode

When the user wants the repository untouched, follow "Prepare through the companion" below instead of Steps 3 to 5.

Otherwise select the planned in-repository mode:

- **Setup branch and pull request** (default when the repository has a remote): create `{TICKET_ID}/alignfirst-setup` in PROJECT_PATH, have the agent commit and open a pull request, and wait for its merge before resuming the original request.
- **Direct default-branch setup** (default when the repository has no remote, or when the user chooses it): prepare and commit directly on the clean default branch in PROJECT_PATH (pushing when a remote exists), with no setup branch or pull request.

End the turn on a message that explains the planned procedure, notes that the user may choose direct default-branch setup or companion-only setup instead, asks for explicit approval, and asks whether `.plans` uses a shared work-files repository (and its URL or local clone path if so; otherwise `.plans` stays a plain directory). Wait for explicit approval.

### Step 4 — Prepare the project

On approval:

1. For an existing local repository, re-verify that PROJECT_PATH is clean and on its default branch; stop and report if not. Complete `{{GUIDE}} work-files-setup` from PROJECT_PATH under the approved preparation, then run `{{ALIGNFIRST}} sync` from PROJECT_PATH. Run `{{ALIGNFIRST}} ticket --side` from PROJECT_PATH, write `{TICKET_DIR}A1-request.md` with the recorded request, then run `{{ALIGNFIRST}} sync` from PROJECT_PATH.
2. In setup-branch mode, create `{TICKET_ID}/alignfirst-setup` in PROJECT_PATH. In direct default-branch mode, stay on the clean default branch in PROJECT_PATH.
{{#thread}}
3. Run `{{GUIDE}} code`. On a takeover turn, apply the pre-delegation race checkpoint in the playbook (`{{GUIDE}}`) immediately before `{{ALIGNDEV}} code new`. From PROJECT_PATH, delegate the preparation to the agent without a protocol: run `{{ALIGNFIRST}} setup guide assistant-project` and follow it to prepare the repository for an assistant, with the user's work-files repository decision and its URL or local path. It must prepare the assistant guide and merged `alignfirst.json` with effective plans and selected runtime storage (ignored/untracked `.local-wt/` only for project runtime), then run `{{ALIGNDEV}} project doctor` before `{{ALIGNFIRST}} workspace setup`, stopping on unhealthy inventory.
{{/thread}}
{{#conversation}}
3. Run `{{GUIDE}} code` when this session has not read it yet. From PROJECT_PATH, delegate the preparation to the agent without a protocol: run `{{ALIGNFIRST}} setup guide assistant-project` and follow it to prepare the repository for an assistant, with the user's work-files repository decision and its URL or local path. It must prepare the assistant guide and merged `alignfirst.json` with effective plans and selected runtime storage (ignored/untracked `.local-wt/` only for project runtime), then run `{{ALIGNDEV}} project doctor` (with `--root` when required by "Constraints and scan root") before `{{ALIGNFIRST}} workspace setup`, stopping on unhealthy inventory.
{{/conversation}}
4. In setup-branch mode, have the agent commit, push `{TICKET_ID}/alignfirst-setup`, and create a pull request (the setup guide's rule against pushing addresses a human's laptop session, not this procedure). End the turn on the PR link and state that work resumes once the PR is merged.
5. In direct default-branch mode, have the agent commit on the default branch (and push when a remote exists), then continue directly to Step 5 on the default branch.

### Step 5 — Finalize on the default branch

In setup-branch mode, once the user reports the merge or you observe it while checking the PR, switch PROJECT_PATH back to the default branch, pull, delete the local setup branch, and install dependencies or rebuild where the incoming changes require it. In direct default-branch mode, stay on the committed default branch in PROJECT_PATH. Then:

{{#openclaw}}
1. When the user chose a shared work-files repository, use a supplied local clone path or clone it under `{{PROJECTS_ROOT}}` when none exists there, then run `{{ALIGNFIRST}} plans setup <clone-path>` from PROJECT_PATH. Otherwise keep the prepared plans. Verify with `{{GUIDE}} work-files-setup` from PROJECT_PATH.
{{/openclaw}}
{{#codingAgent}}
1. When the user chose a shared work-files repository, use a supplied local clone path, else clone it under configured `projectsRoot` or the parent directory settled from instructions or with the user (ask when unknown), then run `{{ALIGNFIRST}} plans setup <clone-path>` from PROJECT_PATH. Otherwise keep the prepared plans. Verify with `{{GUIDE}} work-files-setup` from PROJECT_PATH.
{{/codingAgent}}
2. Run `{{ALIGNDEV}} project doctor` (with `--root` when required by "Constraints and scan root"). Stop when the inventory is unhealthy.
3. Prepare effective plans and selected runtime storage (ignored/untracked `.local-wt/` only for project runtime), then run `{{ALIGNFIRST}} workspace setup` on the default branch in PROJECT_PATH. Delegate any separately required install/build/test work.
4. Continue with the normal working-session flow for the original request through `{{GUIDE}} project-workspace-setup`.

### Prepare through the companion

The preparation targets the project's companion directory. It writes nothing in the repository and creates no branch, commit, or pull request.

1. Run `{{ALIGNFIRST}} companion register` from PROJECT_PATH. It keeps an existing registration and profile selection.
2. Complete `{{GUIDE}} work-files-setup` from PROJECT_PATH, starting at section 3: the Step 3 approval authorizes it, even when existing project plans are usable. It selects companion plans and leaves the existing work files in place without copying them.
3. Reread `{{ALIGNFIRST}} config --json` from PROJECT_PATH. Verify that `.plans` and every item to write resolve inside `companion.dir`. Missing `locations.alignfirst` must have a companion destination. `locations.assistantInstructionsFile` names the assistant guide to create: verify its companion destination before creating the file. If an explicit item selection points a required write into the project, stop and resolve that selection with the user.
4. Unless the user already said, ask whether `.plans` uses a shared work-files repository, and for its URL or local clone path if so. Wait for the answer.
{{#openclaw}}
5. When the user chose a shared work-files repository, use a supplied local clone path or clone it under `{{PROJECTS_ROOT}}` when none exists there.
{{/openclaw}}
{{#codingAgent}}
5. When the user chose a shared work-files repository, use a supplied local clone path, else clone it under configured `projectsRoot` or the parent directory settled from instructions or with the user (ask when unknown).
{{/codingAgent}}
6. Run `{{GUIDE}} code` when this session has not read it yet. From PROJECT_PATH, delegate the preparation to the agent without a protocol: run `{{ALIGNFIRST}} setup guide companion` and follow it for an assistant, with the work-files clone path when there is one.
7. Run `{{ALIGNDEV}} project doctor` (with `--root` when required by "Constraints and scan root"). Stop when the inventory is unhealthy.
8. Continue with the normal working-session flow for the original request through `{{GUIDE}} project-workspace-setup`.

## Remove a project

{{#thread}}
Removal requires the listed PROJECT_PATH selected before the thread opened or supplied by the user.
{{/thread}}
{{#conversation}}
Removal uses PROJECT_PATH supplied by the user or resolved from the inventory; confirm the exact paths in Step 3 before removing anything.
{{/conversation}}

Before any unregistration, teardown, or deletion, check whether this session's working directory lies inside PROJECT_PATH or any of the project's worktrees. If it does, refuse removal and tell the user to run it from a session outside that project.

1. Refresh `{{ALIGNDEV}} project list --json` and resolve the listed project at PROJECT_PATH, passing `--root` on `list` and `status` when required by "Constraints and scan root". Run `{{ALIGNDEV}} project status <PROJECT_PATH>` and retain its companion directory when it reports one. Run `{{ALIGNFIRST}} assistant-instructions` and read `{{ALIGNFIRST}} workspace --guide` deliberately from PROJECT_PATH for main's instructions.
2. List every linked worktree with its exact absolute path, through `{{ALIGNFIRST}} workspace list --json` from PROJECT_PATH. Add the exact PROJECT_PATH for the main worktree. Refuse removal if this session's working directory lies inside any of those paths. Check every worktree, the main one included, for staged, unstaged, or untracked unignored changes. A dirty worktree stops the removal before anything is unregistered or deleted, and so does a missing or locked registration until it is resolved.
3. Show the user the complete linked-worktree path list and the main-worktree path. When the project status reports a companion directory, show it too and ask whether to keep or delete it. Wait for explicit confirmation of those exact paths, and for the answer about the companion directory.
4. Remove each confirmed linked workspace with `{{ALIGNFIRST}} workspace remove <exact-path>` yourself. For externally owned worktrees, run `{{ALIGNFIRST}} workspace teardown <exact-path>` and wait for their owner to delete them. No coding launch or plans preparation is needed for that. Stop immediately if any removal fails; keep the main worktree intact. After linked cleanup succeeds, run `{{ALIGNFIRST}} workspace teardown <PROJECT_PATH>` before unregistering the companion or deleting main. A teardown failure also stops removal and retains all remaining paths/state.
5. When the project status reports a companion, run `{{ALIGNFIRST}} companion unregister` from PROJECT_PATH. It removes the registry entry and keeps the companion directory. Add `--remove-dir --force` when the user chose to delete the companion directory.
6. Recheck that the main worktree is clean, then remove only the confirmed main-worktree directory at PROJECT_PATH.
7. Refresh `{{ALIGNDEV}} project list --json` (with `--root` when required by "Constraints and scan root"): the path must be absent from `projects`. Report any remaining workspace or filesystem discrepancy, and name the companion directory when it was kept.

Apply the assistant's and the project's constraints throughout the sequence.
