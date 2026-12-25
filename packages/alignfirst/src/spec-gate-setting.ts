import { isPlainObject } from "./json-shape.js";

// compat(spec-gate): remove in v1
const SPEC_GATE_PROPERTIES = ["specRequest", "specReady"];

/** The dispatcher has no spec gate: its two properties are ignored, each with a warning. */
export function dropSpecGate(value: unknown, label: string): unknown {
  if (!isPlainObject(value) || !isPlainObject(value.dispatcher)) return value;
  const dispatcher = { ...value.dispatcher };
  for (const property of SPEC_GATE_PROPERTIES.filter((name) => Object.hasOwn(dispatcher, name))) {
    console.warn(
      `Warning: dispatcher.${property} is ignored in ${label}: the dispatcher has no spec gate. ` +
        "Remove the property.",
    );
    delete dispatcher[property];
  }
  return { ...value, dispatcher };
}
