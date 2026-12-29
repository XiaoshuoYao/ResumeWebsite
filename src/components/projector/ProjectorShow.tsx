"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Deck } from "@/lib/deckTypes";
import type { DeskApi, Stage } from "./scene";

export interface ShowWords {
  /** what the show is called for a screen reader */
  label: string;
  prev: string;
  next: string;
  close: string;
  /** how to turn the slides, until the visitor has done so once */
  how: string;
  howTouch: string;
  /** back from a running video or prototype to its slide */
  stop: string;
  fullscreen: string;
  play: string;
  github: string;
  demo: string;
  download: string;
}

interface ProjectorShowProps {
  stage: Stage;
  deck: Deck;
  /** has to stay the same function: the wheel's memory hangs on it */
  api: () => DeskApi | null;
  words: ShowWords;
  finger: boolean;
}

/** what the page beside the show is made of: out of reach while it runs */
const REST = ".site-nav, .site-footer, footer, .home-hero__text, .home-section, .desk__slide";

/**
 * What lies over the wall while a project is shown: the surface that is
 * clicked, swiped and scrolled to turn the slides, the row of controls under
 * the picture, and the player when a slide holds something that plays. The
 * slides themselves are drawn by the scene.
 */
export default function ProjectorShow({ stage, deck, api, words, finger }: ProjectorShowProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { page, pages, rect, near, phase } = stage;
  const now = pages[page];
  /** the slide whose player runs, or -1 */
  const [playing, setPlaying] = useState(-1);
  const [turned, setTurned] = useState(false);
  const live = playing === page && phase === "show" && !!now?.src;
  const canPlay = now?.kind === "youtube" || now?.kind === "demo";

  const state = useRef({ live, near, phase, last: false });
  state.current = { live, near, phase, last: page >= pages.length - 1 };

  const turn = (by: number) => {
    if (by > 0) setTurned(true);
    api()?.turn(by);
  };
  const turnRef = useRef(turn);
  turnRef.current = turn;

  // a player belongs to its slide
  useEffect(() => {
    if (playing >= 0 && (playing !== page || phase !== "show")) setPlaying(-1);
  }, [playing, page, phase]);

  useEffect(() => {
    api()?.hush(live);
  }, [api, live]);

  // the show takes the focus, and the page beside it steps out of the way
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const rest = Array.from(document.querySelectorAll<HTMLElement>(REST));
    rest.forEach((el) => el.setAttribute("inert", ""));
    rootRef.current?.focus({ preventScroll: true });
    return () => {
      rest.forEach((el) => el.removeAttribute("inert"));
      if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    let keyedAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const on = state.current;
      if (e.key === "Escape") {
        e.preventDefault();
        if (on.live) setPlaying(-1);
        else api()?.leave();
        return;
      }
      if (on.live) return;
      const button = (e.target as Element | null)?.closest?.("button, a");
      if ((e.key === " " || e.key === "Enter") && button && button !== rootRef.current) return;
      const by =
        e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown" || e.key === " " || e.key === "Enter"
          ? 1
          : e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp"
            ? -1
            : 0;
      if (by) {
        const way = e.shiftKey && e.key === " " ? -1 : by;
        // a key held down leafs through at a pace one can follow, and stops at the last slide
        const wait = e.repeat && (e.timeStamp - keyedAt < 260 || (way > 0 && on.last));
        if (!wait) {
          keyedAt = e.timeStamp;
          turnRef.current(way);
        }
      }
      else if (e.key === "Home") api()?.go(0);
      else if (e.key === "End") api()?.go(1e6);
      else return;
      e.preventDefault();
    };

    // one push of the wheel is one slide, however long a trackpad lets it run on
    let sum = 0;
    let last = -1e9;
    let turnedAt = -1e9;
    /** how hard it was last pushed; it fades as a trackpad runs out */
    let peak = 0;
    let coasting = false;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // zooming the page
      if (e.cancelable) e.preventDefault();
      if (state.current.live || !state.current.near) return;
      const d = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      const size = Math.abs(d);
      if (!size) return;
      // when it was moved, not when we got round to it: painting a slide may hold us up
      const t = e.timeStamp;
      const gap = t - last;
      last = t;
      peak *= Math.exp(-gap / 400);
      if (gap > 160 || d * sum < 0) sum = 0;
      if (coasting) {
        const since = t - turnedAt;
        const again = gap > 320 || size > peak * 1.5 || (since > 1000 && size > 40);
        peak = Math.max(peak, size);
        if (since < 380 || !again) return;
        coasting = false;
      }
      sum += d;
      if (Math.abs(sum) < 24) return;
      turnRef.current(Math.sign(sum));
      turnedAt = t;
      peak = Math.max(peak, size);
      coasting = true;
      sum = 0;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
    };
  }, [api]);

  /* the surface: a click turns, a drag takes the film along */
  const hold = useRef<{ id: number; x: number; y: number; way: "" | "film" | "swipe"; touch: boolean } | null>(null);
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || !near) return;
    hold.current = { id: e.pointerId, x: e.clientX, y: e.clientY, way: "", touch: e.pointerType === "touch" };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const h = hold.current;
    if (!h || h.id !== e.pointerId) return;
    const dx = e.clientX - h.x;
    const dy = e.clientY - h.y;
    if (!h.way && Math.hypot(dx, dy) > (h.touch ? 9 : 6)) {
      h.way = Math.abs(dy) >= Math.abs(dx) ? "film" : "swipe";
      if (h.way === "film") h.y = e.clientY; // it starts from where it is now: no jump
    }
    if (h.way === "film") api()?.pull(e.clientY - h.y);
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const h = hold.current;
    if (!h || h.id !== e.pointerId) return;
    hold.current = null;
    if (h.way === "film") {
      if (Math.abs(e.clientY - h.y) > 20) setTurned(true);
      api()?.pull(null);
      return;
    }
    if (cancelled) return;
    const dx = e.clientX - h.x;
    if (h.way === "swipe") {
      if (Math.abs(dx) > 32) turn(dx < 0 ? 1 : -1);
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const on = x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
    if (canPlay && on) setPlaying(page);
    else turn(x < box.width * 0.3 ? -1 : 1);
  };

  const n = pages.length;
  const count = (k: number) => String(k).padStart(2, "0");
  const links = [
    [deck.github, words.github],
    [deck.demo, words.demo],
    [deck.download, words.download],
  ].filter((l): l is [string, string] => !!l[0]);

  return (
    <div
      ref={rootRef}
      className="show"
      data-near={near ? "" : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={`${words.label}: ${deck.name}`}
      tabIndex={-1}
    >
      <div
        className="show__wall"
        data-play={canPlay && !live ? "" : undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={(e) => onUp(e)}
        onPointerCancel={(e) => onUp(e, true)}
      />
      <div className="sr-only" aria-live="polite">
        {near && now ? `${page + 1} / ${n}. ${now.text}` : ""}
      </div>

      {live && now?.src && (
        <iframe
          ref={frameRef}
          className="show__player"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, borderRadius: rect.w * 0.014 }}
          src={now.kind === "youtube" ? `${now.src}?autoplay=1&rel=0&playsinline=1` : now.src}
          title={now.text || deck.name}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          onLoad={() => frameRef.current?.focus()}
        />
      )}

      <div className="show__bar">
        <p className="show__name">
          <b>{deck.name}</b>
          <span data-off={turned ? "" : undefined}>{finger ? words.howTouch : words.how}</span>
        </p>
        <div className="show__ticks">
          {n > 1 &&
            pages.map((p, i) => (
              <button
                key={i}
                type="button"
                aria-label={`${i + 1} / ${n}`}
                aria-current={i === page ? "true" : undefined}
                data-past={i < page ? "" : undefined}
                onClick={() => {
                  setTurned(true);
                  api()?.go(i);
                }}
              />
            ))}
        </div>
        <div className="show__side">
          {live ? (
            <>
              <button type="button" className="show__word" onClick={() => void frameRef.current?.requestFullscreen?.()}>
                {words.fullscreen}
              </button>
              <button type="button" className="show__word" onClick={() => setPlaying(-1)}>
                {words.stop}
              </button>
            </>
          ) : (
            <>
              {canPlay && (
                <button type="button" className="show__word" onClick={() => setPlaying(page)}>
                  {words.play}
                </button>
              )}
              {links.map(([href, text]) => (
                <a key={href} className="show__word" href={href} target="_blank" rel="noopener noreferrer">
                  {text}
                </a>
              ))}
            </>
          )}
          <span className="show__count" aria-hidden="true">
            {n ? count(page + 1) : "--"}
            <i>/</i>
            {n ? count(n) : "--"}
          </span>
          <button type="button" className="show__key" aria-label={words.prev} disabled={page === 0} onClick={() => turn(-1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 14.5 12 8.5l6 6" />
            </svg>
          </button>
          <button type="button" className="show__key" aria-label={words.next} onClick={() => turn(1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 9.5l6 6 6-6" />
            </svg>
          </button>
        </div>
      </div>

      <button type="button" className="show__key show__close" aria-label={words.close} onClick={() => api()?.leave()}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 7l10 10M17 7L7 17" />
        </svg>
      </button>
    </div>
  );
}
