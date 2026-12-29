"use client";

import { useEffect, type RefObject } from "react";
import * as THREE from "three";
import { clearSceneReady, markSceneReady } from "./stage";

export interface SceneCtx {
  renderer: THREE.WebGLRenderer;
  host: HTMLElement;
  /** CSS-pixel size of the host */
  width: number;
  height: number;
  /** pointer in host-local CSS pixels, plus -1..1 normalised; `inside` when over the host */
  pointer: { x: number; y: number; nx: number; ny: number; inside: boolean; down: boolean };
  reduced: boolean;
  /** asks for one more frame; needed under reduced motion, where frames are only drawn on demand */
  invalidate: () => void;
}

export interface SceneHandle {
  /** called every frame; must do its own renderer.render() */
  update: (t: number, dt: number) => void;
  resize?: (w: number, h: number) => void;
  dispose?: () => void;
}

export function disposeObject(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else if (mat) mat.dispose();
  });
}

/**
 * Owns the boring parts of a three.js scene inside a React component: the
 * canvas, sizing, pointer tracking, the frame loop (paused while off-screen or
 * in a background tab) and tearing everything down again.
 */
export function useThreeScene(
  hostRef: RefObject<HTMLElement>,
  setup: (ctx: SceneCtx) => SceneHandle,
  opts: { alpha?: boolean; antialias?: boolean } = {}
) {
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: opts.alpha ?? true,
        antialias: opts.antialias ?? true,
        powerPreference: "high-performance",
      });
    } catch {
      host.dataset.webgl = "off"; // CSS fallback takes over
      markSceneReady(); // nothing more is coming; don't keep the page transition waiting
      return clearSceneReady;
    }
    host.dataset.webgl = "on";
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const canvas = renderer.domElement;
    host.appendChild(canvas);

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let visible = true;
    let last = performance.now();
    let t = 0;

    const ctx: SceneCtx = {
      renderer,
      host,
      width: host.clientWidth || 1,
      height: host.clientHeight || 1,
      pointer: { x: 0, y: 0, nx: 0, ny: 0, inside: false, down: false },
      reduced,
      invalidate: () => schedule(),
    };
    renderer.setSize(ctx.width, ctx.height, false);

    // declarations, so that setup may already ask for a frame (ctx.invalidate)
    function frame(now: number) {
      raf = 0;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      t += dt;
      handle.update(t, dt);
      markSceneReady(); // first frame is on screen (no-op after that)
      if (!reduced) schedule(true);
    }
    /**
     * `running`: asked for by the frame before. Time is then counted from that
     * frame's start, so the work a frame takes is part of the step; only a loop
     * that starts again after a pause (hidden, off screen, on demand) counts
     * from now, and does not jump.
     */
    function schedule(running = false) {
      if (!raf && visible && !document.hidden) {
        if (!running) last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    }

    const handle = setup(ctx);
    handle.resize?.(ctx.width, ctx.height);

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      if (w === ctx.width && h === ctx.height) return;
      ctx.width = w;
      ctx.height = h;
      renderer.setSize(w, h, false);
      handle.resize?.(w, h);
      if (reduced) handle.update(t, 0);
    });
    ro.observe(host);

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    io.observe(host);

    const onVisibility = () => schedule();
    const onMove = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      const p = ctx.pointer;
      p.x = e.clientX - r.left;
      p.y = e.clientY - r.top;
      p.nx = (p.x / r.width) * 2 - 1;
      p.ny = (p.y / r.height) * 2 - 1;
      p.inside = p.x >= 0 && p.y >= 0 && p.x <= r.width && p.y <= r.height;
    };
    const onDown = (e: PointerEvent) => {
      onMove(e);
      ctx.pointer.down = true;
    };
    const onUp = () => {
      ctx.pointer.down = false;
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });

    if (reduced) {
      handle.update(8, 0); // one still frame
      markSceneReady();
    } else schedule();

    return () => {
      clearSceneReady();
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      handle.dispose?.();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      delete host.dataset.webgl;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
