import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

import { type AlignfirstHome, resolveAlignfirstHome } from "../src/alignfirst-home.js";
import { main } from "../src/cli.js";
import type { CodeOverrides } from "../src/code/code-context.js";
import type { LaunchCaller } from "../src/code/code-config.js";
import type { Input, Output } from "../src/context.js";
import type { LayoutContext } from "../src/project-layout.js";

export const packageVersion = readPackageVersion();

// The environment of a run through `npx`: the guides print the `npx -y` command forms.
export const NPX_ENV = {
  npm_config_user_agent: "npm/11.19.0 node/v26.0.0 linux x64",
  npm_command: "exec",
  npm_lifecycle_event: "npx",
};

/** Keeps the developer's companion registry out of the tests. */
const DEFAULT_HOME = mkdtempSync(join(tmpdir(), "alignfirst-home-"));

export interface Sink extends Output {
  text(): string;
}

export interface RunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** No terminal by default: a command never waits for an answer. */
  stdin?: Input;
  codeOverrides?: CodeOverrides;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function makeSink(): Sink {
  let buffer = "";
  return {
    write(text: string) {
      buffer += text;
    },
    text: () => buffer,
  };
}

export async function runMain(args: string[], options: RunOptions): Promise<RunResult> {
  const stdout = makeSink();
  const stderr = makeSink();
  const code = await main({
    argv: ["node", "alignfirst", ...args],
    cwd: options.cwd,
    env: options.env ?? {},
    home: options.home ?? DEFAULT_HOME,
    stdin: options.stdin ?? Readable.from([]),
    stdout,
    stderr,
    codeOverrides: options.codeOverrides,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

export function makeTempDir(prefix = "alignfirst-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** The default AlignFirst home of a temporary home. */
export function alignfirstHomeOf(home: string): AlignfirstHome {
  return resolveAlignfirstHome({}, home);
}

export function layoutContextOf(home: string): LayoutContext {
  return { home, alignfirstHome: alignfirstHomeOf(home) };
}

/** A launcher on its default AlignFirst home. */
export function launchCallerOf(env: NodeJS.ProcessEnv): LaunchCaller {
  return { env, alignfirstHome: alignfirstHomeOf(DEFAULT_HOME) };
}

export function configureGit(dir: string): void {
  const config = join(dir, "gitconfig");
  writeFileSync(
    config,
    "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  // English git messages, whatever the developer's locale.
  process.env.LC_ALL = "C";
}

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Initializes a repository with one commit; call `configureGit` first. */
export function initRepository(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet");
  writeFileSync(join(dir, "README.md"), "project\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "--quiet", "-m", "init");
}

export function writeRegistry(home: string, value: unknown): void {
  const dir = join(home, ".alignfirst", "companions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "registry.json"), JSON.stringify(value));
}

// Single-profile fixture builder: `code` is the profile body, emitted under code.profiles.test and
// named by code.fallbackProfile. A detected coding agent selects its built-ins over the fallback.
export function writeConfig(
  home: string,
  config: { project?: { root: string }; code?: object },
): string {
  const { code, ...settings } = config;
  return writeSettings(home, {
    ...settings,
    ...(code === undefined ? {} : { code: { fallbackProfile: "test", profiles: { test: code } } }),
  });
}

// Writes `~/.alignfirst/settings.json` as given, for multi-profile and structural-validation fixtures.
export function writeSettings(home: string, config: object): string {
  const path = join(home, ".alignfirst", "settings.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, undefined, 2)}\n`);
  return path;
}

/** The two files that make `readInstall` find an install of the running release. */
export function writeInstall(home: string): void {
  const store = join(home, ".alignfirst", "install");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "current-version"), `${packageVersion}\n`);
  writeFileSync(
    join(store, "install.json"),
    JSON.stringify({ schemaVersion: 1, runtime: { kind: "node", path: process.execPath } }),
  );
}

export interface CompanionProject {
  root: string;
  home: string;
  project: string;
  companion: string;
}

/** A repository at `~/app` whose companion is `~/.alignfirst/companions/app`; the caller removes the returned `root` temp directory. */
export function makeCompanionProject(
  items: Record<string, unknown>,
  profile?: string,
): CompanionProject {
  const root = makeTempDir("alignfirst-companion-");
  configureGit(root);
  const home = join(root, "home");
  const project = join(home, "app");
  initRepository(project);
  writeRegistry(home, {
    projects: {
      "~/app": {
        dir: "app",
        items,
        ...(profile === undefined ? {} : { assistant: { profile } }),
      },
    },
  });
  return { root, home, project, companion: join(home, ".alignfirst", "companions", "app") };
}

function readPackageVersion(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
  );
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  )
    throw new Error("alignfirst test: package.json is missing 'version'");
  return manifest.version;
}
