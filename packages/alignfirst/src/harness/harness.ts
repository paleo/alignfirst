import { isAbsolute, resolve } from "node:path";

export type Platform = "openclaw" | "codingAgent";

/** A harness, as the program that runs the session calling the CLI. */
export interface Harness {
  /** Persisted in the settings, the session files, the addresses and the store. */
  id: string;
  name: string;
  platform: Platform;
  /** One matching marker identifies a session of the harness. */
  markers: readonly EnvironmentMarker[];
}

export interface EnvironmentMarker {
  name: string;
  /** Absent: any nonempty value matches. */
  value?: string;
}

/** A harness that `alignfirst code` launches. */
export interface CodingAgentHarness extends Harness {
  platform: "codingAgent";
  executable: string;
  session: SessionEnvironment;
  nativeStorage: NativeStorage;
  efforts: readonly string[];
  models: ModelRules;
  /** Its account has a quota that the adapter reads: a profile needs no `quota.source`. */
  quota: boolean;
  launch: LaunchRules;
  login: LoginSteps;
  texts: HarnessTexts;
  skills?: SkillLocations;
}

export interface SessionEnvironment {
  /** The identity of the session, which the caller identity reads. */
  idVariable: string;
  /** What the harness gives the commands it runs, besides its markers. */
  variables: readonly string[];
  /** The end of a background command wakes the session, which may hand a ticket over. */
  backgroundWake: boolean;
}

export type NativeStorage = MovableStorage | FixedStorage;

export interface MovableStorage {
  /** The variable that `configDir` sets. */
  variable: string;
}

/** One store per OS user: `configDir` is refused. */
export interface FixedStorage {
  description: string;
  reason: string;
}

export interface ModelRules {
  /** The built-in aliases of a profile and their selectors, biggest model first. */
  builtInAliases(declared: ModelDeclarations): ReadonlyMap<string, string>;
  /** The remedy of a `{latest}` pattern without a match. Absent: the harness accepts no pattern. */
  patternRemedy?: string;
  /** A profile may declare `modelFamilies`. */
  families?: boolean;
}

export interface ModelDeclarations {
  models?: readonly string[];
  modelAliases?: Readonly<Record<string, string>>;
  modelFamilies?: Readonly<Record<string, string>>;
}

export interface LaunchRules {
  /** Set for every run, over the caller's environment and the profile. */
  env?: Readonly<Record<string, string>>;
  /** Absent: ordinary OS permissions. The agent takes no extra folder. */
  sandbox?: SandboxRules;
  /** What a run with `restrictTools` keeps. */
  restrictedTools: "none" | "some";
  resumesFromRecordedDirectory?: boolean;
  /** Opens the prompt of every new agent session. */
  newSessionNotice?: string;
  /** A line of the introduction of a non-interactive assistant. */
  assistantNotice?(form: string): string;
  /** Why the harness runs no non-interactive assistant. Absent: it runs one. */
  assistantRefusal?: string;
}

export interface SandboxRules {
  /** The sandbox hides the Git directory of a linked worktree, which becomes an extra folder. */
  linkedGitDirectory?: boolean;
  /** The error of a launch that the sandbox cannot serve. */
  refuse?(launch: SandboxedLaunch): string | undefined;
}

export interface SandboxedLaunch {
  /** The real path of the working directory. */
  cwd: string;
  /** The companion directory of the project. */
  companion?: CompanionPath;
  newSession: boolean;
}

export interface CompanionPath {
  registered: string;
  canonical: string;
}

export interface LoginSteps {
  command: string;
  /** What completes the sign-in after the command. */
  step?: string;
}

export interface HarnessTexts {
  /** The permission line of `code --help`. */
  helpPermissions: string;
  /** A line of `code --help` for a profile of the harness. */
  helpNote?: string;
  /** The permission sentence of the `code` guide. */
  guidePermissions: string;
}

export interface SkillLocations {
  /** Where the harness reads its own global skills. */
  root(ctx: SkillContext): string;
  /** It reads the shared skills through links in the `skills` directory of each native directory. */
  linked?: boolean;
}

export interface SkillContext {
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * The harness's native directory variable of the agent's environment. A relative value names a
 * directory under the working directory. Pi expands a leading `~`, so such a value is kept.
 */
export function nativeDirectory(
  harness: CodingAgentHarness,
  { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv },
): string | null {
  const variable = storageVariable(harness);
  const value = variable === undefined ? undefined : env[variable];
  if (value === undefined || value === "") return null;
  return isAbsolute(value) || value.startsWith("~") ? value : resolve(cwd, value);
}

/** The variable that moves the native storage. */
export function storageVariable({ nativeStorage }: CodingAgentHarness): string | undefined {
  return "variable" in nativeStorage ? nativeStorage.variable : undefined;
}
