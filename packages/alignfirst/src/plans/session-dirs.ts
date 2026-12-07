/** The directory of the session files, at the root of the session tree and in each ticket. */
export const SESSIONS_DIR = "_sessions";
// compat(aligndev): remove in v1
export const LEGACY_SESSIONS_DIR = "_aligndev";
/** The names read: new session files go to `SESSIONS_DIR` only. */
// compat(aligndev): remove in v1
export const SESSION_DIR_NAMES = [SESSIONS_DIR, LEGACY_SESSIONS_DIR] as const;
