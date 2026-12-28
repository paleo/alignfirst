import type { WorkspaceManifest } from "@alignfirst/workspace/config";

/** Host project metadata plus the workspace/dev lifecycle sections inherited from WorkspaceManifest. */
export interface ProjectConfig extends WorkspaceManifest {
  /** Required format discriminator for the supported AlignFirst configuration schema. */
  schemaVersion: 1;
  /** Optional schema URI for editor validation; runtime validation uses the bundled v1 schema. */
  $schema?: string;
  /** The exact alignfirst version of this project; the installed CLI runs it from its store. */
  cliVersion?: string;
  /** Ticket and Git guidance rendered by context and protocol commands; omit for built-in guidance. */
  conventions?: ConventionsConfig;
  /** Shared work-file organization and sync policy; omit to retain default behavior. */
  plans?: PlansConfig;
  /** The tracker that holds the tickets of this project; omit when no text needs it. */
  tracker?: TrackerConfig;
  /** Settings of a dispatcher started in this project; omit to start no dispatcher here. */
  dispatcher?: DispatcherConfig;
  /** Settings of an assistant that works in this project; omit for the defaults. */
  assistant?: AssistantConfig;
  /** Settings of `alignfirst docmap`; omit for the defaults. */
  docmap?: DocmapConfig;
  /**
   * Deprecated: the assistant guide is `ASSISTANTS.md`. Path of a guide under another name, relative
   * to the selected project or companion root, and lexically within it.
   */
  assistantInstructionsFile?: string;
}

/** Repository-specific guidance for ticket detection, branch names and commit messages. */
export interface ConventionsConfig {
  /**
   * Anchored regular-expression source for ticket IDs. Branch detection removes the outer anchors;
   * inner anchors are rejected. Omit to ask for ticket IDs rather than infer a configured format.
   */
  ticketIdPattern?: string;
  /** Git guidance overrides; omitted fields retain their individual defaults. */
  git?: GitConfig;
}

/** Git conventions used for rendered guidance and default-branch resolution, without changing Git. */
export interface GitConfig {
  /** Default branch override; omission uses an existing cached remote HEAD without fetching. */
  defaultBranch?: string;
  /** Suggested branch-name template, such as `{TICKET_ID}/{slug}`; omit for no template guidance. */
  branchNameTemplate?: string;
  /** Commit-subject guidance; omit for no configured subject format. */
  commit?: CommitConfig;
  /** False forbids coding-agent attribution in rendered guidance; omission adds no attribution rule. */
  agentCoauthoring?: boolean;
}

/** Conventional-commit subject guidance, with an optional ticket reference for non-side tickets. */
export interface CommitConfig {
  /** Selects `type: summary` as the base subject format. */
  style: "conventionalCommit";
  /** Ticket placement after `type:`; omission leaves the subject without a ticket reference. */
  ticketReference?:
    | /** Produces `type: [TICKET_ID] summary`; side tickets keep `type: summary`. */ "bracketed"
    | /** Produces `type: [#TICKET_ID] summary`; side tickets keep `type: summary`. */ "bracketedHash";
}

/** Organization of work files in their separate repository and optional automatic archival. */
export interface PlansConfig {
  /** Project subfolder within the shared work-files repository, used in setup and rendered guidance. */
  repositoryFolder?: string;
  /** Enable automatic archival during sync; defaults to false unless explicitly enabled by the CLI. */
  autoArchive?: boolean;
}

/** The tracker that holds the tickets of this project. */
export interface TrackerConfig {
  /** The platform: `github`, `gitlab`, `linear`, or any other name. */
  platform: string;
  /** The launcher that replaces the platform's CLI, such as one that pins an account. */
  cli?: string;
  /** Where the tickets live on the platform, and what a reader must know before its first command. */
  scope?: string;
  /** The names that stand for the statuses the guides use; `spec` precedes the implementation. */
  statuses?: { todo?: string; spec?: string; inProgress?: string; review?: string };
  /** The account that gets a ticket moved to each status, or how to find it; omit for the mover's. */
  assignees?: { spec?: string; inProgress?: string; review?: string };
}

/** Settings of a dispatcher started in this project, whatever the project of a ticket. */
export interface DispatcherConfig {
  /** How the dispatcher asks the user a question; omit to ask in a comment on the ticket. */
  questionChannel?: string;
  /** How to find the project of a ticket; omit when every ticket belongs to the start place. */
  ticketProject?: string;
  /** When a ticket is ready, where it differs from the default. */
  readyTicket?: string;
  /** Where the dispatcher opens its question ticket, and who gets it. */
  questionTicket?: string;
  /** Where the dispatcher creates the issue of the pending feedback of its start place; omit to escalate nothing. */
  feedbackIssue?: string;
  /** Which finished PR/MRs need a review, and how many approvals one takes. */
  review?: ReviewConfig;
  /** Any other instruction for the dispatcher. */
  instructions?: string[];
  /** The most assistants running at the same time, at least 1; omit for no limit. */
  maxParallelAssistants?: number;
  /** True when the tracker and forge accounts belong to the dispatcher; defaults to false. */
  ownAccount?: boolean;
  /** Above this context size, the next turn starts a fresh session; defaults to 200000. */
  maxContextTokens?: number;
}

/** The review policy of a dispatcher. */
export interface ReviewConfig {
  /** "always", the default, or the complete list of the review criteria; an empty list for none. */
  when?: "always" | string[];
  /** The approvals before the dispatcher tries to merge, at least 1; omit to rely on the platform. */
  approvals?: number;
}

/** Settings of an assistant that works in this project. */
export interface AssistantConfig {
  /** What an assistant does with work that arrives without a ticket; defaults to "ask". */
  newTicket?: "ask" | "tracker" | "side";
}

/** Settings of the documentation checks of `alignfirst docmap`. */
export interface DocmapConfig {
  /** Above this score, a document fails the ratchet when it got worse; omit for 20. */
  scoreThreshold?: number;
  /** Directories of records, relative to the docs root; omit for `decisions` and `reports`. */
  recordDirs?: string[];
}

/** A successfully read configuration, before project/companion source attribution is attached. */
export interface ProjectConfigFile {
  /** Parsed configuration after schema and workspace semantic validation. */
  config: ProjectConfig;
}

/** Validated configuration selected by project layout discovery, with its logical source. */
export interface ResolvedProjectConfig extends ProjectConfigFile {
  /** Placement of the selected file; inherited config has the same validation contract. */
  source:
    | /** Selected from the project's configuration family. */ "project"
    | /** Selected from the registered companion's configuration family. */ "companion";
}
