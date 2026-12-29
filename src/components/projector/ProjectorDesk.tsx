"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { InkText, useInkProgress } from "@/components/ink/Ink";
import type { Deck } from "@/lib/deckTypes";
import ProjectorShow, { type ShowWords } from "./ProjectorShow";
import type { DeskApi, DeskIO, DeskSlide, Stage } from "./scene";

const ProjectorScene = dynamic(() => import("./ProjectorScene"), { ssr: false });

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function canDraw() {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

const SCROLL_KEYS = new Set([" ", "PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"]);

const themeRoot = () => document.querySelector<HTMLElement>(".theme-root");

/** the mount already carries the name: under the slide goes the rest ("Balloon — a game about ..." -> "a game about ...") */
function captionOf(title: string) {
  const parts = title.split(/\s+[—–-]\s+|：/);
  return parts.length > 1 ? parts.slice(1).join(" — ") : title;
}

/** the project the address asks for: "/#balloon-game" */
function asked(slides: DeskSlide[]) {
  let slug = window.location.hash.slice(1);
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* keep it as it is */
  }
  return slug ? slides.findIndex((s) => s.slug === slug) : -1;
}

export interface DeskWords extends ShowWords {
  /** "drag a slide into the projector" */
  hint: string;
  /** the same where slides are picked up with a finger */
  hintTouch: string;
  /** shown while a slide is held over the projector */
  hintDrop: string;
  /** next to a slide that waits over the slot */
  push: string;
  /** the same as the hint, for screen readers and keyboards */
  keyHint: string;
  /** on a prototype that can be tried */
  tryIt: string;
}

interface ProjectorDeskProps {
  slides: DeskSlide[];
  /** what each of them carries, in the page's language */
  decks: Deck[];
  words: DeskWords;
}

/**
 * The home page's key visual: a slide projector on the sheet, one slide per
 * featured project. A slide pushed into it, clicked, or chosen with Enter is
 * shown on the wall behind it, slide by slide, without leaving the page. The
 * address follows (/#slug), so a project can be linked to and Back takes the
 * slide out again.
 *
 * This part is always there: a real link per slide, laid over the drawing,
 * the ink progress, the address and the controls of the show. The drawing
 * itself is loaded separately and only where WebGL works; elsewhere the page
 * keeps its cards, which lead to the projects' text.
 */
