import {
  boolean,
  type Check,
  isPlainObject,
  literal,
  nonblankString,
  object,
  optional,
  rejectField,
} from "../../json-shape.js";
import { openclaw } from "./openclaw.js";

// Recognized keys of a coding-agent profile that an openclaw profile rejects.
const CODING_ONLY_PROFILE_KEYS = [
  "default",
  "configDir",
  "defaultModel",
  "models",
  "modelAliases",
  "modelFamilies",
  "defaultEffort",
  "efforts",
  "skipPermissions",
  "env",
  "unset",
  "quota",
];

/** Describes an OpenClaw assistant; it launches nothing. */
export interface OpenclawProfile {
  harness: typeof openclaw.id;
  defaultAgentProfile: string;
  disabled?: boolean;
}

export function isOpenclawProfile(profile: { harness: string }): profile is OpenclawProfile {
  return profile.harness === openclaw.id;
}

export function openclawProfileShape(
  onUnknown: (path: string, key: string) => void,
): Check<OpenclawProfile> {
  const shape = object<OpenclawProfile>(
    {
      harness: literal(openclaw.id),
      defaultAgentProfile: nonblankString,
      disabled: optional(boolean),
    },
    onUnknown,
  );
  return (value, path, warningPath) => {
    rejectCodingKeys(value, path);
    return shape(value, path, warningPath);
  };
}

function rejectCodingKeys(value: unknown, path: string): void {
  if (!isPlainObject(value)) return;
  for (const key of CODING_ONLY_PROFILE_KEYS) {
    if (Object.hasOwn(value, key))
      rejectField(
        path,
        key,
        `be removed: an ${openclaw.id} profile accepts only harness, defaultAgentProfile and disabled`,
      );
  }
}
