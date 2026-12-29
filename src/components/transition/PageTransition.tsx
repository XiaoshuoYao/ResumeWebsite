"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { isProjectPath, themeForPath, type Theme } from "@/lib/themes";
import { hasScene, preloadScene } from "@/components/scenes/preload";
import { balloonHandoff, sceneReadySince } from "@/components/scenes/stage";
import { CURTAINS, fadeCurtain, projectedCurtain, type Curtain } from "./curtains";

interface PageTransitionProps {
  projectThemes: Record<string, Theme>;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Starts a transition from script instead of a click:
 * `window.dispatchEvent(new CustomEvent("curtain:go", { detail, cancelable: true }))`.
 * The event is cancelled when the transition took it on.
 */
export interface CurtainGo {
  href: string;
  /** where the visitor acted (viewport CSS px); curtains grow out of it */
  x: number;
  y: number;
  box?: Box;
  /**
   * The last frame of whatever led here. It covers the page the moment the
   * transition starts and dissolves into the new one (the per-world curtain is skipped).
   */
  frame?: CanvasImageSource;
  /** where `frame` sits on screen */
  rect?: Box;
}

export const CURTAIN_GO = "curtain:go";

interface Run {
  href: string;
  path: string;
  theme: Theme;
  curtain: Curtain;
  /** the page being entered has a three.js scene worth waiting for */
  scene: boolean;
  x: number;
  y: number;
  box: { x: number; y: number; w: number; h: number };
  phase: "cover" | "hold" | "reveal";
  /** when the current phase began */
  at: number;
  /** when the view became fully covered */
  coveredAt: number;
  /** when the new route was on screen (0 = not yet) */
  arrived: number;
  /** balloon only: the meadow's own balloon is on screen to shrink onto (decided when the reveal starts) */
  handoff: boolean;
  seed: number;
  zh: boolean;
  mono: string;
}

/** let the new page draw a few frames (shaders compile on the first) before showing it */
const SETTLE = 130;
/** never keep the curtain closed longer than this waiting for the route, or for its scene */
const ROUTE_TIMEOUT = 5000;
const SCENE_TIMEOUT = 2500;

/**
 * Entering a project is entering its world, so the way in belongs to that
 * world too (see curtains.ts). This component owns the mechanics: it catches
 * clicks on links that cross between the paper pages and a project, covers the
 * page, navigates underneath, waits for the project's scene to draw its first
 * frame and only then uncovers it.
 *
 * Reloads, deep links and back/forward are left alone: nothing is ever covered
 * unless a click started it here, and every wait has a deadline.
 */
export default function PageTransition({ projectThemes }: PageTransitionProps) {
  const router = useRouter();
  const elRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const routerRef = useRef(router);
  routerRef.current = router;
  const themesRef = useRef(projectThemes);
  themesRef.current = projectThemes;

  useEffect(() => {
    const el = elRef.current;
    const canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!el || !canvas || !g) return;

    let run: Run | null = null;
    let raf = 0;
    let ticker = 0;
    let closing = 0;
    let w = 1;
    let h = 1;
    let dpr = 1;

    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = el.clientWidth || window.innerWidth;
      h = el.clientHeight || window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    };

    const finish = () => {
      run = null;
      cancelAnimationFrame(raf);
      window.clearInterval(ticker);
      window.clearTimeout(closing);
      raf = ticker = closing = 0;
      delete el.dataset.on;
      el.style.opacity = "";
      el.style.transition = "";
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
    };

    /** Advances the phases. Runs from the frame loop and from a timer, so a paused frame loop cannot stall it. */
    const step = (now: number) => {
      if (!run || closing) return;
      const c = run.curtain;
      if (run.phase === "cover" && now - run.at >= c.cover) {
        run.phase = "hold";
        run.at = run.coveredAt = now;
        routerRef.current.push(run.href);
      }
      if (run.phase === "hold") {
        if (!run.arrived && window.location.pathname === run.path) run.arrived = now;
        let go: boolean;
        if (run.arrived) {
          const ready = run.scene ? sceneReadySince(run.path) : run.arrived;
          go = (ready > 0 && now - ready >= SETTLE) || now - run.arrived > SCENE_TIMEOUT;
        } else {
          go = now - run.at > ROUTE_TIMEOUT;
        }
        if (go && now - run.at >= c.hold) {
          run.phase = "reveal";
          run.at = now;
          const live = balloonHandoff.now;
          run.handoff = run.theme === "fairytale" && !!live && now - live.at < 1000;
        }
      }
      if (run.phase === "reveal" && now - run.at >= c.reveal) finish();
    };

    const draw = (now: number) => {
      if (!run) return;
      const c = run.curtain;
      const p =
        run.phase === "hold" ? 1 : Math.min(1, (now - run.at) / (run.phase === "cover" ? c.cover : c.reveal));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.save();
      c.paint({
        g,
        w,
        h,
        dpr,
        x: run.x,
        y: run.y,
        box: run.box,
        phase: run.phase,
        p,
        held: run.coveredAt ? (now - run.coveredAt) / 1000 : 0,
        seed: run.seed,
        zh: run.zh,
        // once chosen, stay with it: a late frame of the scene must not swap the painter mid-way
        balloon: run.handoff ? balloonHandoff.now : null,
        mono: run.mono,
      });
      g.restore();
    };

    const frame = () => {
      raf = 0;
      const now = performance.now(); // one clock for everything, the scenes' ready stamp included
      step(now);
      if (!run || closing) return;
      draw(now);
      raf = requestAnimationFrame(frame);
    };

    /** Something else took over the navigation (Back, a restored page): get out of the way. */
    const abort = () => {
      if (!run || closing) return;
      cancelAnimationFrame(raf);
      raf = 0;
      el.style.transition = "opacity 0.18s";
      el.style.opacity = "0";
      closing = window.setTimeout(finish, 200);
    };

    /** The URL, if going there crosses between the paper pages and a project (so it is ours to cover). */
    const crossing = (href: string) => {
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return null;
      }
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return null;
      if (!isProjectPath(url.pathname) && !isProjectPath(window.location.pathname)) return null; // paper to paper
      return url;
    };

