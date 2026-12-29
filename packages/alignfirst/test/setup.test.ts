import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/cli.js";
import { diagnoseInstructions } from "../src/setup/instructions.js";
import { SETUP_TOPICS } from "../src/setup/topics.js";
import {
  configureGit,
  git,
  initRepository,
  makeCompanionProject,
  makeSink,
  makeTempDir,
  runMain,
  writeRegistry,
  writeSettings,
} from "./helpers.js";

const dirs: string[] = [];
const CONTRACT_PLACEHOLDERS = [
  "{{CMD}}",
  "{{ALIGNFIRST_HOME}}",
  "{{RUNNER_CMD}}",
  "{{TOPICS}}",
  "{{SKILLS}}",
  "{{NPX_SKILLS_INSTALL}}",
  "{{SAMPLE_MANIFEST}}",
  "{{PROJECT_PATH}}",
];
// Fixed facts the guide states whatever the caller's launcher: the explicit Bun form of
// `upgrade-workspaces`, and the launcher of the `npx` skill variant.
const FIXED_LAUNCHERS = ["bunx --bun alignfirst", "npx -y alignfirst"];
// A link to a README, or the words "package README".
const README_POINTER = /README\.md[#)]|package READMEs?/i;
const SETUP_TEMPLATES = fileURLToPath(new URL("../templates/setup/", import.meta.url));
const CANONICAL_SECTION = readFileSync(
  join(SETUP_TEMPLATES, "snippets", "bootstrap.md"),
  "utf-8",
).replaceAll("{{RUNNER_CMD}}", "npx -y alignfirst");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("setup init", () => {
  it("adopts the protocols in the project, then reports every step unchanged", async () => {
    const project = makeProject();
    const first = await runMain(["setup", "init", "--ticket-pattern", "^\\d+$"], { cwd: project });
    expect(first.code).toBe(0);
    expect(JSON.parse(readFileSync(join(project, "alignfirst.json"), "utf-8"))).toEqual({
      schemaVersion: 1,
      conventions: { ticketIdPattern: "^\\d+$" },
      plans: { autoArchive: true },
    });
    expect(existsSync(join(project, ".plans"))).toBe(true);
    expect(existsSync(join(project, ".data"))).toBe(false);
    expect(readFileSync(join(project, ".gitignore"), "utf-8").split("\n")).toEqual([
      ".plans",
      ".data",
      "",
    ]);
    expect(instructionStatus(project, "AGENTS.md")).toBe("current");
    const files = ["alignfirst.json", ".gitignore", "AGENTS.md"].map((name) =>
      readFileSync(join(project, name), "utf-8"),
    );
    const second = await runMain(["setup", "init"], { cwd: project });
    expect(second.code).toBe(0);
    expect(
      ["alignfirst.json", ".gitignore", "AGENTS.md"].map((name) =>
        readFileSync(join(project, name), "utf-8"),
      ),
    ).toEqual(files);
  });

  it("ignores the whole .data directory, including a linked worktree's registry link", async () => {
    const project = makeProject();
    expect((await runMain(["setup", "init"], { cwd: project })).code).toBe(0);
    git(project, "add", ".gitignore");
    git(project, "commit", "--quiet", "-m", "ignore runtime");
    mkdirSync(join(project, ".data/workspace-registry"), { recursive: true });
    const linked = join(dirname(project), "linked");
    git(project, "worktree", "add", "--quiet", "-b", "linked", linked);
    mkdirSync(join(linked, ".data"));
    symlinkSync(
      join(project, ".data/workspace-registry"),
      join(linked, ".data/workspace-registry"),
    );
    writeFileSync(join(linked, ".data/seed.json"), "{}");
    expect(git(linked, "status", "--porcelain", "--untracked-files=all", "--", ".data")).toBe("");
  });

  it.each([[".plans\n.data\n"], ["/.plans\n/.data\n"]])(
    "keeps the existing rules %j",
    async (rules) => {
      const project = makeProject();
      writeFileSync(join(project, ".gitignore"), rules);
      expect((await runMain(["setup", "init"], { cwd: project })).code).toBe(0);
      expect(readFileSync(join(project, ".gitignore"), "utf-8")).toBe(rules);
    },
  );

  it("keeps the .data rule when the project tracks a file in .data", async () => {
    const project = makeProject();
    const rules = ".plans\n.data\n";
    writeFileSync(join(project, ".gitignore"), rules);
    mkdirSync(join(project, ".data"));
    writeFileSync(join(project, ".data/seed.json"), "{}");
    git(project, "add", "-f", ".data/seed.json");
    expect((await runMain(["setup", "init"], { cwd: project })).code).toBe(0);
    expect(readFileSync(join(project, ".gitignore"), "utf-8")).toBe(rules);
    const report = await runMain(["setup", "status"], { cwd: project });
    expect(lineOf(report.stdout, "- Workspace:")).toContain(".data ignored");
  });

  it.each([
    { clone: "a .data clone", runtime: ".data", entry: ".data" },
    { clone: "a legacy clone", runtime: ".local-wt", entry: ".local-wt/workspace-registry" },
  ])("adds bare rules beside directory-only rules in $clone", async ({ runtime, entry }) => {
    const project = makeProject();
    mkdirSync(join(project, ".plans"));
    mkdirSync(join(project, entry), { recursive: true });
    const rules = `.plans/\n${runtime}/\n`;
    writeFileSync(join(project, ".gitignore"), rules);
    expect((await runMain(["setup", "init"], { cwd: project })).code).toBe(0);
    expect(readFileSync(join(project, ".gitignore"), "utf-8")).toBe(`${rules}.plans\n${runtime}\n`);
  });

  it("ignores the legacy .local-wt runtime directory in a legacy clone", async () => {
    const project = makeProject();
    mkdirSync(join(project, ".local-wt/workspace-registry"), { recursive: true });
    const result = await runMain(["setup", "init"], { cwd: project });
    expect(result.code, result.stderr).toBe(0);
    expect(readFileSync(join(project, ".gitignore"), "utf-8").split("\n")).toEqual([
      ".plans",
      ".local-wt",
      "",
    ]);
  });

  it("keeps the repository clean with a companion default location", async () => {
    const { root, home, project, companion } = makeCompanionProject({});
    dirs.push(root);
    rmSync(join(home, ".alignfirst", "companions", "registry.json"));
    const result = await runMain(["setup", "init", "--default-location", "companion"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(0);
    expect(git(project, "status", "--porcelain", "--ignored")).toBe("");
    expect(existsSync(join(companion, "alignfirst.json"))).toBe(true);
    expect(existsSync(join(companion, ".plans"))).toBe(true);
  });

  it("fails on --item without --default-location and changes nothing", async () => {
    const project = makeProject();
    const result = await runMain(["setup", "init", "--item", "docs=project"], { cwd: project });
    expect(result.code).toBe(1);
    expect(git(project, "status", "--porcelain", "--ignored")).toBe("");
  });

  it("validates the work files after the companion step before registering", async () => {
    const { root, home, project } = makeCompanionProject({});
    dirs.push(root);
    const registry = join(home, ".alignfirst", "companions", "registry.json");
    rmSync(registry);
    mkdirSync(join(project, ".plans"));
    writeFileSync(join(project, ".plans", "notes.md"), "tracked\n");
    git(project, "add", ".plans");
    git(project, "commit", "--quiet", "-m", "track plans");
    const result = await runMain(["setup", "init", "--default-location", "project"], {
      cwd: project,
      home,
    });
    expect(result.code).toBe(1);
    expect(existsSync(registry)).toBe(false);
  });

  it("keeps the bytes of an existing configuration", async () => {
    const project = makeProject();
    const config = '{\n  "schemaVersion": 1 }\n';
    writeFileSync(join(project, "alignfirst.json"), config);
    const result = await runMain(["setup", "init", "--default-branch", "trunk"], {
      cwd: project,
    });
    expect(result.code).toBe(0);
    expect(readFileSync(join(project, "alignfirst.json"), "utf-8")).toBe(config);
  });

  it("writes the ignore rules to the exclude file with --git-exclude", async () => {
    const project = makeProject();
    const result = await runMain(["setup", "init", "--git-exclude"], { cwd: project });
    expect(result.code).toBe(0);
    expect(existsSync(join(project, ".gitignore"))).toBe(false);
    expect(git(project, "check-ignore", "--", ".plans", ".data")).toBe(".plans\n.data");
  });

  it("counts an excluded bare rule behind a directory-only .gitignore rule", async () => {
    const project = makeProject();
    mkdirSync(join(project, ".data"));
    writeFileSync(join(project, ".gitignore"), ".plans/\n.data/\n");
    const exclude = join(project, ".git/info/exclude");
    for (let run = 0; run < 2; ++run)
      expect((await runMain(["setup", "init", "--git-exclude"], { cwd: project })).code).toBe(0);
    expect(
      readFileSync(exclude, "utf-8")
        .split("\n")
        .filter((line) => line.startsWith("/")),
    ).toEqual(["/.plans", "/.data"]);
    const report = await runMain(["setup", "status"], { cwd: project });
    expect(lineOf(report.stdout, "- Workspace:")).toContain(".data ignored");
  });
});

describe("setup instructions", () => {
  it("refuses a --file the diagnosis does not read, and writes nothing", async () => {
    const project = makeProject();
    const result = await runMain(
      ["setup", "instructions", "--write", "--file", ".claude/CLAUDE.md"],
      { cwd: project },
    );
    expect(result.code).toBe(1);
    expect(git(project, "status", "--porcelain", "--ignored")).toBe("");
  });

  it("writes the section to the root file named by --file", async () => {
    const project = makeProject();
    writeFileSync(join(project, "AGENTS.md"), "# Agents\n");
    const result = await runMain(["setup", "instructions", "--write", "--file", "CLAUDE.md"], {
      cwd: project,
    });
    expect(result.code).toBe(0);
    expect(readFileSync(join(project, "AGENTS.md"), "utf-8")).toBe("# Agents\n");
    expect(instructionStatus(project, "CLAUDE.md")).toBe("current");
  });
});

describe("setup guide", () => {
  it("renders every topic without placeholders", async () => {
    const cwd = temp();
    for (const { name } of SETUP_TOPICS) {
      const result = await runMain(["setup", "guide", name], { cwd });
      expect(result.code, name).toBe(0);
      for (const placeholder of CONTRACT_PLACEHOLDERS)
        expect(result.stdout, name).not.toContain(placeholder);
    }
  });

  it.each([
    [{}, "alignfirst", "npx -y alignfirst", "npx -y skills"],
    [
      { npm_config_user_agent: "pnpm/10.0.0", npm_command: "dlx" },
      "pnpm dlx alignfirst",
      "pnpm dlx alignfirst",
      "pnpm dlx skills",
    ],
  ])("renders every launcher through the caller's form %j", async (env, cmd, runner, skills) => {
    const cwd = temp();
    const render = async (...args: string[]) => (await runMain(args, { cwd, env })).stdout;
    const guides = [
      await render("setup", "guide"),
      ...(await Promise.all(SETUP_TOPICS.map(({ name }) => render("setup", "guide", name)))),
    ].join("\n");
    const allowed = new Set([cmd, runner, skills, ...FIXED_LAUNCHERS]);
    const launchers = guides.match(/(?:npx -y|pnpm dlx|bunx(?: --bun)?) [\w@/-]+/g) ?? [];
    expect(launchers).toContain(skills);
    expect(launchers.filter((launcher) => !allowed.has(launcher))).toEqual([]);
  });

  it.each(["node", "bun"] as const)("installs the npx variant under %s", async (runtime) => {
    const cwd = temp();
    const env = { PATH: "" };
    const stdout = makeSink();
    const code = await main({
      argv: ["runtime", "alignfirst", "setup", "guide", "skills"],
      cwd,
      home: cwd,
      env,
      evidence: { runtime, env, cwd, executable: "/runtime" },
      stdout,
      stderr: makeSink(),
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain(
      "skills add https://github.com/paleo/alignfirst/tree/main/skills-variants/npx \\\n  --yes --agent universal --agent claude-code",
    );
  });

  it("prints the settings topic for the former name aligndev-settings", async () => {
    const cwd = temp();
    const former = await runMain(["setup", "guide", "aligndev-settings"], { cwd });
    expect(former.code).toBe(0);
    expect(former.stdout).toBe((await runMain(["setup", "guide", "settings"], { cwd })).stdout);
  });

  it("names only registered topics in the templates", () => {
    const names = new Set(SETUP_TOPICS.map(({ name }) => name));
    for (const { file, content } of readSetupTemplates()) {
      for (const [, topic] of content.matchAll(/setup guide ([a-z0-9-]+)/g))
        expect(names, `${file} names ${topic}`).toContain(topic);
    }
  });

  it("points to no README in the templates", () => {
    const offenders = readSetupTemplates()
      .filter(({ content }) => README_POINTER.test(content))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});

describe("setup", () => {
  it("prints the entry guide from setup guide with an invalid configuration", async () => {
    const project = makeProject();
    writeFileSync(join(project, "alignfirst.json"), "{ invalid");
    const result = await runMain(["setup", "guide"], { cwd: project });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("# Setup Guide");
    expect(result.stdout).toContain("alignfirst setup status");
    for (const { name } of SETUP_TOPICS) expect(result.stdout).toContain(`\`${name}\``);
  });

  it("prints the whole report and the guide pointer from setup status with an invalid configuration", async () => {
    const project = makeProject();
    writeFileSync(join(project, "alignfirst.json"), "{ invalid");
    const result = await runMain(["setup", "status"], { cwd: project });
    expect(result.code).toBe(0);
    expect(lineOf(result.stdout, "- Paseo:")).toBeDefined();
    expect(result.stdout.trimEnd().split("\n").at(-1)).toContain("alignfirst setup guide");
  });

  it("prints the entry guide from bare setup", async () => {
    const project = makeProject();
    const bare = await runMain(["setup"], { cwd: project });
    expect(bare).toEqual(await runMain(["setup", "guide"], { cwd: project }));
  });
});

describe("setup state report", () => {
  it.each([
    { rules: ".plans\n.data\n.local\n", state: "ignored" },
    { rules: "/.plans\n/.data\n/.local\n", state: "ignored" },
    { rules: ".plans/\n.data/\n.local/\n", state: "not ignored" },
    { rules: ".plans\n!.plans\n.data\n!.data\n.local\n!.local\n", state: "not ignored" },
  ])("reports the rules $rules as $state", async ({ rules, state }) => {
    const project = makeProject();
    writeFileSync(join(project, ".gitignore"), rules);
    mkdirSync(join(project, ".plans"));
    mkdirSync(join(project, ".local"));
    const absent = await runMain(["setup", "status"], { cwd: project });
    expect(lineOf(absent.stdout, "- Workspace:")).toContain(`.data ${state}; .local ${state}`);
    expect(lineOf(absent.stdout, "- Work files:")).toMatch(new RegExp(`\\), ${state}$`));
    mkdirSync(join(project, ".data"));
    const present = await runMain(["setup", "status"], { cwd: project });
    expect(lineOf(present.stdout, "- Workspace:")).toContain(`.data ${state};`);
  });

  it.each([
    { clone: "a legacy clone", entry: ".local-wt/workspace-registry", runtime: /\.local-wt not / },
    { clone: "a leftover .local-wt", entry: ".local-wt/logs", runtime: /\.data not / },
  ])("routes $clone to the upgrade-data-dir topic", async ({ entry, runtime }) => {
    const project = makeProject();
    mkdirSync(join(project, entry), { recursive: true });
    const result = await runMain(["setup", "status"], { cwd: project });
    expect(result.stdout).toMatch(/^- Legacy: 1 signal$/m);
    expect(result.stdout).toMatch(
      /^ {2}- .*; upgrade guide: alignfirst setup guide upgrade-data-dir$/m,
    );
    expect(lineOf(result.stdout, "- Workspace:")).toMatch(runtime);
  });

  it("reports no runtime legacy signal in a clone on .data", async () => {
    const project = makeProject();
    mkdirSync(join(project, ".data/workspace-registry"), { recursive: true });
    const result = await runMain(["setup", "status"], { cwd: project });
    expect(result.stdout).toMatch(/^- Legacy: none$/m);
  });

  it("reports a shared .local symlink in a linked worktree as ignored", async () => {
    const project = makeProject();
    writeFileSync(join(project, ".gitignore"), ".local\n");
    git(project, "add", ".gitignore");
    git(project, "commit", "--quiet", "-m", "ignore .local");
    mkdirSync(join(project, ".local"));
    const linked = join(dirname(project), "linked");
    git(project, "worktree", "add", "--quiet", "-b", "linked", linked);
    symlinkSync(join(project, ".local"), join(linked, ".local"));
    const result = await runMain(["setup", "status"], { cwd: linked });
    expect(result.stdout).toMatch(/^- Workspace: .*\.local ignored$/m);
  });

  it("reports the Assistant profiles and the coding agents on PATH", async () => {
    const project = makeProject();
    const home = temp();
    writeSettings(home, { code: { profiles: { work: { harness: "codex" } } } });
    const bin = temp();
    for (const name of ["claude", "pi", "grok"])
      writeFileSync(join(bin, name), "", { mode: 0o755 });
    writeFileSync(join(bin, "agy"), "", { mode: 0o644 });
    // `code` drops the bin directories a package runner prepends.
    const runnerBin = join(temp(), "node_modules", ".bin");
    mkdirSync(runnerBin, { recursive: true });
    writeFileSync(join(runnerBin, "codex"), "", { mode: 0o755 });
    const PATH = [runnerBin, bin].join(delimiter);
    const result = await runMain(["setup", "status"], { cwd: project, home, env: { PATH } });
    const item = itemLines(result.stdout, "Assistant");
    expect(item.find((line) => line.includes("work"))).toContain("codex");
    const agents = item.find((line) => line.includes("claude"));
    expect(agents).toContain("pi");
    expect(agents).toContain("grok");
    expect(agents).not.toContain("agy");
    expect(agents).not.toContain("codex");
  });

  it("shows the diagnostic of an ignored profile beside the valid one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const project = makeProject();
    const home = temp();
    writeSettings(home, {
      code: { profiles: { work: { harness: "codex" }, broken: { harness: "emacs" } } },
    });
    const result = await runMain(["setup", "status"], { cwd: project, home, env: { PATH: "" } });
    const item = itemLines(result.stdout, "Assistant");
    expect(item.find((line) => line.includes("work"))).toContain("codex");
    expect(item.filter((line) => line.includes("code.profiles.broken"))).toHaveLength(1);
  });

  it("reads the profiles of the old settings file in use, without a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const project = makeProject();
    const home = temp();
    const path = join(home, ".alignfirst", "aligndev.settings.json");
    mkdirSync(dirname(path));
    writeFileSync(path, JSON.stringify({ code: { profiles: { work: { harness: "codex" } } } }));
    const result = await runMain(["setup", "status"], { cwd: project, home, env: { PATH: "" } });
    const item = itemLines(result.stdout, "Assistant");
    expect(item[0]).toContain(path);
    expect(item.find((line) => line.includes("work"))).toContain("codex");
    expect(warn).not.toHaveBeenCalled();
    expect(result.stderr).toBe("");
  });

  it("routes a leftover AlignDev name to the upgrade topic", async () => {
    const project = makeProject();
    const home = temp();
    mkdirSync(join(home, ".alignfirst"));
    writeFileSync(join(home, ".alignfirst", "aligndev.store.sqlite"), "");
    const result = await runMain(["setup", "status"], { cwd: project, home, env: { PATH: "" } });
    expect(result.stdout).toMatch(/^- Legacy: 1 signal$/m);
    expect(result.stdout).toMatch(
      /^ {2}- .*aligndev\.store\.sqlite.*; upgrade guide: alignfirst setup guide upgrade$/m,
    );
  });

  it("reports only the machine state outside a Git repository", async () => {
    const cwd = temp();
    const result = await runMain(["setup", "status"], { cwd, home: cwd, env: { PATH: "" } });
    expect(result.code).toBe(0);
    const { machine, project } = reportSections(result.stdout);
    expect(machine).toContainEqual(expect.stringMatching(/^- CLI: /));
    expect(machine).toContainEqual(expect.stringMatching(/^- Assistant: /));
    expect(project).toEqual([expect.stringMatching(/^- Git: .*not a repository/)]);
  });

  it("reports an invalid companion registry as a failed machine check outside Git", async () => {
    const cwd = temp();
    mkdirSync(join(cwd, ".alignfirst", "companions"), { recursive: true });
    writeFileSync(join(cwd, ".alignfirst", "companions", "registry.json"), "{ invalid");
    const result = await runMain(["setup", "status"], { cwd, home: cwd, env: { PATH: "" } });
    expect(reportSections(result.stdout).machine).toContainEqual(
      expect.stringMatching(/^- Companion registry: error: .*registry\.json/),
    );
  });

  it("keeps the install state beside an invalid project pin", async () => {
    const cwd = temp();
    writeFileSync(join(cwd, "alignfirst.json"), JSON.stringify({ cliVersion: "^1.0.0" }));
    const result = await runMain(["setup", "status"], { cwd, home: cwd, env: { PATH: "" } });
    const cli = lineOf(result.stdout, "- CLI:");
    expect(cli).toMatch(/; error: .*alignfirst\.json.*cliVersion/);
    expect(cli).toContain("install absent");
  });

  it("keeps the machine checks and the Git failure cause without Git", async () => {
    const cwd = temp();
    mkdirSync(join(cwd, ".config", "alignfirst"), { recursive: true });
    mkdirSync(join(cwd, "app"));
    writeRegistry(cwd, { projects: { "~/app": { dir: "app" } } });
    vi.stubEnv("PATH", "");
    const result = await runMain(["setup", "status"], { cwd, home: cwd, env: { PATH: "" } });
    const { machine, project } = reportSections(result.stdout);
    expect(machine).toContainEqual(expect.stringMatching(/^ {2}- ~\/\.config\/alignfirst; /));
    expect(machine).toContainEqual(expect.stringMatching(/^- Companion registry: valid /));
    expect(project).toEqual([
      expect.stringMatching(/^- Git: error: .+ENOENT; project items skipped$/),
    ]);
  });

  it("reports project-tracked work files as a failed check", async () => {
    const project = makeProject();
    mkdirSync(join(project, ".plans"));
    writeFileSync(join(project, ".plans", "note.md"), "");
    git(project, "add", ".plans");
    git(project, "commit", "--quiet", "-m", "track plans");
    const result = await runMain(["setup", "status"], { cwd: project });
    expect(lineOf(result.stdout, "- Work files:")).toMatch(/^- Work files: error: /);
  });

  it("reports filesystem legacy signals when alignfirst.json is invalid", async () => {
    const project = makeProject();
    writeFileSync(join(project, "alignfirst.json"), "{ invalid");
    writeFileSync(join(project, "workspace.mjs"), "");
    const result = await runMain(["setup", "status"], { cwd: project });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^- Legacy: 1 signal$/m);
    expect(result.stdout).toMatch(
      /^ {2}- workspace\.mjs; upgrade guide: alignfirst setup guide upgrade-workspaces$/m,
    );
  });
});

interface SetupTemplate {
  // Relative to the setup templates directory.
  file: string;
  content: string;
}

function readSetupTemplates(): SetupTemplate[] {
  return readdirSync(SETUP_TEMPLATES, { recursive: true, encoding: "utf-8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => ({ file, content: readFileSync(join(SETUP_TEMPLATES, file), "utf-8") }));
}

/** The item lines under each heading of the report. */
function reportSections(stdout: string): { machine: string[]; project: string[] } {
  expect(stdout.startsWith("# Machine state\n")).toBe(true);
  const [machine, project] = stdout.split("\n# Project state\n");
  const items = (text: string) => text.split("\n").filter((line) => /^( {2})?- /.test(line));
  return { machine: items(machine), project: items(project ?? "") };
}

/** The lines of a report item: its first line and its nested lines. */
function itemLines(stdout: string, item: string): string[] {
  const lines = stdout.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`- ${item}:`));
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("  "));
  return lines.slice(start, end);
}

function lineOf(stdout: string, prefix: string): string | undefined {
  return stdout.split("\n").find((line) => line.startsWith(prefix));
}

function instructionStatus(project: string, file: string): string {
  const content = readFileSync(join(project, file), "utf-8");
  return diagnoseInstructions([{ path: file, content }], CANONICAL_SECTION).status;
}

function makeProject(): string {
  const root = temp();
  configureGit(root);
  const project = join(root, "project");
  initRepository(project);
  return project;
}

function temp(): string {
  const dir = makeTempDir("alignfirst-setup-");
  dirs.push(dir);
  return dir;
}
