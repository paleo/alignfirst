export const CLAUDE_DEFAULT_MODELS = ["fable", "opus", "sonnet", "haiku"] as const;
/** The version placeholder of a model pattern. */
export const LATEST = "{latest}";

const CODEX_DEFAULT_MODELS = ["astra", "sol", "terra", "luna"] as const;
/** Each family lists its aliases from the biggest model to the smallest. */
const MODEL_FAMILIES: Readonly<Record<string, ModelFamily>> = {
  gpt: { aliases: CODEX_DEFAULT_MODELS, toPattern: (alias) => `gpt-${LATEST}-${alias}` },
  claude: { aliases: CLAUDE_DEFAULT_MODELS, toPattern: (alias) => `claude-${alias}-${LATEST}` },
  gemini: {
    aliases: ["carbon", "neon", "hydrogen", "flash"],
    toPattern: (alias) => `gemini-${LATEST}-${alias}`,
  },
};
export const MODEL_FAMILY_NAMES: readonly string[] = Object.keys(MODEL_FAMILIES);

interface ModelFamily {
  aliases: readonly string[];
  toPattern(alias: string): string;
}

/** The aliases of a family, each with its pattern after `prefix`; none for an unknown family. */
export function familyAliases(family: string, prefix = ""): [string, string][] {
  if (!Object.hasOwn(MODEL_FAMILIES, family)) return [];
  const { aliases, toPattern } = MODEL_FAMILIES[family];
  return aliases.map((alias) => [alias, `${prefix}${toPattern(alias)}`]);
}
