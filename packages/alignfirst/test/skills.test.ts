import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { COMMAND_SKILLS, MANAGED_SKILLS, OPTIONAL_SKILLS } from "../src/skills.js";
import { renderShippedSkill } from "../src/skills/shipped.js";
import { makeTempDir, runMain, writeInstall, writeSettings } from "./helpers.js";

const REPOSITORY_SKILLS = fileURLToPath(new URL("../../../skills", import.meta.url));
const COMMAND_SET = [
  "alspec",
  "alplan",
  "al",
  "alcatchup",
  "alcatchupaad",
  "alcatchupspec",
  "almerge",
  "alreview",
  "aldescription",
  "alassistant",
].sort();

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("shipped skills", () => {
  // The CLI and `scripts/generate-skills.mjs` render the same sources: they must agree.
  it.each(MANAGED_SKILLS)("renders %s as its committed default variant", (name) => {
    const committed = readFileSync(join(REPOSITORY_SKILLS, name, "SKILL.md"), "utf8");
    expect(renderShippedSkill(name)).toBe(committed);
  });
});

describe("skills install", () => {
  it("installs the command skills and links it into every Claude directory", async () => {
    const home = installedHome();
    const envDir = makeDir(home, "claude-env");
    const profileDir = makeDir(home, "claude-profile");
    mkdirSync(join(home, ".claude"));
    writeSettings(home, {
      code: { profiles: { work: { harness: "claude", configDir: profileDir } } },
    });
    const env = { CLAUDE_CONFIG_DIR: envDir };

    expect((await skills(home, ["install"], env)).code).toBe(0);
    expect(installedSkills(home)).toEqual(COMMAND_SET);
    for (const name of COMMAND_SKILLS) {
      expect(readFileSync(skillFile(home, name), "utf8")).toBe(committedSkill(name));
      for (const directory of [join(home, ".claude"), envDir, profileDir])
        expect(isLinked(directory, home, name)).toBe(true);
    }

    expect((await skills(home, ["install", "--skill", "alignfirst"], env)).code).toBe(0);
    expect(installedSkills(home)).toContain("alignfirst");
    expect(isLinked(profileDir, home, "alignfirst")).toBe(true);
  });

  it.each([
    { args: ["--commands"], expected: COMMAND_SET },
    {
      args: ["--commands", "--skill", "alignfirst", "--skill", "paseo-alignfirst-workspace"],
      expected: [...COMMAND_SET, "alignfirst", "paseo-alignfirst-workspace"],
    },
    { args: ["--skill", "alignfirst"], expected: ["alignfirst"] },
  ])("installs exactly the selection for $args", async ({ args, expected }) => {
    const home = installedHome();

    const result = await skills(home, ["install", ...args]);
    expect(result.code, result.stderr).toBe(0);
    expect(installedSkills(home)).toEqual(expected.toSorted());
  });

  it.each([
    { args: ["--skill"] },
    { args: ["--skill", "alignfirst", "--skill", "unknown-skill"] },
    { args: ["--commands=alignfirst"] },
    { args: ["alignfirst"] },
    { args: ["--skill", "alignfirst", "paseo-alignfirst-workspace"] },
  ])("rejects $args before installing any skill", async ({ args }) => {
    const home = installedHome();

    expect((await skills(home, ["install", ...args])).code).toBe(1);
    expect(existsSync(join(home, ".agents", "skills"))).toBe(false);
  });

  it.each([
    { args: ["update", "--commands"] },
    { args: ["update", "--skill", "alspec"] },
    { args: ["remove", "--all", "--commands"] },
    { args: ["remove", "--all", "--skill", "alignfirst"] },
    { args: ["remove", "alspec"] },
    { args: ["remove", "--skill", "alspec", "alignfirst"] },
  ])("rejects $args without changing installed skills", async ({ args }) => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    writeOutdatedSkill(home, "alignfirst");

    expect((await skills(home, args)).code).toBe(1);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe("outdated\n");
    expect(readFileSync(skillFile(home, "alignfirst"), "utf8")).toBe("outdated\n");
  });

  it("replaces a directory that holds the path of a link", async () => {
    const home = installedHome();
    const foreign = join(home, ".claude", "skills", "alspec");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "SKILL.md"), "foreign\n");

    expect((await skills(home, ["install"])).code).toBe(0);
    expect(lstatSync(foreign).isSymbolicLink()).toBe(true);
    expect(isLinked(join(home, ".claude"), home, "alspec")).toBe(true);
  });

  it("keeps the canonical folders when the Claude skills directory links to them", async () => {
    const home = installedHome();
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(home, ".claude"));
    symlinkSync(join(home, ".agents", "skills"), join(home, ".claude", "skills"));

    expect((await skills(home, ["install"])).code).toBe(0);
    expect((await skills(home, ["install"])).code).toBe(0);
    for (const name of COMMAND_SKILLS)
      expect(readFileSync(skillFile(home, name), "utf8")).toBe(committedSkill(name));
  });

  it.each([
    { state: "without a CLI install", installed: false, settings: {} },
    { state: "when manageSkills is false", installed: true, settings: { manageSkills: false } },
    { state: "on an invalid manageSkills", installed: true, settings: { manageSkills: "no" } },
    {
      state: "from another release than the machine pin",
      installed: true,
      settings: { cliVersion: "0.0.1" },
    },
  ])("fails $state", async ({ installed, settings }) => {
    const home = makeTempDir("alignfirst-skills-");
    dirs.push(home);
    if (installed) writeInstall(home);
    writeSettings(home, settings);

    expect((await skills(home, ["install"])).code).toBe(1);
    expect(existsSync(join(home, ".agents", "skills"))).toBe(false);
  });

  it.runIf(process.getuid?.() !== 0)(
    "fails on a Claude directory without write access, after writing the skills",
    async () => {
      const home = installedHome();
      const claudeSkills = join(home, ".claude", "skills");
      mkdirSync(claudeSkills, { recursive: true });
      chmodSync(claudeSkills, 0o555);
      try {
        expect((await skills(home, ["install"])).code).toBe(1);
        expect(installedSkills(home)).toEqual([...COMMAND_SKILLS].sort());
      } finally {
        chmodSync(claudeSkills, 0o755);
      }
    },
  );
});

