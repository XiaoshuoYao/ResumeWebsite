import * as THREE from "three";
import { DEG, FOV, GATE_Z, S, SWEEP_R, WIN_H, WIN_W, clamp01, lerp, smooth } from "./kit";
import { PLATE_Y } from "./model";

/**
 * Where the camera stands, and what is where on the screen because of it.
 *
 * There are three places: straight above the desk; behind the projector and
 * level with it, the slot at the bottom of the view and the picture on the
 * wall above it; and in front of the picture, which then fills the view. The
 * camera never tilts at the wall: it is level and its lens is shifted, as an
 * architect's camera is, so the picture stays a true rectangle.
 */

/** how high over the plate a slide's lower edge waits before it goes in */
export const GAP = 0.18;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const v = new THREE.Vector3();

export class View {
  /** the level view: px per cm at the slot */
  gs = 30;
  /** cm on the wall per cm of film */
  m = 13;
  /** upright pages: the screen is taller than it is wide */
  tall = false;
  /** the picture's middle on the wall */
  readonly pic = new THREE.Vector3();
  /** the slot's middle, at the face plate */
  readonly gate = new THREE.Vector3();
  /** px per cm of film at the last `frame` */
  now = 100;

  private w = 1;
  private h = 1;
  private ratio = 1;
  /** focal length in px */
  private f = 1000;
  private top = 80;
  private reach = 50;
  private phi = 0;
  private from = new THREE.Vector2();
  private to = new THREE.Vector2();
  private area: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private raw = new THREE.Vector2();

  layout(o: { w: number; h: number; ratio: number; proj: THREE.Vector2; top: number; wall: number }) {
    const { w, h } = o;
    this.w = w;
    this.h = h;
    this.ratio = o.ratio;
    this.top = o.top;
    this.tall = w < h * 0.9;
    const f = (this.f = h / 2 / Math.tan((FOV / 2) * DEG));
    const G = this.gate.set(o.proj.x, PLATE_Y, o.proj.y + GATE_Z);

    // level, behind the projector. The slot keeps its place across the screen (the hand is there) and sinks to the
    // bottom; a slide waiting over it just clears the picture on the wall
    const gs = (this.gs = Math.min((0.21 * h) / S, ((this.tall ? 0.78 : 0.5) * w) / 12));
    const dGate = f / gs;
    const ws = f / (dGate + G.z - o.wall);
    this.from.set((G.x / (o.top - G.y)) * f, (G.z / (o.top - G.y)) * f);
    const sx = w / 2 + this.from.x;
    const sy = h * (this.tall ? 0.74 : 0.73);
    const y0 = h * (this.tall ? 0.09 : 0.055);
    const y1 = sy - (GAP + S) * gs - h * 0.022;
    const pw = Math.min(2 * (Math.min(sx, w - sx) - Math.max(14, w * 0.02)), (y1 - y0) * (WIN_W / WIN_H));
    const ph = (pw * WIN_H) / WIN_W;
    const cy = (y0 + y1) / 2;
    // how high the camera is follows from that: the picture stands just clear of where the sheet curves up
    const foot = SWEEP_R + 2.5;
    const eye = Math.max(G.y + 4, (foot + (cy + ph / 2 - sy - G.y * gs) / ws) / (1 - gs / ws));
    const horizon = sy - (eye - G.y) * gs;
    this.pic.set(G.x, eye - (cy - horizon) / ws, o.wall + 0.05);
    this.m = ph / ws / WIN_H;
    this.reach = Math.hypot(eye - G.y, dGate);
    this.phi = Math.atan2(eye - G.y, dGate);
    this.to.set(sx - w / 2, sy - h / 2);

    // in front of the picture: what is left of the view beside the controls
    const side = this.tall ? 12 : Math.max(24, w * 0.035);
    const over = this.tall ? 60 : Math.max(20, h * 0.04);
    const under = this.tall ? 96 : 78;
    this.area = { x: side, y: over, w: Math.max(120, w - side * 2), h: Math.max(90, h - over - under) };
  }

  /**
   * How a window of film is seen from there: px per cm of film, and where it is
   * (px from the view's corner). Its edges are on whole device pixels, so film
   * drawn at that size is seen pixel for pixel.
   */
  shown(win: [number, number]) {
    const a = this.area;
    // one distance for all slides; only where both upright and lying ones are shown it steps closer for each
    const full = this.tall ? win : [WIN_W, WIN_H];
    const r = this.ratio;
    const s0 = Math.min(a.w / full[0], a.h / full[1]);
    const w = (Math.floor((win[0] * s0 * r) / 6) * 6) / r;
    const s = w / win[0];
    const h = win[1] * s;
    const x = Math.round((a.x + (a.w - w) / 2) * r) / r;
    const y = Math.round((a.y + (a.h - h) / 2) * r) / r;
    return { s, x, y, w, h };
  }

  /** a point as a camera at `at`, tipped by `pitch`, sees it: px from the middle of an unshifted view */
  private see(p: THREE.Vector3, at: THREE.Vector3, pitch: number) {
    const dy = p.y - at.y;
    const dz = p.z - at.z;
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    const depth = dy * s - dz * c;
    this.raw.set(((p.x - at.x) / depth) * this.f, (-(dy * c + dz * s) / depth) * this.f);
    return depth;
  }

  /**
   * `e`: 0 above the desk, 1 level behind the projector. `n`: from there (0) to
   * the picture (1), which is then shown at `s` px per cm of film around (cx, cy).
   */
  frame(cam: THREE.PerspectiveCamera, e: number, n: number, s: number, cx: number, cy: number) {
    const { w, h, gate: G, pic, f, raw } = this;
    const phi = lerp(Math.PI / 2, this.phi, e);
    const r = lerp(this.top - G.y, this.reach, e);
    const c = 1 - smooth(clamp01(e));
    v.set(G.x * (1 - c), G.y + r * Math.sin(phi), G.z * (1 - c) + r * Math.cos(phi));
    let pitch = -(Math.PI / 2) * (1 - e);
    this.see(G, v, pitch);
    let ox = raw.x - lerp(this.from.x, this.to.x, e);
    let oy = raw.y - lerp(this.from.y, this.to.y, e);
    const d0 = this.see(pic, v, pitch);
    const s0 = (this.m * f) / Math.max(d0, 1);
    this.now = s0;
    if (n > 0) {
      const x0 = raw.x - ox;
      const y0 = raw.y - oy;
      const k = s / s0;
      const sc = s0 * Math.pow(k, n);
      const t = Math.abs(k - 1) < 0.04 ? n : (sc - s0) / (s - s0);
      v.set(lerp(v.x, pic.x, n), lerp(v.y, pic.y, n), pic.z + (this.m * f) / sc);
      pitch *= 1 - n;
      this.see(pic, v, pitch);
      ox = raw.x - lerp(x0, cx - w / 2, t);
      oy = raw.y - lerp(y0, cy - h / 2, t);
      this.now = sc;
    }
    cam.position.copy(v);
    cam.rotation.set(pitch, 0, 0);
    if (e === 0 && n === 0) cam.clearViewOffset();
    else cam.setViewOffset(w, h, ox, oy, w, h);
    cam.updateMatrixWorld();
  }
}
