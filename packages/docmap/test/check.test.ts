import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type MainOptions, main } from "../src/cli.js";

const DOC = "docs/doc.md";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("--report score", () => {
  it.each([
    ["a body of 1,500 words", fence(1500), []],
    ["a body of 1,525 words", fence(1525), [["size", 1]]],
    ["a sentence of 25 words", sentence(25), []],
    ["a sentence of 26 words", sentence(26), [["longSentence", 1]]],
    ["a sentence of 50 words", sentence(50), [["longSentence", 2]]],
    ["a paragraph of 6 sentences", sentence(3).repeat(6), []],
    ["a list item of 7 sentences", `- ${sentence(3).repeat(7)}`, [["longParagraph", 1]]],
    ["30 words with 3 code spans", `\`a\` ${sentence(14)}\`c\` \`d\` ${sentence(13)}`, []],
    [
      "30 words with 4 code spans",
      `\`a\` \`b\` ${sentence(13)}\`c\` \`d\` ${sentence(13)}`,
      [["codeNarration", 1]],
    ],
    [
      "29 words with 5 code spans",
      `\`a\` \`b\` \`c\` ${sentence(12)}\`d\` \`e\` ${sentence(12)}`,
      [],
    ],
    [
      "the history words",
      "It was formerly named so. Previously it differed.",
      [
        ["history", 1],
        ["history", 1],
      ],
    ],
    ["a path to a file", "Read `src/present.ts`.", []],
    ["a path to a missing file", "Read `src/missing.ts`.", [["deadReference", 2]]],
    ["a path to a missing file in a table", "| `src/missing.ts` |", [["deadReference", 2]]],
    ["a path outside the top-level directories", "Read `other/missing.ts`.", []],
    ["a split before a lowercase word", `${sentence(20)} ${sentence(20).toLowerCase()}`, []],
    ["an abbreviation", `${words(10)} e.g. Then ${words(14)}.`, [["longSentence", 1]]],
    [
      "a number before a lowercase word",
      `${words(10)} step 2. then ${words(13)}.`,
      [["longSentence", 1]],
    ],
    ["a colon chain", `${words(10)}: ${words(8)}; ${words(8)}.`, [["longSentence", 1]]],
  ])("scores %s", (_label, body, expected) => {
    expect(scoreOf(body)).toEqual(sortPenalties(expected as [string, number][]));
  });

  it.each([
    ["a summary of 25 words", `summary: ${words(25)}`, []],
    ["a summary of 35 words", `summary: ${words(35)}`, [["frontmatter", 1]]],
    ["6 read_when items", readWhen(6, 3), []],
    ["8 read_when items", readWhen(8, 3), [["frontmatter", 2]]],
    ["a read_when item of 15 words", readWhen(1, 15), []],
    ["a read_when item of 16 words", readWhen(1, 16), [["frontmatter", 1]]],
  ])("scores the frontmatter with %s", (_label, frontmatter, expected) => {
    expect(scoreOf("Body.", frontmatter)).toEqual(expected);
  });

  it("gives the file line of a penalty, frontmatter included", () => {
    const content = `---\ntitle: T\nsummary: ${words(35)}\n---\n\nFirst one.\n${sentence(26)}\n`;
    const { stdout } = runIn(project({ [DOC]: content, "src/present.ts": "" }), ["--report", DOC]);
    expect(penaltyLines(stdout)).toEqual([
      [3, "frontmatter"],
      [7, "longSentence"],
    ]);
  });

  it("removes the size penalty with skip_size_check and keeps the others", () => {
    const body = `${sentence(26)}\n\n${fence(1600)}`;
    expect(scoreOf(body, "skip_size_check: true")).toEqual([["longSentence", 1]]);
  });

  it.each([
    ["a bare-number pattern flags no number", "^\\d+$", "Built in 2026 for 42 users.", []],
    ["a prefixed pattern flags its ticket ID", "^ABC-\\d+$", "Built in ABC-12.", [["history", 1]]],
    ["a fixed-width numeric pattern flags no number", "^\\d{5}$", "Loaded 10000 rows.", []],
    [
      "a pattern ending with an escaped dollar flags its ticket ID",
      "^ITEM-\\d+\\$",
      "Built in ITEM-12$ today.",
      [["history", 1]],
    ],
    [
      "a pattern starting with a symbol flags its ticket ID",
      "^#\\d+$",
      "Fixed in #12.",
      [["history", 1]],
    ],
  ])("%s", (_label, ticketIdPattern, body, expected) => {
    expect(scoreOf(body, "", { ticketIdPattern })).toEqual(expected);
  });
});

