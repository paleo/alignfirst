import { parseArgs } from "node:util";
import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { CliError, toCliError } from "../cli-error.js";
import type { CommandContext } from "../context.js";
import { parseCommandArgs } from "../parse-args.js";
import { LEGACY_SESSIONS_DIR, SESSIONS_DIR } from "../plans/session-dirs.js";
import {
  ITEM_NAMES,
  type ItemName,
  registerCompanion,
  unregisterCompanion,
} from "../project-layout.js";

const HELP_OPTION = { help: { type: "boolean", short: "h", default: false } } as const;
const HELP_WIDTH = 100;
const OPTION_INDENT = " ".repeat(16);

export async function runCompanion(ctx: CommandContext, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case "register":
        return await runRegister(ctx, rest);
      case "unregister":
        return await runUnregister(ctx, rest);
      case "--help":
      case "-h":
        ctx.stdout.write(companionUsage(ctx));
        return 0;
      default:
        throw new CliError(`Unknown or missing companion command.\n\n${companionUsage(ctx)}`);
    }
  } catch (error) {
    throw toCliError(error);
  }
}

function companionUsage(ctx: CommandContext): string {
  return `Usage:
  ${ctx.form} companion register [--dir <path>] [--create-dir] [--default-location <location>]
      [--item <name>=<location>]...
  ${ctx.form} companion unregister [--remove-dir [--force]]
`;
}

async function runRegister(ctx: CommandContext, args: string[]): Promise<number> {
  const itemHelp = wrapHelp(
    `Set one item, keeping the others. Repeatable. Names: ${ITEM_NAMES.join(", ")}. ` +
      "_sessions accepts companion or auto.",
    OPTION_INDENT,
  );
  const root = companionsRootLabel(ctx);
  const usage = `Usage: ${ctx.form} companion register [--dir <path>] [--create-dir]
    [--default-location <location>] [--item <name>=<location>]...

Registers the current project in ${root}/registry.json as { "dir": <path> },
preserving any profile selection. Every item starts on "auto"; --default-location and --item
change the selections of a new or an existing registration. An existing registration keeps its
companion directory.

Fails when the companion directory is or contains ${root} or the home
directory, or when it is, contains or is inside the project or the companion directory of
another key. Also fails when the selections move the workspace storage while it still holds
workspace resources or incomplete cleanup.

Options:
  --dir <path>  The companion directory, written as given: absolute, ~/..., or relative to
                ${root} (not to the current directory). Defaults to a name
                derived from the project path. On a registered project, fails when it differs
                from the registered directory.
  --create-dir  Create the companion directory when it is missing. Without it, the commands
                that write an item there create it.
  --default-location <location>
                Set the registration's defaultLocation: project, companion or auto. It applies
                to every item without its own selection.
  --item <name>=<location>
${itemHelp}
`;
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        dir: { type: "string" },
        "create-dir": { type: "boolean", default: false },
        "default-location": { type: "string" },
        item: { type: "string", multiple: true },
        ...HELP_OPTION,
      },
      strict: true,
    } as const),
  );
  if (printedHelp(ctx, values.help, usage)) return 0;
  const selections = {
    defaultLocation: values["default-location"],
    items: parseItemOptions(values.item ?? [], usage),
  };
  const registration = await registerCompanion(ctx.cwd, ctx, {
    dir: values.dir,
    createDir: values["create-dir"],
    ...selections,
  });
  ctx.stdout.write(
    registration.added
      ? `Registered ${registration.key} in ${registration.registry}.\n`
      : `Already registered by ${registration.key} in ${registration.registry}.\n`,
  );
  const state = registration.created ? " (created)" : registration.exists ? "" : " (missing)";
  ctx.stdout.write(`Companion: ${registration.dir}${state}\n`);
  ctx.stdout.write(`Next: write the items at the paths \`${ctx.form} config\` reports.\n`);
  writeSelections(ctx, selections);
  return 0;
}

function companionsRootLabel({ alignfirstHome }: CommandContext): string {
  return `${alignfirstHomeLabel(alignfirstHome)}/companions`;
}

