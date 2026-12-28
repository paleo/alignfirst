import type { Reading, Snapshot } from "../events.js";
import type { WatchSource } from "../watch-store.js";
import { GITHUB_RESERVED_FLAGS, readGitHub } from "./github.js";
import { GITLAB_RESERVED_FLAGS, readGitLab } from "./gitlab.js";
import { readDiscussionSource, readMessageSource } from "./inbox.js";
import { LINEAR_RESERVED_FLAGS, readLinear } from "./linear.js";
import { type PollContext, runCli } from "./run-cli.js";

// The list filters that set what the CLI adds itself: the output, the limit, the page or the
// repository.
export const RESERVED_FILTER_FLAGS = {
  github: GITHUB_RESERVED_FLAGS,
  gitlab: GITLAB_RESERVED_FLAGS,
  linear: LINEAR_RESERVED_FLAGS,
};

// Polls the source once, from `dir`. A failed poll throws. `previous` is the snapshot of the last
// poll, absent at the first one.
export async function readSource(
  source: WatchSource,
  dir: string,
  context: PollContext,
  previous?: Snapshot,
): Promise<Reading> {
  switch (source.kind) {
    case "github":
      return readGitHub(source, dir, context);
    case "gitlab":
      return readGitLab(source, dir, context, previous);
    case "linear":
      return readLinear(source, dir, context);
    case "command":
      return { kind: "output", text: await runCli("sh", ["-c", source.run], dir, context) };
    case "message":
      return readMessageSource(source, context);
    case "discussion":
      return readDiscussionSource(source, context);
  }
}
