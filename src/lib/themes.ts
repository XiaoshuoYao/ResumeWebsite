export const THEMES = ["paper", "fairytale", "scifi", "comic", "blueprint"] as const;
export type Theme = (typeof THEMES)[number];

/** Used when a project has no `theme:` line in its frontmatter. */
const SLUG_FALLBACK: Record<string, Theme> = {
  "balloon-game": "fairytale",
  "blue-spaceship": "scifi",
  "unwaking-comic-game": "comic",
  "ue5-mcp-plugin": "blueprint",
};

/** which world a project comes from: it decides the film its slides are made of */
export function resolveTheme(slug: string, theme?: string): Theme {
  if (theme && (THEMES as readonly string[]).includes(theme)) return theme as Theme;
  return SLUG_FALLBACK[slug] ?? "paper";
}

const PROJECT_PATH = /^\/projects\/([^/]+)/;

export const isProjectPath = (pathname: string) => PROJECT_PATH.test(pathname);

/** The world a path belongs to. Only the page transition asks for it, which is not in use now. */
export function themeForPath(pathname: string, projectThemes: Record<string, Theme>): Theme {
  const match = pathname.match(PROJECT_PATH);
  if (!match) return "paper";
  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* keep the raw segment */
  }
  return projectThemes[slug] ?? "paper";
}
