import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/** How to put a directory first on `PATH` in the user's shell. */
export interface PathSetup {
  /** The profile of the shell named by `$SHELL`. */
  profile: string;
  /** The line that puts the directory first on `PATH`, valid in the profile and in a shell. */
  line: string;
}

export function pathSetupOf(
  directory: string,
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): PathSetup {
  const shell = basename(env.SHELL ?? "sh");
  // `--move` puts the directory first even when it is already on `PATH`.
  if (shell === "fish")
    return {
      profile: join(configHome(home, env), "fish", "config.fish"),
      line: `fish_add_path --path --move "${shellPath(directory, home, "fish")}"`,
    };
  return {
    profile: posixProfile(shell, home, env, platform),
    line: `export PATH="${shellPath(directory, home, "posix")}:$PATH"`,
  };
}

/** Fish reads its configuration from `$XDG_CONFIG_HOME`, which must be absolute to count. */
function configHome(home: string, env: NodeJS.ProcessEnv): string {
  const configured = env.XDG_CONFIG_HOME;
  return configured !== undefined && isAbsolute(configured) ? configured : join(home, ".config");
}

function posixProfile(
  shell: string,
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  if (shell === "zsh") {
    const zdotdir = env.ZDOTDIR === undefined || env.ZDOTDIR === "" ? home : env.ZDOTDIR;
    return join(zdotdir, ".zshrc");
  }
  if (shell === "bash") return bashProfile(home, platform);
  return join(home, ".profile");
}

/**
 * The macOS Terminal opens login shells. They skip `~/.bashrc` and read the first existing file
 * among `~/.bash_profile`, `~/.bash_login` and `~/.profile`: a new `~/.bash_profile` would hide
 * the other two. Elsewhere, terminals open non-login shells, which read only `~/.bashrc`; the
 * default login files of the distributions load it.
 */
function bashProfile(home: string, platform: NodeJS.Platform): string {
  if (platform !== "darwin") return join(home, ".bashrc");
  const loginFiles = [".bash_profile", ".bash_login", ".profile"].map((name) => join(home, name));
  return loginFiles.find((file) => existsSync(file)) ?? loginFiles[0];
}

/** The directory inside double quotes, as `$HOME/…` when it lies under the home. */
function shellPath(directory: string, home: string, syntax: "posix" | "fish"): string {
  const special = syntax === "fish" ? /[\\"$]/g : /[\\"$`]/g;
  const quoted = (value: string) => value.replace(special, "\\$&");
  const inHome = relative(home, directory);
  const outside = inHome === "" || inHome === ".." || inHome.startsWith(`..${sep}`);
  if (outside || isAbsolute(inHome)) return quoted(directory);
  return `$HOME/${quoted(inHome)}`;
}

/** Whether the profile already holds the line, alone on a line. */
export function profileHoldsLine(setup: PathSetup): boolean {
  let text: string;
  try {
    text = readFileSync(setup.profile, "utf8");
  } catch {
    return false;
  }
  return text.split("\n").some((line) => line.trim() === setup.line);
}

/** Appends the line to the profile, created when missing. */
export function appendToProfile(setup: PathSetup): void {
  mkdirSync(dirname(setup.profile), { recursive: true });
  appendFileSync(setup.profile, `\n# AlignFirst\n${setup.line}\n`);
}
