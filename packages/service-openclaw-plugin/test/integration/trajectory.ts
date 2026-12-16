import type { SQLOutputValue } from "node:sqlite";
import { brotliDecompressSync } from "node:zlib";

export interface RuntimeEvent {
  type: string;
  data?: {
    prompt?: string;
    status?: string;
    stopReason?: string;
    aborted?: boolean;
    externalAbort?: boolean;
    timedOut?: boolean;
    idleTimedOut?: boolean;
    timedOutDuringCompaction?: boolean;
    timedOutDuringToolExecution?: boolean;
    timedOutByRunBudget?: boolean;
  };
}

export function readTrajectoryEvent(row: Record<string, SQLOutputValue>): RuntimeEvent {
  const { event_json: json, event_payload: payload, event_codec: codec } = row;
  if (codec === null && typeof json === "string") return JSON.parse(json);
  if (codec === "br" && payload instanceof Uint8Array)
    return JSON.parse(brotliDecompressSync(payload).toString("utf8"));
  throw new Error(`Invalid trajectory event (codec: ${codec})`);
}

export function endedSuccessfully({ type, data }: RuntimeEvent): boolean {
  return (
    type === "session.ended" &&
    data?.status === "success" &&
    data.stopReason === "stop" &&
    !data.aborted &&
    !data.externalAbort &&
    !data.timedOut &&
    !data.idleTimedOut &&
    !data.timedOutDuringCompaction &&
    !data.timedOutDuringToolExecution &&
    !data.timedOutByRunBudget
  );
}
