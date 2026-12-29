import type { Theme } from "@/lib/themes";

/**
 * One "curtain" per world: what covers the page you are leaving and how the
 * page you are entering comes out from under it. Each is drawn on a 2D canvas
 * and grows out of the place that was clicked.
 *
 *   fairytale  the red balloon inflates until it fills the view, then shrinks
 *              onto the real balloon of the meadow
 *   scifi      a cut to black that closes on the click, then a jump: stars
 *              streak past and slow down into the scene
 *   comic      a marker scribbles the sheet black, then lifts off again
 *   blueprint  the card opens into an editor window that connects, then clears
 *   paper      a fresh sheet slides over the world you are leaving
 */

export interface Shot {
  g: CanvasRenderingContext2D;
  /** viewport in CSS px (the context is already scaled) */
  w: number;
  h: number;
  dpr: number;
  /** where the click landed */
  x: number;
  y: number;
  /** the link that was clicked */
  box: { x: number; y: number; w: number; h: number };
  phase: "cover" | "hold" | "reveal";
  /** progress through the cover or the reveal, 0..1; 1 while holding */
  p: number;
  /** seconds since the view was fully covered */
  held: number;
  /** the same for every frame of one transition */
  seed: number;
  zh: boolean;
  /** where the meadow's real balloon is on screen, once its scene is running */
  balloon: { x: number; y: number; r: number } | null;
  /** font-family of the site's code face */
  mono: string;
}

export interface Curtain {
  /** milliseconds */
  cover: number;
  /** shortest time to stay covered */
  hold: number;
  reveal: number;
  paint: (s: Shot) => void;
}

/* ------------------------------ helpers ------------------------------ */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** progress of `p` through the sub-range a..b */
const span = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
const smooth = (t: number) => t * t * (3 - 2 * t);
const outCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const inCubic = (t: number) => t * t * t;
const inOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const outBack = (t: number) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2);
/** distance from a point to the farthest corner of the view */
const far = (x: number, y: number, w: number, h: number) => Math.hypot(Math.max(x, w - x), Math.max(y, h - y));

function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------ paper ------------------------------ */

const PAPER = "#fdfdfb";

const paper: Curtain = {
  cover: 480,
  hold: 40,
  reveal: 360,
  paint({ g, w, h, dpr, phase, p }) {
    if (phase === "reveal") {
      // the sheet is the page: what was written on it simply shows
      g.globalAlpha = 1 - inOutCubic(p);
      g.fillStyle = PAPER;
      g.fillRect(0, 0, w, h);
      return;
    }
    const e = phase === "cover" ? outCubic(p) : 1;
    const top = lerp(h + 70, -70, e);
    const tilt = (1 - e) * w * 0.03;
    g.shadowColor = "rgba(0, 0, 0, 0.34)";
    g.shadowBlur = 46 * dpr;
    g.shadowOffsetY = -10 * dpr;
    g.fillStyle = PAPER;
    g.beginPath();
    g.moveTo(-90, top + tilt);
    g.lineTo(w + 90, top - tilt);
    g.lineTo(w + 90, h + 260);
    g.lineTo(-90, h + 260);
    g.closePath();
    g.fill();
  },
};

/* ------------------------------ fairytale: the balloon ------------------------------ */

/** the silhouette of the meadow's balloon (same profile as BalloonScene), radius 1 */
const PROFILE: [number, number][] = [];
for (let i = 0; i <= 40; i++) {
  const a = (i / 40) * Math.PI;
  const y = -Math.cos(a); // -1 bottom .. 1 top
  const low = Math.max(0, -y);
  PROFILE.push([Math.sin(a) * (1 - 0.3 * Math.pow(low, 1.4)), y < 0 ? y * 1.22 : y * 1.02]);
}

