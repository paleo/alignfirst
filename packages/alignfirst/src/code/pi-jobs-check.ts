import { spawnSync } from "node:child_process";
import { join } from "node:path";

import type { CommandContext } from "../context.js";
import type { InspectionLine } from "../inspection.js";
import { loadAssistantSettings } from "../settings.js";
import { buildNativeEnv, enabledCodingProfiles } from "./code-config.js";
import { nativeDirectory } from "./model-lists.js";

const PI_JOBS_INSTALL = "pi install npm:@alignfirst/pi-jobs";
const LIST_TIMEOUT_MS = 10_000;
// A source or install path of `pi list` that ends with the package, with an optional version.
const PI_JOBS_ENTRY = /\/pi-jobs(@\S+)?\/?$/m;

// The profiles that share one Pi installation, with the environment their runs receive.
interface PiInstallation {
  profiles: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Checks that each Pi installation of an enabled `pi` profile lists `@alignfirst/pi-jobs`. Machines
 * without such a profile get no line.
 */
export function inspectPiJobs(ctx: CommandContext): InspectionLine[] {
  return groupPiInstallations(ctx).map((installation) => inspectInstallation(ctx, installation));
}

/** One installation per Pi directory; an invalid settings file has no profile. */
function groupPiInstallations(ctx: CommandContext): PiInstallation[] {
  const { settings } = loadAssistantSettings(ctx);
  if (settings.invalidFile !== undefined) return [];
  const installations = new Map<string, PiInstallation>();
  for (const { name, profile } of enabledCodingProfiles(settings)) {
    if (profile.harness !== "pi") continue;
    const env = buildNativeEnv(ctx.env, profile, "pi");
    const key =
      nativeDirectory("pi", { cwd: ctx.cwd, env }) ?? join(env.HOME ?? ctx.home, ".pi", "agent");
    const installation = installations.get(key);
    if (installation === undefined) installations.set(key, { profiles: [name], env });
    else installation.profiles.push(name);
  }
  return [...installations.values()];
}

// `--no-approve` ignores the project-local packages: the check is the machine's.
function inspectInstallation(
  ctx: CommandContext,
  { profiles, env }: PiInstallation,
): InspectionLine {
  const owners = `${profiles.length === 1 ? "profile" : "profiles"} ${profiles.join(", ")}`;
  const result = spawnSync("pi", ["list", "--no-approve"], {
    cwd: ctx.cwd,
    env,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: LIST_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    const cause = "code" in result.error && result.error.code === "ENOENT" ? "not found" : "failed";
    return { level: "warn", text: `\`pi list\` ${cause} (${owners}): ${result.error.message}` };
  }
  if (result.status !== 0) {
    const detail =
      result.stderr.trim().split("\n", 1)[0] || `exit ${result.status ?? result.signal}`;
    return { level: "warn", text: `\`pi list\` failed (${owners}): ${detail}` };
  }
  if (PI_JOBS_ENTRY.test(result.stdout))
    return { level: "ok", text: `@alignfirst/pi-jobs installed (${owners})` };
  return {
    level: "warn",
    text: `@alignfirst/pi-jobs missing (${owners}); install it: ${PI_JOBS_INSTALL}`,
  };
}
