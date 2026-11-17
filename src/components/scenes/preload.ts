import type { Theme } from "@/lib/themes";

/**
 * The same modules ProjectDetailContent loads lazily. Asking for one as soon as
 * a project is clicked lets the page transition cover the download.
 */
const LOADERS: Partial<Record<Theme, () => Promise<unknown>>> = {
  comic: () => import("@/components/scenes/ComicScene"),
  fairytale: () => import("@/components/scenes/BalloonScene"),
  scifi: () => import("@/components/scenes/BlueScene"),
  blueprint: () => import("@/components/scenes/EditorScene"),
};

export const hasScene = (theme: Theme) => theme in LOADERS;

export function preloadScene(theme: Theme) {
  LOADERS[theme]?.().catch(() => {
    /* the page will ask again and show its own fallback */
  });
}