function drawBalloon(g: CanvasRenderingContext2D, cx: number, cy: number, R: number, alpha = 1, rope = false) {
  g.save();
  g.globalAlpha = alpha;

  if (rope) {
    g.strokeStyle = "#f3ead6";
    g.lineWidth = Math.max(1.4, R * 0.04);
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(cx, cy + 1.36 * R);
    g.bezierCurveTo(cx + 0.5 * R, cy + 2.3 * R, cx - 0.55 * R, cy + 3.3 * R, cx + 0.1 * R, cy + 4.6 * R);
    g.stroke();
  }

  // knot
  g.fillStyle = "#b93520";
  g.beginPath();
  g.moveTo(cx - 0.14 * R, cy + 1.17 * R);
  g.lineTo(cx + 0.14 * R, cy + 1.17 * R);
  g.lineTo(cx, cy + 1.39 * R);
  g.closePath();
  g.fill();

  // skin: lit from the upper left, like the scene's balloon
  g.beginPath();
  for (let i = 0; i < PROFILE.length; i++) {
    const px = cx + PROFILE[i][0] * R;
    const py = cy - PROFILE[i][1] * R;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  }
  for (let i = PROFILE.length - 1; i >= 0; i--) g.lineTo(cx - PROFILE[i][0] * R, cy - PROFILE[i][1] * R);
  g.closePath();
  const lx = cx - 0.34 * R;
  const ly = cy - 0.6 * R;
  const skin = g.createRadialGradient(lx, ly, 0, lx, ly, 2.15 * R);
  skin.addColorStop(0, "#ea4a2e");
  skin.addColorStop(0.5, "#e2452b");
  skin.addColorStop(0.78, "#cf3f27");
  skin.addColorStop(1, "#b63722");
  g.fillStyle = skin;
  g.fill();

  g.clip();
  // warm light through the rim
  const rim = g.createRadialGradient(cx, cy + 0.08 * R, 0.72 * R, cx, cy + 0.08 * R, 1.3 * R);
  rim.addColorStop(0, "rgba(255, 138, 74, 0)");
  rim.addColorStop(1, "rgba(255, 138, 74, 0.34)");
  g.fillStyle = rim;
  g.fillRect(cx - 1.4 * R, cy - 1.4 * R, 2.8 * R, 3 * R);
  // highlight
  const hx = cx - 0.42 * R;
  const hy = cy - 0.5 * R;
  const shine = g.createRadialGradient(hx, hy, 0, hx, hy, 0.26 * R);
  shine.addColorStop(0, "rgba(255, 232, 216, 0.55)");
  shine.addColorStop(0.55, "rgba(255, 232, 216, 0.2)");
  shine.addColorStop(1, "rgba(255, 232, 216, 0)");
  g.fillStyle = shine;
  g.fillRect(hx - 0.3 * R, hy - 0.3 * R, 0.6 * R, 0.6 * R);

  g.restore();
}

const fairytale: Curtain = {
  cover: 660,
  hold: 60,
  reveal: 840,
  paint({ g, w, h, x, y, phase, p, balloon }) {
    const small = Math.min(84, Math.max(40, Math.min(w, h) * 0.085));
    const full = far(x, y, w, h) * 1.16 + 24;

    if (phase === "cover") {
      // a balloon pops up where you clicked, held by its knot, then swells past the edges
      const a = span(p, 0, 0.44);
      const b = span(p, 0.4, 1);
      const R = Math.max(0.5, small * outBack(a) + (full - small) * inCubic(b));
      drawBalloon(g, x, y - 1.25 * Math.min(R, small) * (1 - smooth(b)), R);
      return;
    }
    if (phase === "hold") {
      g.fillStyle = "#e2452b";
      g.fillRect(0, 0, w, h);
      drawBalloon(g, x, y, full);
      return;
    }
    if (balloon) {
      // it drifts back from the lens and settles onto the real one. Its centre gets
      // there early, while it is still far larger, so the two are never seen side
      // by side; the first frame is the held one, so nothing jumps
      const s = outCubic(span(p, 0, 0.18));
      const base = lerp(full, far(balloon.x, balloon.y, w, h) * 1.16 + 24, s);
      const e = 1 - Math.pow(1 - p, 2.4);
      const R = base * Math.pow(Math.max(balloon.r, 8) / base, e);
      drawBalloon(g, lerp(x, balloon.x, s), lerp(y, balloon.y, s), R, 1 - span(p, 0.88, 1));
      return;
    }
    // no scene to hand over to: let go of it
    const e = 1 - Math.pow(1 - span(p, 0, 0.7), 2.4);
    const R = full * Math.pow(small / full, e);
    const up = inCubic(span(p, 0.3, 1));
    drawBalloon(g, x + Math.sin(p * 5) * small * 0.5 * up, lerp(y, -small * 5.5, up), R, 1, true);
  },
};

