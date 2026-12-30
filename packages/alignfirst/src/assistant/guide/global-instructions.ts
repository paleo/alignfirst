import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { AlignfirstHome } from "../../alignfirst-home.js";
import { errorMessage, isNodeError } from "../../errors.js";
import type { Platform } from "../../harness/harness.js";

const HEADING = "## Global assistant instructions";

interface InstructionsFile {
  path: string;
  content: string;
}

// The last section of the entry guide, built from the `ASSISTANTS.md` of the AlignFirst home, or from
// `ASSISTANTS.<profile>.md` in its place when that file holds text. The content never passes
// through the template renderer, so placeholders and block markers written by the user stay
// literal.
export function renderGlobalInstructions(
  alignfirstHome: AlignfirstHome,
  platform: Platform,
  profile: string | undefined,
): string | undefined {
  const directory = alignfirstHome.path;
  const sharedPath = join(directory, "ASSISTANTS.md");
  const profilePath = profileFilePath(directory, profile);
  const file = readFirst(profilePath === undefined ? [sharedPath] : [profilePath, sharedPath]);
  const location = renderLocation(directory, sharedPath, profilePath);
  if (file === undefined) {
    if (platform === "openclaw") return;
    return `${HEADING}\n\n${location} No instructions are written yet.`;
  }
  const writer = platform === "openclaw" ? " Only the operator writes to these files." : "";
  return [
    HEADING,
    "",
    `${location}${writer} The instructions override the playbook's defaults. A project's assistant instructions prevail on what concerns that project.`,
    "",
    `<assistant-instructions scope="global" file="${file.path}">`,
    file.content,
    "</assistant-instructions>",
  ].join("\n");
}

/** None for a name with a path separator, which would lead out of the directory. */
function profileFilePath(directory: string, profile: string | undefined): string | undefined {
  if (profile === undefined || basename(profile) !== profile) return;
  return join(directory, `ASSISTANTS.${profile}.md`);
}

function readFirst(paths: string[]): InstructionsFile | undefined {
  for (const path of paths) {
    const content = readContent(path);
    if (content !== undefined) return { path, content };
  }
  return;
}

/** The content with trailing whitespace trimmed, or `undefined` when the file is absent or blank. */
function readContent(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw new Error(`Cannot read ${path}: ${errorMessage(error)}`);
  }
  const content = text.trimEnd();
  return content === "" ? undefined : content;
}

function renderLocation(
  directory: string,
  sharedPath: string,
  profilePath: string | undefined,
): string {
  const shared = `The assistant instructions that apply to every project live in \`${sharedPath}\`, for every profile.`;
  const replacement =
    profilePath === undefined
      ? `For the sessions of one profile, \`${join(directory, "ASSISTANTS.<profile>.md")}\``
      : `For the sessions of your profile, \`${profilePath}\``;
  return `${shared} ${replacement} replaces it when it holds text.`;
}
