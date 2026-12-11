# Runbook: Work-files setup

Prepare usable work files before ticket reservation, request capture, coding delegation, or discussion recording. This procedure needs only PROJECT_PATH, the project's main-worktree path. It needs no ticket, branch, or new worktree.

For explicit companion-only onboarding, start at section 3 under the onboarding authorization, even when existing project plans are usable. That route requires registration and an explicit companion-plans selection independently of the readiness gate below.

## 1. Check the effective work files

Run `{{CMD}} plans check --json` from PROJECT_PATH. It passes when the effective `.plans` location is a usable directory that this project's repository does not track.

When an existing linked worktree is selected, run the command there too: it also requires the same effective target as the main worktree. A different location is an error: do not create a second history or repair links silently.

Usable, non-project-tracked effective plans need no preparation: resume the interrupted operation. Any other failure (broken links, invalid configuration, unreadable paths, conflicting non-directory files) is reported, not repaired.

## 2. Obtain approval when preparation is needed

{{#interactive}}
When effective plans are missing or project-tracked, including an add failure because the intended branch tracks project-local plans, ask in the user's language unless preparation is already authorized: "{Reason}. May I select companion-backed work files for all this project's worktrees, leaving the existing project work files untouched and unused?" Keep the all-worktree scope and preservation promise in the approval question. Do not copy, merge, migrate, archive, or delete existing work files, and do not ask about copying them.
{{/interactive}}
{{#nonInteractive}}
When effective plans are missing or project-tracked, including an add failure because the intended branch tracks project-local plans, ask through the question channel unless preparation is already authorized: "{Reason}. May I select companion-backed work files for all this project's worktrees, leaving the existing project work files untouched and unused?" Keep the all-worktree scope and preservation promise in the approval question. Do not copy, merge, migrate, archive, or delete existing work files, and do not ask about copying them.
{{/nonInteractive}}

Wait for approval before changing registration, selection, or directories. Do not reserve a temporary ticket or create a temporary worktree to prepare work files.

## 3. Select and verify companion plans

After approval:

1. Select companion plans from PROJECT_PATH with one command. It registers the companion when needed, and keeps an existing registration's directory, profile selection and other items.
   - Project creation, or onboarding that prepares the repository: run `{{CMD}} companion register --default-location project --item .plans=companion`. The configuration and the other files the preparation writes then stay in the project.
   - Any other case: run `{{CMD}} companion register --item .plans=companion`.
2. Reread `{{CMD}} config --json`. Verify that `locations[".plans"].in` is `"companion"` and its path is the selected companion's `.plans`. Create that directory if missing, preserving existing contents. Do not create a worktree `.plans` link for companion plans.
3. Run `{{CMD}} plans check --json` again from PROJECT_PATH, and from any already selected worktree, then resume the interrupted operation.

This is the sole assistant preparation procedure. `{{CMD}} workspace setup` and coding launches validate work files; they do not authorize this selection or provision missing plans.
