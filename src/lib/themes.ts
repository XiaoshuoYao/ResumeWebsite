export const THEMES = ["paper", "fairytale", "scifi", "comic", "blueprint"] as const;
export type Theme = (typeof THEMES)[number];

/** Used when a project has no `theme:` line in its frontmatter. */
const SLUG_FALLBACK: Record<string, Theme> = {
  "balloon-game": "fairytale",
  "blue-spaceship": "scifi",
  "unwaking-comic-game": "comic",
  "ue5-mcp-plugin": "blueprint",
};

export function resolveTheme(slug: string, theme?: string): Theme {
  if (theme && (THEMES as readonly string[]).includes(theme)) return theme as Theme;
  return SLUG_FALLBACK[slug] ?? "paper";
}
