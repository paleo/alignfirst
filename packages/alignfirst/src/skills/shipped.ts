import { readTemplate } from "../templates.js";

/** The default variant of a managed skill, as `scripts/generate-skills.mjs` renders it. */
export function renderShippedSkill(name: string): string {
  const body = readTemplate(`skills/${name}.md`)
    .replaceAll("{{CLI}}", "alignfirst")
    .replaceAll("{{RUNTIME}}", "the AlignFirst CLI")
    .trimEnd();
  return `${body}\n`;
}
