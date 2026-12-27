// The decision rule of a harness that runs Pi in RPC mode with the pi-jobs extension. Two
// byte-identical copies exist, in @alignfirst/pi-jobs and in alignfirst: keep this file free of
// imports and of anything specific to either package.

const DIALOGS = new Set<unknown>(["select", "confirm", "input", "editor"]);

export interface HarnessLoop {
  // Takes one parsed stdout record of Pi. Returns what the harness does next, if anything.
  feed(record: Record<string, unknown>): HarnessAction | undefined;
  // Sets the remaining wake turns after a pause.
  grant(turns: number): HarnessAction | undefined;
}

export type HarnessAction =
  | { type: "reply"; record: Record<string, unknown> }
  | { type: "wake" }
  | { type: "pause" }
  | { type: "finish" };

export interface HarnessLoopOptions {
  wakeTurns: number;
  // Asks for a wake turn as soon as a job has ended, even while other jobs run.
  wakeWhileRunning?: boolean;
}

interface JobCounts {
  running: number;
  ended: number;
}

export function createHarnessLoop(options: HarnessLoopOptions): HarnessLoop {
  let counts: JobCounts = { running: 0, ended: 0 };
  let open = false;
  // A settlement asks for a decision; a wake turn clears it until its own run settles.
  let due = false;
  let remaining = options.wakeTurns;
  let paused = false;
  let finished = false;
  const wakesNow = (): boolean => options.wakeWhileRunning === true && counts.ended > 0;
  const decide = (): HarnessAction | undefined => {
    if (!due || open || paused || finished) return;
    if (counts.running > 0 && !wakesNow()) return;
    if (counts.ended === 0) {
      finished = true;
      return { type: "finish" };
    }
    if (remaining === 0) {
      paused = true;
      return { type: "pause" };
    }
    --remaining;
    due = false;
    return { type: "wake" };
  };
  return {
    feed(record) {
      if (record.type === "extension_ui_request") {
        if (DIALOGS.has(record.method)) {
          return {
            type: "reply",
            record: { type: "extension_ui_response", id: record.id, cancelled: true },
          };
        }
        if (record.method === "setStatus" && record.statusKey === "jobs")
          counts = readCounts(record.statusText);
      } else if (record.type === "agent_start") {
        // A run started while paused, by a steer, ends with a decision like any other.
        open = true;
        paused = false;
      } else if (record.type === "agent_settled") {
        open = false;
        due = true;
      }
      return decide();
    },
    grant(turns) {
      remaining = turns;
      paused = false;
      return decide();
    },
  };
}

// A cleared status, or a text that is not the record, counts as zero.
function readCounts(text: unknown): JobCounts {
  if (typeof text !== "string") return { running: 0, ended: 0 };
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value === "object" &&
      value !== null &&
      "running" in value &&
      "ended" in value &&
      isCount(value.running) &&
      isCount(value.ended)
    )
      return { running: value.running, ended: value.ended };
  } catch {}
  return { running: 0, ended: 0 };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
