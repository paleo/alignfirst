import { parseArgs } from "node:util";

import { dispatcherSessionId, resolveCallerIdentity } from "../caller-identity.js";
import { readQuota } from "../code/quota.js";
import { type ProfileQuota, type QuotaReading, readProfileQuotas } from "../code/quota-cli.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import { type QuotaLimit, renderLimit } from "../harness/quota-reader.js";
import { checkMessages } from "../message/check-messages.js";
import { assistantSettingsOf } from "../settings.js";
import { createMemory } from "../store/memory.js";

const WARNING_PERCENT = 60;

/** `alignfirst assistant awareness`: the regular check of an assistant. Silent without anything to say. */
export function runAssistantAwareness(ctx: CommandContext, args: string[]): Promise<number> {
  parseArgs({ args, options: {}, strict: true });
  return printAwareness(ctx);
}

async function printAwareness(ctx: CommandContext): Promise<number> {
  for (const line of await quotaWarnings(ctx)) ctx.stdout.write(`${line}\n`);
  if (readsMessages(ctx)) await checkMessages(ctx);
  return 0;
}

// The supervisor of a dispatcher delivers its messages.
function readsMessages({ env }: CommandContext): boolean {
  return resolveCallerIdentity(env) !== undefined && dispatcherSessionId(env) === undefined;
}

// Never fails: what prevents the readings takes one line.
async function quotaWarnings(ctx: CommandContext): Promise<string[]> {
  const memory = createMemory(ctx.alignfirstHome);
  try {
    const quotas = await readProfileQuotas(
      {
        cwd: ctx.cwd,
        env: ctx.env,
        alignfirstHome: ctx.alignfirstHome,
        memory,
        quotaReader: ctx.codeOverrides?.quotaReader ?? readQuota,
      },
      assistantSettingsOf(ctx),
      { refresh: false },
    );
    return mergeWarnings(quotas);
  } catch (error) {
    return [`Quota — unreadable: ${oneLine(errorMessage(error))}`];
  } finally {
    memory.close();
  }
}

// The profiles with the same warning share its line. Nothing here tells which ones share an account.
function mergeWarnings(quotas: ProfileQuota[]): string[] {
  const labels = new Map<string, string[]>();
  for (const { label, reading } of quotas) {
    for (const warning of warningsOf(reading)) {
      labels.set(warning, [...(labels.get(warning) ?? []), label]);
    }
  }
  return [...labels].map(([warning, names]) => `Quota of ${names.join(", ")} — ${warning}`);
}

function warningsOf({ limits, error }: QuotaReading): string[] {
  if (error !== null) return [`unreadable: ${oneLine(error)}`];
  return limits.filter(isWarning).map(renderLimit);
}

function isWarning({ usedPercent }: QuotaLimit): boolean {
  return usedPercent >= WARNING_PERCENT;
}

function oneLine(message: string): string {
  return message.replace(/^Error: /, "").replace(/\s+/g, " ");
}
