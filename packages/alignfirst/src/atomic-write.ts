import { chmodSync, linkSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Writes through a temporary file and a rename, so a reader sees the old or the new content. A
 * `mode` is set exactly, without the umask.
 */
export function writeFileAtomically(path: string, content: string, mode?: number): void {
  writeThroughTemporary(path, content, mode, (temporary) => renameSync(temporary, path));
}

/** `writeFileAtomically` for a new file only: an existing one stays, and fails with `EEXIST`. */
export function createFileAtomically(path: string, content: string, mode?: number): void {
  writeThroughTemporary(path, content, mode, (temporary) => linkSync(temporary, path));
}

function writeThroughTemporary(
  path: string,
  content: string,
  mode: number | undefined,
  publish: (temporary: string) => void,
): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, content, mode === undefined ? undefined : { mode });
    if (mode !== undefined) chmodSync(temporary, mode);
    publish(temporary);
  } finally {
    rmSync(temporary, { force: true });
  }
}
