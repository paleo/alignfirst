import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(
  new URL("../../skills/openclaw-alignfirst-assistant/", import.meta.url),
);
// A link to a README, or the words "package README".
const README_POINTER = /README\.md[#)]|package READMEs?/i;

test("installed OpenClaw setup skill keeps its local links inside the skill directory", () => {
  const home = mkdtempSync(join(tmpdir(), "installed-openclaw-setup-skill-"));
  const skill = join(home, ".agents/skills/openclaw-alignfirst-assistant");
  try {
    cpSync(source, skill, { recursive: true });
    const entry = join(skill, "SKILL.md");
    for (const link of localLinks(entry)) assertInstalledDestination(skill, entry, link);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("OpenClaw setup skill and its template point to no README", () => {
  const offenders = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .filter((file) => README_POINTER.test(readFileSync(join(source, file), "utf8")));
  assert.deepEqual(offenders, []);
});

function localLinks(document) {
  const markdown = readFileSync(document, "utf8").replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gmu, "");
  return [...markdown.matchAll(/\]\(([^\s)]+)\)/gu)]
    .map((match) => match[1])
    .filter((link) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(link));
}

function assertInstalledDestination(skill, document, link) {
  const destination = resolve(dirname(document), decodeURIComponent(link.split("#")[0]));
  const description = `${relative(skill, document)} -> ${link}`;
  assert(
    existsSync(destination),
    `Missing installed-skill link target: ${description}; only the skill directory was copied`,
  );
  assert(
    destination.startsWith(`${skill}${sep}`),
    `Link escapes the installed skill: ${description}`,
  );
}
