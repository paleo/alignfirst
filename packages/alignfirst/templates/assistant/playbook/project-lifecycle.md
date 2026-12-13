# Runbook: Project lifecycle

Use this procedure only to create a project, onboard a repository, or physically remove a project. Project-workspace creation and cleanup follow `{{GUIDE}} project-workspace-setup` and `{{GUIDE}} workspace-cleanup`.

Once PROJECT_PATH exists, run every `{{CMD}}` command of this runbook from it.

## Constraints

{{#interactive}}
The allowed parent directories and any port policy come from your instructions. Where they are silent, ask the user. When they permit the requested creation and the user explicitly says to proceed, continue without asking another person. Seek named-role approval only when they require it. `{{CMD}} assistant guide project` is the reference for the inventory commands used below.
{{/interactive}}
{{#nonInteractive}}
The allowed parent directories and any port policy come from your instructions. Where they are silent, ask through QUESTION_CHANNEL. When they permit the requested creation and the request explicitly says to proceed, continue without asking another person. Seek named-role approval only when they require it. `{{CMD}} assistant guide project` is the reference for the inventory commands used below.
{{/nonInteractive}}

## Create a project

Creation may begin with a proposed PROJECT and no PROJECT_PATH.

Project creation is bootstrap work, not an AlignFirst protocol. Through the initial commit, every delegation to the agent uses a fresh session with a plain message. Never pass `--protocol`, even when `.plans/` exists or the bootstrap resembles development work.

Before creating a directory, run `{{CMD}} setup guide assistant-project` and read it. Use it throughout the bootstrap.

{{#interactive}}
Creation has a hard user-input gate. Before any filesystem, Git, port-allocation, plan, or delegation effect, the user must have supplied or approved the project name, selected parent, stack, and port requirements, including that no ports are needed. Do not fill these values from your instructions or defaults. If any is missing, ask for all missing values and end the turn. For a new Node.js project whose user did not name an exact version, use the environment's current Node major for the version declaration; do not ask for a version separately.
{{/interactive}}
{{#nonInteractive}}
Creation has a hard user-input gate. Before any filesystem, Git, port-allocation, plan, or delegation effect, the user must have supplied or approved the project name, selected parent, stack, and port requirements, including that no ports are needed. Do not fill these values from your instructions or defaults, and do not guess them. If any is missing, ask through QUESTION_CHANNEL for all missing values. For a new Node.js project whose request names no exact version, use the environment's current Node major for the version declaration; do not ask for a version separately.
{{/nonInteractive}}

1. Settle the stack, allowed parent directory, project name, and port requirements with the user. Your instructions constrain the choices.
2. Create the main-worktree directory under the selected allowed parent. Initialize its Git repository on `main`.
3. Once the directory contains its `.git` directory, retain the canonical path as PROJECT_PATH. When the project declares ports, run `{{CMD}} project free-ports --size <port names × concurrent workspaces> --within <first>..<last>` and retain the block; preparation through the setup guide writes it into `devServer.ports` in the selected `alignfirst.json` or `.jsonc`. Report the manifest path and block.
4. Complete `{{GUIDE}} work-files-setup` with the approved bootstrap scope, then run `{{CMD}} sync`. Without an external ticket, run `{{CMD}} ticket --side`: TICKET_ID is the reported `side-N`. Capture the creation request under TICKET_ID, as "Request capture" in your working-session guide describes. Write it from every human message that supplied the gate's values, and record the project name, selected parent, stack, port requirements, and requested stopping point. You choose the identifier and write the request; the agent does neither. A later plans setup migrates this content when it replaces the directory with a symlink.
{{#ocThread}}
   The starter is one of these messages: never copy only its task line.
{{/ocThread}}
5. Before delegating the bootstrap, run `{{GUIDE}} code`. Then bootstrap directly from PROJECT_PATH through `{{CMD}} code new --message`, with no protocol. Instruct the agent to run `{{CMD}} setup guide assistant-project` and follow it, prepare the assistant guide and the merged configuration with effective plans and selected runtime storage, then run `{{CMD}} project doctor` before `{{CMD}} workspace setup`. Only project runtime needs an ignored `.data`. Stop on unhealthy inventory. Recipes are optional; defaults are protocol-ready. Document separate install/build/test commands.
{{#ocThread}}
   Apply the playbook's takeover-turn checkpoint (`{{GUIDE}}`) immediately before `{{CMD}} code new`.
{{/ocThread}}
6. Verify the project against the contract of `{{CMD}} setup guide assistant-project`, run `{{CMD}} sync`, and make its initial commit on `main` in PROJECT_PATH. Do not ask for confirmation before committing.
7. When a remote destination is known from the request, environment, or your instructions, configure it when needed and push `main`. Do not ask for confirmation before pushing. When no destination is known, or the user requested a local-only project, leave the committed project local and report that no remote was configured.
8. After that commit and push when applicable, return to the normal working-session flow. Every subsequent branch change uses a linked project workspace.

The direct main-worktree bootstrap is the creation exception. It ends with the initial commit and the push when a remote destination is known. If the user then requests more changes without a ticket, return to the working-session flow: reserve `side-N`, create a linked workspace, and delegate from it.

## Onboard a repository

The user hands you a repository to prepare: a URL to clone, or a repository already on disk. Onboarding is bootstrap work like creation. Before the project is prepared, every delegation to the agent uses a fresh session with a plain message, never a protocol.

### Step 1 — Clone and prepare

Before any discussion:

1. A repository already on disk skips this step. Select a parent directory allowed by your instructions, asking the user when several qualify or when they are silent, and clone the repository into it.
2. PROJECT_PATH is the canonical path of the repository's main worktree; PROJECT is its directory name.
3. Run `{{CMD}} assistant context` there. When the project's selected configuration declares ports, run `{{CMD}} project free-ports --size <port names × concurrent workspaces> --within <first>..<last>` and retain the block; preparation through the setup guide writes it into `devServer.ports` in the selected `alignfirst.json` or `.jsonc`.
4. Install dependencies and build as needed, following the repository's own README.

### Step 2 — Check the AlignFirst Assistant contract

The contract is the one `{{CMD}} setup guide assistant-project` lists: project context, usable work files outside the project's tracked tree, documentation, runtime commands, and an assistant guide. The workspace manifest is optional. Run `{{CMD}} config --json` and `{{CMD}} assistant context` from PROJECT_PATH. The project is prepared when `locations.assistantInstructionsFile` exists, the command succeeds, and `{{GUIDE}} work-files-setup` passes without preparation: continue with the normal working-session flow for the user's request. Otherwise, continue to Step 3.

### Step 3 — Warn and ask

When the user says the repository must stay untouched, follow "Prepare through the companion" below instead of Steps 3 to 5.

A repository without a remote gets no setup branch and no pull request: the agent commits the preparation on the default branch, and Step 5 follows without a merge to wait for.

{{#interactive}}
End the turn on a message that explains the procedure: a branch created in the main worktree, preparation commits by the agent, a pull request the user must merge, and work waiting for that merge before the original request resumes.

Ask the user to approve this procedure and whether `.plans` must be shared through a work-files repository. If yes, ask for the repository URL. If no, `.plans` stays a plain directory. Wait for explicit approval.
{{/interactive}}
{{#nonInteractive}}
Ask through QUESTION_CHANNEL for the approval of this procedure. The question explains it: a branch created in the main worktree, preparation commits by the agent, a pull request the user must merge, and work waiting for that merge before the original request resumes.

Ask in the same question whether `.plans` must be shared through a work-files repository, and for the repository URL if so. Otherwise, `.plans` stays a plain directory. Step 4 needs an explicit approval.
{{/nonInteractive}}

### Step 4 — Prepare the project on a branch

On approval, the main worktree must be clean and on its default branch: stop and report otherwise.

1. Complete `{{GUIDE}} work-files-setup` under the approved preparation, then run `{{CMD}} sync`. Run `{{CMD}} ticket --side` from PROJECT_PATH: TICKET_ID is the reported `side-N`. Capture the recorded request under it, as "Request capture" in your working-session guide describes.
2. Create `{TICKET_ID}/alignfirst-setup` in the main worktree. This setup branch is the second main-worktree exception, next to new-project bootstrap.
3. Run `{{GUIDE}} code`. From PROJECT_PATH, delegate the preparation to the agent without a protocol: run `{{CMD}} setup guide assistant-project` and follow it to prepare the repository for an assistant, with the user's work-files repository decision and its URL. It must prepare the assistant guide and merged `alignfirst.json` with effective plans and selected runtime storage (an ignored `.data` only for project runtime), then run `{{CMD}} project doctor` before `{{CMD}} workspace setup`, stopping on unhealthy inventory. Instruct the agent to commit and push the branch.
4. Have the agent create a pull request.
{{#interactive}}
5. End the turn on the PR link and state that work resumes once the PR is merged.
{{/interactive}}
{{#nonInteractive}}
5. Ask through QUESTION_CHANNEL to merge the PR, naming its link and stating that onboarding continues once it is merged. When resumed after the merge, continue at Step 5.
{{/nonInteractive}}

### Step 5 — After the merge

When the user reports the merge, or you observe it while checking the PR:

1. In the main worktree, switch back to the default branch, pull, and delete the local setup branch.
2. Install dependencies and rebuild only where the incoming changes require it.
3. When the user chose the work-files repository, clone it under `{{PROJECTS_ROOT}}` when no clone exists there, then run `{{CMD}} plans setup {{PROJECTS_ROOT}}/<clone>` from PROJECT_PATH. Otherwise keep the prepared plans. Then verify with `{{GUIDE}} work-files-setup`.
4. Run `{{CMD}} project doctor`. Stop when the inventory is unhealthy.
5. Prepare effective plans and selected runtime storage (an ignored `.data` only for project runtime), then run `{{CMD}} workspace setup` on main. Delegate any separately required install/build/test work.
6. Continue with the normal working-session flow for the original request through `{{GUIDE}} project-workspace-setup`.

### Prepare through the companion

The preparation targets the project's companion directory. It writes nothing in the repository and creates no branch, commit or pull request.

1. Run `{{CMD}} companion register` from PROJECT_PATH. It keeps an existing registration and profile selection.
2. Complete `{{GUIDE}} work-files-setup` from PROJECT_PATH, starting at section 3: the Step 3 approval authorizes it, even when existing project plans are usable. It selects companion plans and leaves the existing work files in place without copying them.
3. Reread `{{CMD}} config --json`. Verify that `.plans` and every item to write resolve inside `companion.dir`. Missing `locations.alignfirst` must have a companion destination. `locations.assistantInstructionsFile` names the assistant guide to create: verify its companion destination before creating the file. If an explicit item selection points a required write into the project, stop and resolve that selection with the user.
{{#interactive}}
4. Unless the user already said, ask whether `.plans` must be shared through a work-files repository, and for its URL if so. Wait for the answer.
{{/interactive}}
{{#nonInteractive}}
4. Unless the request already said, ask through QUESTION_CHANNEL whether `.plans` must be shared through a work-files repository, and for its URL if so.
{{/nonInteractive}}
5. When the user chose the work-files repository, clone it under `{{PROJECTS_ROOT}}` when no clone exists there.
6. Run `{{GUIDE}} code`. From PROJECT_PATH, delegate the preparation to the agent without a protocol: run `{{CMD}} setup guide companion` and follow it for an assistant, with the work-files clone path when there is one.
7. Run `{{CMD}} project doctor`. Stop when the inventory is unhealthy.
8. Continue with the normal working-session flow for the original request through `{{GUIDE}} project-workspace-setup`.

## Remove a project

Removal requires the PROJECT_PATH of a listed project. Refuse it when your session's working directory lies in one of the project's worktrees, the main one included: the user asks again from a session outside the project.

1. Refresh `{{CMD}} project list --json` and resolve the listed project at PROJECT_PATH. Run `{{CMD}} project status <PROJECT_PATH>` and retain its companion directory when it reports one. Run `{{CMD}} assistant context` and read `{{CMD}} workspace --guide` deliberately from PROJECT_PATH for main's instructions.
2. List every linked worktree with its exact absolute path, through `{{CMD}} workspace list --json` from PROJECT_PATH. Add the exact PROJECT_PATH for the main worktree. Check every worktree, the main one included, for staged, unstaged, or untracked unignored changes. A dirty worktree stops the removal before anything is unregistered or deleted, and so does a missing or locked registration until it is resolved.
{{#interactive}}
3. Show the user the complete linked-worktree path list and the main-worktree path. When the project status reports a companion directory, show it too and ask whether to keep or delete it. Wait for explicit confirmation of those exact paths, and for the answer about the companion directory.
{{/interactive}}
{{#nonInteractive}}
3. Ask through QUESTION_CHANNEL for the confirmation of the complete linked-worktree path list and the main-worktree path, each written in full. When the project status reports a companion directory, give it too and ask whether to keep or delete it. Step 4 needs an explicit confirmation of those exact paths, and the answer about the companion directory.
{{/nonInteractive}}
4. Remove each confirmed linked workspace with `{{CMD}} workspace remove <exact-path>` yourself. For externally owned worktrees, run `{{CMD}} workspace teardown <exact-path>` and wait for their owner to delete them. No coding launch or plans preparation is needed for that. Stop immediately if any removal fails; keep the main worktree intact. After linked cleanup succeeds, run `{{CMD}} workspace teardown <PROJECT_PATH>` before unregistering the companion or deleting main. A teardown failure also stops removal and retains all remaining paths/state.
5. When the project status reports a companion, run `{{CMD}} companion unregister` from PROJECT_PATH. It removes the registry entry and keeps the companion directory. Add `--remove-dir --force` when the user chose to delete the companion directory.
6. Recheck that the main worktree is clean, then remove only the confirmed main-worktree directory at PROJECT_PATH.
7. Refresh `{{CMD}} project list --json`: the path must be absent from `projects`. Report any remaining workspace or filesystem discrepancy, and name the companion directory when it was kept.

Apply your instructions' and the project's constraints throughout the sequence.
