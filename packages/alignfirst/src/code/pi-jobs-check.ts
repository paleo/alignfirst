import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { CommandContext } from "../context.js";
import { nativeDirectory, storageVariable } from "../harness/harness.js";
import { codingAgent } from "../harness/registry.js";
import type { InspectionLine } from "../inspection.js";
import { loadAssistantSettings } from "../settings.js";
import { buildNativeEnv, enabledCodingProfiles, type NamedProfile } from "./code-config.js";
import type { CodingProfile } from "./code-settings.js";
import { quoteShell } from "./login.js";

const PI_JOBS_PACKAGE = "@alignfirst/pi-jobs";
const PI_JOBS_INSTALL = `pi install npm:${PI_JOBS_PACKAGE}`;
const PI = codingAgent("pi");
const PI_DIRECTORY_VARIABLE = storageVariable(PI);
const LIST_TIMEOUT_MS = 10_000;

// The profiles whose runs receive the same environment, hence the same `pi`.
interface PiInvocation {
  profiles: NamedProfile<CodingProfile>[];
  env: NodeJS.ProcessEnv;
}

/**
 * Checks that each Pi invocation of an enabled `pi` profile has `@alignfirst/pi-jobs` installed.
 * Machines without such a profile get no line.
 */
export function inspectPiJobs(ctx: CommandContext): InspectionLine[] {
  return groupPiInvocations(ctx).map((invocation) => inspectInvocation(ctx, invocation));
}

/** One invocation per distinct environment; an invalid settings file has no profile. */
function groupPiInvocations(ctx: CommandContext): PiInvocation[] {
  const { settings } = loadAssistantSettings(ctx);
  if (settings.invalidFile !== undefined) return [];
  const invocations = new Map<string, PiInvocation>();
  for (const { name, profile } of enabledCodingProfiles(settings)) {
    if (profile.harness !== "pi") continue;
    const env = buildNativeEnv(ctx.env, profile, "pi");
    const key = environmentKey(env);
    const invocation = invocations.get(key);
    if (invocation === undefined) invocations.set(key, { profiles: [{ name, profile }], env });
    else invocation.profiles.push({ name, profile });
  }
  return [...invocations.values()];
}

function environmentKey(env: NodeJS.ProcessEnv): string {
  const entries = Object.entries(env).filter(([, value]) => value !== undefined);
  return JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// `--no-approve` ignores the project-local packages: the check is the machine's.
function inspectInvocation(ctx: CommandContext, invocation: PiInvocation): InspectionLine {
  const { profiles, env } = invocation;
  const names = profiles.map(({ name }) => name).join(", ");
  const owners = `${profiles.length === 1 ? "profile" : "profiles"} ${names}`;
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
  if (userInstalledPaths(result.stdout).some((path) => packageName(path) === PI_JOBS_PACKAGE))
    return { level: "ok", text: `${PI_JOBS_PACKAGE} installed (${owners})` };
  return {
    level: "warn",
    text: `${PI_JOBS_PACKAGE} missing (${owners}); ${installHint(ctx, invocation)}`,
  };
}

/**
 * The installed paths of the user packages. `pi list` prints each package as an indented source
 * line, followed by a more indented line with its path only when the package is installed.
 */
function userInstalledPaths(stdout: string): string[] {
  const lines = stripVTControlCharacters(stdout).split("\n");
  const start = lines.findIndex((line) => line.trim() === "User packages:");
  if (start === -1) return [];
  const paths: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  ")) break;
    if (line.startsWith("    ")) paths.push(line.trim());
  }
  return paths;
}

function packageName(path: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(path, "package.json"), "utf-8"));
    if (typeof manifest !== "object" || manifest === null || !("name" in manifest)) return;
    return typeof manifest.name === "string" ? manifest.name : undefined;
  } catch {
    return;
  }
}

/**
 * Installs into the Pi directory of the invocation from the shell that runs doctor. A directory or
 * a `HOME` that comes from a profile `env` is named, never printed.
 */
function installHint(ctx: CommandContext, { profiles, env }: PiInvocation): string {
  const whose = profiles.length === 1 ? "the profile's" : "the profiles'";
  const directory = nativeDirectory(PI, { cwd: ctx.cwd, env });
  if (directory !== null) {
    if (profiles.some(({ profile }) => directoryFromEnv(profile)))
      return `install it with ${PI_DIRECTORY_VARIABLE} set as in ${whose} env: ${PI_JOBS_INSTALL}`;
    return `install it: ${PI_DIRECTORY_VARIABLE}=${quoteShell(directory)} ${PI_JOBS_INSTALL}`;
  }
  // Without a directory, Pi uses its default under HOME.
  if (env.HOME !== ctx.env.HOME)
    return `install it with HOME set as in ${whose} env: ${PI_JOBS_INSTALL}`;
  const inherited = piDirectory(ctx.env);
  if (inherited !== undefined && inherited !== "")
    return `install it: env -u ${PI_DIRECTORY_VARIABLE} ${PI_JOBS_INSTALL}`;
  return `install it: ${PI_JOBS_INSTALL}`;
}

// A string `configDir` replaces the directory a profile `env` sets.
function directoryFromEnv(profile: CodingProfile): boolean {
  return profile.configDir === undefined && piDirectory(profile.env) !== undefined;
}

function piDirectory(env: Record<string, string | undefined> | undefined): string | undefined {
  return PI_DIRECTORY_VARIABLE === undefined ? undefined : env?.[PI_DIRECTORY_VARIABLE];
}