/* ------------------------------ scifi: cut, then jump ------------------------------ */

const SPACE = "#03060f";

const scifi: Curtain = {
  cover: 480,
  hold: 90,
  reveal: 920,
  paint({ g, w, h, dpr, x, y, phase, p, held, seed }) {
    if (phase === "cover") {
      // the frame closes on the click like a shutter, leaving a line of light that folds into a point
      const a = inOutCubic(span(p, 0, 0.6));
      const b = outCubic(span(p, 0.6, 1));
      const slit = 1.5;
      g.fillStyle = SPACE;
      if (a >= 1) g.fillRect(0, 0, w, h);
      else {
        g.fillRect(0, 0, w, (y - slit) * a);
        const bottom = lerp(h, y + slit, a);
        g.fillRect(0, bottom, w, h - bottom);
      }
      const half = lerp(Math.max(x, w - x), 0, b);
      g.shadowColor = "#5b93ff";
      g.shadowBlur = 18 * dpr;
      g.lineCap = "round";
      g.strokeStyle = `rgba(222, 233, 255, ${span(p, 0.25, 0.6)})`;
      g.lineWidth = lerp(2.6, 1.6, b);
      g.beginPath();
      g.moveTo(x - half, y);
      g.lineTo(x + half, y);
      g.stroke();
      return;
    }

    const maxR = far(x, y, w, h);
    if (phase === "hold") {
      g.fillStyle = SPACE;
      g.fillRect(0, 0, w, h);
      g.shadowColor = "#5b93ff";
      g.shadowBlur = 16 * dpr;
      g.fillStyle = "rgba(222, 233, 255, 0.95)";
      g.beginPath();
      g.arc(x, y, 1.7 + 0.5 * Math.sin(held * 9), 0, Math.PI * 2);
      g.fill();
      return;
    }

    // the dark thins out while the stars are still streaking past
    g.globalAlpha = 1 - inOutCubic(span(p, 0.2, 0.86));
    g.fillStyle = SPACE;
    g.fillRect(0, 0, w, h);

    const flash = 1 - span(p, 0, 0.32);
    if (flash > 0) {
      const r = lerp(6, maxR * 0.32, outCubic(span(p, 0, 0.32)));
      const glow = g.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, `rgba(222, 233, 255, ${0.7 * flash})`);
      glow.addColorStop(0.35, `rgba(91, 147, 255, ${0.28 * flash})`);
      glow.addColorStop(1, "rgba(91, 147, 255, 0)");
      g.globalAlpha = 1;
      g.fillStyle = glow;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }

    const rand = rng(seed);
    const travelled = 1 - Math.pow(1 - p, 3);
    const speed = Math.pow(1 - p, 2);
    const visible = span(p, 0, 0.06) * (1 - span(p, 0.5, 0.97));
    g.lineCap = "round";
    for (let i = 0; i < 170; i++) {
      const ang = rand() * Math.PI * 2;
      const d0 = (0.02 + Math.pow(rand(), 1.6) * 0.5) * maxR;
      const f = 0.35 + rand() * 1.1;
      const tone = rand();
      const width = 0.6 + rand() * 1.2;
      const d = d0 + f * maxR * 0.9 * travelled;
      const len = Math.max(1.2, f * maxR * 0.34 * speed);
      if (d - len > maxR * 1.05) continue;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const x1 = x + cos * (d - len);
      const y1 = y + sin * (d - len);
      const x2 = x + cos * d;
      const y2 = y + sin * d;
      const streak = g.createLinearGradient(x1, y1, x2, y2);
      const rgb = tone < 0.62 ? "222, 233, 255" : "91, 147, 255";
      streak.addColorStop(0, `rgba(${rgb}, 0)`);
      streak.addColorStop(1, `rgba(${rgb}, 1)`);
      g.globalAlpha = visible * (0.45 + 0.55 * tone);
      g.strokeStyle = streak;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
    }
  },
};

