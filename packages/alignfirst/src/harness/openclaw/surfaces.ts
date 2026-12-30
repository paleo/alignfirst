export const SURFACES = ["slack", "discord", "app"] as const;

/** The OpenClaw surface a guide is rendered for. */
export type Surface = (typeof SURFACES)[number];

export function isSurface(name: string): name is Surface {
  return (SURFACES as readonly string[]).includes(name);
}