/** Parses repeated `<name>=<location>` options; the registry shape validates the locations. */
export function parseItemOptions(
  options: string[],
  usage: string,
): Partial<Record<ItemName, string>> {
  const items: Partial<Record<ItemName, string>> = {};
  for (const option of options) {
    const separator = option.indexOf("=");
    const written = option.slice(0, separator);
    const name = ITEM_NAMES.find((candidate) => candidate === written);
    // compat(aligndev): remove in v1
    if (separator !== -1 && written === LEGACY_SESSIONS_DIR)
      throw new CliError(
        `Invalid --item "${option}": "${LEGACY_SESSIONS_DIR}" was renamed "${SESSIONS_DIR}".\n\n${usage}`,
      );
    if (separator === -1 || name === undefined)
      throw new CliError(
        `Invalid --item "${option}": expected <name>=<location> with a name among ${ITEM_NAMES.join(", ")}.\n\n${usage}`,
      );
    items[name] = option.slice(separator + 1);
  }
  return items;
}

function writeSelections(
  ctx: CommandContext,
  {
    defaultLocation,
    items,
  }: { defaultLocation?: string; items: Partial<Record<ItemName, string>> },
): void {
  if (defaultLocation !== undefined) ctx.stdout.write(`Default location: ${defaultLocation}\n`);
  for (const [name, location] of Object.entries(items))
    ctx.stdout.write(`Item ${name}: ${location}\n`);
}

async function runUnregister(ctx: CommandContext, args: string[]): Promise<number> {
  const root = companionsRootLabel(ctx);
  const usage = `Usage: ${ctx.form} companion unregister [--remove-dir [--force]]

Removes the companion fields from ${root}/registry.json, preserving any
profile selection. Keeps its companion directory, unless --remove-dir.

Options:
  --remove-dir  Also remove the companion directory when it is inside ${root};
                keep it otherwise. Fails, with no change, when it is not empty, is or contains
                ${root}, or overlaps the project or another key's directory.
  --force       With --remove-dir, delete a non-empty companion directory.
`;
  const { values } = parseCommandArgs(usage, () =>
    parseArgs({
      args,
      options: {
        "remove-dir": { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        ...HELP_OPTION,
      },
      strict: true,
    } as const),
  );
  if (printedHelp(ctx, values.help, usage)) return 0;
  const { "remove-dir": removeDir, force } = values;
  if (force && !removeDir) throw new CliError(`--force requires --remove-dir.\n\n${usage}`);
  const removal = await unregisterCompanion(ctx.cwd, ctx, { removeDir, force });
  ctx.stdout.write(`Unregistered ${removal.key} from ${removal.registry}.\n`);
  if (removal.assistant !== null)
    ctx.stdout.write(
      `Kept profile-only entry: ${removal.assistant.profile}. Remove the selection by editing the registry.\n`,
    );
  if (removal.removed) ctx.stdout.write(`Removed companion directory: ${removal.dir}\n`);
  else if (removal.empty !== undefined)
    ctx.stdout.write(
      `Orphaned companion directory: ${removal.dir}${removal.empty ? " (empty)" : ""}\n`,
    );
  for (const path of removal.retainedRuntimePaths)
    ctx.stdout.write(
      `Retained runtime: ${path}. Automatic discovery is being removed; preserve this path for manual cleanup.\n`,
    );
  if (removal.keptOutsideRoot)
    ctx.stdout.write(`Kept: it is outside ${companionsRootLabel(ctx)}. Remove it by hand.\n`);
  return 0;
}

function printedHelp(ctx: CommandContext, help: boolean, usage: string): boolean {
  if (help) ctx.stdout.write(usage);
  return help;
}

/** Wraps `text` into lines of at most `HELP_WIDTH` characters, each starting with `indent`. */
function wrapHelp(text: string, indent: string): string {
  const lines: string[] = [];
  let line = indent;
  for (const word of text.split(" ")) {
    if (line !== indent && line.length + 1 + word.length > HELP_WIDTH) {
      lines.push(line);
      line = indent;
    }
    line += line === indent ? word : ` ${word}`;
  }
  lines.push(line);
  return lines.join("\n");
}
