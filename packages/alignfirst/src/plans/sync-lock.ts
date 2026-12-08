import { resolve } from "node:path";

import { gitOutput } from "../git.js";
import { acquirePidLock, type PidLock, type PidLockBusy } from "../pid-lock.js";

export function acquireSyncLock(repoDir: string): PidLock | PidLockBusy {
  const path = resolve(
    repoDir,
    gitOutput(repoDir, "rev-parse", "--git-path", "alignfirst-sync.lock"),
  );
  return acquirePidLock(path);
}
