import { type ActiveBlocks, SURFACES, type Surface } from "./render-template.js";

// `templates/assistant/playbook/entry.md`, the entry guide: `alignfirst assistant guide` prints it
// without a topic.
export const PLAYBOOK_ENTRY = "entry";

// `templates/assistant/playbook/playbook.md`, the operating instructions.
export const PLAYBOOK = "playbook";

// The guide of a dispatcher. See `servedPlaybookTopics`.
export const DISPATCHER_TOPIC = "dispatcher";

// The topics printed after the playbook.
export const ENTRY_TOPICS: readonly string[] = [
  "working-session",
  "channel-handling",
  DISPATCHER_TOPIC,
];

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
    "side-ticket",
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
    "side-ticket",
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
    "side-ticket",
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
  ...new Set([...SPECIAL_TOPICS, ...Object.values(PLAYBOOK_TOPICS).flat(), DISPATCHER_TOPIC]),
];

export type GuideContext = "thread" | "app" | "codingAgent";

// The playbook topics a render serves.
export function servedPlaybookTopics(active: ActiveBlocks): readonly string[] {
  const topics = PLAYBOOK_TOPICS[guideContextOf(active)];
  return servesDispatcherTopic(active) ? [...topics, DISPATCHER_TOPIC] : topics;
}

// Every codingAgent session, except a non-interactive assistant started without `--dispatcher`.
function servesDispatcherTopic(active: ActiveBlocks): boolean {
  if (active.platform !== "codingAgent") return false;
  return active.nonInteractive !== true || active.dispatcher === true;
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
