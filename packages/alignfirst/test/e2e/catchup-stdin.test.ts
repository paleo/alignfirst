import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { installFakeAgent } from "../code/stand-ins.js";
import { writeConfig } from "../helpers.js";

const ALIGNFIRST_BIN = fileURLToPath(new URL("../../bin/alignfirst.mjs", import.meta.url));

const temporary: string[] = [];

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("built catch-up launch", () => {
  it("reads stdin before ticket inference and passes shell-sensitive text exactly", () => {
    const dir = mkdtempSync(join(tmpdir(), "alignfirst-catchup-e2e-"));
    temporary.push(dir);
    mkdirSync(join(dir, ".plans", "29"), { recursive: true });
    writeFileSync(join(dir, ".plans", "29", "A1-spec.md"), "The recorded spec of ticket 29.\n");
    const home = join(dir, "home");
    writeConfig(home, { code: { harness: "claude" } });
    const fake = installFakeAgent(
      dir,
      "claude",
      `printf '%s' '{"type":"result","result":"done","session_id":"session-1"}'`,
    );
    const message = "Read .plans/29/A1-spec.md\n`code` $(literal) \"$value\" 'quote' é\n";
    // A fresh environment: no harness marker and no ALIGNFIRST_DELEGATED_AGENT.
    const result = spawnSync(
      process.execPath,
      [ALIGNFIRST_BIN, "code", "new", "--catchup", "--message-file", "-"],
      { cwd: dir, env: { PATH: fake.path, HOME: home }, input: message, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const { prompt } = fake.received();
    expect(prompt).toContain("The recorded spec of ticket 29.");
    expect(prompt.endsWith(message)).toBe(true);
  });
});
