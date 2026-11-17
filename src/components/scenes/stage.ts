/**
 * The little that a project scene and the page transition have to tell each
 * other. Module state on purpose: there is one page and one curtain.
 */

let readyPath = "";
let readyAt = 0;

/** A scene has drawn its first frame (or has given up and left the CSS fallback in charge). */
export function markSceneReady() {
  const path = window.location.pathname;
  if (readyPath === path) return;
  readyPath = path;
  readyAt = performance.now();
}

export function clearSceneReady() {
  readyPath = "";
}

/** When the scene of `path` became ready (performance.now() clock), or 0 if it has not. */
export function sceneReadySince(path: string) {
  return readyPath === path ? readyAt : 0;
}

/**
 * Balloon only: the transition's balloon fills the screen, then shrinks onto
 * the real one. For that the transition says when it began (`since`, 0 = no
 * transition), so the scene has its balloon waiting in place instead of letting
 * it rise into view, and the scene reports where its balloon is on screen every
 * frame (`now`).
 */
export const balloonHandoff: {
  since: number;
  now: { x: number; y: number; r: number; at: number } | null;
} = { since: 0, now: null };
