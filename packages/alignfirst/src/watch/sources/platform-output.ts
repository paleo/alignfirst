import type { Check } from "../../json-shape.js";

// The most entries a list watch holds.
export const LIST_LIMIT = 100;

// A platform CLI prints more fields than a source reads.
export function ignoreOtherKeys(): void {}

// Null or absent.
export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, path) => (value === null || value === undefined ? null : check(value, path));
}

export function fullListError(): Error {
  return new Error(`the list holds more than ${LIST_LIMIT} issues: narrow its filters.`);
}
