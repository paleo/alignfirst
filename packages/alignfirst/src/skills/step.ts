import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { type SkillsReport, skippedReport, writeSkillsReport } from "./report.js";

/**
 * The skills step of `install` and `uninstall` never fails its flow: an error, such as an invalid
 * `manageSkills`, skips the step with a warning.
 */
export function runSkillsStep(step: () => SkillsReport): SkillsReport {
  try {
    return step();
  } catch (error) {
    const message = errorMessage(error).replace(/^Error: /, "");
    return skippedReport(message, [message]);
  }
}

/** The report, then a warning when a directory refused the write. */
export function writeSkillsStep(ctx: CommandContext, report: SkillsReport): void {
  writeSkillsReport(ctx, report);
  if (report.failures.length === 0) return;
  ctx.stderr.write(
    "Warning: some skill directories refused the write. See Failed in the report.\n",
  );
}
