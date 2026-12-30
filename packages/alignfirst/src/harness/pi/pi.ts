import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { CodingAgentHarness, SkillContext } from "../harness.js";
import { familyAliases } from "../model-families.js";

export const pi = {
  id: "pi",
  name: "Pi",
  platform: "codingAgent",
  markers: [
    { name: "PI_CODING_AGENT", value: "true" },
    { name: "AI_AGENT", value: "pi" },
  ],
  executable: "pi",
  session: {
    idVariable: "PI_SESSION_ID",
    variables: ["PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"],
    backgroundWake: true,
  },
  nativeStorage: { variable: "PI_CODING_AGENT_DIR" },
  efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  models: {
    builtInAliases: ({ modelFamilies = {} }) =>
      new Map(
        Object.entries(modelFamilies).flatMap(([family, prefix]) =>
          familyAliases(family, `${prefix}/`),
        ),
      ),
    patternRemedy:
      "Check the pattern against `pi --list-models` (a Pi pattern is `provider/model`), update " +
      "Pi or its model catalogs (`pi update`), check the provider credentials, or pin a full " +
      "`provider/model` selector in the profile's `modelAliases`.",
    families: true,
  },
  quota: false,
  launch: {
    env: { PI_JOBS_HARNESS: "1" },
    restrictedTools: "none",
    resumesFromRecordedDirectory: true,
  },
  login: {
    command: "pi",
    step: "Then run `/login <provider>` in Pi, or configure the provider's credentials in this environment.",
  },
  texts: {
    helpPermissions:
      "Ordinary OS permissions; profile.skipPermissions has no effect. Saved project trust is honored.",
    helpNote: "Under Pi, --effort overrides a thinking suffix of a declared selector.",
    guidePermissions:
      "Pi uses ordinary OS permissions, including companion access. `profile.skipPermissions` has no effect. Saved project trust is honored; no forced approval is passed",
  },
  skills: { root: (ctx) => join(piAgentDirectory(ctx), "skills") },
} as const satisfies CodingAgentHarness;

function piAgentDirectory({ home, cwd, env }: SkillContext): string {
  const value = env.PI_CODING_AGENT_DIR;
  if (value === undefined || value === "") return join(home, ".pi", "agent");
  if (value === "~") return home;
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\")))
    return join(home, value.slice(2));
  if (/^file:\/\//.test(value)) return fileURLToPath(value);
  return resolve(cwd, value);
}
