import type { Deck, DeckBlock, DeckSection, Run } from "@/lib/deckTypes";
import type { Theme } from "@/lib/themes";

/**
 * Sets a project's text and pictures as slides.
 *
 * The slides are drawn, not laid out by the browser: what is on the film goes
 * through the projector (scene.ts), so it has to be a picture. A deck is cut
 * into pages for the frame it is seen in (landscape, or upright on a phone)
 * and for the size it is seen at, so the text is always about the size of text
 * on a page, and there are more or fewer pages instead of smaller letters.
 */

/* ------------------------------ film stock ------------------------------ */

/** what a project's slides are made of */
export interface Stock {
  ground: [string, string];
  /** headlines and what is stressed; running text; captions */
  ink: string;
  text: string;
  dim: string;
  accent: string;
  /** css variables of the faces, first Latin, then Chinese */
  display: string[];
  body: string[];
  weight: number;
  /** headlines stand in a white box, like the captions of the comic */
  boxed?: boolean;
  /** the cover's picture has a margin of its own: this much more of its edges is left out */
  closer?: number;
  motif?: (g: CanvasRenderingContext2D, w: number, h: number, u: number) => void;
}

const hash = (n: number) => {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

const STOCKS: Record<string, Stock> = {
  fairytale: {
    ground: ["#1d4a36", "#123527"],
    ink: "#fff6e4",
    text: "#e3e6d3",
    dim: "#a9bfa3",
    accent: "#ffb8a4",
    display: ["--font-story", "--font-comic-cjk"],
    body: ["--font-serif"],
    weight: 500,
  },
  scifi: {
    ground: ["#12306f", "#0a1c47"],
    ink: "#ffffff",
    text: "#d3def5",
    dim: "#8ea6d6",
    accent: "#ffc04d",
    display: ["--font-film-body", "--font-tech-cjk"],
    body: ["--font-film-body"],
    weight: 500,
    motif: (g, w, h) => {
      g.fillStyle = "#ffffff";
      for (let i = 0; i < 90; i++) {
        g.globalAlpha = 0.08 + 0.3 * hash(i + 7.7) ** 3;
        const r = 0.5 + 0.9 * hash(i + 3.1);
        g.fillRect(hash(i) * w, hash(i + 0.5) * h, r, r);
      }
    },
  },
  comic: {
    ground: ["#050505", "#050505"],
    ink: "#ffffff",
    text: "#e4e4e4",
    dim: "#9a9a9a",
    accent: "#ffffff",
    display: ["--font-typewriter", "--font-comic-cjk"],
    body: ["--font-serif"],
    weight: 400,
    boxed: true,
  },
  blueprint: {
    ground: ["#242426", "#19191b"],
    ink: "#ffffff",
    text: "#d6d6d9",
    dim: "#929299",
    accent: "#ffab3d",
    display: ["--font-ue"],
    body: ["--font-ue"],
    weight: 500,
    motif: (g, w, h, u) => {
      g.strokeStyle = "#ffffff";
      g.lineWidth = 1;
      const step = 36 * u;
      for (let i = 1; i * step < Math.max(w, h); i++) {
        g.globalAlpha = i % 5 ? 0.022 : 0.05;
        g.beginPath();
        g.moveTo(i * step, 0);
        g.lineTo(i * step, h);
        g.moveTo(0, i * step);
        g.lineTo(w, i * step);
        g.stroke();
      }
    },
  },
  aeolian: {
    closer: 1.06,
    ground: ["#523317", "#38220f"],
    ink: "#fff3dc",
    text: "#f0dfc4",
    dim: "#c6a67d",
    accent: "#ffc67a",
    display: ["--font-serif", "--font-comic-cjk"],
    body: ["--font-serif"],
    weight: 500,
    // rammed earth: it was laid down in courses
    motif: (g, w, h, u) => {
      let y = 0;
      for (let i = 0; y < h; i++) {
        const t = (34 + 40 * hash(i + 0.3)) * u;
        g.globalAlpha = 0.012 + 0.022 * hash(i);
        g.fillStyle = i % 2 ? "#000000" : "#ffd9a0";
        g.beginPath();
        g.moveTo(0, y);
        for (let k = 0; k <= 8; k++) g.lineTo((k / 8) * w, y + (hash(i * 9 + k) - 0.5) * 7 * u);
        g.lineTo(w, y + t);
        for (let k = 8; k >= 0; k--) g.lineTo((k / 8) * w, y + t + (hash((i + 1) * 9 + k) - 0.5) * 7 * u);
        g.fill();
        y += t;
      }
    },
  },
  "demolition-daily": {
    closer: 1.09,
    ground: ["#20285f", "#20285f"],
    ink: "#fdf1d6",
    text: "#e9e2d2",
    dim: "#a3a6c4",
    accent: "#ff9573",
    display: ["--font-film-body", "--font-tech-cjk"],
    body: ["--font-film-body"],
    weight: 600,
    // a halftone that thins out, as in the game's prints
    motif: (g, w, h, u) => {
      const step = 9 * u;
      g.fillStyle = "#121844";
      for (let y = 0, j = 0; y < h + step; y += step * 0.86, j++) {
        const t = Math.max(0, (y / h - 0.62) / 0.38);
        const r = step * 0.56 * Math.sqrt(t);
        if (r < 0.4) continue;
        for (let x = j % 2 ? step / 2 : 0; x < w + step; x += step) {
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    },
  },
};

export function stockOf(slug: string, theme: Theme, tint: string): Stock {
  return (
    STOCKS[slug] ??
    STOCKS[theme] ?? {
      ground: ["#2a2622", "#1c1916"],
      ink: "#fff8ec",
      text: "#e4ddd0",
      dim: "#a59c8d",
      accent: tint,
      display: ["--font-serif", "--font-comic-cjk"],
      body: ["--font-serif"],
      weight: 500,
    }
  );
}

const SYSTEM = `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
const cssVar = (name: string) => getComputedStyle(document.body).getPropertyValue(name).trim();

export interface Faces {
  display: string;
  body: string;
  code: string;
}
export const facesOf = (s: Stock): Faces => ({
  display: [...s.display.map(cssVar).filter(Boolean), SYSTEM].join(", "),
  body: [...s.body.map(cssVar).filter(Boolean), SYSTEM].join(", "),
  code: [cssVar("--font-code"), "Consolas", SYSTEM].filter(Boolean).join(", "),
});

/** everything a deck says, for loading its faces */
export function wordsOf(deck: Deck) {
  let s = deck.name + deck.sub;
  for (const sec of deck.sections) {
    s += sec.title + (sec.over ?? "");
    for (const b of sec.blocks) {
      if (b.k === "row") s += b.head.map((r) => r.t).join("");
      if ("runs" in b) s += b.runs.map((r) => r.t).join("");
    }
  }
  return Array.from(new Set(s)).join("");
}

export async function loadFaces(deck: Deck, stock: Stock) {
  if (!document.fonts?.load) return;
  const words = wordsOf(deck);
  const f = facesOf(stock);
  const want = [
    `${stock.weight} 40px ${f.display}`,
    `400 24px ${f.body}`,
    `600 24px ${f.body}`,
    `italic 400 24px ${f.body}`,
    `400 24px ${f.code}`,
  ];
  await Promise.all(want.map((w) => document.fonts.load(w, words).catch(() => [])));
}

/* ------------------------------ setting text ------------------------------ */

type G = CanvasRenderingContext2D;

interface Atom {
  t: string;
  w: number;
  font: string;
  colour: string;
  space: boolean;
  wide: boolean;
}
interface Line {
  atoms: Atom[];
  w: number;
}

const WIDE = /[\u1100-\u11ff\u2e80-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;
/** never at the start of a line, never at its end */
const NO_START = /^[，。、；：！？）」』】》〉”’…—·,.;:!?)\]}%]/;
const NO_END = /[（「『【《〈“‘([{]$/;

interface Setting {
  size: number;
  /** line height, in sizes */
  lead: number;
  family: string;
  code: string;
  weight?: number;
  bold?: number;
  colour: string;
  /** what is stressed */
  strong: string;
  italic?: boolean;
}

const widths = new Map<string, number>();
function widthOf(g: G, font: string, t: string) {
  const key = font + "\u0000" + t;
  let w = widths.get(key);
  if (w === undefined) {
    g.font = font;
    w = g.measureText(t).width;
    if (widths.size > 20000) widths.clear();
    widths.set(key, w);
  }
  return w;
}
/** the faces have arrived: what was measured before is wrong */
export const forgetWidths = () => widths.clear();

function atomsOf(g: G, runs: Run[], s: Setting): Atom[] {
  const out: Atom[] = [];
  for (const r of runs) {
    const size = r.c ? s.size * 0.88 : s.size;
    const font = `${r.i || s.italic ? "italic " : ""}${r.b ? s.bold ?? 600 : s.weight ?? 400} ${size.toFixed(2)}px ${r.c ? s.code : s.family}`;
    const colour = r.b || r.c ? s.strong : s.colour;
    for (const t of r.t.match(/\s+|[\ud800-\udbff][\udc00-\udfff]|\S/g) ?? []) {
      const space = /^\s/.test(t);
      const wide = !space && (WIDE.test(t) || /[“”‘’…—]/.test(t));
      const last = out[out.length - 1];
      if (!space && !wide && last && !last.space && !last.wide && last.font === font && last.colour === colour) {
        last.t += t;
        last.w = widthOf(g, font, last.t);
      } else out.push({ t: space ? " " : t, w: widthOf(g, font, space ? " " : t), font, colour, space, wide });
    }
  }
  return out;
}

function breakable(a: Atom, b: Atom) {
  if (b.space) return false;
  if (a.space) return true;
  if (NO_START.test(b.t) || NO_END.test(a.t)) return false;
  return a.wide || b.wide;
}

function wrap(atoms: Atom[], width: number): Line[] {
  const lines: Line[] = [];
  let line: Atom[] = [];
  let w = 0;
  const close = () => {
    while (line.length && line[line.length - 1].space) line.pop();
    if (line.length) lines.push({ atoms: line, w: line.reduce((n, a) => n + a.w, 0) });
    line = [];
    w = 0;
  };
  let i = 0;
  while (i < atoms.length) {
    // up to the next place a line may end
    let j = i + 1;
    let chunk = atoms[i].w;
    while (j < atoms.length && !breakable(atoms[j - 1], atoms[j])) {
      if (!atoms[j].space) chunk = atoms.slice(i, j + 1).reduce((n, a) => n + a.w, 0);
      j++;
    }
    if (line.length && w + chunk > width + 0.01) close();
    for (let k = i; k < j; k++) {
      if (!line.length && atoms[k].space) continue;
      line.push(atoms[k]);
      w += atoms[k].w;
    }
    i = j;
  }
  close();
  return lines;
}

/** lines of about the same length, as few as there have to be: for headlines */
function balance(atoms: Atom[], width: number): Line[] {
  const first = wrap(atoms, width);
  if (first.length < 2) return first;
  let lo = width * 0.4;
  let hi = width;
  for (let k = 0; k < 12; k++) {
    const mid = (lo + hi) / 2;
    if (wrap(atoms, mid).length > first.length) lo = mid;
    else hi = mid;
  }
  return wrap(atoms, hi);
}

/** running text: the last line is not one or two letters alone */
function flow(atoms: Atom[], width: number): Line[] {
  const lines = wrap(atoms, width);
  const last = lines[lines.length - 1];
  if (lines.length > 1 && last.w < width * 0.09) {
    const tight = wrap(atoms, width * 0.955);
    if (tight.length === lines.length) return tight;
  }
  return lines;
}

function drawLines(g: G, lines: Line[], x: number, y: number, size: number, lead: number) {
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
  lines.forEach((line, i) => {
    let at = x;
    const base = y + size * lead * i + size * (lead * 0.5 + 0.36);
    // neighbours in one style are drawn together, so their letters fit each other
    let k = 0;
    while (k < line.atoms.length) {
      const a = line.atoms[k];
      let t = a.t;
      let w = a.w;
      let n = k + 1;
      while (n < line.atoms.length && line.atoms[n].font === a.font && line.atoms[n].colour === a.colour) {
        t += line.atoms[n].t;
        w += line.atoms[n].w;
        n++;
      }
      g.font = a.font;
      g.fillStyle = a.colour;
      g.fillText(t, at, base);
      at += w;
      k = n;
    }
  });
}

/* ------------------------------ pages ------------------------------ */

/** the frame pages are set for, in CSS px at the size they are seen */
export interface Format {
  w: number;
  h: number;
  /** upright pages, for a screen that is taller than wide */
  tall: boolean;
}

export type PageKind = "cover" | "text" | "image" | "video" | "youtube" | "demo";

export interface Page {
  kind: PageKind;
  /** the film's window, in cm */
  win: [number, number];
  /** the canvas it is drawn on, in the units `paint` uses; null: the film is a moving picture (`src`) */
  size: [number, number] | null;
  paint: (g: G, img: HTMLImageElement | null) => void;
  /** a picture that has to be loaded before it can be drawn */
  img?: string;
  /** a video or a page to open */
  src?: string;
  /** the same in words */
  text: string;
}

export interface FilmWords {
  /** on a prototype that can be tried */
  tryIt: string;
}

type Flow =
  | { k: "p"; runs: Run[] }
  | { k: "li"; runs: Run[]; n?: number }
  | { k: "item"; head: Run[]; runs: Run[]; n?: number }
  | { k: "code"; text: string };

const textOf = (runs: Run[]) => runs.map((r) => r.t).join("");
const JOIN = /^\s*(：|:|—|–|-|→|－)\s*/;

/** "**What it is**: the rest" -> what it is, and the rest */
function opener(runs: Run[]): { head: Run[]; rest: Run[] } | null {
  let n = 0;
  while (n < runs.length && runs[n].b) n++;
  if (!n || n === runs.length) return null;
  const head = runs.slice(0, n).map((r) => ({ ...r }));
  const rest = runs.slice(n).map((r) => ({ ...r }));
  const inside = /\s*[：:]\s*$/;
  if (inside.test(head[n - 1].t)) head[n - 1].t = head[n - 1].t.replace(inside, "");
  else if (JOIN.test(rest[0].t)) rest[0].t = rest[0].t.replace(JOIN, "");
  else return null;
  // what follows starts a sentence of its own now
  rest[0].t = rest[0].t.trimStart().replace(/^[a-z]/, (c) => c.toUpperCase());
  return { head, rest: rest.filter((r) => r.t) };
}

const CJK = /[\u3400-\u9fff]/g;
const isLabel = (t: string) => {
  const han = t.match(CJK)?.length ?? 0;
  return han ? t.length <= 6 : t.trim().split(/\s+/).length <= 3 && t.length <= 24;
};

/** a long paragraph in two, at the end of the sentence nearest its middle */
function halve(runs: Run[]): [Run[], Run[]] | null {
  const all = textOf(runs);
  let best = -1;
  const re = /[。！？；]|[.!?;](?=\s)|[，,](?=.)/g;
  for (let strict = 1; strict >= 0 && best < 0; strict--) {
    re.lastIndex = 0;
    for (let m = re.exec(all); m; m = re.exec(all)) {
      if (strict && /[，,]/.test(m[0])) continue;
      const at = m.index + 1;
      if (at < all.length * 0.2 || at > all.length * 0.8) continue;
      if (best < 0 || Math.abs(at - all.length / 2) < Math.abs(best - all.length / 2)) best = at;
    }
  }
  if (best < 0) return null;
  const a: Run[] = [];
  const b: Run[] = [];
  let n = 0;
  for (const r of runs) {
    const cut = best - n;
    if (cut >= r.t.length) a.push(r);
    else if (cut <= 0) b.push(r);
    else {
      a.push({ ...r, t: r.t.slice(0, cut) });
      b.push({ ...r, t: r.t.slice(cut) });
    }
    n += r.t.length;
  }
  if (b[0]) b[0] = { ...b[0], t: b[0].t.trimStart() };
  return [a, b];
}

interface Piece {
  h: number;
  /** space before it when something is above it */
  gap: number;
  draw: (g: G, x: number, y: number) => void;
}

const WIN_L: [number, number] = [3.6, 2.4];
const WIN_T: [number, number] = [2.4, 3.6];
const WIN_V: [number, number] = [3.6, 2.025];

/** the triangle on something that can be started */
function playMark(g: G, x: number, y: number, r: number) {
  g.save();
  g.fillStyle = "rgba(12, 11, 10, 0.5)";
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "rgba(255, 252, 245, 0.92)";
  g.lineWidth = r * 0.055;
  g.stroke();
  g.fillStyle = "#fffcf5";
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(x - r * 0.27, y - r * 0.4);
  g.lineTo(x + r * 0.44, y);
  g.lineTo(x - r * 0.27, y + r * 0.4);
  g.closePath();
  g.fill();
  g.restore();
}

/** a picture over the whole of a box, cropped; `closer`: how much more of its edges is left out */
function cover(g: G, img: HTMLImageElement, x: number, y: number, w: number, h: number, closer = 1) {
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight) * closer;
  const sw = w / k;
  const sh = h / k;
  g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}

/** a colour, lighter or deeper */
const dyed = (hex: string, k: number) =>
  `rgb(${[1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * k))).join()})`;

/** dyed film: thin where the words begin, deeper towards the edges */
function ground(g: G, s: Stock, w: number, h: number, u: number) {
  const x = w * 0.36;
  const y = h * 0.28;
  const grad = g.createRadialGradient(x, y, 0, x, y, Math.hypot(w - x, h - y));
  grad.addColorStop(0, dyed(s.ground[0], 1.12));
  grad.addColorStop(0.45, s.ground[0]);
  grad.addColorStop(1, dyed(s.ground[1], 0.8));
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  if (s.motif) {
    g.save();
    s.motif(g, w, h, u);
    g.restore();
  }
}

/** the first slide: the project's picture with its name on it. The same film lies on the desk. */
export function paintCover(g: G, w: number, h: number, u: number, img: HTMLImageElement | null, deck: Deck, s: Stock) {
  const f = facesOf(s);
  if (img) cover(g, img, 0, 0, w, h, s.closer);
  else ground(g, s, w, h, u);
  const mx = 58 * u;
  const width = w - mx * 2;
  const small: Setting = { size: 19 * u, lead: 1.4, family: f.body, code: f.code, colour: "rgba(255,255,255,0.82)", strong: "#fff", weight: 500 };
  const sub: Setting = { size: 29 * u, lead: 1.36, family: f.body, code: f.code, colour: "#ffffff", strong: "#fff", weight: 500 };
  const meta = flow(atomsOf(g, [{ t: [...deck.tech.slice(0, 4), deck.year].filter(Boolean).join(" · ") }], small), width);
  const line = deck.sub ? balance(atomsOf(g, [{ t: deck.sub }], sub), width) : [];
  let size = 92 * u;
  let name: Line[] = [];
  for (; size > 40 * u; size *= 0.92) {
    name = wrap(atomsOf(g, [{ t: deck.name }], { size, lead: 1.1, family: f.display, code: f.code, colour: "#fff", strong: "#fff", weight: s.weight }), width);
    if (name.length === 1 && name[0].w <= width) break;
  }
  const nameH = size * 1.12 * name.length;
  const total = nameH + (line.length ? 8 * u + line.length * sub.size * sub.lead : 0) + 14 * u + meta.length * small.size * small.lead;
  const y0 = h - 50 * u - total;

  if (s.boxed) {
    // captions, as the comic has them: black on white, and the small print on black
    const pad = size * 0.2;
    const bw = Math.max(...name.map((l) => l.w)) + pad * 2.4;
    g.fillStyle = "#ffffff";
    g.fillRect(mx, y0 - pad, bw, nameH + pad * 1.6);
    const ink = name.map((l) => ({ ...l, atoms: l.atoms.map((a) => ({ ...a, colour: "#000000" })) }));
    drawLines(g, ink, mx + pad * 1.2, y0, size, 1.12);
    const wide = Math.max(...[...line, ...meta].map((l) => l.w)) + pad * 2.4;
    const y1 = y0 + nameH + pad * 0.6;
    g.fillStyle = "#000000";
    g.fillRect(mx, y1, wide, h - 50 * u - y1 + 22 * u);
    drawLines(g, line, mx + pad * 1.2, y1 + 10 * u, sub.size, sub.lead);
    drawLines(g, meta, mx + pad * 1.2, y1 + 16 * u + line.length * sub.size * sub.lead, small.size, small.lead);
    return;
  }

  // the picture steps back under the words
  const shade = g.createLinearGradient(0, y0 - h * 0.24, 0, h);
  shade.addColorStop(0, "rgba(8, 9, 14, 0)");
  shade.addColorStop(0.42, "rgba(8, 9, 14, 0.5)");
  shade.addColorStop(1, "rgba(8, 9, 14, 0.84)");
  g.fillStyle = shade;
  g.fillRect(0, y0 - h * 0.24, w, h - y0 + h * 0.24);

  drawLines(g, name, mx - size * 0.03, y0, size, 1.12);
  let y = y0 + nameH;
  if (line.length) {
    y += 8 * u;
    drawLines(g, line, mx, y, sub.size, sub.lead);
    y += line.length * sub.size * sub.lead;
  }
  drawLines(g, meta, mx, y + 14 * u, small.size, small.lead);
}

/** Cuts a deck into pages. `g` is any 2D context, for measuring. */
export function setPages(g: G, deck: Deck, s: Stock, fmt: Format, words: FilmWords): Page[] {
  const { w: W, h: H, tall } = fmt;
  const f = facesOf(s);
  // sizes below are drawn for a page 720 high, or 400 wide when upright; on a small screen the
  // letters stop shrinking and the margins give way instead
  const u = tall ? Math.min(1.7, Math.max(0.86, W / 400)) : Math.min(1.7, Math.max(0.74, H / 720));
  const tight = tall ? 1 : Math.min(1, Math.max(0.42, H / 560));
  const mx = (tall ? 30 : 88) * u * tight;
  const top = (tall ? 32 : 70) * u * tight;
  const foot = (tall ? 28 : 58) * u * tight;
  const width = W - mx * 2;
  const sizes = (tall ? [20, 19, 18, 17, 16] : [29, 27, 25.5, 24, 22.5, 21]).map((n) => n * u);
  /** one short paragraph on its own is said louder */
  const loud = (tall ? [25, 22.5] : [36, 32]).map((n) => n * u);
  const lead = tall ? 1.66 : 1.7;
  const win = tall ? WIN_T : WIN_L;

  const pages: Page[] = [];
  const text = (size: number, over: Partial<Setting> = {}): Setting => ({
    size,
    lead,
    family: f.body,
    code: f.code,
    colour: s.text,
    strong: s.ink,
    ...over,
  });

  /** what goes under a headline, piece by piece, in letters of this size */
  const pieces = (flows: Flow[], size: number): Piece[] => {
    // terms stand in a column of their own when there is room for one
    const heads = flows.flatMap((x) => (x.k === "item" ? [x] : []));
    let col = 0;
    if (!tall && heads.length) {
      const term = text(size, { colour: s.ink, strong: s.ink });
      const need = Math.max(...heads.map((x) => atomsOf(g, x.head, term).reduce((n, a) => n + a.w, 0)));
      col = Math.min(need + 2, width * 0.31);
    }
    const ordered = flows.some((x) => "n" in x && x.n);
    const mark = ordered ? size * 1.7 : 0;
    return flows.map((x, i): Piece => {
      const after = flows[i - 1];
      if (x.k === "p") {
        const lines = flow(atomsOf(g, x.runs, text(size)), width);
        return { h: lines.length * size * lead, gap: size * 0.85, draw: (c, px, py) => drawLines(c, lines, px, py, size, lead) };
      }
      if (x.k === "code") {
        const rows = x.text.split("\n");
        const longest = Math.max(1, ...rows.map((r) => widthOf(g, `400 100px ${f.code}`, r)));
        const cs = Math.min(size * 0.86, (width / longest) * 100);
        return {
          h: rows.length * cs * 1.6,
          gap: size * 0.9,
          draw: (c, px, py) => {
            c.font = `400 ${cs}px ${f.code}`;
            c.fillStyle = s.text;
            c.textBaseline = "alphabetic";
            c.textAlign = "left";
            rows.forEach((r, k) => c.fillText(r, px, py + cs * 1.6 * k + cs * 1.16));
          },
        };
      }
      const number = (c: G, px: number, py: number) => {
        if (!("n" in x) || !x.n) return;
        c.font = `${s.weight} ${size * 1.2}px ${f.display}`;
        c.fillStyle = s.accent;
        c.textBaseline = "alphabetic";
        c.textAlign = "left";
        c.fillText(String(x.n), px, py + size * (lead * 0.5 + 0.4));
      };
      if (x.k === "li") {
        const ind = ordered ? mark : size * 1.05;
        const lines = flow(atomsOf(g, x.runs, text(size)), width - ind);
        return {
          h: lines.length * size * lead,
          gap: size * (after?.k === "li" ? 0.5 : 0.85),
          draw: (c, px, py) => {
            if (ordered) number(c, px, py);
            else {
              c.fillStyle = s.accent;
              c.fillRect(px, py + size * lead * 0.5 - size * 0.1, size * 0.34, size * 0.2);
            }
            drawLines(c, lines, px + ind, py, size, lead);
          },
        };
      }
      // a term and what it means, in rows parted by a hairline
      const pad = size * (tall ? 0.6 : 0.62);
      const first = after?.k !== "item";
      const term = text(size, { colour: s.ink, strong: s.ink, bold: 600, weight: 600 });
      const rule = (c: G, px: number, py: number) => {
        c.globalAlpha = 0.2;
        c.fillStyle = s.ink;
        c.fillRect(px, py, width, Math.max(1, u * 0.9));
        c.globalAlpha = 1;
      };
      if (col) {
        const hl = balance(atomsOf(g, x.head, term), col);
        const tl = flow(atomsOf(g, x.runs, text(size)), width - mark - col - size * 1.5);
        return {
          h: pad * 2 + Math.max(hl.length * size * 1.42 + size * 0.28, tl.length * size * lead),
          gap: first ? size * 0.7 : 0,
          draw: (c, px, py) => {
            rule(c, px, py);
            number(c, px, py + pad);
            drawLines(c, hl, px + mark, py + pad + size * (lead - 1.42) * 0.5, size, 1.42);
            drawLines(c, tl, px + mark + col + size * 1.5, py + pad, size, lead);
          },
        };
      }
      const hl = flow(atomsOf(g, x.head, term), width - mark);
      const tl = flow(atomsOf(g, x.runs, text(size)), width - mark);
      return {
        h: pad * 2 + (hl.length + tl.length) * size * lead,
        gap: first ? size * 0.6 : 0,
        draw: (c, px, py) => {
          rule(c, px, py);
          number(c, px, py + pad);
          drawLines(c, hl, px + mark, py + pad, size, lead);
          drawLines(c, tl, px + mark, py + pad + hl.length * size * lead, size, lead);
        },
      };
    });
  };

  const heightOf = (ps: Piece[], a: number, b: number) => {
    let h = 0;
    for (let i = a; i < b; i++) h += ps[i].h + (i > a ? ps[i].gap : 0);
    return h;
  };

  /** one headline and what belongs under it, on as few pages as it takes */
  const group = (kick: string, headline: Run[], input: Flow[]) => {
    const ks = (tall ? 13.5 : 18) * u;
    const kicker = flow(atomsOf(g, [{ t: kick }], text(ks, { colour: s.boxed ? s.dim : s.accent, weight: 500 })), width - 60 * u);
    let hs = (tall ? 27 : 43) * u * (tall ? 1 : Math.max(0.72, tight));
    const inset = s.boxed ? hs * 0.42 : 0;
    const ink = s.boxed ? "#000000" : s.ink;
    let hl: Line[] = [];
    for (let k = 0; k < 6; k++) {
      hl = balance(
        atomsOf(g, headline.map((r) => ({ t: r.t })), {
          size: hs,
          lead: 1.26,
          family: f.display,
          code: f.code,
          weight: s.weight,
          colour: ink,
          strong: ink,
        }),
        width - inset * 2
      );
      if (hl.length <= (tall ? 3 : 2)) break;
      hs *= 0.92;
    }
    const yh = top + kicker.length * ks * 1.4 + (tall ? 12 : 16) * u * Math.max(0.6, tight) + inset * 0.4;
    const yb = yh + hl.length * hs * 1.26 + inset * 0.4 + (tall ? 20 : 34) * u * Math.max(0.5, tight);
    const room = H - foot - yb;

    let flows = input.slice();
    let plan: { ps: Piece[]; cuts: number[]; size: number } | null = null;
    if (flows.length === 1 && flows[0].k === "p" && tight > 0.8) {
      for (const size of loud) {
        const ps = pieces(flows, size);
        if (ps[0].h > room * 0.6) continue;
        plan = { ps, cuts: [0, 1], size };
        break;
      }
    }
    for (let n = 1; n <= 9 && !plan; n++) {
      for (const size of sizes) {
        const ps = pieces(flows, size);
        // a paragraph that is alone too much for a page is parted
        const big = flows.findIndex((x, i) => x.k === "p" && ps[i].h > room);
        if (big >= 0 && size === sizes[sizes.length - 1]) {
          const x = flows[big];
          const two = x.k === "p" ? halve(x.runs) : null;
          if (two) {
            flows = [...flows.slice(0, big), { k: "p", runs: two[0] }, { k: "p", runs: two[1] }, ...flows.slice(big + 1)];
            n = 0;
            break;
          }
        }
        if (n > flows.length) break;
        // the cuts that leave the fullest page emptiest; a line that announces a list stays with it
        const cost: number[][] = [];
        const from: number[][] = [];
        for (let k = 0; k <= n; k++) {
          cost.push(new Array(ps.length + 1).fill(Infinity));
          from.push(new Array(ps.length + 1).fill(0));
        }
        cost[0][0] = 0;
        for (let k = 1; k <= n; k++) {
          for (let e = k; e <= ps.length; e++) {
            for (let b = k - 1; b < e; b++) {
              const h = heightOf(ps, b, e);
              if (h > room + 0.5) continue;
              const x = flows[e - 1];
              const loose = e < ps.length && x.k === "p" && flows[e].k !== "p" ? room * 0.35 : 0;
              const c = Math.max(cost[k - 1][b], h + loose);
              if (c < cost[k][e]) {
                cost[k][e] = c;
                from[k][e] = b;
              }
            }
          }
        }
        if (cost[n][ps.length] < Infinity) {
          const cuts = [ps.length];
          for (let k = n; k > 0; k--) cuts.unshift(from[k][cuts[0]]);
          plan = { ps, cuts, size };
          break;
        }
      }
    }
    if (!plan) {
      // it does not come apart any further: let it run
      const size = sizes[sizes.length - 1];
      plan = { ps: pieces(flows, size), cuts: [0, flows.length], size };
    }

    const { ps, cuts } = plan;
    const said = flows.map((x) => (x.k === "code" ? x.text : ("head" in x ? textOf(x.head) + ": " : "") + textOf(x.runs)));
    for (let k = 0; k + 1 < cuts.length; k++) {
      const [a, b] = [cuts[k], cuts[k + 1]];
      pages.push({
        kind: "text",
        win,
        size: [W, H],
        text: [kick, textOf(headline), ...said.slice(a, b)].filter(Boolean).join("\n"),
        paint(c) {
          const nth = pages.indexOf(this) + 1;
          ground(c, s, W, H, u);
          drawLines(c, kicker, mx, top, ks, 1.4);
          c.font = `500 ${ks}px ${f.body}`;
          c.fillStyle = s.dim;
          c.textAlign = "right";
          c.textBaseline = "alphabetic";
          c.fillText(String(nth).padStart(2, "0"), W - mx, top + ks * 1.06);
          if (s.boxed) {
            const bw = Math.max(...hl.map((l) => l.w)) + inset * 2;
            c.fillStyle = "#ffffff";
            c.fillRect(mx, yh - inset * 0.4, bw, hl.length * hs * 1.26 + inset * 0.8);
          }
          drawLines(c, hl, mx + inset, yh, hs, 1.26);
          let y = yb;
          for (let i = a; i < b; i++) {
            if (i > a) y += ps[i].gap;
            ps[i].draw(c, mx, y);
            y += ps[i].h;
          }
        },
      });
    }
  };

  const picture = (b: Extract<DeckBlock, { k: "img" }>) => {
    const cs = (tall ? 15.5 : 20) * u * (tall ? 1 : Math.max(0.8, tight));
    const cap = b.alt ? balance(atomsOf(g, [{ t: b.alt }], text(cs, { lead: 1.45, colour: s.text })), W - mx * 2) : [];
    const strip = cap.length ? cap.length * cs * 1.45 + (tall ? 26 : 34) * u * Math.max(0.6, tight) : 0;
    pages.push({
      kind: "image",
      win,
      size: [W, H],
      img: b.src,
      text: b.alt,
      paint(c, img) {
        ground(c, s, W, H, u);
        const boxH = H - strip;
        if (!img) return;
        const ar = img.naturalWidth / img.naturalHeight;
        let iw = W;
        let ih = W / ar;
        let y = 0;
        if (tall) y = Math.max(0, (H - ih - strip) * 0.42);
        else if (ih < boxH * 0.8) {
          // much wider than the frame: it lies in it like a print
          iw = W - mx;
          ih = iw / ar;
          y = (boxH - ih) * 0.5;
        }
        if (ih > boxH) {
          ih = boxH;
          iw = Math.min(W, ih * ar);
          // almost as wide as the frame: fill it
          if (iw > W * 0.86) iw = W;
        }
        cover(c, img, (W - iw) / 2, y, iw, ih);
        const cy = tall ? y + ih + 20 * u : Math.min(H - strip + (strip - cap.length * cs * 1.45) / 2, y + ih + strip);
        drawLines(c, cap, mx, cy, cs, 1.45);
      },
    });
  };

  const poster = (kind: "youtube" | "demo", src: string, img: string | undefined, label: string) => {
    const wv = tall ? W * 1.5 : W;
    const hv = (wv * WIN_V[1]) / WIN_V[0];
    pages.push({
      kind,
      win: WIN_V,
      size: [wv, hv],
      img,
      src,
      text: label,
      paint(c, pic) {
        if (pic) cover(c, pic, 0, 0, wv, hv);
        else ground(c, s, wv, hv, u);
        const r = 46 * Math.max(0.8, Math.min(1.4, wv / 1080));
        const cy = hv / 2 - (label && kind === "demo" ? r * 0.35 : 0);
        playMark(c, wv / 2, cy, r);
        if (label && kind === "demo") {
          const ls = r * 0.5;
          c.font = `600 ${ls}px ${f.body}`;
          c.textAlign = "center";
          c.textBaseline = "alphabetic";
          const lw = c.measureText(label).width + ls * 1.6;
          c.fillStyle = "rgba(12, 11, 10, 0.62)";
          c.fillRect(wv / 2 - lw / 2, cy + r * 1.35, lw, ls * 1.9);
          c.fillStyle = "#fffcf5";
          c.fillText(label, wv / 2, cy + r * 1.35 + ls * 1.3);
        }
      },
    });
  };

  const section = (sec: DeckSection) => {
    const kick = sec.over ?? deck.name;
    let head: Run[] = [{ t: sec.title }];
    let over = kick;
    let flows: Flow[] = [];
    const flush = () => {
      if (flows.length) group(over, head, flows);
      flows = [];
    };
    const { blocks } = sec;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.k === "p") {
        const o = opener(b.runs);
        if (o && isLabel(textOf(o.head))) {
          // "Design goal: ...": it names what follows, not what it is about
          flows.push({ k: "item", head: o.head, runs: o.rest });
        } else if (o) {
          // it opens with what it is about: that is a slide of its own
          flush();
          head = o.head;
          over = sec.title;
          flows.push({ k: "p", runs: o.rest });
        } else flows.push({ k: "p", runs: b.runs });
      } else if (b.k === "li") {
        let j = i;
        while (j < blocks.length && blocks[j].k === "li") j++;
        const list = blocks.slice(i, j) as Extract<DeckBlock, { k: "li" }>[];
        const parts = list.map((x) => opener(x.runs));
        if (list.length > 1 && parts.every(Boolean)) parts.forEach((p, k) => flows.push({ k: "item", head: p!.head, runs: p!.rest, n: list[k].n }));
        else list.forEach((x) => flows.push({ k: "li", runs: x.runs, n: x.n }));
        i = j - 1;
      } else if (b.k === "row") flows.push({ k: "item", head: b.head, runs: b.runs });
      else if (b.k === "code") flows.push({ k: "code", text: b.text });
      else {
        flush();
        if (b.k === "img") picture(b);
        else if (b.k === "video") {
          pages.push({ kind: "video", win: WIN_V, size: null, src: b.src, text: sec.title, paint: () => {} });
        } else if (b.k === "youtube") {
          poster("youtube", `https://www.youtube.com/embed/${b.id}`, `https://i.ytimg.com/vi/${b.id}/maxresdefault.jpg`, sec.title);
        } else poster("demo", b.src, b.poster, words.tryIt);
        // what comes after a picture is about the section again
        head = [{ t: sec.title }];
        over = kick;
      }
    }
    flush();
  };

  deck.sections.forEach(section);

  // the first one: the picture that lies on the desk
  const cw = tall ? W * 1.5 : W;
  const ch = (cw * 2) / 3;
  pages.unshift({
    kind: "cover",
    win: WIN_L,
    size: [cw, ch],
    text: [deck.name, deck.sub, [...deck.tech, deck.year].join(", ")].filter(Boolean).join("\n"),
    paint: (c, img) => paintCover(c, cw, ch, Math.max(ch / 720, 0.5), img, deck, s),
  });
  return pages;
}
