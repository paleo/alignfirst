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
