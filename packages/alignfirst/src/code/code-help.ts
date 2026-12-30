import { alignfirstHomeLabel } from "../alignfirst-home.js";
import { ASSISTANT_HARNESS_VARIABLE } from "../assistant/harness-variables.js";
import { listOf, wrapHelp } from "../format.js";
import { storageVariable } from "../harness/harness.js";
import {
  CODING_AGENT_IDS,
  codingAgent,
  HARNESS_IDS,
  isQuotaSource,
  QUOTA_SOURCE_IDS,
} from "../harness/registry.js";
import type { CodeConfig } from "./code-config.js";
import type { CodeContext } from "./code-context.js";
import { renderLoginInstructions } from "./login.js";
import { describeModelPolicy } from "./models.js";
import { describeNativeStorage } from "./native-context.js";
import { PROTOCOLS } from "./prompt.js";

const HELP_TITLE = "alignfirst code — run a coding agent through AlignFirst protocols.";
const OPTION_INDENT = " ".repeat(24);

export function renderSubcommandHelp(subcommand: "status" | "models", form: string): string {
  if (subcommand === "status") {
    return `${form} code status (<session-file> | --ticket <id> | --no-ticket | --meta <key>) [--result]\nRead the durable metadata of a coding-agent run without reading settings. \`${form} assistant status\` reads an assistant run.\n`;
  }
  return `${form} code models [--profile <name>] [--refresh]
Show the accepted model names of each enabled coding profile, or of --profile, and the model each
name selects in the remembered model list. The project's profile selection does not apply.
--refresh looks the lists up again first, and exits with 1 when a pattern has no single match. A
fixed selector is shown as written: the first launch checks it.
`;
}

/** Without a parsable settings file, the help has no profile to describe. */
export function renderUnresolvedHelp(invalidFile: string, form: string): string {
  return `${HELP_TITLE}\n\n${renderCodeUsage(form)}The profile-dependent help is unavailable: ${invalidFile}.\n`;
}

function renderCodeUsage(form: string): string {
  return `Usage:
  ${form} code new --protocol <protocol> (--ticket <id> | --no-ticket) [--message "..."]
  ${form} code new --catchup --ticket <id> [--protocol <protocol>] [--message-file <path|->]
  ${form} code new --message "..."
  ${form} code resume <sessionId> [--protocol <protocol>] [--message "..."]
  ${form} code status (<session-file> | --ticket <id> | --no-ticket | --meta <key>) [--result]
  ${form} code quota [--profile <name>] [--refresh]
  ${form} code models [--profile <name>] [--refresh]
  ${form} code -h, --help

Commands:
  new                   Start a new session; prints its Session ID at the end.
  resume <sessionId>    Continue an existing session.
  status                Reconcile and show one agent run's durable status: the given file, or the
                        newest agent run of the ticket, of no-ticket work, or of the --meta key.
                        Includes contextTokens, the context-window occupancy the run ended on, and
                        contextCompacted. Does not start an agent. \`${form} assistant status\`
                        reads an assistant run.
  quota                 Show the native account limits of each enabled profile that has a quota
                        source, or of --profile. A reading, or its failure, is remembered for 15
                        minutes; --refresh reads again. Fails when a reading failed.
  models                Show the accepted model names of each enabled profile, or of --profile,
                        and the model each name selects in the remembered model list. --refresh
                        looks the lists up again first, and fails when a pattern has no single
                        match. A fixed selector is checked by the first launch.

`;
}

