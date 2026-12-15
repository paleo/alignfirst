import { spawnSync } from "node:child_process";

import type { CommandContext } from "../context.js";
import { externalProcessBaseline } from "../launcher-env.js";

/**
 * The command that `alignfirst update` runs in the new release. Its name and its exit codes are a
 * contract between releases: 0 when the skills are current or stay as another tool manages them.
 */
const SKILLS_UPDATE_COMMAND = ["skills", "update"];

/** How to run the CLI of the new release. */
export interface SkillsUpdateChild {
  runtime: string;
  bin: string;
  cwd: string;
}

/**
 * Runs `skills update` of the new release and relays its report. A failure is a warning: no line of
 * the output starts with `Error:`, which `doctor` reads as a failed update. Never throws.
 */
export function runSkillsUpdate(
  ctx: Pick<CommandContext, "env" | "stdout" | "stderr">,
  child: SkillsUpdateChild,
): void {
  const result = spawnSync(child.runtime, [child.bin, ...SKILLS_UPDATE_COMMAND], {
    cwd: child.cwd,
    env: externalProcessBaseline(ctx.env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // On a spawn error, the outputs are null despite their type.
  ctx.stdout.write(result.stdout ?? "");
  if (result.error === undefined && result.status === 0) {
    ctx.stderr.write(result.stderr ?? "");
    return;
  }
  const details = result.error?.message ?? result.stderr ?? "";
  ctx.stderr.write(`Warning: the skills were not updated.\n${indent(details)}`);
}

function indent(text: string): string {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => `  ${line}\n`)
    .join("");
}
