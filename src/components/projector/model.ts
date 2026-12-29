import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { BODY_H, BODY_L, BODY_W, FOOT, GATE_Z, LENS_L, LENS_R, LENS_Y, SLOT_D, SLOT_W, TOP, ink } from "./kit";

/**
 * The projector as an object: a white shell, a face plate set into its top
 * with real openings (the slide well, the lamp house's vents, the focusing
 * dial, the switch), the lens, the cable. Everything stays inside the
 * envelope in kit.ts; the origin is the body's centre on the desk.
 *
 * It is seen from straight above, so the top is where the detail goes.
 */

const SANS = `"Helvetica Neue", Helvetica, Arial, "PingFang SC", sans-serif`;
export const ACCENT = 0xf0641e;

/* the face plate, in desk coordinates (x to the right, z towards the viewer) */
const PLATE_W = 10.376;
const PLATE_L = 12.376;
const PLATE_DROP = 0.3; // it sits in the shell, at the foot of the rim's inner slope
const RIM = 0.3; // how far the shell's edges are rounded over
export const PLATE_Y = TOP - PLATE_DROP;
export const WELL = { x: 0, z: GATE_Z, w: 7.3, l: 1.7, r: 0.3 };
export const VENTS = { x: -0.75, z0: 1.35, pitch: 0.62, n: 8, w: 6.3, l: 0.27 };
const DIAL = { x: 3.5, z: -4.5, r: 1.24 };
const SWITCH = { x: 4.05, z: 4.4, w: 1.0, l: 1.76 };
const LED = { x: 4.05, z: 2.65, r: 0.17 };
const SCREW_R = 0.19;
const SCREWS = [
  [-4.72, -5.72],
  [4.72, -5.72],
  [-4.72, 5.72],
  [4.72, 5.72],
];

export interface ProjectorModel {
  group: THREE.Group;
  /** turns as the picture is brought into focus */
  dial: THREE.Object3D;
  ring: THREE.Object3D;
  /** tips over when the lamp is switched on */
  rocker: THREE.Object3D;
  /** the lamp seen through the vents and the lens */
  lamp: THREE.MeshBasicMaterial;
  /** light in the slot */
  gate: THREE.MeshBasicMaterial;
  led: THREE.MeshBasicMaterial;
  /** glare over the vents, at the lens and on the lamp */
  flare: { vents: THREE.MeshBasicMaterial; lens: THREE.SpriteMaterial; led: THREE.SpriteMaterial };
  /** the cable's path on the desk, for its shadow */
  cable: THREE.CatmullRomCurve3;
  cableR: number;
  dispose: () => void;
}

function roundRect<T extends THREE.Path>(p: T, cx: number, cy: number, w: number, h: number, r: number): T {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  p.moveTo(x0 + r, y0);
  p.lineTo(x1 - r, y0);
  p.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0, false);
  p.lineTo(x1, y1 - r);
  p.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2, false);
  p.lineTo(x0 + r, y1);
  p.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, false);
  p.lineTo(x0, y0 + r);
  p.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return p;
}
const circle = (cx: number, cy: number, r: number) => new THREE.Path().absarc(cx, cy, r, 0, Math.PI * 2, false);

/**
 * A plate cut from a shape drawn as seen from above (shape y is north), `t`
 * thick with its edges broken by `bevel`; its top face ends up at y = 0.
 */
function slab(shape: THREE.Shape, t: number, bevel: number, segments = 3, curve = 14) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: t - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: segments,
    curveSegments: curve,
  });
  g.translate(0, 0, -(t - bevel));
  g.rotateX(-Math.PI / 2);
  return g;
}

/** a cylinder with teeth cut along it, for the rings fingers turn */
function knurled(r: number, len: number, teeth: number, depth: number) {
  const g = new THREE.CylinderGeometry(r, r, len, teeth * 2, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const rad = Math.hypot(x, z);
    if (rad < r * 0.5) continue;
    const k = Math.round((Math.atan2(z, x) / (Math.PI * 2)) * teeth * 2);
    const to = r + (((k % 2) + 2) % 2 === 0 ? depth : -depth);
    p.setX(i, (x / rad) * to);
    p.setZ(i, (z / rad) * to);
  }
  return g;
}

