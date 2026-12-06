import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCES_DIR = join(ROOT, "scripts", "skill-sources");
const VARIANTS_DIR = join(ROOT, "skills-variants");
const CLI_PLACEHOLDER = "{{CLI}}";
const VARIANTS = [
  {
    dir: "skills",
    runner: "npx -y",
    closing: "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.",
  },
  {
    dir: "skills-variants/bun",
    runner: "bunx --bun",
    closing: "With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.",
  },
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
    const packageName = name === "aligndev" ? "aligndev" : "alignfirst";
    for (const variant of VARIANTS)
      skills.push({
        path: join(ROOT, variant.dir, name, "SKILL.md"),
        content: renderSkill(file, source, variant, packageName),
      });
  }
  return skills;
}

function renderSkill(file, source, variant, packageName) {
  if (!source.includes(CLI_PLACEHOLDER))
    throw new Error(`${file}: no ${CLI_PLACEHOLDER} placeholder`);
  const launcher = `${variant.runner} ${packageName}`;
  return `${source.replaceAll(CLI_PLACEHOLDER, launcher).trimEnd()}\n\n${variant.closing}\n`;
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
