import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  installStandIns,
  journalCalls,
  readJournal,
  standInEnv,
} from "./fixtures/deployment-standins.mjs";

const template = fileURLToPath(
  new URL(
    "../../skills/openclaw-alignfirst-assistant/assets/openclaw-assistant-template/",
    import.meta.url,
  ),
);
const guard = fileURLToPath(new URL("fixtures/deployment-deny-network.mjs", import.meta.url));
// Base-branch deployed shapes, deliberately not derived from the new profile overlays.
const legacySettings = {
  "claude-code": {
    platform: "openclaw",
    projectsRoot: "~/projects",
    code: { agent: "claude", skipPermissions: true, unset: ["ANTHROPIC_API_KEY"] },
  },
  codex: {
    platform: "openclaw",
    projectsRoot: "~/projects",
    code: {
      agent: "codex",
      skipPermissions: true,
      unset: [
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "CODEX_HOME",
        "CODEX_MANAGED_PACKAGE_ROOT",
        "CODEX_MANAGED_BY_NPM",
      ],
    },
  },
};

test("rendered bootstrap precedes seed replacement and profile-only backup", () => {
  fixture("claude-code", (f) => {
    const original = snapshot(f.home);
    runSection(f, "Maintenance controls");
    runSection(f, "Bootstrap backup before conversion", 0);
    assert.deepEqual(snapshot(f.home), original, "Bootstrap must not migrate deployed state");
    const backup = onlyBackup(f, "bootstrap");
    assert(existsSync(join(backup, "COMPLETE")));
    for (const path of [join(f.home, "backups"), dirname(backup), backup]) {
      assert.equal(lstatSync(path).mode & 0o777, 0o700);
    }
    for (const name of readdirSync(backup)) {
      assert.equal(lstatSync(join(backup, name)).mode & 0o777, 0o600);
    }
    const staging = join(f.root, "private-staging");
    mkdirSync(staging, { mode: 0o700 });
    run(f, "tar", [
      "--extract",
      "--gzip",
      "--same-permissions",
      "--no-same-owner",
      "--file",
      join(backup, "service-home.tar.gz"),
      "--directory",
      staging,
    ]);
    assert.deepEqual(
      snapshot(staging),
      original.filter(([path]) => !path.startsWith(".alignfirst/install")),
      "Every original file, mode and link survives",
    );
    assert(!existsSync(join(staging, "backups")), "Never recursively archive previous backups");
    assert(!existsSync(join(staging, ".alignfirst/install")), "The CLI store is reinstalled");
    runSection(f, "Bootstrap backup before conversion", 1);
    assert.equal(readFileSync(f.deployed, "utf8"), f.originalSettings);
    assert(!existsSync(join(f.home, "seed/old-seed-only")), "Execute the actual seed refresh");
    run(f, "bash", [
      "--noprofile",
      "--norc",
      "-euc",
      section(f, "Writable AlignFirst home", "installations/06-security-hardening.md")[0],
    ]);
    writeFileSync(f.deployed, `${JSON.stringify(f.reviewedSettings, null, 2)}\n`);
    chmodSync(f.deployed, 0o644);
    assert.deepEqual(JSON.parse(readFileSync(f.deployed, "utf8")), f.reviewedSettings);
    // The runbook requires operator-reviewed replacement of former Claude native skill links.
    rmSync(join(f.native, "skills/sharp-writing"));
    cpSync(join(f.home, ".agents/skills/sharp-writing"), join(f.native, "skills/sharp-writing"), {
      recursive: true,
    });
    runSection(f, "Back up");
    const mapped = onlyBackup(f, "deployment");
    assert(existsSync(join(mapped, "native/mapping.json")));
    assert(existsSync(join(mapped, "fixture-openclaw-backup.tar.gz")));
    for (const name of ["state.sqlite", "state.sqlite-wal", "state.sqlite-shm"]) {
      assert.equal(
        readFileSync(join(mapped, "thread-handoff", name), "utf8"),
        `original ${name}\n`,
      );
    }
    assert.equal(
      readFileSync(join(staging, ".alignfirst/settings.json"), "utf8"),
      f.originalSettings,
      "Mapped backup cannot replace the original legacy recovery point",
    );
    const calls = f.calls();
    const first = (name, argument) =>
      calls.findIndex(([called, ...args]) => called === name && args.includes(argument));
    const order = [
      calls.findIndex(([name]) => name === "kill-switch"),
      first("tar", "--create"),
      first("tar", "--list"),
      first("rsync", "--delete"),
      first("chattr", "-ia"),
      first("openclaw", "backup"),
    ];
    assert(
      order.every((index, position) => index > (order[position - 1] ?? -1)),
      `${order}`,
    );
    assert(!calls.some(([name, flag]) => name === "chattr" && flag === "+i"));
    for (const [flag, path] of [
      ["-R", join(f.home, "seed")],
      ["-Rh", join(f.home, ".alignfirst")],
    ])
      assert(
        calls.some((call) => call.join(" ") === `chown ${flag} fixture:fixture ${path}`),
        "Return the seed and the AlignFirst home to the service account",
      );
  });
});

