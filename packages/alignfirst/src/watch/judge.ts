import {
  type LabeledChoice,
  type OneShotProfile,
  resolveOneShotProfile,
  runOneShot,
} from "../code/one-shot.js";
import type { CommandContext } from "../context.js";
import { errorMessage } from "../errors.js";
import {
  assertSettingValid,
  assistantSettingsOf,
  type ProfileChoice,
  settingsOf,
} from "../settings.js";
import type { EventDraft } from "./events.js";

// Each output keeps its head and its tail in the prompt.
const OUTPUT_HEAD_CHARACTERS = 4_000;
const OUTPUT_TAIL_CHARACTERS = 4_000;
const VERDICT_PATTERN = /^VERDICT: (yes|no)[ \t]*$/m;
const SUMMARY_PATTERN = /^SUMMARY: (.*\S.*)$/m;
const OPTION_LABELS = { profile: "--judge-profile", model: "--judge-model" };
const SETTING_LABELS = { profile: "watch.judge.profile", model: "watch.judge.model" };

export interface JudgeRequest {
  condition: string;
  // The directory of the watch.
  dir: string;
  // The watch's own `--judge-profile` and `--judge-model`.
  choice: ProfileChoice | undefined;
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
    // A long `watch next` reads the settings again, so that a change applies to the next judgment.
    const fresh = { ...ctx, settings: undefined, assistantSettings: undefined };
    const profile = resolveJudgeProfile(fresh, request.dir, request.choice);
    const prompt = buildJudgePrompt(request);
    // The judge runs in the process of `watch next` or of the dispatcher supervisor, which ends
    // by itself: a run that handled the signals would exit before the supervisor has closed.
    const stop = { signal, callerHandlesSignals: true };
    response = await runOneShot(fresh, { cwd: request.dir, prompt, profile, ...stop });
  } catch (error) {
    throw new Error(`the judge failed: ${firstLine(errorMessage(error))}`);
  }
  const verdict = readVerdict(response);
  return verdict.met ? [{ type: "changed", summary: verdict.summary }] : [];
}

// The watch's own choice, then the `watch.judge` setting, then the profile of a new session in `dir`
// with its smallest model. Throws when none resolves, or when the chosen one is invalid.
export function resolveJudgeProfile(
  ctx: CommandContext,
  dir: string,
  choice: ProfileChoice | undefined,
): OneShotProfile {
  assertSettingsFileValid(ctx);
  return resolveOneShotProfile(ctx, dir, labeledChoice(ctx, choice));
}

// A settings file that turned invalid during `watch next` loads without profiles or `watch.judge`:
// the judge would fall through to the automatic resolution.
function assertSettingsFileValid(ctx: CommandContext): void {
  const problem = settingsOf(ctx).invalidFile ?? assistantSettingsOf(ctx).invalidFile;
  if (problem !== undefined) throw new Error(`Error: ${problem}.`);
}

function labeledChoice(
  ctx: CommandContext,
  choice: ProfileChoice | undefined,
): LabeledChoice | undefined {
  if (choice !== undefined) return { ...choice, labels: OPTION_LABELS };
  const settings = settingsOf(ctx);
  assertSettingValid(settings, "watch.judge");
  const judge = settings.watch?.judge;
  return judge === undefined ? undefined : { ...judge, labels: SETTING_LABELS };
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
