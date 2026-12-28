import { Writable } from "node:stream";

import { CliError } from "./cli-error.js";
import type { Output } from "./context.js";
import { errorMessage } from "./errors.js";

/** Writes a text that the caller must know delivered. A closed reader fails the call. */
export async function writeOrFail(
  output: Output,
  text: string,
  /** What the failure leaves, for its error. */
  consequence: string,
): Promise<void> {
  try {
    await writeFlushed(output, text);
  } catch (error) {
    throw new CliError(
      `Error: cannot write to the output (${errorMessage(error)}); ${consequence}.`,
    );
  }
}

// Settles once a stream has flushed the text, or with its error. Any other output writes
// synchronously, so the wait cannot hang on an output that never reports.
function writeFlushed(output: Output, text: string): Promise<void> {
  if (!(output instanceof Writable)) {
    output.write(text);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    output.write(text, (error) => (error ? reject(error) : resolve()));
  });
}
