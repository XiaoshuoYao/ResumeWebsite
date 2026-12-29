import * as THREE from "three";

/**
 * Shared numbers and helpers of the desk (see scene.ts).
 *
 * Units are centimetres. y is up, the desk is y = 0 and north (-z) is the top
 * of the screen.
 */

export const DEG = Math.PI / 180;
export const FOV = 28;

export const PAPER = new THREE.Color(0xfdfdfb);
/** the same sheet as the page paints it: display values, for mixing after the output transform */
export const PAPER_OUT = new THREE.Vector3(0xfd / 255, 0xfd / 255, 0xfb / 255);

/* the projector's envelope: the layout, the capture zone and the camera are built on these */
export const BODY_W = 12;
export const BODY_L = 14;
export const BODY_H = 6.3;
export const FOOT = 0.6;
export const TOP = FOOT + BODY_H;
export const LENS_R = 2.05;
export const LENS_L = 4.6;
/** the lens axis. A slide in the gate has its window's middle on it, and is upside down (the lens turns the picture
 * over): its middle is then 3 mm above the axis, and its upper edge just under the face plate. It is all the way in. */
export const LENS_Y = FOOT + 3.1;
/** the slot, from the body centre (north is -z): between the lamp at the back and the lens */
export const GATE_Z = -1.9;
export const SLOT_W = 6;
export const SLOT_D = 0.7;

/** the sheet curves up into the wall with this radius */
export const SWEEP_R = 7;

/** a 35 mm mount is 50 x 50 mm, its window 36 x 24 mm and a little above the middle */
export const S = 5;
export const S_T = 0.16;
export const WIN_W = 3.6;
export const WIN_H = 2.4;
export const WIN_Z = -0.3;
/** where a slide's middle is when it is home */
export const HOME_Y = LENS_Y - WIN_Z;

/**
 * The light: a window high up to the north, a little to the west. A point h
 * above the sheet throws its shadow h * SHIFT down the screen and a little to
 * the right, and the shadow's edge is h * PENUMBRA soft (each side).
 */
export const SHIFT = new THREE.Vector2(0.22, 0.52);
export const PENUMBRA = 0.085;
export const SUN_DIR = new THREE.Vector3(-SHIFT.x, 1, -SHIFT.y).normalize();

/* ------------------------------ easing ------------------------------ */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const span = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const outCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const inQuad = (t: number) => t * t;
export const angleDelta = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
export const angleLerp = (a: number, b: number, t: number) => a + angleDelta(a, b) * t;

/* ------------------------------ springs ------------------------------ */

export interface Spring {
  x: number;
  v: number;
}

/**
 * One step of a damped spring toward `to`, in closed form: it holds at any dt
 * (the frame loop caps dt at 50 ms, and a resize steps with dt = 0).
 * `omega` is the undamped angular frequency, `zeta` the damping ratio (<= 1).
 */
export function springTo(s: Spring, to: number, omega: number, zeta: number, dt: number) {
  if (dt <= 0) return;
  const x0 = s.x - to;
  const v0 = s.v;
  if (zeta < 0.999) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * omega * dt);
    const c = Math.cos(wd * dt);
    const sn = Math.sin(wd * dt);
    const b = (v0 + zeta * omega * x0) / wd;
    s.x = to + e * (x0 * c + b * sn);
    s.v = e * ((b * wd - x0 * zeta * omega) * c - (x0 * wd + b * zeta * omega) * sn);
  } else {
    const e = Math.exp(-omega * dt);
    const b = v0 + omega * x0;
    s.x = to + e * (x0 + b * dt);
    s.v = e * (v0 - omega * b * dt);
  }
}

/** a spring that has arrived is put exactly on its target, so the scene can stop drawing */
export function springRest(s: Spring, to: number, eps = 1e-3) {
  if (Math.abs(s.x - to) < eps && Math.abs(s.v) < eps * 20) {
    const moved = s.x !== to || s.v !== 0;
    s.x = to;
    s.v = 0;
    return !moved;
  }
  return false;
}

/* ------------------------------ materials ------------------------------ */

/**
 * Until `dev` reaches 1 the material is still part of the blank sheet: it is
 * drawn in paper colour and comes out of it. The mix is done on the finished
 * colour (after tone mapping and the output transform), so an undeveloped
 * object is the page's own paper, exactly.
 */
export function ink<M extends THREE.Material>(m: M, dev: { value: number }): M {
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDev = dev;
    shader.uniforms.uPaperOut = { value: PAPER_OUT };
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform float uDev;\nuniform vec3 uPaperOut;\nvoid main() {")
      .replace(
        "#include <colorspace_fragment>",
        "#include <colorspace_fragment>\ngl_FragColor.rgb = mix(uPaperOut, gl_FragColor.rgb, uDev);"
      );
  };
  return m;
}

/* ------------------------------ 2D boxes ------------------------------ */

export interface Box2 {
  x: number;
  z: number;
  /** half extents */
  hx: number;
  hz: number;
  yaw: number;
}

/** The space between two boxes along their best separating axis: negative when they overlap. */
export function gapTo(a: Box2, b: Box2) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const ca = Math.cos(a.yaw);
  const sa = Math.sin(a.yaw);
  const cb = Math.cos(b.yaw);
  const sb = Math.sin(b.yaw);
  let gap = -Infinity;
  for (const [ax, az] of [
    [ca, -sa],
    [sa, ca],
    [cb, -sb],
    [sb, cb],
  ]) {
    const ra = a.hx * Math.abs(ax * ca - az * sa) + a.hz * Math.abs(ax * sa + az * ca);
    const rb = b.hx * Math.abs(ax * cb - az * sb) + b.hz * Math.abs(ax * sb + az * cb);
    gap = Math.max(gap, Math.abs(dx * ax + dz * az) - ra - rb);
  }
  return gap;
}

export interface Push {
  x: number;
  z: number;
  depth: number;
}

/**
 * The ways box `a` can move to stop overlapping box `b`, one along each
 * separating axis, the shortest first; null when they are apart. Each vector
 * points from b towards a.
 */
export function pushWays(a: Box2, b: Box2): Push[] | null {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const ca = Math.cos(a.yaw);
  const sa = Math.sin(a.yaw);
  const cb = Math.cos(b.yaw);
  const sb = Math.sin(b.yaw);
  // three.js turns +x towards -z for a positive yaw
  const axes = [
    [ca, -sa],
    [sa, ca],
    [cb, -sb],
    [sb, cb],
  ];
  const ways: Push[] = [];
  for (const [ax, az] of axes) {
    const ra = a.hx * Math.abs(ax * ca - az * sa) + a.hz * Math.abs(ax * sa + az * ca);
    const rb = b.hx * Math.abs(ax * cb - az * sb) + b.hz * Math.abs(ax * sb + az * cb);
    const d = dx * ax + dz * az;
    const over = ra + rb - Math.abs(d);
    if (over <= 0) return null;
    const sgn = d < 0 ? -1 : 1;
    ways.push({ x: ax * sgn, z: az * sgn, depth: over });
  }
  return ways.sort((p, q) => p.depth - q.depth);
}

/**
 * How far box `a` must move to stop overlapping box `b` (separating axes), or
 * null when they are apart. The vector points from b towards a.
 */
export function pushOut(a: Box2, b: Box2): Push | null {
  return pushWays(a, b)?.[0] ?? null;
}
