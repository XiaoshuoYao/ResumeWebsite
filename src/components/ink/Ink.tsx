"use client";

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import handfont from "@/data/handfont.json";
import hanziData from "@/data/hanzi.json";
import { createTrack, registerTrack, type InkItem, type InkTrack as Track } from "./engine";
import { roughRect } from "./rough";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/* ------------------------------------------------------------------ */
/*  Track                                                              */
/* ------------------------------------------------------------------ */

const TrackCtx = createContext<Track | null>(null);

interface InkTrackProps {
  /** "pin": tall element with a sticky stage; "view": writes as it scrolls into view; "auto": writes itself */
  mode?: "pin" | "view" | "auto";
  start?: number;
  span?: number;
  as?: keyof JSX.IntrinsicElements;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function InkTrack({ mode = "view", start, span, as = "div", className, style, children }: InkTrackProps) {
  const ref = useRef<HTMLElement>(null);
  const [track] = useState(() => createTrack(mode, start, span));

  useEffect(() => {
    track.el = ref.current;
    return registerTrack(track);
  }, [track]);

  return createElement(
    as,
    { ref, className, style },
    <TrackCtx.Provider value={track}>{children}</TrackCtx.Provider>
  );
}

function useInkItem(
  from: number,
  to: number,
  apply: (p: number) => void
) {
  const track = useContext(TrackCtx);
  const ref = useRef<InkItem>();
  if (!ref.current) ref.current = { from, to, apply };
  const item = ref.current;

  useEffect(() => {
    item.from = from;
    item.to = to;
    item.apply = apply;
  });

  useEffect(() => {
    if (!track) {
      item.apply(1);
      return;
    }
    track.items.add(item);
    item.last = undefined;
    return () => {
      track.items.delete(item);
    };
  }, [track, item]);

  return item;
}

/**
 * Follows a slice of the surrounding track's progress, for things the engine
 * cannot draw itself (a WebGL scene, say). Under reduced motion it gets 1 at once.
 */
export function useInkProgress(from: number, to: number, apply: (p: number) => void) {
  useInkItem(from, to, apply);
}

/* ------------------------------------------------------------------ */
/*  Strokes — anything made of [data-ink] paths, drawn one after another */
/* ------------------------------------------------------------------ */

interface Seg {
  el: Element;
  path: SVGGeometryElement | null;
  /** user-space length (paths only) */
  L: number;
  /** on-screen length — used as the timing weight */
  len: number;
  start: number;
  last: number;
}

interface InkStrokesProps {
  from?: number;
  to?: number;
  /** re-measure when this changes (e.g. the text) */
  measureKey?: unknown;
  as?: keyof JSX.IntrinsicElements;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function InkStrokes({
  from = 0,
  to = 1,
  measureKey,
  as = "span",
  className,
  style,
  children,
}: InkStrokesProps) {
  const ref = useRef<HTMLElement>(null);
  const state = useRef<{ segs: Seg[]; total: number; gap: number }>({ segs: [], total: 0, gap: 0 });

  const measure = () => {
    const root = ref.current;
    if (!root) return;
    const segs: Seg[] = [];
    root.querySelectorAll("[data-ink]").forEach((el) => {
      if (el instanceof SVGGeometryElement) {
        const L = Math.max(el.getTotalLength(), 0.001);
        const m = el.getScreenCTM();
        const scale = m ? Math.hypot(m.a, m.b) : 1;
        segs.push({ el, path: el, L, len: Math.max(L * (scale || 1), 2), start: 0, last: -1 });
      } else {
        segs.push({ el, path: null, L: 0, len: 40, start: 0, last: -1 });
      }
    });
    const sum = segs.reduce((a, s) => a + s.len, 0);
    // a short "pen lift" between strokes
    const gap = segs.length > 1 ? Math.min((sum / segs.length) * 0.3, 26) : 0;
    let x = 0;
    for (const s of segs) {
      s.start = x;
      x += s.len + gap;
    }
    state.current = { segs, total: Math.max(x - gap, 1), gap };
  };

  const apply = (p: number) => {
    const { segs, total } = state.current;
    const d = p * total;
    for (const s of segs) {
      const local = p >= 1 ? 1 : Math.min(1, Math.max(0, (d - s.start) / s.len));
      if (local === s.last) continue;
      s.last = local;
      const st = (s.el as SVGElement | HTMLElement).style;
      if (s.path) {
        st.strokeDashoffset = String(1 - local);
        st.visibility = local > 0 ? "visible" : "hidden";
      } else {
        st.opacity = String(local);
      }
    }
  };

  const item = useInkItem(from, to, apply);

  useIsoLayoutEffect(() => {
    measure();
    item.last = undefined;
    const root = ref.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      measure();
      item.last = undefined;
    });
    ro.observe(root);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureKey]);