export function renderHelp(
  code: CodeConfig,
  models: readonly string[],
  efforts: readonly string[],
  { form, cwd, alignfirstHome }: CodeContext,
): string {
  const { harness: agent, profile, defaultModel, defaultEffort } = code;
  const { texts } = codingAgent(agent);
  const modelPolicy = describeModelPolicy(models, (name) => name);
  return `${HELP_TITLE}

${renderCodeUsage(form)}Options (status):
  --ticket <id>         Newest agent run of that ticket.
  --no-ticket           Newest agent run of no-ticket work.
  --meta <key>          Newest agent run tagged with \`--meta <key>\`, wherever it sits.
  --result              Append the terminal run's final Result block, when present, without the
                        transcript. Running sessions show status only; default is metadata only.

Options (new, resume):
  --quiet               Suppress the live transcript on stdout; keep all durable session output,
                        the initial Session file line, new Session ID, and failure diagnostics.
  --protocol <p>        One of: ${PROTOCOLS.join(", ")}.
  --ticket <id>         Ticket ID. \`new --protocol\` requires it or a side ticket through
                        --no-ticket.
  --no-ticket           Side ticket, for work without a ticket: reserves the next one through
                        \`${form} ticket --side\` and passes it to the agent. new only,
                        requires --protocol.
  --catchup             Load the ticket history before the message. new only.
  -m, --message "..."   Message to send. Required for spec/aad, or without protocol/catchup.
  --message-file <path> Read the message from a UTF-8 file, or stdin with -. Exclusive with -m.
  --model <model>       ${modelPolicy}. A new session defaults to
                        profile.defaultModel, else to the coding agent's default. A resume keeps the
                        session's model.
  --effort <level>      One of ${efforts.join(", ")}. A new session defaults to
                        profile.defaultEffort, else to the coding agent's default. A resume keeps the
                        session's effort.
  --meta "..."          Opaque handoff string, stored verbatim in the session file frontmatter
                        (\`meta:\`). The CLI never interprets it; a later reader of the session file
                        (e.g. the caller reporting the run's outcome) can use it. A resume keeps the
                        session's key.

Config (${alignfirstHomeLabel(alignfirstHome)}/settings.json):
  Unknown/obsolete keys are ignored with value-free warnings on stderr. An invalid value, or a
  profile with one, is ignored with a warning; a command that needs it fails, and so does an
  automatic selection while a profile is ignored. Duplicate defaults fail. Settings are never
  rewritten. Retired keys (platform, code.profile, profile agent, direct launch keys,
  code.defaultProfiles) have no effect.
  Effective profile: ${profile ?? "(built-in)"}; agent's harness: ${agent}.
  code.profiles         Complete named profiles, without inheritance.
                        harness (required): ${listOf(HARNESS_IDS, "or")}.
                        Other keys: defaultAgentProfile, disabled, default, configDir, env, unset,
                        defaultModel, models, modelAliases, modelFamilies, defaultEffort, efforts,
                        skipPermissions, quota.
  profile.defaultAgentProfile
                        The profile a session delegates to when this profile is the assistant's
                        profile; omitted means the profile itself. Followed once.
  profile.disabled      true hides the profile from the CLI; its shape is still validated.
  openclaw profile      Describes an OpenClaw assistant and launches nothing. It accepts only
                        harness, a required defaultAgentProfile and disabled. One at most.
  code.fallbackProfile  Used when the assistant has no profile and its harness has no built-in
                        defaults: openclaw, or an unrecognized harness.
  profile.configDir     Omit for ordinary setup: inherit the native directory variable unless
                        env/unset changes it; otherwise use native defaults. null deliberately
                        removes it for native-default mode. A string resolves and sets it,
                        even when naming the default path. ~/ uses the configured home;
                        relative paths use the settings directory. String/null conflicts with
${wrapHelp(`the matching native variable in env/unset: ${describeStorageVariables()}. ${describeFixedStorages()}`, OPTION_INDENT)}
  profile.quota         source: ${listOf([...QUOTA_SOURCE_IDS, "none"], "or")}. Enabled sources use the same
                        omitted/null/string rules, starting from the original caller env without
                        coding-profile overrides. Omitted native quota uses the coding environment;
                        ${describeExplicitQuota()} none accepts
                        no other recognized fields, including configDir: null.
  profile.default       Breaks a tie between several profiles matching the assistant's session;
                        at most one true per harness.
  --profile <name>      Override for new, resume, quota, models and help (also guide code).
  Selection             --profile > project registry > recorded named resume > the assistant
                        profile's defaultAgentProfile, or that profile itself > built-ins of a
                        ${listOf(CODING_AGENT_IDS, "or")} harness > code.fallbackProfile. A named reference
                        never falls through. The assistant's profile has the assistant's harness
                        (${ASSISTANT_HARNESS_VARIABLE}, else the detected coding agent, else openclaw
                        under OPENCLAW_SHELL=exec) and a configDir matching the session's native
                        directory variable: null an unset variable, a path the same directory,
                        omitted anything when no null or path profile matches. A historical
                        resume without a recorded profile uses the built-ins of the assistant's
                        harness unless a named selection replaces them.
  Model default         ${defaultModel ?? "native default"} (new only). Resume retains and validates its model.
                        A modelAliases name expands once.
  {latest}              In a model selector, the newest version in the model list of the model
                        memory. The list is refreshed daily, after an upgrade of the native CLI
                        or a change of its directory, and by \`code models --refresh\`.
  Effort default        ${defaultEffort ?? "native default"} (new only). Resume retains and validates its effort.

Native configuration: ${describeNativeStorage(code)}.
Login of the selected profile, for an agent run from this directory:

${renderLoginInstructions(code, cwd)}

Other environment values are omitted. A null reset changes directory routing only, not HOME, PATH
or API-key precedence. On macOS, setting Claude's default path can select different Keychain
credentials from an unset CLAUDE_CONFIG_DIR. Confirm the intended mode before changing existing
strings; no automatic settings rewrite, login or credential transfer occurs. OpenClaw deployments
require null/string selections for every coding profile and enabled explicit quota source.

Selected-agent permissions: ${texts.helpPermissions}
The project's companion directory is prepared before launch; pi uses ordinary OS access.${texts.helpNote === undefined ? "" : `\n${texts.helpNote}`}

${form} code runs a coding agent in the foreground and blocks until it finishes. The transcript
is durable in a session file under .plans/ or its companion; stdout also streams it unless --quiet.
Coding runs can be very long. The host owns background execution and completion delivery;
verify its capability before launch, use --quiet, and never detach the command. On completion,
retrieve status --result with the exact session-file path or a unique per-run --meta key.

See the \`code\` topic of \`${form} assistant guide\` for the full delegation guide.
`;
}

/** The native directory variable of each harness, such as `CODEX_HOME (codex)`. */
function describeStorageVariables(): string {
  return CODING_AGENT_IDS.flatMap((id) => {
    const variable = storageVariable(codingAgent(id));
    return variable === undefined ? [] : [`${variable} (${id})`];
  }).join(", ");
}

/** The harnesses that reject `configDir`, one sentence each. */
function describeFixedStorages(): string {
  return CODING_AGENT_IDS.flatMap((id) => {
    const { nativeStorage } = codingAgent(id);
    return "reason" in nativeStorage ? [`${id} rejects configDir: ${nativeStorage.reason}.`] : [];
  }).join(" ");
}

/** The harnesses without a native quota, one sentence each. */
function describeExplicitQuota(): string {
  return CODING_AGENT_IDS.filter((id) => !isQuotaSource(id))
    .map((id) => `${id} requires an explicit source or none.`)
    .join(" ");
}
