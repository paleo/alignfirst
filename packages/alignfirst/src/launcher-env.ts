import { lstatSync, realpathSync } from "node:fs";
import { basename, delimiter, join } from "node:path";

/** Removes what a package launcher (npm, npx, a Bun runner) injected into the caller environment. */
export function externalProcessBaseline(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  if (env.NODE !== undefined && env.NODE === env.npm_node_execpath) delete env.NODE;
  removeBunShims(env);
  for (const name of Object.keys(env)) if (name.startsWith("npm_")) delete env[name];
  delete env.INIT_CWD;
  if (env.PATH !== undefined) env.PATH = withoutLeadingLauncherBins(env.PATH);
  return env;
}

function removeBunShims(env: NodeJS.ProcessEnv): void {
  if (env.PATH === undefined) return;
  const entries = env.PATH.split(delimiter);
  const shims = new Set(entries.filter(isBunRuntimeShim));
  if (shims.size === 0) return;
  env.PATH = entries.filter((entry) => !shims.has(entry)).join(delimiter);
  for (const name of ["NODE", "npm_node_execpath"]) {
    const value = env[name];
    if (value !== undefined && shims.has(value)) delete env[name];
  }
}

// npm prepends the package bin directories, then its node-gyp shim directory, to PATH.
/** `path` without the leading bin directories that a package runner prepends. */
export function withoutLeadingLauncherBins(path: string): string {
  const entries = path.split(delimiter);
  const first = entries.findIndex((entry) => !isLauncherBin(entry));
  return (first === -1 ? [] : entries.slice(first)).join(delimiter);
}

function isLauncherBin(entry: string): boolean {
  const directory = entry.replace(/[\\/]+$/, "");
  return (
    basename(directory) === "node-gyp-bin" || /(?:^|[\\/])node_modules[\\/]\.bin$/.test(directory)
  );
}

function isBunRuntimeShim(directory: string): boolean {
  // Forced Bun runners inject a dedicated node/bun symlink pair. A Bun installation or
  // a directory name alone does not establish a launcher override.
  if (!/^bun-node-(?:\d+-)?[a-f0-9]+$/.test(basename(directory))) return false;
  const extension = process.platform === "win32" ? ".exe" : "";
  const node = join(directory, `node${extension}`);
  const bun = join(directory, `bun${extension}`);
  try {
    if (!lstatSync(node).isSymbolicLink() || !lstatSync(bun).isSymbolicLink()) return false;
    const target = realpathSync(bun);
    return /^bunx?(?:\.exe)?$/.test(basename(target)) && realpathSync(node) === target;
  } catch {
    return false;
  }
}