function radial(stops: [number, string][], size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    stops.forEach(([at, col]) => grad.addColorStop(at, col));
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** everything printed on the face plate, and the shade its openings leave on it */
function paintPlate(aniso: number) {
  const K = 100; // px per cm
  const c = document.createElement("canvas");
  c.width = Math.round(PLATE_W * K);
  c.height = Math.round(PLATE_L * K);
  const g = c.getContext("2d");
  const X = (x: number) => (x + PLATE_W / 2) * K;
  const Z = (z: number) => (z + PLATE_L / 2) * K;
  if (g) {
    g.fillStyle = "#d9d7d1";
    g.fillRect(0, 0, c.width, c.height);
    // not one flat tone: a little lighter towards the window
    const wash = g.createLinearGradient(0, 0, c.width * 0.5, c.height);
    wash.addColorStop(0, "rgba(255, 255, 255, 0.07)");
    wash.addColorStop(1, "rgba(0, 0, 0, 0.05)");
    g.fillStyle = wash;
    g.fillRect(0, 0, c.width, c.height);

    // the rim stands over it: its shade along the top and the left
    g.save();
    g.shadowColor = "rgba(34, 30, 26, 0.55)";
    g.shadowBlur = 0.13 * K;
    g.shadowOffsetX = 0.075 * K;
    g.shadowOffsetY = 0.17 * K;
    g.strokeStyle = "#000";
    g.lineWidth = 60;
    g.beginPath();
    if (typeof g.roundRect === "function") g.roundRect(-30, -30, c.width + 60, c.height + 60, 0.57 * K + 30);
    else g.rect(-30, -30, c.width + 60, c.height + 60);
    g.stroke();
    g.restore();

    // the openings hold a little of the room's light back around them
    const hole = (draw: () => void, blur: number, alpha: number) => {
      g.save();
      g.shadowColor = `rgba(30, 28, 26, ${alpha})`;
      g.shadowBlur = blur;
      g.fillStyle = "#3a3a3c";
      g.beginPath();
      draw();
      g.fill();
      g.restore();
    };
    const rr = (x: number, z: number, w: number, l: number, r: number) => {
      if (typeof g.roundRect === "function") g.roundRect(X(x - w / 2), Z(z - l / 2), w * K, l * K, r * K);
      else g.rect(X(x - w / 2), Z(z - l / 2), w * K, l * K);
    };
    hole(() => rr(WELL.x, WELL.z, WELL.w, WELL.l, WELL.r), 26, 0.5);
    for (let i = 0; i < VENTS.n; i++) hole(() => rr(VENTS.x, VENTS.z0 + i * VENTS.pitch, VENTS.w, VENTS.l, 0.13), 9, 0.34);
    hole(() => g.arc(X(DIAL.x), Z(DIAL.z), DIAL.r * K, 0, Math.PI * 2), 22, 0.5);
    hole(() => rr(SWITCH.x, SWITCH.z, SWITCH.w, SWITCH.l, 0.2), 16, 0.45);
    hole(() => g.arc(X(LED.x), Z(LED.z), LED.r * K, 0, Math.PI * 2), 8, 0.4);

    // print
    const INK = "#5b5b61";
    const FAINT = "#8d8d92";
    const caps = (text: string, x: number, z: number, px: number, align: CanvasTextAlign = "left", colour = FAINT) => {
      g.font = `600 ${px}px ${SANS}`;
      g.fillStyle = colour;
      g.textAlign = align;
      g.textBaseline = "alphabetic";
      const spaced = g as CanvasRenderingContext2D & { letterSpacing?: string };
      if ("letterSpacing" in spaced) spaced.letterSpacing = `${(px * 0.16).toFixed(1)}px`;
      g.fillText(text, X(x), Z(z));
      if ("letterSpacing" in spaced) spaced.letterSpacing = "0px";
    };

    g.font = `700 74px ${SANS}`;
    g.fillStyle = INK;
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    g.fillText("yao", X(-4.5), Z(-4.72));
    caps("P 35", -4.44, -4.12, 23, "left", INK);
    caps("SLIDE PROJECTOR", -3.44, -4.12, 19);

    // the slide goes in here, upside down: its thumb spot is then on the right
    caps("35 MM", WELL.x - WELL.w / 2 + 0.06, WELL.z - WELL.l / 2 - 0.2, 19);
    g.fillStyle = FAINT;
    g.beginPath();
    const ax = X(WELL.x - WELL.w / 2 + 1.34);
    const az = Z(WELL.z - WELL.l / 2 - 0.32);
    g.moveTo(ax - 9, az - 7);
    g.lineTo(ax + 9, az - 7);
    g.lineTo(ax, az + 7);
    g.closePath();
    g.fill();
    g.fillStyle = `#${ACCENT.toString(16)}`;
    g.beginPath();
    g.arc(X(WELL.x + WELL.w / 2 - 0.16), Z(WELL.z + WELL.l / 2 + 0.3), 0.115 * K, 0, Math.PI * 2);
    g.fill();

    // the dial's scale
    g.strokeStyle = FAINT;
    g.lineCap = "round";
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5;
      const long = i % 5 === 0;
      g.lineWidth = long ? 3 : 2;
      g.beginPath();
      g.moveTo(X(DIAL.x) + Math.cos(a) * (DIAL.r + 0.14) * K, Z(DIAL.z) + Math.sin(a) * (DIAL.r + 0.14) * K);
      g.lineTo(X(DIAL.x) + Math.cos(a) * (DIAL.r + (long ? 0.34 : 0.26)) * K, Z(DIAL.z) + Math.sin(a) * (DIAL.r + (long ? 0.34 : 0.26)) * K);
      g.stroke();
    }
    caps("FOCUS", DIAL.x - DIAL.r - 0.52, DIAL.z + 0.09, 19, "right");

    caps("I", SWITCH.x, SWITCH.z - SWITCH.l / 2 - 0.22, 20, "center");
    caps("O", SWITCH.x, SWITCH.z + SWITCH.l / 2 + 0.42, 20, "center");
    caps("LAMP", LED.x - 0.42, LED.z + 0.09, 19, "right");

    caps("150 W", VENTS.x - VENTS.w / 2 + 0.04, VENTS.z0 - 0.5, 19);
    caps("MADE ON PAPER", VENTS.x + VENTS.w / 2 - 0.04, VENTS.z0 - 0.5, 19, "right");

    // countersunk screws: the shade in their seats
    for (const [sx, sz] of SCREWS) hole(() => g.arc(X(sx), Z(sz), SCREW_R * K, 0, Math.PI * 2), 7, 0.4);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  // the lid's uv are its own centimetres
  t.repeat.set(1 / PLATE_W, 1 / PLATE_L);
  t.offset.set(0.5, 0.5);
  return t;
}

/** what is engraved on the lens barrel, laid out around it (the canvas is turned half round: see the note below) */
function paintBarrel(aniso: number) {
  const K = 100;
  const round = Math.PI * 2 * LENS_R;
  const c = document.createElement("canvas");
  c.width = Math.round(round * K);
  c.height = Math.round(LENS_L * K);
  const g = c.getContext("2d");
  if (g) {
    g.fillStyle = "#222226";
    g.fillRect(0, 0, c.width, c.height);
    // u = 0.5 is the top of the barrel; there, canvas right is the viewer's left and canvas down is north
    g.translate(c.width / 2, 0);
    g.rotate(Math.PI);
    // from here: x to the viewer's right (cm * K), y towards the viewer, measured from the lens's tip... negative
    const south = (cm: number) => -(LENS_L - cm) * K; // cm from the tip, towards the body
    g.fillStyle = "#d8d8da";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `600 27px ${SANS}`;
    g.fillText("85 mm   1 : 2.8", 0, south(3.12));
    // the distance scale against the focusing ring, and the line it is read at
    g.font = `600 18px ${SANS}`;
    const marks = ["2", "3", "5", "10", "\u221e"];
    marks.forEach((m, i) => g.fillText(m, (i - 2) * 48, south(2.09)));
    g.fillStyle = `#${ACCENT.toString(16)}`;
    g.fillRect(-2.5, south(2.26), 5, 30);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

/** the turned face of the dial: light and dark quarters that stay put while it turns */
function paintDial() {
  const N = 256;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  if (g) {
    g.fillStyle = "#d4d4d7";
    g.fillRect(0, 0, N, N);
    if (typeof g.createConicGradient === "function") {
      const grad = g.createConicGradient(-0.9, N / 2, N / 2);
      const tones = ["#f6f6f7", "#a9a9ae", "#eeeef0", "#9d9da2", "#f6f6f7", "#b0b0b5", "#ececee", "#a2a2a7", "#f6f6f7"];
      tones.forEach((tone, i) => grad.addColorStop(i / (tones.length - 1), tone));
      g.fillStyle = grad;
      g.fillRect(0, 0, N, N);
    }
    g.strokeStyle = "rgba(0, 0, 0, 0.05)";
    g.lineWidth = 1;
    for (let r = 6; r < N / 2; r += 5) {
      g.beginPath();
      g.arc(N / 2, N / 2, r, 0, Math.PI * 2);
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildProjector(dev: { value: number }, aniso: number): ProjectorModel {
  const group = new THREE.Group();
  const textures: THREE.Texture[] = [];
  const keep = <T extends THREE.Texture>(t: T) => {
    textures.push(t);
    return t;
  };
  const std = (o: THREE.MeshStandardMaterialParameters) => ink(new THREE.MeshStandardMaterial(o), dev);
  const basic = (o: THREE.MeshBasicMaterialParameters) => ink(new THREE.MeshBasicMaterial({ toneMapped: false, ...o }), dev);

  const shellMat = std({ color: 0xf0ede6, roughness: 0.56, vertexColors: true });
  const flangeMat = std({ color: 0xf0ede6, roughness: 0.56 });
  const plateMat = std({ map: keep(paintPlate(aniso)), roughness: 0.5 });
  // the walls of its openings: in their own shade
  const plateEdge = std({ color: 0x3a3a3c, roughness: 0.6 });
  const anodized = std({ color: 0x202023, roughness: 0.46, metalness: 0.55 });
  const satin = std({ color: 0x303034, roughness: 0.62 });
  const knurl = std({ color: 0x2b2b2f, roughness: 0.5, metalness: 0.6, flatShading: true });
  const rubber = std({ color: 0x1b1b1d, roughness: 0.92 });
  const alu = std({ color: 0xd9d9dc, roughness: 0.3, metalness: 1, flatShading: true });
  const chrome = std({ color: 0xffffff, roughness: 0.14, metalness: 1 });
  const orange = std({ color: ACCENT, roughness: 0.42 });
  const pit = basic({ color: 0x0b0b0d });
  const lamp = basic({ color: 0x1d1d21, map: keep(radial([[0, "#ffffff"], [0.55, "#d9d9d9"], [1, "#8a8a8a"]])) });
  // the slot's light is brightest in the middle
  const glow = document.createElement("canvas");
  glow.width = 64;
  glow.height = 4;
  const gg = glow.getContext("2d");
  if (gg) {
    const grad = gg.createLinearGradient(0, 0, 64, 0);
    grad.addColorStop(0, "#6a6a6a");
    grad.addColorStop(0.5, "#ffffff");
    grad.addColorStop(1, "#6a6a6a");
    gg.fillStyle = grad;
    gg.fillRect(0, 0, 64, 4);
  }
  const glowTex = keep(new THREE.CanvasTexture(glow));
  glowTex.colorSpace = THREE.SRGBColorSpace;
  const gate = basic({ color: 0x050506, map: glowTex });
  const led = basic({ color: 0x3a2a24 });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0, shadow = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = shadow;
    group.add(m);
    return m;
  };

  /* ---- the shell: a tub with a rim, the face plate set into it ---- */

  const rim = roundRect(new THREE.Shape(), 0, 0, BODY_W, BODY_L, 1.15);
  rim.holes.push(roundRect(new THREE.Path(), 0, 0, PLATE_W + 0.024, PLATE_L + 0.024, 0.585));
  const shellGeo = slab(rim, BODY_H, RIM, 6, 18);
  {
    // the room's light does not get down between the walls and the sheet: darker towards the foot
    const pos = shellGeo.attributes.position;
    const tone = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = Math.min(1, Math.max(0, (pos.getY(i) + BODY_H) / 3.6));
      tone[i * 3] = tone[i * 3 + 1] = tone[i * 3 + 2] = 0.6 + 0.4 * t * t * (3 - 2 * t);
    }
    shellGeo.setAttribute("color", new THREE.BufferAttribute(tone, 3));
  }
  add(shellGeo, shellMat, 0, TOP, 0);
  // what shows in the hairline between shell and plate: shade, not the dark inside
  const seam = roundRect(new THREE.Shape(), 0, 0, PLATE_W + 0.3, PLATE_L + 0.3, 0.7);
  seam.holes.push(roundRect(new THREE.Path(), 0, 0, PLATE_W - 0.3, PLATE_L - 0.3, 0.42));
  const seamGeo = new THREE.ShapeGeometry(seam, 10).rotateX(-Math.PI / 2);
  add(seamGeo, basic({ color: 0x8a8781 }), 0, PLATE_Y - 0.24, 0, false);

  const plate = roundRect(new THREE.Shape(), 0, 0, PLATE_W, PLATE_L, 0.57);
  plate.holes.push(roundRect(new THREE.Path(), WELL.x, -WELL.z, WELL.w, WELL.l, WELL.r));
  for (let i = 0; i < VENTS.n; i++) {
    plate.holes.push(roundRect(new THREE.Path(), VENTS.x, -(VENTS.z0 + i * VENTS.pitch), VENTS.w, VENTS.l, 0.13));
  }
  plate.holes.push(circle(DIAL.x, -DIAL.z, DIAL.r));
  plate.holes.push(roundRect(new THREE.Path(), SWITCH.x, -SWITCH.z, SWITCH.w, SWITCH.l, 0.2));
  plate.holes.push(circle(LED.x, -LED.z, LED.r));
  for (const [sx, sz] of SCREWS) plate.holes.push(circle(sx, -sz, SCREW_R));
  add(slab(plate, 0.4, 0.035, 2, 12), [plateMat, plateEdge], 0, PLATE_Y, 0);

  // what is under the plate where nothing else is: dark
  const floor = new THREE.PlaneGeometry(PLATE_W - 0.4, PLATE_L - 0.4).rotateX(-Math.PI / 2);
  add(floor, pit, 0, PLATE_Y - 1.5, 0, false);

  // the screws that hold the plate, each with its slot turned its own way
  const screwGeo = new THREE.CylinderGeometry(SCREW_R - 0.015, SCREW_R - 0.015, 0.1, 24);
  const slotGeo = new THREE.BoxGeometry(SCREW_R * 1.7, 0.012, 0.05);
  const slotMat = basic({ color: 0x4a4a4e });
  SCREWS.forEach(([sx, sz], i) => {
    add(screwGeo, chrome, sx, PLATE_Y - 0.085, sz).castShadow = false;
    add(slotGeo, slotMat, sx, PLATE_Y - 0.03, sz, false).rotation.y = 0.5 + i * 1.9;
  });

  /* ---- the slide well: a dark funnel down to the slot ---- */

  const funnel = roundRect(new THREE.Shape(), 0, 0, WELL.w - 0.04, WELL.l - 0.04, WELL.r - 0.02);
  funnel.holes.push(roundRect(new THREE.Path(), 0, 0, SLOT_W + 0.2, SLOT_D + 0.04, 0.1));
  add(slab(funnel, 0.55, 0.11, 3, 10), satin, WELL.x, PLATE_Y - 0.12, WELL.z);
  // a polished frame around the well
  const bezel = roundRect(new THREE.Shape(), 0, 0, WELL.w + 0.36, WELL.l + 0.36, WELL.r + 0.18);
  bezel.holes.push(roundRect(new THREE.Path(), 0, 0, WELL.w - 0.02, WELL.l - 0.02, WELL.r - 0.01));
  add(slab(bezel, 0.12, 0.04, 3, 12), chrome, WELL.x, PLATE_Y + 0.07, WELL.z);
  // light in the slot, once the lamp is on
  add(new THREE.PlaneGeometry(SLOT_W + 0.1, SLOT_D).rotateX(-Math.PI / 2), gate, WELL.x, PLATE_Y - 0.6, WELL.z, false);
  // the springs that hold the slide
  const tab = new RoundedBoxGeometry(0.2, 0.14, 0.52, 2, 0.05);
  for (const sx of [-1, 1]) add(tab, chrome, WELL.x + sx * (SLOT_W / 2 + 0.3), PLATE_Y - 0.1, WELL.z);

  /* ---- the lamp house under the vents ---- */

  const ventsZ = VENTS.z0 + ((VENTS.n - 1) * VENTS.pitch) / 2;
  add(new THREE.PlaneGeometry(VENTS.w + 0.5, VENTS.n * VENTS.pitch + 0.6).rotateX(-Math.PI / 2), lamp, VENTS.x, PLATE_Y - 0.9, ventsZ, false);

  /* ---- the focusing dial ---- */

  const dial = new THREE.Group();
  dial.position.set(DIAL.x, 0, DIAL.z);
  group.add(dial);
  const DIAL_TOP = PLATE_Y + 0.56;
  const dialRim = new THREE.Mesh(knurled(DIAL.r - 0.14, 0.76, 30, 0.028), alu);
  dialRim.position.y = DIAL_TOP - 0.38;
  dialRim.castShadow = dialRim.receiveShadow = true;
  dial.add(dialRim);
  const mark = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.02, 0.5), ink(new THREE.MeshBasicMaterial({ color: 0x2a2a2e }), dev));
  mark.position.set(0, DIAL_TOP + 0.034, -(DIAL.r - 0.62));
  dial.add(mark);
  const dialFace = std({ map: keep(paintDial()), roughness: 0.34, metalness: 0.85 });
  const face = add(new THREE.CylinderGeometry(DIAL.r - 0.24, DIAL.r - 0.2, 0.05, 48), dialFace, DIAL.x, DIAL_TOP, DIAL.z);
  face.castShadow = false;

  /* ---- the switch and its lamp ---- */

  const rocker = new THREE.Mesh(new RoundedBoxGeometry(SWITCH.w - 0.16, 0.46, SWITCH.l - 0.16, 3, 0.13), orange);
  rocker.position.set(SWITCH.x, PLATE_Y - 0.03, SWITCH.z);
  rocker.castShadow = rocker.receiveShadow = true;
  group.add(rocker);
  add(new THREE.CylinderGeometry(LED.r - 0.03, LED.r - 0.03, 0.2, 20), led, LED.x, PLATE_Y - 0.07, LED.z, false);

  /* ---- the lens ---- */

  const along = (m: THREE.Mesh) => {
    m.rotation.x = Math.PI / 2;
    return m;
  };
  const front = -BODY_L / 2;
  along(add(new THREE.CylinderGeometry(LENS_R + 0.62, LENS_R + 0.62, 0.5, 56), flangeMat, 0, LENS_Y, front - 0.2));
  const barrelMat = std({ map: keep(paintBarrel(aniso)), roughness: 0.42, metalness: 0.5 });
  along(add(new THREE.CylinderGeometry(LENS_R, LENS_R, LENS_L, 72, 1, true), barrelMat, 0, LENS_Y, front - LENS_L / 2 + 0.3));
  const ring = along(add(knurled(LENS_R + 0.2, 1.3, 46, 0.04), knurl, 0, LENS_Y, front - LENS_L + 1.35));
  along(add(new THREE.CylinderGeometry(LENS_R + 0.02, LENS_R + 0.02, 0.07, 72), chrome, 0, LENS_Y, front - LENS_L + 2.15));
  along(add(new THREE.CylinderGeometry(LENS_R + 0.1, LENS_R + 0.06, 0.3, 72), anodized, 0, LENS_Y, front - LENS_L + 0.42));
  const glass = add(new THREE.CircleGeometry(LENS_R * 0.84, 48), lamp, 0, LENS_Y, front - LENS_L + 0.29, false);
  glass.rotation.y = Math.PI;

  /* ---- feet, and the cable out of the back ---- */

  const footGeo = new THREE.CylinderGeometry(0.55, 0.6, FOOT, 16);
  for (const [fx, fz] of [[-4.4, -5.4], [4.4, -5.4], [-4.4, 5.4], [4.4, 5.4]]) add(footGeo, rubber, fx, FOOT / 2, fz);

  const back = BODY_L / 2;
  const boot = add(new THREE.CylinderGeometry(0.26, 0.38, 0.8, 20), rubber, 2.7, FOOT + 1.5, back + 0.3);
  boot.rotation.x = Math.PI / 2 + 0.35;
  const cableR = 0.15;
  const lie = cableR + 0.01;
  const cable = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(2.7, FOOT + 1.6, back - 0.1),
      new THREE.Vector3(2.7, FOOT + 1.2, back + 0.7),
      new THREE.Vector3(2.95, lie + 0.2, back + 1.9),
      new THREE.Vector3(4.3, lie, back + 2.95),
      new THREE.Vector3(7.2, lie, back + 3.1),
      new THREE.Vector3(11.5, lie, back + 2.4),
      new THREE.Vector3(17, lie, back + 2.9),
      new THREE.Vector3(70, lie, back + 1.6),
    ],
    false,
    "centripetal"
  );
  add(new THREE.TubeGeometry(cable, 180, cableR, 10), std({ color: 0x2a2a2d, roughness: 0.7 }));

  /* ---- glare: no bloom pass, so the light is painted on ---- */

  const soft = keep(radial([[0, "rgba(255,255,255,1)"], [0.3, "rgba(255,255,255,0.42)"], [0.65, "rgba(255,255,255,0.1)"], [1, "rgba(255,255,255,0)"]]));
  const ventsFlare = new THREE.MeshBasicMaterial({
    map: soft,
    color: 0xffc98a,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const vf = new THREE.Mesh(new THREE.PlaneGeometry(VENTS.w + 5, VENTS.n * VENTS.pitch + 5).rotateX(-Math.PI / 2), ventsFlare);
  vf.position.set(VENTS.x, TOP + 0.04, ventsZ);
  vf.renderOrder = 4;
  group.add(vf);
  const sprite = (colour: number, size: number, x: number, y: number, z: number) => {
    const m = new THREE.SpriteMaterial({
      map: soft,
      color: colour,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const s = new THREE.Sprite(m);
    s.scale.setScalar(size);
    s.position.set(x, y, z);
    s.renderOrder = 4;
    group.add(s);
    return m;
  };
  const lensFlare = sprite(0xfff1d6, 11, 0, LENS_Y, front - LENS_L);
  const ledFlare = sprite(0xffa25a, 1.5, LED.x, PLATE_Y + 0.12, LED.z);

  return {
    group,
    dial,
    ring,
    rocker,
    lamp,
    gate,
    led,
    flare: { vents: ventsFlare, lens: lensFlare, led: ledFlare },
    cable,
    cableR,
    dispose: () => textures.forEach((t) => t.dispose()),
  };
}
