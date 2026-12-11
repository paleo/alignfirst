import { runOneShot } from "../code/one-shot.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import type { EventDraft } from "./events.js";

// Each output keeps its head and its tail in the prompt.
const OUTPUT_HEAD_CHARACTERS = 4_000;
const OUTPUT_TAIL_CHARACTERS = 4_000;
const VERDICT_PATTERN = /^VERDICT: (yes|no)[ \t]*$/m;
const SUMMARY_PATTERN = /^SUMMARY: (.*\S.*)$/m;

export interface JudgeRequest {
  condition: string;
  // The directory of the watch.
  dir: string;
  previous: string;
  current: string;
}

// The event of a changed output: one `changed` event with the judge's summary when the change meets
// the condition, none otherwise. Throws when the judge fails or answers in another form.
export async function judgeChange(
  ctx: CommandContext,
  request: JudgeRequest,
  signal: AbortSignal,
): Promise<EventDraft[]> {
  let response: string;
  try {
    const prompt = buildJudgePrompt(request);
    response = await runOneShot(ctx, { cwd: request.dir, prompt, signal });
  } catch (error) {
    throw new Error(`the judge failed: ${firstLine(errorMessage(error))}`);
  }
  const verdict = readVerdict(response);
  return verdict.met ? [{ type: "changed", summary: verdict.summary }] : [];
}

function buildJudgePrompt(request: JudgeRequest): string {
  return `You judge a change in the output of a shell command.

Condition: ${request.condition}

Previous output:
<<<
${bound(request.previous)}
>>>

New output:
<<<
${bound(request.current)}
>>>

Does the change from the previous output to the new output meet the condition? Decide from the text above alone. Use no tool, run no command, read no file.

Answer with exactly two lines. The first line is exactly \`VERDICT: yes\` or \`VERDICT: no\`. The second line is \`SUMMARY: \` followed by one short line that states what changed.`;
}

function bound(text: string): string {
  const limit = OUTPUT_HEAD_CHARACTERS + OUTPUT_TAIL_CHARACTERS;
  if (text.length <= limit) return text;
  const cut = text.length - limit;
  return `${text.slice(0, OUTPUT_HEAD_CHARACTERS)}\n[… ${cut} characters cut …]\n${text.slice(-OUTPUT_TAIL_CHARACTERS)}`;
}

interface Verdict {
  met: boolean;
  summary: string;
}

function readVerdict(response: string): Verdict {
  const lines = response.replaceAll("\r", "");
  const verdict = VERDICT_PATTERN.exec(lines);
  const summary = SUMMARY_PATTERN.exec(lines);
  if (verdict === null || summary === null) {
    throw new Error("the judge answered without the VERDICT and SUMMARY lines.");
  }
  return { met: verdict[1] === "yes", summary: summary[1].trim() };
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "") ?? text;
}
