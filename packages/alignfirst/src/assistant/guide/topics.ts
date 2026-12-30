import { SURFACES, type Surface } from "../../harness/openclaw/surfaces.js";
import { type ActiveBlocks, mayHandOver } from "./render-template.js";

// `templates/assistant/playbook/entry.md`, the entry guide: `alignfirst assistant guide` prints it
// without a topic.
export const PLAYBOOK_ENTRY = "entry";

// `templates/assistant/playbook/playbook.md`, the operating instructions. Also the topic that prints
// them alone, for the readers of the dispatcher guide. See `servedPlaybookTopics`.
export const PLAYBOOK = "playbook";

// The guide of a dispatcher, printed without the playbook. See `servedPlaybookTopics`.
export const DISPATCHER_TOPIC = "dispatcher";

// The runbook of a session that may hand a ticket over. See `servedPlaybookTopics`.
export const TICKET_HANDOVER_TOPIC = "ticket-handover";

// The topics printed after the playbook. A dispatcher reads the playbook in a call of its own.
export const ENTRY_TOPICS: readonly string[] = ["working-session", "channel-handling"];

// The playbook topics each context serves. Every topic is one file of
// `templates/assistant/playbook/`, shared by the contexts through fact blocks.
export const PLAYBOOK_TOPICS: Record<GuideContext, readonly string[]> = {
  thread: [
    "channel-handling",
    "working-session",
    "work-files-setup",
    "project-workspace-setup",
    "project-lifecycle",
    "consultation",
    "change",
    "change-wrap-up",
    "code-review",
    "workspace-cleanup",
    "project-rules",
    "message-tool",
  ],
  app: [
    "working-session",
    "work-files-setup",
    "project-workspace-setup",
    "project-lifecycle",
    "consultation",
    "change",
    "change-wrap-up",
    "code-review",
    "workspace-cleanup",
    "project-rules",
  ],
  codingAgent: [
    "working-session",
    "work-files-setup",
    "project-workspace-setup",
    "project-lifecycle",
    "consultation",
    "change",
    "change-wrap-up",
    "code-review",
    "workspace-cleanup",
    "project-rules",
  ],
};

// The topics outside the playbook: the manuals of `code` and `project`.
export const SPECIAL_TOPICS: readonly string[] = ["code", "project"];

// Every topic of `alignfirst assistant guide`, whatever the surface and the session.
export const RUNBOOKS: readonly string[] = [
  ...new Set([
    ...SPECIAL_TOPICS,
    ...Object.values(PLAYBOOK_TOPICS).flat(),
    PLAYBOOK,
    DISPATCHER_TOPIC,
    TICKET_HANDOVER_TOPIC,
  ]),
];

export type GuideContext = "thread" | "app" | "codingAgent";

// The playbook topics a render serves.
export function servedPlaybookTopics(active: ActiveBlocks): readonly string[] {
  return [
    ...PLAYBOOK_TOPICS[guideContextOf(active)],
    ...(mayHandOver(active) ? [TICKET_HANDOVER_TOPIC] : []),
    ...(servesDispatcherTopics(active) ? [PLAYBOOK, DISPATCHER_TOPIC] : []),
  ];
}

// A dispatcher session, and a person or a script outside any harness who reads what it follows:
// the playbook, then the dispatcher guide.
function servesDispatcherTopics(active: ActiveBlocks): boolean {
  if (active.platform !== "codingAgent") return false;
  return active.dispatcher === true || active.outsideHarness === true;
}

export function guideContextOf(active: ActiveBlocks): GuideContext {
  if (active.platform === "codingAgent") return "codingAgent";
  return active.surface === "app" ? "app" : "thread";
}

export function surfacesServing(topic: string): Surface[] {
  return SURFACES.filter((surface) =>
    servedPlaybookTopics({ platform: "openclaw", surface }).includes(topic),
  );
}