describe("in conflict with npx skills", () => {
  it.each([{ args: ["install", "--skill", "alignfirst"] }, { args: ["remove", "--all"] }])(
    "fails on $args and reports how to migrate without writing",
    async ({ args }) => {
      const home = installedHome();
      writeOutdatedSkill(home, "alspec");
      const path = writeLock(home, {
        version: 3,
        skills: {
          alspec: { source: "paleo/alignfirst" },
          alplan: { source: "another/repo" },
          "paseo-alignfirst-workspace": { source: "paleo/alignfirst" },
          alignfirst: { source: "paleo/alignfirst" },
          aligndev: { source: "paleo/alignfirst" },
        },
      });
      const before = readFileSync(path, "utf8");

      const result = await skills(home, args);
      expect(result.code).toBe(1);
      expect(migrationCommands(result.stderr)).toEqual([
        "npx -y skills remove --global --yes paleo/alignfirst",
        "alignfirst skills install --commands --skill alignfirst --skill paseo-alignfirst-workspace",
      ]);
      expect(readFileSync(path, "utf8")).toBe(before);
      expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe("outdated\n");
      expect(installedSkills(home)).toEqual(["alspec"]);
    },
  );

  it.each([
    { args: ["install"], selection: "--commands --skill alignfirst" },
    { args: ["install", "--skill", "alignfirst"], selection: "--skill alignfirst" },
  ])(
    "preserves the selection of $args in an optional-only conflict",
    async ({ args, selection }) => {
      const home = installedHome();
      writeLock(home, lockWith("alignfirst"));

      const result = await skills(home, args);
      expect(result.code).toBe(1);
      expect(migrationCommands(result.stderr)).toEqual([
        "npx -y skills remove --global --yes paleo/alignfirst",
        `alignfirst skills install ${selection}`,
      ]);
    },
  );

  it("leaves skills unchanged on update when the lock tracks a conflicting name from another source", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    const path = writeLock(home, {
      version: 3,
      skills: {
        alspec: { source: "another/repo" },
        aligndev: { source: "paleo/alignfirst" },
        "alignfirst-openclaw-setup": { source: "paleo/alignfirst" },
      },
    });
    const before = readFileSync(path, "utf8");

    const result = await skills(home, ["update"]);
    expect(result.code).toBe(0);
    expect(migrationCommands(result.stderr)).toEqual([
      "npx -y skills remove --global --yes paleo/alignfirst",
      "alignfirst skills install",
    ]);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe("outdated\n");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it.each([{ args: ["doctor"] }, { args: ["setup", "status"] }])(
    "$args reports the conflict without migration commands when settings block reinstall",
    async ({ args }) => {
      const home = installedHome();
      const lock = writeLock(home, lockWith("alignfirst"));
      const settings = join(home, ".alignfirst", "settings.json");
      writeFileSync(settings, "{");

      const result = await runMain(args, { cwd: home, home, env: {} });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(lock);
      expect(result.stdout).toContain(settings);
      expect(migrationCommands(result.stdout)).toEqual([]);
      expect(result.stdout).toContain("alignfirst setup guide settings");
    },
  );

  it("reports the conflict without migration commands when the CLI is not installed", async () => {
    const home = makeTempDir("alignfirst-skills-");
    dirs.push(home);
    const lock = writeLock(home, lockWith("alspec"));

    const result = await skills(home, ["remove", "--all"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(lock);
    expect(migrationCommands(result.stderr)).toEqual([]);
  });

  it("updates managed skills when the lock tracks only outside and former skills", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    writeLock(home, {
      version: 3,
      skills: {
        aligndev: { source: "paleo/alignfirst" },
        "alignfirst-openclaw-setup": { source: "paleo/alignfirst" },
      },
    });

    expect((await skills(home, ["update"])).code).toBe(0);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe(committedSkill("alspec"));
  });
});

describe("skills update", () => {
  it("rewrites an outdated skill and installs no other", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");

    expect((await skills(home, ["update"])).code).toBe(0);
    expect(installedSkills(home)).toEqual(["alspec"]);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe(committedSkill("alspec"));
  });

  it("warns about no missing skill when alassistant is installed alone", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alassistant");

    const result = await skills(home, ["update"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(installedSkills(home)).toEqual(["alassistant"]);
  });

  it("removes a retired skill and its link", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    writeOutdatedSkill(home, "aldispatcher");
    const claudeSkills = join(home, ".claude", "skills");
    mkdirSync(claudeSkills, { recursive: true });
    symlinkSync(
      join(home, ".agents", "skills", "aldispatcher"),
      join(claudeSkills, "aldispatcher"),
    );

    expect((await skills(home, ["update"])).code).toBe(0);
    expect(readdirSync(join(home, ".agents", "skills"))).toEqual(["alspec"]);
    expect(readdirSync(claudeSkills)).toEqual(["alspec"]);
  });

  it.each([
    ["conflict", (home: string) => writeLock(home, lockWith("alspec"))],
    ["retired-only conflict", (home: string) => writeLock(home, lockWith("aldispatcher"))],
    ["disabled", (home: string) => writeSettings(home, { manageSkills: false })],
    [
      "default release of another version",
      (home: string) =>
        writeFileSync(join(home, ".alignfirst", "install", "current-version"), "0.0.1\n"),
    ],
  ])("changes nothing in the %s state", async (_state, prepare) => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    writeOutdatedSkill(home, "aldispatcher");
    prepare(home);

    expect((await skills(home, ["update"])).code).toBe(0);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe("outdated\n");
    expect(installedSkills(home)).toContain("aldispatcher");
  });

  it("fails on a malformed npx skills lock and changes nothing", async () => {
    const home = installedHome();
    writeOutdatedSkill(home, "alspec");
    mkdirSync(join(home, ".agents"), { recursive: true });
    writeFileSync(join(home, ".agents", ".skill-lock.json"), "{");

    expect((await skills(home, ["update"])).code).toBe(1);
    expect(readFileSync(skillFile(home, "alspec"), "utf8")).toBe("outdated\n");
  });
});

