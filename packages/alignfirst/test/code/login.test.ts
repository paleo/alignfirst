import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderLoginInstructions } from "../../src/code/login.js";
import { type CodeConfig, resolveCodeConfig } from "../../src/code/code-config.js";
import { CODING_AGENT_IDS } from "../../src/harness/registry.js";
import { assistantSettingsOf } from "../../src/settings.js";
import { launchCallerOf, layoutContextOf, writeSettings } from "../helpers.js";

interface LoginCase {
  name: string;
  profile: object;
  args?: string[];
  // The native directory variable, absent for Antigravity.
  variable?: string;
  // The assistant's session holds the variable.
  inherited?: boolean;
}

// What the fake native CLI saw when the login command ran.
interface Observed {
  executable: string;
  args: string[];
  cwd: string;
  directory?: string;
  token?: string;
}

const CASES: LoginCase[] = [
  {
    name: "a string configDir",
    profile: { harness: "claude", configDir: "~/it's a store" },
    variable: "CLAUDE_CONFIG_DIR",
    inherited: true,
  },
  {
    name: "a null configDir",
    profile: { harness: "codex", configDir: null },
    args: ["login"],
    variable: "CODEX_HOME",
    inherited: true,
  },
  {
    name: "an inherited directory variable",
    profile: { harness: "pi" },
    variable: "PI_CODING_AGENT_DIR",
    inherited: true,
  },
  { name: "no directory variable", profile: { harness: "claude" }, variable: "CLAUDE_CONFIG_DIR" },
  { name: "Antigravity's fixed store", profile: { harness: "agy" } },
  {
    name: "a dedicated Grok Build store",
    profile: { harness: "grok", configDir: "~/grok store" },
    args: ["login"],
    variable: "GROK_HOME",
    inherited: true,
  },
];

describe("login instructions", () => {
  let base: string;
  let home: string;
  let bin: string;
  let cwd: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "alignfirst-login-")));
    home = join(base, "home");
    bin = join(base, "bin");
    cwd = join(base, "it's a\n\u0085project");
    for (const directory of [home, bin, cwd]) mkdirSync(directory);
    for (const agent of CODING_AGENT_IDS) installFakeAgent(agent);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it.each(CASES)("log in under the agent's native configuration with $name", (loginCase) => {
    const { variable, inherited = false } = loginCase;
    const assistantEnv: NodeJS.ProcessEnv = { HOME: home, TOKEN: "assistant-token" };
    if (variable !== undefined && inherited) assistantEnv[variable] = join(base, "assistant store");
    const code = resolve({ ...loginCase.profile, unset: ["TOKEN"] }, assistantEnv);

    const observed = runLoginCommand(renderLoginInstructions(code, cwd), {
      TOKEN: "administrator-token",
      ...(variable === undefined ? {} : { [variable]: join(base, "administrator store") }),
    });

    expect(observed).toEqual({
      executable: code.harness,
      args: loginCase.args ?? [],
      cwd,
      ...(variable === undefined ? {} : { directory: code.childEnv[variable] }),
    });
  });

  it("omit every value a profile sets", () => {
    const code = resolve(
      {
        harness: "claude",
        env: {
          CLAUDE_CONFIG_DIR: "private-store",
          HOME: "private-home",
          API_ROUTE: "private-route",
        },
      },
      { HOME: home, ANTHROPIC_API_KEY: "private-key" },
    );
    const instructions = renderLoginInstructions(code, cwd);
    for (const value of ["private-store", "private-home", "private-route", "private-key"]) {
      expect(instructions).not.toContain(value);
    }
    expect(instructions).toContain("API_ROUTE=");
    expect(instructions).toContain(`of \`${join(home, ".alignfirst", "settings.json")}\``);
  });

  it("name the old settings file while it holds the profile", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const legacy = join(home, ".alignfirst", "aligndev.settings.json");
    mkdirSync(join(home, ".alignfirst"), { recursive: true });
    const profile = { harness: "claude", env: { API_ROUTE: "private-route" } };
    writeFileSync(
      legacy,
      JSON.stringify({ code: { fallbackProfile: "t", profiles: { t: profile } } }),
    );
    const code = resolveCodeConfig(
      assistantSettingsOf({ ...layoutContextOf(home), form: "alignfirst" }),
      launchCallerOf({
        HOME: home,
      }),
    );
    expect(renderLoginInstructions(code, cwd)).toContain(`of \`${legacy}\``);
    warn.mockRestore();
  });

  it("refuse to start the CLI until an omitted value is replaced", () => {
    const code = resolve(
      { harness: "claude", env: { API_ROUTE: "private-route" } },
      { HOME: home },
    );

    const result = spawnLoginCommand(renderLoginInstructions(code, cwd), {});

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  function resolve(profile: object, env: NodeJS.ProcessEnv): CodeConfig {
    writeSettings(home, { code: { fallbackProfile: "test", profiles: { test: profile } } });
    return resolveCodeConfig(
      assistantSettingsOf({ ...layoutContextOf(home), form: "alignfirst" }),
      launchCallerOf(env),
    );
  }

  // Runs the command line of the instructions in the administrator's shell.
  function runLoginCommand(instructions: string, administratorEnv: NodeJS.ProcessEnv): Observed {
    const result = spawnLoginCommand(instructions, administratorEnv);
    if (result.status !== 0) throw new Error(`${instructions}\n${result.stderr}`);
    const [executable, cwd, directory, token, ...args] = result.stdout.split("\0").slice(0, -1);
    return {
      executable,
      args,
      cwd,
      ...(directory === "-" ? {} : { directory: directory.slice(1) }),
      ...(token === "-" ? {} : { token: token.slice(1) }),
    };
  }

  // The administrator's shell has no locale: the command must not depend on one.
  function spawnLoginCommand(
    instructions: string,
    administratorEnv: NodeJS.ProcessEnv,
  ): SpawnSyncReturns<string> {
    const [command, ...others] = instructions.split("\n").filter((line) => line.startsWith("  "));
    if (command === undefined || others.length > 0) throw new Error(instructions);
    return spawnSync("bash", ["-c", command], {
      cwd: base,
      env: { ...administratorEnv, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
  }

  // Prints NUL-terminated fields: its name, cwd, native directory and token ("-" when unset, else
  // prefixed), then its arguments.
  function installFakeAgent(agent: string): void {
    writeFileSync(
      join(bin, agent),
      `#!/bin/sh
if [ -n "\${CLAUDE_CONFIG_DIR+x}" ]; then directory="d$CLAUDE_CONFIG_DIR"
elif [ -n "\${CODEX_HOME+x}" ]; then directory="d$CODEX_HOME"
elif [ -n "\${PI_CODING_AGENT_DIR+x}" ]; then directory="d$PI_CODING_AGENT_DIR"
elif [ -n "\${GROK_HOME+x}" ]; then directory="d$GROK_HOME"
else directory=-; fi
if [ -n "\${TOKEN+x}" ]; then token="t$TOKEN"; else token=-; fi
printf '%s\\0' ${agent} "$(pwd)" "$directory" "$token" "$@"
`,
      { mode: 0o755 },
    );
  }
});