export default function ProjectorDesk({ slides, decks, words }: ProjectorDeskProps) {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const hostRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const pushRef = useRef<HTMLDivElement>(null);
  const anchors = useRef<(HTMLAnchorElement | null)[]>([]);
  const develop = useRef(0);
  const api = useRef<DeskApi | null>(null);
  const reach = useCallback(() => api.current, []);
  const [on, setOn] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const stageRef = useRef<Stage | null>(null);
  /** the slide whose title is shown, and the last one that was (it keeps its words while it fades) */
  const [caption, setCaption] = useState(-1);
  const [captioned, setCaptioned] = useState(-1);
  const [finger, setFinger] = useState(false);
  const hintId = useId();

  const decksRef = useRef(decks);
  const wordsRef = useRef(words);
  wordsRef.current = words;
  const onDecks = useRef(new Set<() => void>());
  useEffect(() => {
    if (decksRef.current === decks) return;
    decksRef.current = decks;
    onDecks.current.forEach((fn) => fn());
  }, [decks]);

  // slides are picked up differently with a finger, and the hint says how
  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    const read = () => setFinger(mq.matches);
    read();
    mq.addEventListener("change", read);
    return () => mq.removeEventListener("change", read);
  }, []);

  useInkProgress(0.56, 0.9, (p) => {
    develop.current = p;
  });

  // decided before paint when the page is reached from another one; on a fresh load the
  // server's HTML shows first, but nothing on the sheet is written yet, so the switch is not seen
  useIsoLayoutEffect(() => {
    const home = hostRef.current?.closest<HTMLElement>(".home");
    if (!home) return;
    if (!canDraw()) {
      const i = asked(slides);
      if (i >= 0) routerRef.current.replace(`/projects/${slides[i].slug}`);
      return;
    }
    home.dataset.desk = "";
    setOn(true);
    return () => {
      delete home.dataset.desk;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- the address ---- */

  /** the entry in the history was made here: closing the show goes back over it */
  const pushed = useRef(false);
  const slidesRef = useRef(slides);
  slidesRef.current = slides;

  const heard = useCallback((next: Stage | null) => {
    const last = stageRef.current;
    stageRef.current = next;
    setStage(next);
    const here = window.location.pathname + window.location.search;
    if (next?.phase === "show" && last?.phase !== "show") {
      const { slug } = slidesRef.current[next.slide];
      if (asked(slidesRef.current) !== next.slide) {
        window.history.pushState(null, "", `${here}#${encodeURIComponent(slug)}`);
        pushed.current = true;
      }
    }
    if (last && (!next || next.phase === "out") && last.phase !== "out" && asked(slidesRef.current) === last.slide) {
      // closed from here, not by the browser's own Back
      if (pushed.current) window.history.back();
      else window.history.replaceState(null, "", here);
      pushed.current = false;
    }
  }, []);

  useEffect(() => {
    const follow = () => {
      const i = asked(slidesRef.current);
      const is = stageRef.current;
      if (i < 0) {
        pushed.current = false;
        if (is) api.current?.leave();
      } else if (!is || is.slide !== i || is.phase === "out") api.current?.open(i, true);
    };
    window.addEventListener("popstate", follow);
    window.addEventListener("hashchange", follow);
    return () => {
      window.removeEventListener("popstate", follow);
      window.removeEventListener("hashchange", follow);
    };
  }, []);

  /* ---- the page while a project is shown ---- */

  const showing = !!stage;
  useEffect(() => {
    const root = themeRoot();
    const host = hostRef.current;
    if (!showing || !root || !host) return;
    root.dataset.projecting = "";
    // the stage may have been scrolled a little: it comes back to fill the view
    const top = host.parentElement?.getBoundingClientRect().top ?? 0;
    if (Math.abs(top) > 1) window.scrollBy({ top, behavior: "smooth" });
    const still = (e: Event) => {
      if (e.cancelable && !(e as WheelEvent).ctrlKey) e.preventDefault();
    };
    const keys = (e: KeyboardEvent) => {
      if (stageRef.current?.phase !== "in") return; // from then on the show has the keys
      if (e.key === "Escape") api.current?.leave();
      if (SCROLL_KEYS.has(e.key)) e.preventDefault();
    };
    window.addEventListener("wheel", still, { passive: false });
    window.addEventListener("touchmove", still, { passive: false });
    window.addEventListener("keydown", keys);
    // the scrollbar goes and the drawing takes all of the view, once it is dark enough not to see it happen
    const cover = window.setTimeout(() => {
      document.documentElement.dataset.show = "";
    }, 260);
    return () => {
      window.clearTimeout(cover);
      window.removeEventListener("wheel", still);
      window.removeEventListener("touchmove", still);
      window.removeEventListener("keydown", keys);
      delete document.documentElement.dataset.show;
      delete root.dataset.projecting;
    };
  }, [showing]);

  const [io] = useState<DeskIO>(() => ({
    slides,
    anchors: anchors.current,
    deck: (i) => decksRef.current[i],
    words: () => ({ tryIt: wordsRef.current.tryIt }),
    onDecks: (fn) => {
      onDecks.current.add(fn);
      return () => void onDecks.current.delete(fn);
    },
    develop: () => develop.current,
    text: () => hostRef.current?.parentElement?.querySelector<HTMLElement>(".home-hero__text") ?? null,
    hand: () => (hintRef.current ? getComputedStyle(hintRef.current).fontFamily : ""),
    bind: (next) => {
      api.current = next;
      if (!next) {
        heard(null);
        return;
      }
      // the address asked for a project: it is opened as soon as the scene has its size
      const i = asked(slidesRef.current);
      if (i >= 0) void Promise.resolve().then(() => api.current === next && next.open(i, true));
    },
    stage: heard,
    push: (at) => {
      const el = pushRef.current;
      if (!el) return;
      if (at) {
        el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translateY(-50%)`;
        el.dataset.on = "";
      } else delete el.dataset.on;
    },
    hint: (at) => {
      const el = hintRef.current;
      if (el) el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translateX(-50%)`;
    },
    ready: (ready) => {
      const el = hostRef.current;
      if (!el) return;
      if (ready) el.dataset.ready = "";
      else delete el.dataset.ready;
    },
    caption: (index) => {
      setCaption(index);
      if (index >= 0) setCaptioned(index);
    },
    captionAt: (at) => {
      const el = captionRef.current;
      if (el) el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translateX(-50%)`;
    },
  }));

  const fail = () => {
    hostRef.current?.closest<HTMLElement>(".home")?.removeAttribute("data-desk");
    setOn(false);
  };

  return (
    <div ref={hostRef} className="desk">
      {slides.map((s, i) => (
        <a
          key={s.slug}
          ref={(el) => {
            anchors.current[i] = el;
          }}
          href={s.href}
          className="desk__slide"
          draggable={false}
          aria-label={s.title}
          aria-describedby={hintId}
        />
      ))}
      <div ref={captionRef} className="desk__caption" data-on={caption >= 0 ? "" : undefined} aria-hidden="true">
        {slides[captioned] ? captionOf(slides[captioned].title) : ""}
      </div>
      <div ref={hintRef} id={hintId} className="desk__hint">
        <span className="desk__hint-idle">
          <InkText text={finger ? words.hintTouch : words.hint} from={0.92} to={0.98} />
        </span>
        <span className="desk__hint-drop" aria-hidden="true">
          {words.hintDrop}
        </span>
        <span className="sr-only">{words.keyHint}</span>
      </div>
      <div ref={pushRef} className="desk__push" aria-hidden="true">
        {words.push}
      </div>
      {on && <ProjectorScene hostRef={hostRef} io={io} onFail={fail} />}
      {stage && stage.phase !== "in" && (
        <ProjectorShow
          key={stage.slide}
          stage={stage}
          deck={decks[stage.slide]}
          api={reach}
          words={words}
          finger={finger}
        />
      )}
    </div>
  );
}
