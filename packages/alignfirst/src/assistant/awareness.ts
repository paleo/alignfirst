import { parseArgs } from "node:util";

import { dispatcherSessionId, resolveCallerIdentity } from "../caller-identity.js";
import { type QuotaLimit, readQuota, renderLimit } from "../code/quota.js";
import { type DatedQuotaReading, type ProfileQuota, readProfileQuotas } from "../code/quota-cli.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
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
  if (readsMessages(ctx)) ctx.stdout.write(await checkMessages(ctx));
  return 0;
}

// The supervisor of a dispatcher delivers its messages.
function readsMessages({ env }: CommandContext): boolean {
  return resolveCallerIdentity(env) !== undefined && dispatcherSessionId(env) === undefined;
}

// Never fails: what prevents the readings takes one line.
async function quotaWarnings(ctx: CommandContext): Promise<string[]> {
  const memory = createMemory(ctx.home);
  try {
    const quotas = await readProfileQuotas(
      {
        cwd: ctx.cwd,
        env: ctx.env,
        memory,
        quotaReader: ctx.codeOverrides?.quotaReader ?? readQuota,
      },
      assistantSettingsOf(ctx),
      { refresh: false },
    );
    return groupByAccount(quotas).flatMap(accountWarnings);
  } catch (error) {
    return [`Quota — unreadable: ${oneLine(errorMessage(error))}`];
  } finally {
    memory.close();
  }
}

// Profiles that share a quota source and a native directory share the account.
function groupByAccount(quotas: ProfileQuota[]): ProfileQuota[][] {
  const groups = new Map<string, ProfileQuota[]>();
  for (const quota of quotas) {
    const key = JSON.stringify([quota.source, quota.configDir]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [quota]);
    else group.push(quota);
  }
  return [...groups.values()];
}

function accountWarnings(group: ProfileQuota[]): string[] {
  const subject = `Quota of ${group.map(({ label }) => label).join(", ")}`;
  const { limits, error } = accountReading(group);
  if (error !== null) return [`${subject} — unreadable: ${oneLine(error)}`];
  return limits.filter(isWarning).map((limit) => `${subject} — ${renderLimit(limit)}`);
}

// Each profile has a reading of its own: the last one that succeeded speaks for the account.
function accountReading(group: ProfileQuota[]): DatedQuotaReading {
  const readings = group.map(({ reading }) => reading);
  const succeeded = readings.filter(({ error }) => error === null);
  return (succeeded.length > 0 ? succeeded : readings).reduce((last, reading) =>
    reading.readAt > last.readAt ? reading : last,
  );
}

function isWarning({ usedPercent }: QuotaLimit): boolean {
  return usedPercent >= WARNING_PERCENT;
}

function oneLine(message: string): string {
  return message.replace(/^Error: /, "").replace(/\s+/g, " ");
}