    const start = (url: URL, at: { x: number; y: number; box: Box; frame?: CanvasImageSource; rect?: Box }) => {
      if (run) return;
      const entering = isProjectPath(url.pathname);
      const theme = entering ? themeForPath(url.pathname, themesRef.current) : "paper";
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const now = performance.now();
      const mono = getComputedStyle(document.body).getPropertyValue("--font-code").trim();
      size();

      run = {
        href: url.pathname + url.search + url.hash,
        path: url.pathname,
        theme,
        curtain: at.frame
          ? projectedCurtain(at.frame, at.rect ?? { x: 0, y: 0, w, h })
          : reduced
            ? fadeCurtain(theme)
            : CURTAINS[theme],
        scene: entering && hasScene(theme),
        x: at.x,
        y: at.y,
        box: at.box,
        phase: "cover",
        at: now,
        coveredAt: 0,
        arrived: 0,
        handoff: false,
        seed: (Math.random() * 0x7fffffff) | 0,
        zh: document.documentElement.lang === "zh",
        mono,
      };

      routerRef.current.prefetch(run.href);
      if (run.scene) preloadScene(theme);
      balloonHandoff.now = null;
      // the meadow keeps its balloon waiting in place instead of letting it rise: the
      // balloon curtain shrinks onto it, and a projected slide already shows it there
      balloonHandoff.since = theme === "fairytale" && !reduced ? now : 0;
      if (theme === "blueprint" && mono) document.fonts?.load(`500 13.5px ${mono}`).catch(() => {});

      el.dataset.on = "";
      if (at.frame) {
        // the frame has to be on screen in the same frame it was taken, before the page under it goes
        step(now);
        draw(now);
      }
      raf = requestAnimationFrame(frame);
      ticker = window.setInterval(() => step(performance.now()), 100);
    };

    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      if (a.dataset.curtain === "self") return; // it runs its own way in and hands over through CURTAIN_GO
      const url = crossing(a.href);
      if (!url) return;

      // from here on the navigation is ours; next/link sees defaultPrevented and stands down
      e.preventDefault();
      if (run) return;
      const r = a.getBoundingClientRect();
      const byKeyboard = e.detail === 0;
      start(url, {
        x: byKeyboard ? r.left + r.width / 2 : e.clientX,
        y: byKeyboard ? r.top + r.height / 2 : e.clientY,
        box: { x: r.left, y: r.top, w: r.width, h: r.height },
      });
    };

    const onGo = (e: Event) => {
      const d = (e as CustomEvent<CurtainGo>).detail;
      if (!d?.href) return;
      const url = crossing(d.href);
      if (!url) return;
      e.preventDefault();
      start(url, {
        x: d.x,
        y: d.y,
        box: d.box ?? { x: d.x - 1, y: d.y - 1, w: 2, h: 2 },
        frame: d.frame,
        rect: d.rect,
      });
    };

    const onResize = () => {
      if (run) size();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) finish();
    };

    document.addEventListener("click", onClick, true);
    window.addEventListener(CURTAIN_GO, onGo);
    window.addEventListener("popstate", abort);
    window.addEventListener("resize", onResize);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(CURTAIN_GO, onGo);
      window.removeEventListener("popstate", abort);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pageshow", onPageShow);
      finish();
    };
  }, []);

  return (
    <div ref={elRef} className="page-curtain" aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
