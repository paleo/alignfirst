import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { type SkillsReport, skippedReport, writeSkillsReport } from "./report.js";

/**
 * The skills step of `install` and `uninstall` never throws: an error, such as an invalid
 * `manageSkills`, skips the step and gives the reason.
 */
export function runSkillsStep(step: () => SkillsReport): SkillsReport {
  try {
    return step();
  } catch (error) {
    return stepSkippedReport(error);
  }
}

/** The report of a skills step that an error skipped, with the error as the reason. */
export function stepSkippedReport(error: unknown): SkillsReport {
  return skippedReport(
    errorMessage(error)
      .replace(/^Error: /, "")
      .replace(/\.$/, ""),
  );
}

/** The report, then a warning when a directory refused the write. */
export function writeSkillsStep(ctx: CommandContext, report: SkillsReport): void {
  writeSkillsReport(ctx, report);
  if (report.failures.length === 0) return;
  ctx.stderr.write(
    "Warning: some skill directories refused the write. See Failed in the report.\n",
  );
}
