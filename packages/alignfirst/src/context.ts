import type { Invocation, InvocationCommand, LaunchEvidence } from "@alignfirst/docmap/invocation";
import type { WorkspaceCommands } from "@alignfirst/workspace";
import type { AlignfirstHome } from "./alignfirst-home.js";
import type { CodeOverrides } from "./code/code-context.js";
import type { ResolvedProjectConfig } from "./project-config-types.js";
import type { ConfigSelection, ProjectLayout } from "./project-layout.js";
import type { AssistantSettingsSource, Settings } from "./settings.js";

/**
 * The options of `main`. They are a contract between releases: a release calls the `main` of
 * another one with them, so a later release must keep accepting these fields.
 */
export interface MainOptions {
  argv?: string[];
  evidence?: LaunchEvidence;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  stdin?: Input;
  stdout?: Output;
  stderr?: Output;
  codeOverrides?: CodeOverrides;
}

/** A terminal when `isTTY` is `true`: a command may then ask the user. */
export interface Input extends NodeJS.ReadableStream {
  isTTY?: boolean;
}

// Writes synchronously; a stream reports a failure later, through `writeOrFail`.
export interface Output {
  write(text: string): void;
}

export interface Streams {
  stdout: Output;
  stderr: Output;
}

export interface CommandContext extends Streams {
  workspaceInvocation?: { executable: string; entryPoint: string };
  workspaceCommands?: WorkspaceCommands;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Holds the install store and the skills, and expands `~/`. */
  home: string;
  alignfirstHome: AlignfirstHome;
  stdin: Input;
  /** How the caller launched this CLI, for the commands it runs. */
  form: string;
  /** The caller's package runner with an explicit package, for the commands written to a file. */
  runnerForm: string;
  invocation?: Invocation;
  command?: InvocationCommand;
  version: string;
  projectConfig?: ResolvedProjectConfig;
  layout?: ProjectLayout;
  configSelection?: ConfigSelection;
  settings?: Settings;
  assistantSettings?: AssistantSettingsSource;
  /** Replaces dependencies of `code`, for tests. */
  codeOverrides?: CodeOverrides;
}
