import type { Invocation, InvocationCommand } from "@alignfirst/docmap/invocation";
import type { WorkspaceCommands } from "@alignfirst/workspace";
import type { CodeOverrides } from "./code/code-cli.js";
import type { ResolvedProjectConfig } from "./project-config-types.js";
import type { ConfigSelection, ProjectLayout } from "./project-layout.js";
import type { AssistantSettingsSource, Settings } from "./settings.js";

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
  home: string;
  form: string;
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
