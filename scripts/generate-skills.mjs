import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCES_DIR = join(ROOT, "packages", "alignfirst", "templates", "skills");
const VARIANTS_DIR = join(ROOT, "skills-variants");
const CLI_PLACEHOLDER = "{{CLI}}";
const RUNNER_CLI_PLACEHOLDER = "{{RUNNER_CLI}}";
const RUNTIME_PLACEHOLDER = "{{RUNTIME}}";
const RUNNER_CLI = "npx -y alignfirst";
const CLOSING = "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.";
const VARIANTS = [
  { dir: "skills", cli: "alignfirst", runtime: "the AlignFirst CLI" },
  { dir: "skills-variants/npx", cli: RUNNER_CLI, runtime: "Node.js or Bun" },
];

const skills = renderSkills();
if (process.argv.includes("--check")) checkSkills(skills);
else writeSkills(skills);

function renderSkills() {
  const skills = [];
  const files = readdirSync(SOURCES_DIR).filter((name) => name.endsWith(".md"));
  for (const file of files.sort()) {
    const name = file.slice(0, -".md".length);
    const source = readFileSync(join(SOURCES_DIR, file), "utf8");
    for (const variant of variantsOf(source))
      skills.push({
        path: join(ROOT, variant.dir, name, "SKILL.md"),
        content: renderSkill(source, variant),
      });
  }
  return skills;
}

// A source without a launcher placeholder calls no CLI: only the default variant gets it.
function variantsOf(source) {
  const callsCli = source.includes(CLI_PLACEHOLDER) || source.includes(RUNNER_CLI_PLACEHOLDER);
  return callsCli ? VARIANTS : VARIANTS.slice(0, 1);
}

function renderSkill(source, variant) {
  const body = source
    .replaceAll(CLI_PLACEHOLDER, variant.cli)
    .replaceAll(RUNNER_CLI_PLACEHOLDER, RUNNER_CLI)
    .replaceAll(RUNTIME_PLACEHOLDER, variant.runtime)
    .trimEnd();
  return body.includes(RUNNER_CLI) ? `${body}\n\n${CLOSING}\n` : `${body}\n`;
}

function checkSkills(skills) {
  const drifts = [
    ...skills.map(describeDrift).filter((drift) => drift !== undefined),
    ...findOrphans(skills).map((path) => `no source: ${relative(ROOT, path)}`),
  ];
  if (drifts.length === 0) return;
  for (const drift of drifts) console.error(drift);
  console.error("Run `node scripts/generate-skills.mjs`, and remove the skills without a source.");
  process.exit(1);
}

function describeDrift({ path, content }) {
  if (!existsSync(path)) return `missing: ${relative(ROOT, path)}`;
  if (readFileSync(path, "utf8") !== content) return `outdated: ${relative(ROOT, path)}`;
}

function findOrphans(skills) {
  if (!existsSync(VARIANTS_DIR)) return [];
  const expected = new Set(skills.map(({ path }) => path));
  return readdirSync(VARIANTS_DIR, { recursive: true })
    .filter((path) => basename(path) === "SKILL.md")
    .map((path) => join(VARIANTS_DIR, path))
    .filter((path) => !expected.has(path))
    .sort();
}

function writeSkills(skills) {
  for (const { path, content } of skills) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}
