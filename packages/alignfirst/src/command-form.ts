import { alignfirstHomeLabel } from "./alignfirst-home.js";
import type { CommandContext } from "./context.js";

export const CMD_PLACEHOLDER = "{{CMD}}";
const ALIGNFIRST_HOME_PLACEHOLDER = "{{ALIGNFIRST_HOME}}";

/** What a text of the CLI renders from its caller. */
export type CommandFormContext = Pick<CommandContext, "form" | "alignfirstHome">;

export function renderCommandForm(
  text: string,
  { form, alignfirstHome }: CommandFormContext,
): string {
  return text
    .replaceAll(CMD_PLACEHOLDER, () => form)
    .replaceAll(ALIGNFIRST_HOME_PLACEHOLDER, () => alignfirstHomeLabel(alignfirstHome));
}