describe("--report records", () => {
  it("names a record and lists none of its penalties", () => {
    const record = "docs/decisions/choice.md";
    const cwd = project({
      [record]: "# Choice\n\nFormerly in `src/missing.ts`.\n",
      "src/present.ts": "",
    });
    for (const target of [[], [record]]) {
      const { stdout } = runIn(cwd, ["--report", ...target]);
      expect(stdout).toContain(record);
      expect(stdout).not.toMatch(/history|deadReference/);
    }
  });
});

describe("--check errors", () => {
  it.each([
    ["a relative file", "[x](target.md)", 0],
    ["a missing file", "[x](missing.md)", 1],
    ["a file from the reference root", "[x](/README.md)", 0],
    ["a missing file from the reference root", "[x](/missing.md)", 1],
    ["a directory", "[x](sub)", 0],
    ["a heading", "[x](target.md#setup)", 0],
    ["a repeated heading", "[x](target.md#setup-1)", 0],
    ["a missing heading", "[x](target.md#setup-2)", 1],
    ["an explicit anchor", "[x](target.md#custom)", 0],
    ["an underlined heading", "[x](target.md#underlined)", 0],
    ["a heading with closing hashes", "[x](target.md#closed)", 0],
    ["a heading of the document", "[x](#own-heading)", 0],
    ["a missing heading of the document", "[x](#missing)", 1],
    ["a target with a scheme", "[x](https://example.com/missing.md)", 0],
    ["a link in a code span", "`[x](missing.md)`", 0],
    ["a link in a fence", "```\n[x](missing.md)\n```", 0],
    ["an escaped link", "\\[x](missing.md)", 0],
    ["a scheme-relative target", "[x](//example.com/missing.md)", 0],
    ["a missing file with a title", '[x](missing.md "Title")', 1],
    ["a missing file through a reference", "[x][ref]\n\n[ref]: missing.md", 1],
    ["a footnote", "Text.[^1]\n\n[^1]: A note.", 0],
    ["a file whose path holds parentheses", "[x](/app/(auth)/page.tsx)", 0],
    ["a file whose path holds parentheses, with a title", '[x](/app/(auth)/page.tsx "T")', 0],
    ["a missing file whose path holds parentheses", "[x](/app/(other)/page.tsx)", 1],
    ["an anchor inside a fence", "[x](target.md#fenced)", 1],
  ])("checks a link to %s", (_label, link, code) => {
    const cwd = project({
      "README.md": "# Readme\n",
      "app/(auth)/page.tsx": "",
      "docs/target.md":
        '# Target\n\n## Setup\n\n## Setup\n\nUnderlined\n===\n\n## Closed ##\n\n<a id="custom"></a>\n\n```html\n<a id="fenced"></a>\n```\n',
      "docs/sub/inner.md": "# Inner\n",
      [DOC]: `# Doc\n\n## Own Heading\n\n${link}\n`,
    });
    const result = runIn(cwd, ["--check"]);
    expect(result.code).toBe(code);
    if (code === 1) expect(result.stdout).toMatch(/^docs\/doc\.md: /);
  });

  it("passes a dead link with --skip-link-check", () => {
    const cwd = project({ [DOC]: "# Doc\n\n[x](missing.md)\n" });
    expect(runIn(cwd, ["--check", "--skip-link-check"]).code).toBe(0);
  });

  it("keeps the other errors with --skip-link-check", () => {
    const cwd = project({ [DOC]: "[x](missing.md)\n" });
    const { code, stdout } = runIn(cwd, ["--check", "--skip-link-check"]);
    expect(code).toBe(1);
    expect(stdout).not.toContain("missing.md");
  });

  it("fails a dead link in a record", () => {
    const cwd = project({ "docs/decisions/choice.md": "# Choice\n\n[x](missing.md)\n" });
    const { code, stdout } = runIn(cwd, ["--check"]);
    expect(code).toBe(1);
    expect(stdout).toContain("missing.md");
  });

  it("rejects a skip_size_check other than true", () => {
    const cwd = project({ [DOC]: "---\ntitle: Doc\nskip_size_check: yes\n---\n" });
    const { code, stdout } = runIn(cwd, ["--check"]);
    expect(code).toBe(1);
    expect(stdout).toMatch(/^docs\/doc\.md: /);
  });

  it("finds no title in an indented fence", () => {
    const cwd = project({ [DOC]: "   ```\n# Sample\n   ```\n" });
    expect(runIn(cwd, ["--check"]).code).toBe(1);
  });

  it("checks the name of a given directory", () => {
    const cwd = project({ "docs/bad dir/doc.md": "# Doc\n" });
    expect(runIn(cwd, ["--check", "bad dir"]).code).toBe(1);
  });

  it("checks only the given paths", () => {
    const cwd = project({ "docs/a/bad.md": "No title.\n", [DOC]: "# Doc\n" });
    expect(runIn(cwd, ["--check", DOC]).code).toBe(0);
    expect(runIn(cwd, ["--check", "a"]).code).toBe(1);
  });
});

