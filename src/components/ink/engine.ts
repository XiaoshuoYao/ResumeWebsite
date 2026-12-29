/**
 * Ink engine — turns scroll position into "writing".
 *
 * A track is a DOM element whose scroll position yields a progress 0..1:
 *   - "pin":  a tall element with a sticky stage inside; progress is how far
 *             the page has scrolled through it.
 *   - "view": progress rises as the element travels up the viewport.
 *   - "auto": no scrolling needed; it writes itself once it is on the page.
 * Progress only ever increases (ink does not un-write) and is eased, so the pen
 * keeps moving for a moment after the scroll stops.
 *
 * Items live on a track and each owns a [from, to] slice of its progress.
 */

export interface InkItem {
  from: number;
  to: number;
  apply: (p: number) => void;
  /** last applied progress; set to undefined to force a re-apply */
  last?: number;
}

export interface InkTrack {
  el: HTMLElement | null;
  mode: "pin" | "view" | "auto";
  /** view mode: viewport fraction at which writing starts */
  start: number;
  /** view mode: viewport fraction travelled while writing */
  span: number;
  p: number;
  target: number;
  items: Set<InkItem>;
}

const tracks = new Set<InkTrack>();
let raf = 0;
let lastT = 0;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** seconds an "auto" track takes to write itself */
const AUTO = 2.6;

export function createTrack(mode: "pin" | "view" | "auto", start = 0.86, span = 0.5): InkTrack {
  return { el: null, mode, start, span, p: 0, target: 0, items: new Set() };
}

export function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function frame(now: number) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016);
  lastT = now;

  const vh = window.innerHeight;
  const doc = document.documentElement;
  const atBottom = doc.scrollHeight > vh + 40 && window.scrollY + vh >= doc.scrollHeight - 2;

  tracks.forEach((tr) => {
    if (!tr.el) return;
    if (tr.mode === "auto") {
      // at the pen's own pace
      tr.target = 1;
      if (tr.p < 1) tr.p = Math.min(1, tr.p + dt / AUTO);
    }
    const r = tr.el.getBoundingClientRect();
    let raw =
      tr.mode === "pin"
        ? -r.top / Math.max(1, r.height - vh)
        : (vh * tr.start - r.top) / (vh * tr.span);
    if (atBottom) raw = 1;
    tr.target = Math.max(tr.target, clamp01(raw));

    if (tr.mode !== "auto" && tr.p !== tr.target) {
      const d = tr.target - tr.p;
      const k = tr.mode === "pin" ? 9 : 6;
      const maxStep = (tr.mode === "pin" ? 0.45 : 1.1) * dt;
      const step = Math.min(d * (1 - Math.exp(-dt * k)), maxStep);
      tr.p = d < 0.0005 ? tr.target : tr.p + step;
    }

    tr.items.forEach((item) => {
      const ip = clamp01((tr.p - item.from) / (item.to - item.from));
      if (ip !== item.last) {
        item.apply(ip);
        item.last = ip;
      }
    });
  });
}

function ensureRunning() {
  if (!raf && tracks.size > 0) {
    lastT = performance.now();
    raf = requestAnimationFrame(frame);
  }
}
function maybeStop() {
  if (raf && tracks.size === 0) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}

export function registerTrack(track: InkTrack) {
  if (prefersReducedMotion()) {
    // No animation: everything is simply written.
    track.p = track.target = 1;
    track.items.forEach((item) => item.apply(1));
    return () => {};
  }
  tracks.add(track);
  ensureRunning();
  return () => {
    tracks.delete(track);
    maybeStop();
  };
}
