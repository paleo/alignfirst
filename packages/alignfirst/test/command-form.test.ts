import type { LaunchEvidence } from "@alignfirst/docmap/invocation";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { renderCommandForm } from "../src/command-form.js";
import { alignfirstHomeOf, makeSink, makeTempDir } from "./helpers.js";

const devConfig = {
  schemaVersion: 1,
  devServer: {
    ports: { first: 28100, last: 28199, declare: ["app"] },
    servers: [
      {
        kind: "spawn",
        name: "app",
        exec: { run: ["false"] },
        ready: { log: "ready" },
      },
    ],
  },
};

describe("command form", () => {
  it.each([
    ["node", {}, "alignfirst"],
    [
      "node",
      { npm_config_user_agent: "npm/12", npm_command: "exec", npm_lifecycle_event: "npx" },
      "npx -y alignfirst",
    ],
  ] as const)(
    "propagates %s/%j through help, context, embedded docmap and protocol guides",
    async (runtime, env, form) => {
      const evidence = { runtime, env, cwd: "/tmp", executable: "/runtime" };
      for (const args of [
        ["--help"],
        ["context"],
        ["guide", "spec"],
        ["guide", "spec", "--protocol-only"],
        ["docmap", "--guide", "--root", "docs with spaces"],
      ]) {
        const { code, output } = await runWithEvidence(args, evidence);
        expect(code).toBe(0);
        expect(output).toContain(form);
        // The help names `install` in the runner form: it runs before the CLI is installed.
        const commands = output.replace("npx -y alignfirst install", "");
        if (form === "alignfirst") expect(commands).not.toMatch(/\b(?:npx|bunx)\b/);
        if (args[0] === "docmap")
          expect(output).toContain(`${form} docmap --root 'docs with spaces'`);
      }
    },
  );

  it("forwards follow-up arguments through a verified npm script", async () => {
    const cwd = makeTempDir("alignfirst-script-");
    try {
      const entryPoint = join(cwd, "alignfirst.mjs");
      const manifest = join(cwd, "package.json");
      const script = `node ${entryPoint}`;
      writeFileSync(entryPoint, "");
      writeFileSync(manifest, JSON.stringify({ scripts: { af: script } }));
      writeFileSync(join(cwd, "alignfirst.json"), JSON.stringify(devConfig));
      const env = {
        npm_config_user_agent: "npm/11",
        npm_command: "run",
        npm_lifecycle_event: "af",
        npm_lifecycle_script: script,
        npm_package_json: manifest,
      };
      const evidence: LaunchEvidence = {
        runtime: "node",
        env,
        cwd,
        entryPoint,
        executable: "/runtime",
        parentArgv: ["/bin/sh", "-c", script],
      };
      const guide = await runWithEvidence(["guide"], evidence);
      expect(guide.code).toBe(0);
      expect(guide.output).toContain("npm run af -- guide spec");
      for (const command of [["context"], ["assistant", "context"]]) {
        const { code, output } = await runWithEvidence(command, evidence);
        expect(code).toBe(0);
        expect(output).toContain("npm run af -- workspace --guide");
        expect(output).toContain("npm run af -- dev status");
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("renders every placeholder with replacement patterns taken literally", () => {
    const form = "npm run 'af$&$'\"'\"'$`$$' --";
    const alignfirstHome = { path: "/work/$&$`$$", fromVariable: true };
    expect(
      renderCommandForm("{{CMD}} guide; {{CMD}} {{ALIGNFIRST_HOME}}/a", { form, alignfirstHome }),
    ).toBe(`${form} guide; ${form} ${alignfirstHome.path}/a`);
  });

  it("names the default AlignFirst home from `~`", () => {
    const context = { form: "alignfirst", alignfirstHome: alignfirstHomeOf("/home/dev") };
    expect(renderCommandForm("{{ALIGNFIRST_HOME}}/a", context)).toBe("~/.alignfirst/a");
  });
});

async function runWithEvidence(
  args: string[],
  evidence: LaunchEvidence,
): Promise<{ code: number; output: string }> {
  const stdout = makeSink();
  const code = await main({
    argv: ["runtime", "alignfirst", ...args],
    cwd: evidence.cwd,
    home: evidence.cwd,
    env: evidence.env,
    evidence,
    stdout,
    stderr: makeSink(),
  });
  return { code, output: stdout.text() };
}