for (const failure of ["create", "list"]) {
  test(`bootstrap tar ${failure} failure leaves no completed recovery point; retry is independent`, () => {
    fixture("codex", (f) => {
      const original = snapshot(f.home);
      runSection(f, "Maintenance controls");
      const failed = run(
        f,
        "bash",
        ["--noprofile", "--norc", "-euc", section(f, "Bootstrap backup before conversion")[0]],
        { STANDIN_FAIL_TAR: failure },
        false,
      );
      assert.notEqual(failed.status, 0);
      const partial = onlyBackup(f, "bootstrap");
      assert(!existsSync(join(partial, "COMPLETE")));
      assert(!existsSync(join(partial, "service-home.tar.gz")));
      assert.deepEqual(snapshot(f.home), original);
      assert(!f.calls().some(([name]) => name === "rsync"));
      runSection(f, "Bootstrap backup before conversion", 0);
      const attempts = readdirSync(join(f.home, "backups/bootstrap"));
      assert.equal(attempts.length, 2);
      assert.equal(
        attempts.filter((name) => existsSync(join(f.home, "backups/bootstrap", name, "COMPLETE")))
          .length,
        1,
      );
    });
  });
}

for (const destination of ["backups", "backups/bootstrap"]) {
  test(`bootstrap rejects a symlinked ${destination} destination`, () => {
    fixture("codex", (f) => {
      runSection(f, "Maintenance controls");
      const target = join(f.root, "untouched");
      mkdirSync(target);
      rmSync(join(f.home, destination), { recursive: true, force: true });
      mkdirSync(dirname(join(f.home, destination)), { recursive: true });
      symlinkSync(target, join(f.home, destination));
      const result = run(
        f,
        "bash",
        ["--noprofile", "--norc", "-euc", section(f, "Bootstrap backup before conversion")[0]],
        {},
        false,
      );
      assert.notEqual(result.status, 0);
      assert.deepEqual(readdirSync(target), []);
      assert.equal(readFileSync(f.deployed, "utf8"), f.originalSettings);
    });
  });
}

