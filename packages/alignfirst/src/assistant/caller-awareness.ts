import { isTicketAssistant } from "../caller-identity.js";
import type { CommandContext } from "../context.js";
import { awarenessOf } from "../settings.js";

/**
 * Whether the caller makes the regular check, and tells the agents it launches to check their
 * messages. The setting `awareness` enables it. A non-interactive assistant other than a dispatcher
 * makes it whatever the setting: during its run, nothing else reaches it.
 */
export function callerAwareness(
  ctx: Pick<CommandContext, "env" | "home" | "form" | "settings" | "assistantSettings">,
): boolean {
  return isTicketAssistant(ctx.env) || awarenessOf(ctx);
}