/* ------------------------------ comic: scribbled black ------------------------------ */

const comic: Curtain = {
  cover: 580,
  hold: 70,
  reveal: 560,
  paint({ g, w, h, x, y, phase, p, seed }) {
    if (phase === "hold") {
      g.fillStyle = "#000";
      g.fillRect(0, 0, w, h);
      return;
    }
    // a broad marker goes back and forth across the sheet, first through the
    // place that was clicked; the reveal lifts the same strokes off in the same order
    const phi = -0.52;
    const dx = Math.cos(phi);
    const dy = Math.sin(phi);
    const nx = -dy;
    const ny = dx;
    let nMin = Infinity;
    let nMax = -Infinity;
    let dMin = Infinity;
    let dMax = -Infinity;
    for (const [cx, cy] of [[0, 0], [w, 0], [0, h], [w, h]]) {
      const n = cx * nx + cy * ny;
      const d = cx * dx + cy * dy;
      nMin = Math.min(nMin, n);
      nMax = Math.max(nMax, n);
      dMin = Math.min(dMin, d);
      dMax = Math.max(dMax, d);
    }
    const K = w < 700 ? 8 : 11;
    const gap = (nMax - nMin) / K;
    const at = x * nx + y * ny;
    const rand = rng(seed);
    const strokes = Array.from({ length: K }, (_, k) => {
      const off = nMin + (k + 0.5) * gap;
      return { off, k, rank: 0, ph1: rand() * 6.28, ph2: rand() * 6.28, width: gap * (1.52 + rand() * 0.22) };
    });
    [...strokes].sort((a, b) => Math.abs(a.off - at) - Math.abs(b.off - at)).forEach((s, i) => (s.rank = i));

    g.strokeStyle = "#000";
    g.lineCap = "round";
    g.lineJoin = "round";
    for (const s of strokes) {
      const t0 = (s.rank / (K - 1)) * 0.58;
      const q = inOutCubic(span(p, t0, t0 + 0.42));
      const from = phase === "reveal" ? q : 0;
      const to = phase === "reveal" ? 1 : q;
      if (to - from < 0.002) continue;
      g.lineWidth = s.width;
      g.beginPath();
      const N = 26;
      for (let i = 0; i <= N; i++) {
        let u = lerp(from, to, i / N);
        if (s.k % 2) u = 1 - u; // back and forth
        const along = lerp(dMin - gap, dMax + gap, u);
        const across = s.off + (Math.sin(u * 5.2 + s.ph1) + 0.6 * Math.sin(u * 12.5 + s.ph2)) * gap * 0.07;
        const px = dx * along + nx * across;
        const py = dy * along + ny * across;
        if (i) g.lineTo(px, py);
        else g.moveTo(px, py);
      }
      g.stroke();
    }
  },
};

/* ------------------------------ blueprint: the editor opens ------------------------------ */

const WINDOW = "#101011";
const AGENT = "#b79cff";