describe("--check --base ratchet", () => {
  it.each([
    [
      "an unchanged document above the threshold",
      { [DOC]: heavyDoc(2) },
      {},
      ["--threshold", "1"],
      0,
    ],
    [
      "a document above the threshold that got worse",
      { [DOC]: heavyDoc(2) },
      { [DOC]: heavyDoc(3) },
      ["--threshold", "1"],
      1,
    ],
    ["a new document above the threshold", {}, { [DOC]: heavyDoc(2) }, ["--threshold", "1"], 1],
    [
      "a document below the threshold that got worse",
      { [DOC]: heavyDoc(1) },
      { [DOC]: heavyDoc(2) },
      ["--threshold", "2"],
      0,
    ],
    [
      "a document above the ceiling that grew",
      { [DOC]: longDoc(30_100) },
      { [DOC]: longDoc(30_200) },
      ["--threshold", "100000"],
      1,
    ],
    [
      "a document above the ceiling that grew with skip_size_check",
      { [DOC]: longDoc(30_100, "skip_size_check: true\n") },
      { [DOC]: longDoc(30_200, "skip_size_check: true\n") },
      ["--threshold", "100000"],
      0,
    ],
    [
      "a new record above the threshold in a nested directory",
      {},
      { "docs/reports/2026/audit.md": heavyDoc(2) },
      ["--threshold", "1"],
      0,
    ],
    [
      "a new document beside a record directory whose name starts the same",
      {},
      { "docs/decisions-archive/choice.md": heavyDoc(2) },
      ["--threshold", "1"],
      1,
    ],
    [
      "a new document under a default record directory that --record-dir replaces",
      {},
      { "docs/decisions/choice.md": heavyDoc(2) },
      ["--threshold", "1", "--record-dir", "adr"],
      1,
    ],
  ] as const)("checks %s", (_label, committed, changed, args, code) => {
    const cwd = repository({ "README.md": "# Readme\n", ...committed });
    for (const [path, content] of Object.entries(changed)) write(cwd, path, content);
    expect(runIn(cwd, ["--check", "--base", "base", ...args]).code).toBe(code);
  });

  it("holds no record with an empty list of record directories", () => {
    const cwd = repository({ "README.md": "# Readme\n" });
    write(cwd, "docs/decisions/choice.md", heavyDoc(2));
    const args = ["--check", "--base", "base", "--threshold", "1"];
    expect(runIn(cwd, args, { recordDirs: [] }).code).toBe(1);
  });

  it("names the kind that rose and lists the penalties absent at the base", () => {
    const old = Array.from({ length: 6 }, () => sentence(51)).join("\n\n");
    const cwd = repository({ [DOC]: `# Doc\n\n${old}\n` });
    write(cwd, DOC, `# Doc\n\n${sentence(26)}\n\n${old}\n`);
    const { stdout } = runIn(cwd, ["--check", "--base", "base", "--threshold", "1"]);
    expect(stdout).toContain("longSentence +1");
    expect(penaltyLines(stdout)).toEqual([[3, "longSentence"]]);
  });

  it("lists a size penalty that rose before the heavier new penalties", () => {
    const added = Array.from({ length: 5 }, () => sentence(52)).join("\n\n");
    const cwd = repository({ [DOC]: `# Doc\n\n${fence(1499)}\n` });
    write(cwd, DOC, `# Doc\n\n${fence(1270)}\n\n${added}\n`);
    const { stdout } = runIn(cwd, ["--check", "--base", "base", "--threshold", "1"]);
    expect(stdout.split("\n")[1]).toMatch(/ size /);
  });

  it("gives the size at the base on a size penalty that rose", () => {
    const sized = (count: number) => `---\ntitle: T\n---\n\n${fence(count)}\n`;
    const cwd = repository({ [DOC]: sized(1525) });
    write(cwd, DOC, sized(1600));
    const { stdout } = runIn(cwd, ["--check", "--base", "base", "--threshold", "0"]);
    expect(stdout).toContain("size +3");
    expect(stdout).toMatch(/ size .*\b1600\b.*\b1525\b/);
  });

  it("fails the document that names a file removed since the base", () => {
    const cwd = repository({
      [DOC]: "# Doc\n\nRead `src/removed.ts`.\n",
      "src/removed.ts": "",
      "src/kept.ts": "",
    });
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "0"]).code).toBe(0);
    rmSync(join(cwd, "src/removed.ts"));
    const { code, stdout } = runIn(cwd, ["--check", "--base", "base", "--threshold", "0"]);
    expect(code).toBe(1);
    expect(stdout).toContain(DOC);
  });

  it("fails the document that names a file whose directory was removed since the base", () => {
    const cwd = repository({ [DOC]: "# Doc\n\nRead `src/file.ts`.\n", "src/file.ts": "" });
    rmSync(join(cwd, "src"), { recursive: true });
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "0"]).code).toBe(1);
  });
});

