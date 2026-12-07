export function warnUnknownSetting(
  file: string,
  path: string,
  key: string,
  hint = "Remove it or check its spelling.",
): void {
  console.warn(`Warning: ignoring unknown ${file} setting ${settingField(path, key)}. ${hint}`);
}

/** The property `key` of the object at `path`, as the settings diagnostics name it. */
export function settingField(path: string, key: string): string {
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return `${path === "" ? "" : `${path}.`}${key}`;
  const quoted = JSON.stringify(key).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character
      .split("")
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  );
  return `${path === "" ? "settings" : path}[${quoted}]`;
}