const blueprint: Curtain = {
  cover: 440,
  hold: 520,
  reveal: 440,
  paint({ g, w, h, dpr, box, phase, p, held, zh, mono }) {
    if (phase === "cover") {
      // the card becomes a window and takes the screen
      const e = 1 - Math.pow(1 - p, 4);
      const rx = lerp(box.x, 0, e);
      const ry = lerp(box.y, 0, e);
      const rw = lerp(box.w, w, e);
      const rh = lerp(box.h, h, e);
      const rad = lerp(8, 0, e);
      g.globalAlpha = span(p, 0, 0.16);
      g.shadowColor = "rgba(0, 0, 0, 0.5)";
      g.shadowBlur = 44 * dpr;
      g.shadowOffsetY = 12 * dpr;
      g.fillStyle = WINDOW;
      g.beginPath();
      g.roundRect(rx, ry, rw, rh, rad);
      g.fill();
      g.shadowColor = "transparent";
      g.strokeStyle = "#343436";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = AGENT;
      g.fillRect(rx + rad, ry, rw - rad * 2, 2);
      return;
    }

    const connected = phase === "reveal";
    if (connected) g.globalAlpha = 1 - inOutCubic(span(p, 0.32, 1));
    g.fillStyle = WINDOW;
    g.fillRect(0, 0, w, h);
    g.fillStyle = AGENT;
    g.fillRect(0, 0, w, 2);

    const bw = Math.min(380, w - 56);
    const bx = Math.round((w - bw) / 2);
    const by = Math.round(h / 2 - 20);
    const family = `${mono ? mono + ", " : ""}ui-monospace, Consolas, "Microsoft YaHei", "PingFang SC", monospace`;
    g.textBaseline = "alphabetic";

    // the agent's line
    g.font = `500 13.5px ${family}`;
    g.fillStyle = AGENT;
    g.fillText(">", bx, by);
    const line = connected
      ? zh ? "已连接编辑器" : "connected to the editor"
      : (zh ? "正在连接编辑器" : "connecting to the editor").slice(0, Math.floor(held / 0.016));
    g.fillStyle = "#d4d4d4";
    g.fillText(line, bx + 18, by);
    if (!connected && Math.floor(held / 0.28) % 2 === 0) {
      g.fillStyle = AGENT;
      g.fillRect(bx + 18 + g.measureText(line).width + 3, by - 11, 7, 14);
    }

    // progress
    g.fillStyle = "#262628";
    g.fillRect(bx, by + 14, bw, 2);
    g.fillStyle = connected ? "#6fcf8e" : AGENT;
    g.fillRect(bx, by + 14, bw * (connected ? 1 : 0.92 * (1 - Math.exp(-held * 2.6))), 2);

    // what it is connecting over (the page's own kicker line)
    g.font = `400 11.5px ${family}`;
    g.fillStyle = "#77777d";
    g.fillText("MCP  ·  port 8765  ·  JSON-RPC 2.0", bx, by + 38);
  },
};

/* ------------------------------ projected: the home page's slide projector ------------------------------ */

/**
 * The home page has already done the moving: its projector threw the slide's
 * picture onto the wall and walked up to it. That last frame becomes the cover
 * the instant it is handed over, and the world it shows dissolves into the real
 * one, drifting a little closer as it goes.
 */
export function projectedCurtain(
  frame: CanvasImageSource,
  rect: { x: number; y: number; w: number; h: number },
  ground = "#050506"
): Curtain {
  return {
    cover: 0,
    hold: 120,
    reveal: 780,
    paint({ g, w, h, phase, p }) {
      const e = phase === "reveal" ? inOutCubic(p) : 0;
      g.globalAlpha = 1 - e;
      g.fillStyle = ground;
      g.fillRect(0, 0, w, h);
      const s = 1 + 0.04 * outCubic(e);
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      g.drawImage(frame, cx - (rect.w * s) / 2, cy - (rect.h * s) / 2, rect.w * s, rect.h * s);
    },
  };
}

/* ------------------------------ reduced motion ------------------------------ */

const GROUND: Record<Theme, string> = {
  paper: PAPER,
  fairytale: "#dfe8fb",
  scifi: SPACE,
  comic: "#000",
  blueprint: "#0c0c0d",
};

/** No movement: the old page fades to the new world's colour, the new page fades in. */
export function fadeCurtain(theme: Theme): Curtain {
  return {
    cover: 170,
    hold: 0,
    reveal: 230,
    paint({ g, w, h, phase, p }) {
      g.globalAlpha = phase === "cover" ? p : phase === "reveal" ? 1 - p : 1;
      g.fillStyle = GROUND[theme];
      g.fillRect(0, 0, w, h);
    },
  };
}

export const CURTAINS: Record<Theme, Curtain> = { paper, fairytale, scifi, comic, blueprint };
