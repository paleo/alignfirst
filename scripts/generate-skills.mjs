import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCES_DIR = join(ROOT, "scripts", "skill-sources");
const VARIANTS_DIR = join(ROOT, "skills-variants");
const CLI_PLACEHOLDER = "{{CLI}}";
const METADATA_VERSION_LINE = /^metadata:\n(?:[ \t]+.*\n)*?([ \t]+)version:.*\n/m;
const VARIANTS = [
  {
    dir: "skills",
    runner: "npx -y",
    pinned: true,
    closing: "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.",
  },
  {
    dir: "skills-variants/bun",
    runner: "bunx --bun",
    pinned: true,
    closing: "With Node.js instead of Bun, replace `bunx --bun` with `npx -y`.",
  },
  {
    dir: "skills-variants/unpinned",
    runner: "npx -y",
    pinned: false,
    closing: "With Bun instead of Node.js, replace `npx -y` with `bunx --bun`.",
  },
  {
    dir: "skills-variants/bun-unpinned",
    runner: "bunx --bun",
    pinned: false,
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
    const cli = { packageName, version: readPackageVersion(packageName) };
    for (const variant of VARIANTS)
      skills.push({
        path: join(ROOT, variant.dir, name, "SKILL.md"),
        content: renderSkill(file, source, variant, cli),
      });
  }
  return skills;
}

function readPackageVersion(packageName) {
  const path = join(ROOT, "packages", packageName, "package.json");
  return JSON.parse(readFileSync(path, "utf8")).version;
}

function renderSkill(file, source, variant, cli) {
  if (!source.includes(CLI_PLACEHOLDER))
    throw new Error(`${file}: no ${CLI_PLACEHOLDER} placeholder`);
  const versionLine = METADATA_VERSION_LINE.exec(source);
  if (versionLine === null) throw new Error(`${file}: no version line in metadata`);
  const launcher = variant.pinned
    ? `${variant.runner} ${cli.packageName}@${cli.version}`
    : `${variant.runner} ${cli.packageName}`;
  const insertAt = versionLine.index + versionLine[0].length;
  const pin = variant.pinned ? `${versionLine[1]}cli-version: "${cli.version}"\n` : "";
  const text = source.slice(0, insertAt) + pin + source.slice(insertAt);
  return `${text.replaceAll(CLI_PLACEHOLDER, launcher).trimEnd()}\n\n${variant.closing}\n`;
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