describe("--check --base ratchet against an unchanged checkout", () => {
  it("passes a document checked out with CRLF line endings", () => {
    const cwd = repository({ [DOC]: longDoc(30_100) });
    write(cwd, DOC, longDoc(30_100).replaceAll("\n", "\r\n"));
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "100000"]).code).toBe(0);
  });

  it("passes a symlink to a document", () => {
    const cwd = project({ "README.md": heavyDoc(2) });
    mkdirSync(join(cwd, "docs"));
    symlinkSync("../README.md", join(cwd, "docs/alias.md"));
    commitAsBase(cwd);
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "1"]).code).toBe(0);
  });

  it("passes a symlink through a directory symlink whose target ends with a slash", () => {
    const cwd = project({ "guides/real.md": heavyDoc(2) });
    mkdirSync(join(cwd, "docs"));
    symlinkSync("../guides/", join(cwd, "docs/shared"));
    symlinkSync("shared/real.md", join(cwd, "docs/alias.md"));
    commitAsBase(cwd);
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "1"]).code).toBe(0);
  });

  it("passes a renamed document", () => {
    const cwd = repository({ [DOC]: heavyDoc(2) });
    git(cwd, "mv", DOC, "docs/moved.md");
    expect(runIn(cwd, ["--check", "--base", "base", "--threshold", "1"]).code).toBe(0);
  });
});

