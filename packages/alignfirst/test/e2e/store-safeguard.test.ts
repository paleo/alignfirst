import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ALIGNFIRST_BIN = fileURLToPath(new URL("../../bin/alignfirst.mjs", import.meta.url));
const STORE_FILE = "assistant.store.sqlite";
const VERSION_1 = `
  CREATE TABLE store (
    realm      TEXT NOT NULL,
    entry      TEXT NOT NULL,
    payload    TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (realm, entry)
  );
  PRAGMA user_version = 1;
`;

let base: string;
let accountHome: string;
let preload: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "alignfirst-safeguard-")));
  accountHome = join(base, "account");
  mkdirSync(accountHome);
  preload = installAccountHome();
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

// The installed release refuses a store that a newer build has upgraded.
describe("a source build on the store of the account home", () => {
  it("creates none", () => {
    const result = listFeedback({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ALIGNFIRST_HOME");
    expect(existsSync(join(accountHome, ".alignfirst"))).toBe(false);
  });

  it("leaves an older one at its version", () => {
    createFormerStore();
    expectRefusedUpgrade(listFeedback({}));
  });

  it("recognizes it behind a link, under another HOME", () => {
    createFormerStore();
    const link = join(base, "link");
    symlinkSync(join(accountHome, ".alignfirst"), link);
    expectRefusedUpgrade(listFeedback({ HOME: join(base, "other"), ALIGNFIRST_HOME: link }));
  });

  it("recognizes it behind a link whose target holds a `..` after another link", () => {
    createFormerStore();
    mkdirSync(join(accountHome, "sub"));
    symlinkSync(join(accountHome, "sub"), join(base, "hop"));
    const link = join(base, "link");
    symlinkSync("hop/../.alignfirst", link);
    expectRefusedUpgrade(listFeedback({ HOME: join(base, "other"), ALIGNFIRST_HOME: link }));
  });

  it("creates the store of another AlignFirst home", () => {
    const other = join(base, "other");
    const result = listFeedback({ ALIGNFIRST_HOME: other });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(other, STORE_FILE))).toBe(true);
    expect(existsSync(join(accountHome, ".alignfirst"))).toBe(false);
  });
});

/** The account home ignores `HOME`: only a replaced `os.userInfo` moves it. */
function installAccountHome(): string {
  const path = join(base, "account.mjs");
  writeFileSync(
    path,
    `import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
const real = os.userInfo;
os.userInfo = (...args) => ({ ...real(...args), homedir: ${JSON.stringify(accountHome)} });
syncBuiltinESMExports();
`,
  );
  return `--import=${pathToFileURL(path).href}`;
}

function listFeedback(env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [ALIGNFIRST_BIN, "feedback", "list"], {
    cwd: base,
    // A fresh environment: no harness marker and no role variable.
    env: { HOME: accountHome, PATH: process.env.PATH, NODE_OPTIONS: preload, ...env },
    encoding: "utf8",
  });
}

function createFormerStore(): void {
  mkdirSync(join(accountHome, ".alignfirst"));
  const database = new DatabaseSync(join(accountHome, ".alignfirst", STORE_FILE));
  database.exec(VERSION_1);
  database.close();
}

function expectRefusedUpgrade(result: ReturnType<typeof listFeedback>): void {
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("ALIGNFIRST_HOME");
  const database = new DatabaseSync(join(accountHome, ".alignfirst", STORE_FILE));
  try {
    expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
  } finally {
    database.close();
  }
}