  return createElement(as, { ref, className, style }, children);
}

/* ------------------------------------------------------------------ */
/*  Handwriting — real strokes: stroke-order data for Chinese,          */
/*  a single-line pen font for Latin                                    */
/* ------------------------------------------------------------------ */

type Glyph = [number, string];
const GLYPHS = handfont.glyphs as unknown as Record<string, Glyph>;
const HANZI = hanziData as unknown as Record<string, { strokes: string[]; medians: number[][][] }>;

const ASC = 860;
const DESC = 340;
const PAD = 50;

function medianPath(points: number[][]) {
  const pts = points.map((p) => [p[0], p[1]]);
  // extend both ends a little so the brush covers the whole outline
  const ext = (a: number[], b: number[], d: number) => {
    const dx = a[0] - b[0];
    const dy = a[1] - b[1];
    const l = Math.hypot(dx, dy) || 1;
    return [a[0] + (dx / l) * d, a[1] + (dy / l) * d];
  };
  if (pts.length > 1) {
    pts[0] = ext(pts[0], pts[1], 50);
    pts[pts.length - 1] = ext(pts[pts.length - 1], pts[pts.length - 2], 50);
  }
  return "M" + pts.map((p) => `${Math.round(p[0])} ${Math.round(p[1])}`).join("L");
}

function HanziChar({ ch, uid }: { ch: string; uid: string }) {
  const data = HANZI[ch];
  return (
    <svg className="hw-hanzi" viewBox="0 0 1024 1024" aria-hidden="true">
      <g transform="scale(1,-1) translate(0,-900)">
        {data.strokes.map((d, i) => (
          <g key={i}>
            <clipPath id={`${uid}-${i}`}>
              <path d={d} />
            </clipPath>
            <path
              data-ink=""
              pathLength={1}
              className="hw-brush"
              d={medianPath(data.medians[i])}
              clipPath={`url(#${uid}-${i})`}
            />
          </g>
        ))}
      </g>
    </svg>
  );
}

function ScriptWord({ word }: { word: string }) {
  let x = 0;
  const groups: ReactNode[] = [];
  Array.from(word).forEach((ch, i) => {
    const g = GLYPHS[ch];
    if (!g) return;
    const subpaths = g[1].split(/(?=M)/).filter(Boolean);
    groups.push(
      <g key={i} transform={`translate(${x} 0)`}>
        {subpaths.map((d, j) => (
          <path key={j} data-ink="" pathLength={1} className="hw-pen" d={d} />
        ))}
      </g>
    );
    x += g[0];
  });
  const w = x + PAD * 2;
  const h = ASC + DESC + PAD * 2;
  return (
    <svg
      className="hw-word"
      viewBox={`${-PAD} ${-(ASC + PAD)} ${w} ${h}`}
      aria-hidden="true"
      style={{
        width: `${w / 1000}em`,
        height: `${h / 1000}em`,
        margin: `0 ${-PAD / 1000}em`,
        verticalAlign: `${-(DESC + PAD) / 1000}em`,
      }}
    >
      {groups}
    </svg>
  );
}

interface HandwritingProps {
  text: string;
  from?: number;
  to?: number;
  className?: string;
  style?: CSSProperties;
}

/** Text that is written stroke by stroke. Characters without stroke data fall back to plain text. */
export function Handwriting({ text, from, to, className = "", style }: HandwritingProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  const nodes = useMemo(() => {
    const out: ReactNode[] = [];
    let word = "";
    let raw = "";
    let k = 0;
    const flush = () => {
      if (word) out.push(<ScriptWord key={k++} word={word} />);
      if (raw)
        out.push(
          <span key={k++} data-ink="" className="hw-raw" aria-hidden="true">
            {raw}
          </span>
        );
      word = "";
      raw = "";
    };
    for (const ch of Array.from(text)) {
      if (HANZI[ch]) {
        flush();
        out.push(<HanziChar key={k++} ch={ch} uid={`${uid}h${k}`} />);
      } else if (ch === " ") {
        flush();
        out.push(<span key={k++} className="hw-space" />);
      } else if (GLYPHS[ch]) {
        if (raw) flush();
        word += ch;
      } else {
        if (word) flush();
        raw += ch;
      }
    }
    flush();
    return out;
  }, [text, uid]);

  return (
    <InkStrokes from={from} to={to} measureKey={text} className={`hw ${className}`} style={style}>
      <span className="sr-only">{text}</span>
      {nodes}
    </InkStrokes>
  );
}

/* ------------------------------------------------------------------ */
/*  Doodle — hand-drawn SVG strokes                                     */
/* ------------------------------------------------------------------ */