function fixture(agent, callback) {
  const root = mkdtempSync(join(tmpdir(), "deployment-bootstrap-"));
  const f = {
    root,
    home: join(root, "home"),
    admin: join(root, "admin"),
    bin: join(root, "bin"),
    journal: join(root, "journal"),
    native: join(root, "home", agent === "codex" ? ".codex" : ".claude"),
    deployed: join(root, "home/.alignfirst/settings.json"),
    infra: join(root, "admin/infra/openclaw"),
    originalSettings: `${JSON.stringify(legacySettings[agent], null, 2)}\n`,
  };
  try {
    for (const path of [f.home, f.admin, f.bin, join(root, "usr/local/sbin")])
      mkdirSync(path, { recursive: true });
    cpSync(join(template, "base"), f.admin, { recursive: true });
    cpSync(join(template, "variants/coding-agents", agent), f.admin, { recursive: true });
    for (const path of files(f.admin)) {
      writeFileSync(
        path,
        readFileSync(path, "utf8")
          .replaceAll("{{SERVICE_USER}}", "fixture")
          .replaceAll("{{ADMIN_REPOSITORY_NAME}}", "admin")
          .replaceAll("{{PORT_RANGE_FIRST}}", "28000")
          .replaceAll("{{PORT_RANGE_LAST}}", "28599")
          .replaceAll("{{ALIGNFIRST_UPDATE_JSON}}", '"autoUpdate": true')
          .replaceAll("/home/fixture", f.home)
          .replaceAll("~/admin", f.admin)
          .replaceAll("/opt/fixture", join(root, "opt/fixture"))
          .replaceAll(
            "/usr/local/sbin/alignfirst-assistant-",
            `${root}/usr/local/sbin/alignfirst-assistant-`,
          )
          .replaceAll("/usr/bin/node", process.execPath),
      );
    }
    f.reviewedSettings = JSON.parse(
      readFileSync(join(f.infra, "alignfirst.settings.json"), "utf8"),
    );
    put(f.deployed, f.originalSettings);
    for (const [path, text] of Object.entries({
      "seed/old-seed-only": "original seed\n",
      "seed/.env": "original fixture env\n",
      ".openclaw/openclaw.json": '{"original":true}\n',
      ".openclaw/secrets/secrets.json": '{"fake":"not-a-credential"}\n',
      ".openclaw/.env": "fixture-only\n",
      ".openclaw/workspace/AGENTS.md": "original workspace\n",
      ".openclaw/workspace/scratch/keep.bin": "original scratch\n",
      ".openclaw/state/sessions.sqlite-wal": "original OpenClaw WAL\n",
      ".config/environment.d/common.conf": "ORIGINAL=1\n",
      ".config/systemd/user/openclaw-gateway.service": "original unit\n",
      ".alignfirst/companions/registry.json": '{"projects":{}}\n',
      ".alignfirst/install/current-version": "1.0.0\n",
      ".alignfirst/companions/project/docs/keep.md": "original companion\n",
      ".agents/skills/sharp-writing/SKILL.md": "original shared skill\n",
      "projects/work-files/.plans/ticket.md": "original work files\n",
      ".npm-system-global/bin/tool": "original protected package\n",
      ".local/share/fnm/aliases/default": "original project runtime\n",
      ".claude.json": '{"originalSavedTrust":true}\n',
    }))
      put(join(f.home, path), text);
    for (const name of ["state.sqlite", "state.sqlite-wal", "state.sqlite-shm"]) {
      put(join(f.home, ".openclaw/thread-handoff", name), `original ${name}\n`);
    }
    put(join(f.native, "auth.json"), '{"fake":"original-native-auth"}\n');
    put(join(f.native, "sessions/original.jsonl"), "original native session\n");
    put(
      join(f.native, agent === "codex" ? "config.toml" : "settings.json"),
      agent === "codex" ? '[projects."fixture"]\ntrust_level = "trusted"\n' : "{}\n",
    );
    put(join(f.native, "trust.json"), '{"original":true}\n');
    put(join(f.native, "skills/executable/run.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(f.native, "skills/executable/run.sh"), 0o751);
    if (agent === "claude-code")
      symlinkSync("../../.agents/skills/sharp-writing", join(f.native, "skills/sharp-writing"));
    mkdirSync(join(f.home, "backups/previous"), { recursive: true });
    put(join(f.home, "backups/previous/keep"), "excluded previous backup\n");
    put(f.journal, "");
    installStandIns(f.bin, [
      "sudo",
      "git",
      ["install", "install.mjs"],
      "id",
      "chattr",
      "chown",
      "rsync",
      "openclaw",
      "tar",
      "find",
    ]);
    installStandIns(join(f.infra, "bin"), [["assistant-kill.sh", "kill-switch"]]);
    f.calls = () => journalCalls(readJournal(f.journal));
    f.env = {
      ...standInEnv({ root, home: f.home, bin: f.bin, journal: f.journal }),
      STANDIN_ROLE: "operator",
      HOME: f.home,
      USER: "fixture",
      LOGNAME: "fixture",
      PATH: `${f.bin}:/usr/bin:/bin`,
      NODE_OPTIONS: `--import=${guard}`,
      LANG: "C.UTF-8",
    };
    callback(f);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function files(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(path, entry.name)) : [join(path, entry.name)],
  );
}

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function snapshot(root, path = root) {
  return readdirSync(path)
    .filter((name) => path !== root || name !== "backups")
    .flatMap((name) => {
      const file = join(path, name);
      const stat = lstatSync(file);
      const record = [
        relative(root, file),
        stat.mode & 0o7777,
        stat.isSymbolicLink()
          ? readlinkSync(file)
          : stat.isDirectory()
            ? "directory"
            : readFileSync(file).toString("base64"),
      ];
      return stat.isDirectory() ? [record, ...snapshot(root, file)] : [record];
    });
}

function onlyBackup(f, kind) {
  const base = join(f.home, "backups", kind);
  const entries = readdirSync(base);
  assert.equal(entries.length, 1);
  return join(base, entries[0]);
}

function section(f, heading, path = "operations/update-assistant.md") {
  const doc = readFileSync(join(f.admin, "docs", path), "utf8");
  const text = doc.split(new RegExp(`\\n#{2,3} ${heading}\\n`))[1]?.split(/\n#{2,3} /u)[0];
  assert(text !== undefined, `Missing section: ${heading}`);
  return [...text.matchAll(/```sh\n([\s\S]*?)\n```/gu)].map((match) => match[1]);
}

function runSection(f, heading, index) {
  const blocks = section(f, heading);
  assert(blocks.length > 0);
  run(f, "bash", [
    "--noprofile",
    "--norc",
    "-euc",
    index === undefined ? blocks.join("\n") : blocks[index],
  ]);
}

function run(f, command, args, env = {}, success = true) {
  const result = spawnSync(command, args, {
    cwd: f.admin,
    env: { ...f.env, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  if (success) assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  return result;
}