describe("skills remove", () => {
  it("removes a skill and its links, without a CLI install", async () => {
    const home = installedHome();
    mkdirSync(join(home, ".claude"));
    expect((await skills(home, ["install"])).code).toBe(0);
    const gemini = join(home, ".gemini", "config", "skills");
    mkdirSync(gemini, { recursive: true });
    symlinkSync(join(home, ".agents", "skills", "alspec"), join(gemini, "alspec"));
    rmSync(join(home, ".alignfirst", "install"), { recursive: true });

    expect((await skills(home, ["remove", "--skill", "alspec"])).code).toBe(0);
    expect(installedSkills(home)).not.toContain("alspec");
    expect(installedSkills(home)).toContain("alplan");
    expect(isPathHeld(join(home, ".claude", "skills", "alspec"))).toBe(false);
    expect(isPathHeld(join(gemini, "alspec"))).toBe(false);
  });

  it("removes every installed managed skill with --all and leaves a foreign skill", async () => {
    const home = installedHome();
    expect(
      (await skills(home, ["install", ...OPTIONAL_SKILLS.flatMap((name) => ["--skill", name])]))
        .code,
    ).toBe(0);
    const foreign = join(home, ".agents", "skills", "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "foreign\n");

    expect((await skills(home, ["remove", "--all"])).code).toBe(0);
    expect(installedSkills(home)).toEqual(["foreign"]);
  });
});

function installedHome(): string {
  const home = makeTempDir("alignfirst-skills-");
  dirs.push(home);
  writeInstall(home);
  return home;
}

function makeDir(home: string, name: string): string {
  const path = join(home, name);
  mkdirSync(path);
  return path;
}

function skills(home: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return runMain(["skills", ...args], { cwd: home, home, env });
}

function migrationCommands(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\bskills (?:remove|install)\b/.test(line));
}

