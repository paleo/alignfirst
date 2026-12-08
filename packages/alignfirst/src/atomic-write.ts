import { renameSync, rmSync, writeFileSync } from "node:fs";

/** Writes through a temporary file and a rename, so a reader sees the old or the new content. */
export function writeFileAtomically(path: string, content: string, mode?: number): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, content, mode === undefined ? undefined : { mode });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
