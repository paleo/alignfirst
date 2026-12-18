---
title: Creating a Pull Request
summary: The steps from the pre-flight checks to `gh pr create`.
read_when:
  - creating a pull request
---

# Creating a Pull Request

Create a PR only when the user asks. Use `gh` for the remote operations.

1. **Pre-flight checks.** Keep them proportionate to the change. All must pass before you go on.
   - Run `npm run lint:fix`, `npm run build` and `npm run typecheck`.
   - Run `npm test --workspace <name>` for each package the branch changes. Skip a package whose tests already passed on its current code. The three channel mock packages have no `test` script: the OpenClaw row below covers them.
   - Leave the full unit suite and the integration suites to the CI.
   - The CI runs only the light OpenClaw unit suites. Run the other OpenClaw suites only when the branch changes the code they cover:

     | Changed code | Check |
     | --- | --- |
     | OpenClaw packages, the OpenClaw code of the AlignFirst Assistant, `skills/alignfirst-openclaw-setup/` or `openclaw-assistant-tests/` | `npm run test:openclaw`, or its relevant part (see [Offline helper checks](openclaw-assistant/running-openclaw-tests.md#offline-helper-checks)) |

2. **Ensure a changeset exists** when the branch touches `packages/`. `.changeset/` must hold at least one file besides `README.md`. Otherwise, [write one](writing-a-changeset.md) and include it in the commit.
3. **Commit and push.** Commit every uncommitted change, including the files that `lint:fix` modified. Then push the branch.
4. **Get the PR description.** Find the ticket directory with `alignfirst`. When its last file is a description file (`*-description.md`), use its content. Otherwise, run `npx -y alignfirst guide description` and follow it. The description body becomes the PR body, and the suggested commit message the PR title.
5. **Create the PR** with `gh pr create`. PRs are squash-merged, so the title becomes the commit subject on `main`: it follows the commit convention, without the ticket ID.

   ```sh
   gh pr create \
     --title "feat: add new feature" \
     --body "$description" \
     --base main
   ```

Report the CI checks as pending, without waiting for them.
