/**
 * Semver precedence of two exact versions that match `CLI_VERSION_PATTERN`: negative when `a`
 * comes first, positive when `b` does, zero when they are equal.
 */
export function compareVersions(a: string, b: string): number {
  const left = splitVersion(a);
  const right = splitVersion(b);
  for (let i = 0; i < 3; ++i) {
    const difference = left.core[i] - right.core[i];
    if (difference !== 0) return Math.sign(difference);
  }
  return comparePrereleases(left.prerelease, right.prerelease);
}

interface VersionParts {
  core: number[];
  prerelease: string[];
}

function splitVersion(version: string): VersionParts {
  const separator = version.indexOf("-");
  const core = separator === -1 ? version : version.slice(0, separator);
  return {
    core: core.split(".").map(Number),
    prerelease: separator === -1 ? [] : version.slice(separator + 1).split("."),
  };
}

/** A release without prerelease follows its prereleases. */
function comparePrereleases(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return Math.sign(b.length - a.length);
  for (let i = 0; i < Math.min(a.length, b.length); ++i) {
    const order = compareIdentifiers(a[i], b[i]);
    if (order !== 0) return order;
  }
  return Math.sign(a.length - b.length);
}

/** Numeric identifiers compare as numbers and come before alphanumeric ones. */
function compareIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b));
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