interface DoodleProps {
  paths: string[];
  viewBox: string;
  from?: number;
  to?: number;
  className?: string;
  strokeWidth?: number;
  preserveAspectRatio?: string;
}

export function Doodle({ paths, viewBox, from, to, className = "", strokeWidth = 1.6, preserveAspectRatio }: DoodleProps) {
  return (
    <InkStrokes from={from} to={to} measureKey={paths} className={`doodle ${className}`}>
      <svg viewBox={viewBox} aria-hidden="true" preserveAspectRatio={preserveAspectRatio}>
        {paths.map((d, i) => (
          <path key={i} data-ink="" pathLength={1} d={d} strokeWidth={strokeWidth} />
        ))}
      </svg>
    </InkStrokes>
  );
}

/** A wobbly pencil rectangle that fits its (position: relative) parent. */
export function RoughFrame({
  from,
  to,
  seed = 1,
  inset = 0,
  className = "",
}: {
  from?: number;
  to?: number;
  seed?: number;
  inset?: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const d = useMemo(
    () => (size ? roughRect(inset, inset, size.w - inset * 2, size.h - inset * 2, seed) : null),
    [size, seed, inset]
  );

  return (
    <span ref={ref} className={`rough-frame ${className}`} aria-hidden="true">
      {size && d && (
        <InkStrokes from={from} to={to} measureKey={d} className="rough-frame__ink">
          <svg viewBox={`0 0 ${size.w} ${size.h}`} width={size.w} height={size.h}>
            <path data-ink="" pathLength={1} d={d} />
          </svg>
        </InkStrokes>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/*  InkText — ordinary text that appears character by character         */
/* ------------------------------------------------------------------ */

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/;

interface InkTextProps {
  text: string;
  from?: number;
  to?: number;
  as?: keyof JSX.IntrinsicElements;
  className?: string;
}

export function InkText({ text, from = 0, to = 1, as = "span", className = "" }: InkTextProps) {
  const ref = useRef<HTMLElement>(null);
  const state = useRef<{ chars: HTMLElement[]; shown: number }>({ chars: [], shown: 0 });

  const nodes = useMemo(() => {
    const out: ReactNode[] = [];
    let k = 0;
    let word: ReactNode[] = [];
    const flush = () => {
      if (word.length)
        out.push(
          <span key={k++} className="ink-word">
            {word}
          </span>
        );
      word = [];
    };
    for (const ch of Array.from(text)) {
      if (/\s/.test(ch)) {
        flush();
        out.push(" ");
      } else if (CJK.test(ch)) {
        flush();
        out.push(
          <span key={k++} className="ink-char">
            {ch}
          </span>
        );
      } else {
        word.push(
          <span key={k++} className="ink-char">
            {ch}
          </span>
        );
      }
    }
    flush();
    return out;
  }, [text]);

  const apply = (p: number) => {
    const s = state.current;
    const n = p >= 1 ? s.chars.length : Math.ceil(p * s.chars.length);
    if (n > s.shown) for (let i = s.shown; i < n; i++) s.chars[i].classList.add("on");
    else for (let i = n; i < s.shown; i++) s.chars[i].classList.remove("on");
    s.shown = n;
  };

  const item = useInkItem(from, to, apply);

  useIsoLayoutEffect(() => {
    const root = ref.current;
    state.current = {
      chars: root ? (Array.from(root.querySelectorAll(".ink-char")) as HTMLElement[]) : [],
      shown: 0,
    };
    item.last = undefined;
  }, [text, item]);

  return createElement(as, { ref, className: `ink-text ${className}`, "aria-label": text }, nodes);
}

/* ------------------------------------------------------------------ */
/*  InkFade — block that settles onto the page (or lifts off it)        */
/* ------------------------------------------------------------------ */

interface InkFadeProps {
  from?: number;
  to?: number;
  /** fade out instead of in */
  out?: boolean;
  as?: keyof JSX.IntrinsicElements;
  className?: string;
  children: ReactNode;
}

export function InkFade({ from = 0, to = 1, out = false, as = "div", className = "", children }: InkFadeProps) {
  const ref = useRef<HTMLElement>(null);

  useInkItem(from, to, (p) => {
    const el = ref.current;
    if (!el) return;
    if (out) {
      el.style.opacity = String(1 - p);
      el.style.visibility = p >= 1 ? "hidden" : "visible";
    } else {
      el.style.opacity = String(p);
      el.style.transform = p >= 1 ? "" : `translateY(${((1 - p) * 8).toFixed(2)}px)`;
    }
  });

  return createElement(as, { ref, className: `${out ? "ink-fade-out" : "ink-fade"} ${className}` }, children);
}