function skillFile(home: string, name: string): string {
  return join(home, ".agents", "skills", name, "SKILL.md");
}

function committedSkill(name: string): string {
  return readFileSync(join(REPOSITORY_SKILLS, name, "SKILL.md"), "utf8");
}

/** The folders of `~/.agents/skills` that hold a `SKILL.md`. */
function installedSkills(home: string): string[] {
  const root = join(home, ".agents", "skills");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => existsSync(join(root, name, "SKILL.md")))
    .sort();
}

/** Unlike `existsSync`, true for a dangling symlink. */
function isPathHeld(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function isLinked(directory: string, home: string, name: string): boolean {
  const link = join(directory, "skills", name);
  return (
    existsSync(link) && realpathSync(link) === realpathSync(join(home, ".agents", "skills", name))
  );
}

function writeOutdatedSkill(home: string, name: string): void {
  mkdirSync(join(home, ".agents", "skills", name), { recursive: true });
  writeFileSync(skillFile(home, name), "outdated\n");
}

function lockWith(name: string): object {
  return { version: 3, skills: { [name]: { source: "paleo/alignfirst" } } };
}

function writeLock(home: string, lock: object): string {
  const path = join(home, ".agents", ".skill-lock.json");
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(lock, undefined, 2)}\n`);
  return path;
}
