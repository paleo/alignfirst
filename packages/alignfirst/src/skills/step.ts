import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import {
  type SkillsReport,
  type SkillsReportOptions,
  skippedReport,
  writeSkillsReport,
} from "./report.js";

/**
 * The skills step of `install` and `uninstall` never throws: an error, such as an invalid
 * `manageSkills`, skips the step and gives the reason.
 */
export function runSkillsStep(step: () => SkillsReport): SkillsReport {
  try {
    return step();
  } catch (error) {
    return skippedReport(
      errorMessage(error)
        .replace(/^Error: /, "")
        .replace(/\.$/, ""),
    );
  }
}

/** The report, then a warning when a directory refused the write. */
export function writeSkillsStep(
  ctx: CommandContext,
  report: SkillsReport,
  options?: SkillsReportOptions,
): void {
  writeSkillsReport(ctx, report, options);
  if (report.failures.length === 0) return;
  ctx.stderr.write(
    "Warning: some skill directories refused the write. See Failed in the report.\n",
  );
}