describe("usage errors", () => {
  it.each([
    ["a negative threshold", ["--check", "--base", "base", "--threshold", "-1"]],
    ["a fractional threshold", ["--report", "--threshold", "1.5"]],
    ["an unknown base", ["--check", "--base", "unknown"]],
    ["a missing path", ["--check", "docs/missing.md"]],
    ["a missing base", ["--check", "--base"]],
    ["a missing record directory", ["--report", "--record-dir"]],
    ["a record directory outside the docs root", ["--report", "--record-dir", "../adr"]],
  ])("returns 2 on %s", (_label, args) => {
    const cwd = repository({ [DOC]: "# Doc\n" });
    const { code, stderr } = runIn(cwd, args);
    expect(code).toBe(2);
    expect(stderr).not.toBe("");
  });

  it("returns 2 on a base outside a Git repository", () => {
    const cwd = project({ [DOC]: "# Doc\n" });
    expect(runIn(cwd, ["--check", "--base", "main"]).code).toBe(2);
  });
});

function scoreOf(
  body: string,
  frontmatter = "",
  options: Partial<MainOptions> = {},
): [string, number][] {
  const content = `---\ntitle: T\n${frontmatter}\n---\n\n${body}\n`;
  const cwd = project({ [DOC]: content, "src/present.ts": "" });
  const { stdout } = runIn(cwd, ["--report", DOC], options);
  return sortPenalties(
    [...stdout.matchAll(/^docs\/doc\.md:\d+ {2}(\w+) {2}(\d+) {2}/gm)].map(([, kind, points]) => [
      kind,
      Number(points),
    ]),
  );
}

function penaltyLines(stdout: string): [number, string][] {
  return [...stdout.matchAll(/^docs\/doc\.md:(\d+) {2}(\w+) {2}/gm)]
    .map(([, line, kind]): [number, string] => [Number(line), kind])
    .sort(([a], [b]) => a - b);
}

function sortPenalties(penalties: [string, number][]): [string, number][] {
  return penalties.toSorted(([a], [b]) => a.localeCompare(b));
}

function words(count: number): string {
  return Array.from({ length: count }, () => "word").join(" ");
}

function sentence(count: number): string {
  return `Word ${words(count - 1)}. `;
}

function fence(count: number): string {
  return `\`\`\`\n${words(count)}\n\`\`\``;
}

function readWhen(items: number, wordsPerItem: number): string {
  return `read_when:\n${Array.from({ length: items }, () => `  - ${words(wordsPerItem)}`).join("\n")}`;
}

// Each history word is one point.
function heavyDoc(points: number): string {
  return `# Doc\n\n${Array.from({ length: points }, () => "It was formerly so.").join(" ")}\n`;
}

function longDoc(characters: number, frontmatter = ""): string {
  const head = `---\ntitle: Doc\n${frontmatter}---\n\n\`\`\`\n`;
  return `${head}${"x".repeat(characters - head.length - 4)}\n\`\`\`\n`;
}

function project(files: Record<string, string>): string {
  const cwd = mkdtempSync(join(tmpdir(), "docmap-check-"));
  dirs.push(cwd);
  for (const [path, content] of Object.entries(files)) write(cwd, path, content);
  return cwd;
}

function write(cwd: string, path: string, content: string): void {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
}

/** A repository whose branch `base` holds the given files. */
function repository(files: Record<string, string>): string {
  const cwd = project(files);
  commitAsBase(cwd);
  return cwd;
}

function commitAsBase(cwd: string): void {
  git(cwd, "init", "--quiet");
  git(cwd, "add", "--all");
  git(cwd, "commit", "--quiet", "--allow-empty", "-m", "base");
  git(cwd, "branch", "base");
}

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "ignore" },
  );
}

function runIn(cwd: string, args: string[], options: Partial<MainOptions> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = main({
    ...options,
    argv: ["node", "docmap", ...args],
    cwd,
    stdout: { write: (s) => void stdout.push(s) },
    stderr: { write: (s) => void stderr.push(s) },
  });
  return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}
