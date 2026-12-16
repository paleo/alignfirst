import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const GH_MOCK = fileURLToPath(new URL("../scripts/gh-mock.sh", import.meta.url));

test("gateway identity probes see a signed-out GitHub CLI before the runner starts", () => {
  const options = { encoding: "utf8", env: { PATH: process.env.PATH } } as const;
  const status = spawnSync(
    "sh",
    [GH_MOCK, "auth", "status", "--active", "--hostname", "github.com", "--json", "hosts"],
    options,
  );
  assert.equal(status.error, undefined);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout), { hosts: {} });

  const token = spawnSync("sh", [GH_MOCK, "auth", "token", "--hostname", "github.com"], options);
  assert.equal(token.error, undefined);
  assert.equal(token.status, 1, token.stderr);
  assert.equal(token.stdout, "");
});
