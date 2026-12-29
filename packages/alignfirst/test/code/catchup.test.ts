import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { main } from "../../src/cli.js";
import { readMachineId } from "../../src/code/machine-id.js";
import { listSessionRecords } from "../../src/code/session-file.js";
import { alignfirstHomeOf, makeSink, type Sink, writeConfig } from "../helpers.js";
import { type FakeAgent, installFakeAgent } from "./stand-ins.js";

let dir: string;
let plans: string;
let home: string;
let fake: FakeAgent;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "alignfirst-catchup-"));
  plans = join(dir, ".plans");
  mkdirSync(plans);
  home = join(dir, "home");
  writeConfig(home, { code: { harness: "claude" } });
  fake = installFakeAgent(
    dir,
    "claude",
    `printf '%s' '{"type":"result","result":"done","session_id":"session-1"}'`,
  );
  env = { PATH: fake.path, HOME: home };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("catchup launch", () => {
  it("loads history once, then starts one protocol with the literal file message", async () => {
    const message = "Investigate `code` and $(literal) with '$value'.\n";
    writeFileSync(join(dir, "message.md"), message);
    mkdirSync(join(plans, "29"));
    writeFileSync(join(plans, "29", "A1-spec.md"), "The recorded spec of ticket 29.\n");
    expect(
      await run([
        "new",
        "--catchup",
        "--ticket",
        "29",
        "--protocol",
        "aad",
        "--message-file",
        "message.md",
      ]),
    ).toBe(0);
    const { prompt } = fake.received();
    expect(prompt.split("The recorded spec of ticket 29.")).toHaveLength(2);
    expect(prompt).toContain("alignfirst guide aad");
    expect(prompt.endsWith(message)).toBe(true);
    expect(
      listSessionRecords(plans, readMachineId(alignfirstHomeOf(home)))[0].frontmatter.command,
    ).toContain('--message-file "message.md"');
  });

  it.each([
    ["--catchup"],
    ["--message", "one", "--message-file", "message.md"],
    ["--message-file", "missing.md"],
  ])("rejects %j before creating a session", async (...args) => {
    writeFileSync(join(dir, "message.md"), "two");
    expect(await run(["new", ...args])).toBe(1);
    expect(listSessionRecords(plans, readMachineId(alignfirstHomeOf(home)))).toEqual([]);
  });

  it("aborts before launching or creating a session when the ticket cannot be read", async () => {
    const stderr = makeSink();
    writeFileSync(join(plans, "29"), "not a ticket directory");
    expect(await run(["new", "--catchup", "--ticket", "29"], stderr)).toBe(1);
    expect(stderr.text()).toContain("ENOTDIR");
    expect(listSessionRecords(plans, readMachineId(alignfirstHomeOf(home)))).toEqual([]);
  });
});

function run(args: string[], stderr: Sink = makeSink()): Promise<number> {
  return main({
    argv: ["node", "alignfirst", "code", ...args],
    cwd: dir,
    env,
    home,
    stdout: makeSink(),
    stderr,
  });
}
