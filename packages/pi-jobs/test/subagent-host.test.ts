import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { launchManaged } from "../src/process-tree.js";

const cli = fileURLToPath(
  new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")),
);
const provider = fileURLToPath(new URL("./fixtures/subagent-provider.ts", import.meta.url));
const extension = fileURLToPath(new URL("../src/index.ts", import.meta.url));

describe("actual Pi headless parent", () => {
  it("runs headless parallel delegation with a trusted project profile", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "pi-jobs-subagent-headless-"));
    const config = join(cwd, "config");
    const captures = join(cwd, "captures");
    mkdirSync(config);
    mkdirSync(captures);
    mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(cwd, ".pi", "agents", "default.md"),
      "---\nname: default\ndescription: trusted fixture\ntools: [read, bash, edit, write]\n---\nGENERIC-PROJECT-PROFILE",
    );
    new ProjectTrustStore(config).set(cwd, true);
    writeFileSync(
      join(config, "settings.json"),
      JSON.stringify({
        extensions: [provider],
        defaultProvider: "subagent-fixture",
        defaultModel: "local",
        skills: [],
        promptTemplates: [],
        compaction: { enabled: false },
      }),
    );
    let stdout = "";
    let stderr = "";
    const managed = launchManaged({
      command: process.execPath,
      args: [
        cli,
        "--mode",
        "json",
        "--print",
        "--no-session",
        "--no-extensions",
        "-e",
        provider,
        "-e",
        extension,
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-themes",
        "--offline",
        "--model",
        "subagent-fixture/local",
        "--tools",
        "subagent",
        "--thinking",
        "low",
      ],
      cwd,
      env: {
        ...process.env,
        HOME: cwd,
        PI_CODING_AGENT_DIR: config,
        PI_OFFLINE: "1",
        PI_SKIP_VERSION_CHECK: "1",
        SUBAGENT_PARENT_TASK: "/skill:literal-child\n$(not shell) @file  \n\t",
        SUBAGENT_PARENT_SCOPE: "both",
        SUBAGENT_FIXTURE_CAPTURE_DIR: captures,
      },
      stdout(chunk) {
        stdout += chunk.toString();
      },
      stderr(chunk) {
        stderr += chunk.toString();
      },
      inputError: () => {},
    });
    managed.child.stdin.end("PARENT-PRIVATE-CONVERSATION: delegate now.");
    let timer: NodeJS.Timeout | undefined;
    try {
      const exit = await Promise.race([
        managed.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Headless parent timed out:\n${stderr}\n${stdout}`)),
            15_000,
          );
        }),
      ]);
      await managed.stop();
      expect(exit.code, stderr).toBe(0);
      const events: unknown[] = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const toolEvents = events.filter(
        (event) =>
          isRecord(event) && event.type === "tool_execution_end" && event.toolName === "subagent",
      );
      expect(toolEvents).toHaveLength(2);
      const subagentPhases = events.flatMap((event) =>
        isRecord(event) &&
        event.toolName === "subagent" &&
        (event.type === "tool_execution_start" || event.type === "tool_execution_end")
          ? [event.type]
          : [],
      );
      expect(subagentPhases.slice(0, 2), "both calls start before either finishes").toEqual([
        "tool_execution_start",
        "tool_execution_start",
      ]);
      for (const event of toolEvents) {
        expect(event).toMatchObject({
          isError: false,
          result: {
            structuredContent: {
              agent: "default",
              agentSource: "project",
              status: "succeeded",
              model: "subagent-fixture/local",
              thinking: "low",
              output: "fixture complete",
            },
          },
        });
        expect(event).not.toHaveProperty("result.usage");
      }
      const usageEntries = events.filter(
        (event) =>
          isRecord(event) &&
          event.type === "entry_appended" &&
          isRecord(event.entry) &&
          event.entry.type === "usage",
      );
      expect(usageEntries).toHaveLength(2);
      for (const event of usageEntries) {
        expect(event).toMatchObject({
          entry: { kind: "subagent", provider: "subagent-fixture", model: "local" },
        });
      }
      const children = readdirSync(captures).filter(
        (file) => !file.startsWith(`${managed.child.pid}-`),
      );
      expect(children).toHaveLength(2);
      const parents = readdirSync(captures).filter((file) =>
        file.startsWith(`${managed.child.pid}-`),
      );
      expect(
        parents.some((file) =>
          readFileSync(join(captures, file), "utf8").includes("TRANSIENT-PARENT-ASSISTANT-ROLE"),
        ),
      ).toBe(true);
      for (const child of children) {
        const text = readFileSync(join(captures, child), "utf8");
        expect(text).not.toContain("PARENT-PRIVATE-CONVERSATION");
        expect(text).not.toContain("TRANSIENT-PARENT-ASSISTANT-ROLE");
        expect(text).toContain("GENERIC-PROJECT-PROFILE");
      }
      expect(
        children
          .map((file) => readFileSync(join(captures, file), "utf8"))
          .some((text) => text.includes("/skill:literal-child\\n$(not shell) @file  \\n\\t")),
      ).toBe(true);
    } finally {
      clearTimeout(timer);
      await managed.stop(Date.now());
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20_000);
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
