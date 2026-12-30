import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { isRecord } from "../../json-value.js";
import {
  CATALOG_TIMEOUT_MS,
  CatalogDiagnosticError,
  type CatalogLineAction,
  type CatalogOutput,
  type ModelCatalog,
  type ModelDiscoveryContext,
  runCatalogCommand,
} from "../model-catalog.js";
import { pi } from "./pi.js";

const REQUEST_ID = "alignfirst-models";
const DIALOG_METHODS: ReadonlySet<unknown> = new Set(["select", "confirm", "input", "editor"]);
const STARTUP_DIALOG_ERROR =
  "A Pi extension opened a dialog at startup, which cannot be answered in RPC mode, so Pi's model " +
  "catalog could not be read. Pin a full `provider/model` selector in the profile's " +
  "`modelAliases`, or make the extension skip the dialog outside the terminal UI " +
  '(`ctx.mode !== "tui"`).';

export const piCatalog: ModelCatalog = {
  run: runPiModelCatalog,
  isSignInRequired: isPiCatalogSignInRequired,
  parse: parsePiModels,
  scope: piProjectDirectory,
};

// Pi's RPC mode keeps stdout for protocol records: extension output goes to stderr. Closing stdin
// after the response starts Pi's orderly shutdown. Pi reads stdin only after the extensions'
// startup handlers, so a dialog before the response can never be answered: unless it expires
// before the deadline, it fails at once.
function runPiModelCatalog(context: ModelDiscoveryContext): Promise<CatalogOutput> {
  return runCatalogCommand(
    {
      name: pi.executable,
      args: ["--mode", "rpc", "--no-session"],
      input: `${JSON.stringify({ id: REQUEST_ID, type: "get_available_models" })}\n`,
      readLine: createPiCatalogLineReader(),
    },
    context,
  );
}

function createPiCatalogLineReader(): (line: string) => CatalogLineAction | undefined {
  let answered = false;
  return (line) => {
    const record = parsePiRecord(line);
    if (answered || record === undefined) return;
    if (isPiCatalogResponse(record)) {
      answered = true;
      return "endInput";
    }
    if (isBlockingPiDialog(record)) return new CatalogDiagnosticError(STARTUP_DIALOG_ERROR);
  };
}

function isBlockingPiDialog(record: Record<string, unknown>): boolean {
  if (record.type !== "extension_ui_request" || !DIALOG_METHODS.has(record.method)) return false;
  const { timeout } = record;
  return !(typeof timeout === "number" && timeout > 0 && timeout < CATALOG_TIMEOUT_MS);
}

// Pi answers with an empty list when no provider has credentials.
function isPiCatalogSignInRequired(output: CatalogOutput): boolean {
  return output.exitCode === 0 && readPiModels(output.stdout)?.length === 0;
}

function parsePiModels(stdout: string): readonly string[] {
  const models = readPiModels(stdout);
  if (models === undefined) throw new Error("Pi returned no model list");
  return models;
}

// The `<provider>/<id>` selectors of the RPC response to `get_available_models`, among the other
// protocol records of stdout.
function readPiModels(stdout: string): string[] | undefined {
  const response = findPiResponse(stdout);
  if (response?.success !== true || !isRecord(response.data)) return;
  const { models } = response.data;
  if (!Array.isArray(models)) return;
  const result: string[] = [];
  for (const model of models) {
    if (!isRecord(model) || typeof model.provider !== "string" || typeof model.id !== "string") {
      return;
    }
    result.push(`${model.provider}/${model.id}`);
  }
  return result;
}

// Only LF-terminated lines are records: the text after the last LF is dropped.
function findPiResponse(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split("\n").slice(0, -1)) {
    const record = parsePiRecord(line);
    if (record !== undefined && isPiCatalogResponse(record)) return record;
  }
}

function parsePiRecord(line: string): Record<string, unknown> | undefined {
  try {
    const record: unknown = JSON.parse(line);
    return isRecord(record) ? record : undefined;
  } catch {
    return;
  }
}

function isPiCatalogResponse(record: Record<string, unknown>): boolean {
  return record.type === "response" && record.id === REQUEST_ID;
}

// Pi loads the project extensions, which can add models, from `<cwd>/.pi` only. The real path of a
// working directory that holds it; undefined otherwise.
function piProjectDirectory(cwd: string): string | undefined {
  try {
    if (statSync(join(cwd, ".pi"), { throwIfNoEntry: false })?.isDirectory() !== true) return;
    return realpathSync(cwd);
  } catch {
    return;
  }
}
