import * as THREE from "three";
import type { Deck } from "@/lib/deckTypes";
import type { Theme } from "@/lib/themes";
import { disposeObject, type SceneCtx, type SceneHandle } from "@/components/scenes/useThreeScene";
import { createDeskMaterial } from "./desk";
import { loadFaces, paintCover, stockOf, type FilmWords, type PageKind, type Stock } from "./film";
import {
  BODY_L,
  BODY_W,
  DEG,
  FOV,
  GATE_Z,
  HOME_Y,
  LENS_L,
  LENS_R,
  LENS_Y,
  PAPER,
  S,
  S_T,
  SUN_DIR,
  SWEEP_R,
  TOP,
  angleDelta,
  clamp01,
  gapTo,
  lerp,
  pushOut,
  pushWays,
  smooth,
  span,
  springTo,
  type Box2,
  type Spring,
} from "./kit";
import { createAir, createBeam, createDust, createPicture, lightThrough, type Seen } from "./light";
import { PLATE_Y, VENTS, WELL, buildProjector } from "./model";
import { Reel, toneOf } from "./reel";
import { buildSlide, paintMount, releaseSlideGeometry, type SlideParts } from "./slide";
import { GAP, View, type Rect } from "./view";

/**
 * The home page's slide projector, seen from above on the paper.
 *
 * Units are centimetres. y is up, the desk is y = 0 and north (-z) is the top
 * of the screen. The projector's lens points north, at a paper sweep far
 * beyond the top edge of the view: the sheet curves up into the wall the
 * pictures are thrown onto.
 *
 * The slides are things in the hand: they lift when taken, swing about the
 * point they are held by, lean into the motion, keep a little of it when let
 * go and push each other aside.
 *
 * Held over the slot, a slide stands up and the view goes level with it: now
 * the slot is at the bottom of the view and the wall behind it, with the empty
 * gate's light on it. The hand pushes the slide down; what the wall shows is
 * worked out from where the slide is (light.ts), so its shadow and then its
 * picture come up as it goes in. The last bit it falls home by itself. Let go
 * earlier, it sinks in; pulled away, the desk comes back.
 *
 * Once it is home the picture is brought into focus, the camera walks up to it
 * and the project is shown slide by slide, without leaving the page: what
 * comes next follows from below, pushed by a key, the wheel or a finger.
 *
 * The parts: kit.ts (numbers, springs), view.ts (the camera), desk.ts (the
 * sheet and the shadows on it), model.ts (the projector), slide.ts (a slide),
 * light.ts (what the lamp throws, beam, dust), film.ts (a project set as
 * slides), reel.ts (their film while they are shown).
 */

export interface DeskSlide {
  slug: string;
  /** its place on this page: "/#slug" */
  href: string;
  theme: Theme;
  /** "01" */
  index: string;
  /** short name written on the mount */
  label: string;
  /** full title, for the hit area */
  title: string;
  /** the picture on its first slide, or null */
  image: string | null;
  /** its colour, on the mount */
  tint: string;
}

/** what the page around the drawing needs to know while a project is shown */
export interface Stage {
  slide: number;
  /** on its way in, on the wall, on its way out */
  phase: "in" | "show" | "out";
  /** the picture fills the view */
  near: boolean;
  page: number;
  pages: { kind: PageKind; text: string; src?: string }[];
  /** where the page is, once the picture fills the view (host px) */
  rect: Rect;
}

/** what the projector can be asked to do */
export interface DeskApi {
  /** puts a slide in; `now`: the visitor came for it, so skip the desk */
  open: (slide: number, now?: boolean) => void;
  /** pages on or back; past the last one the slide comes out */
  turn: (by: number) => void;
  go: (page: number) => void;
  /** the film moved by hand: by this many px since it was taken; null = let go */
  pull: (dy: number | null) => void;
  /** takes the slide out again, whatever it is doing */
  leave: () => void;
  /** a player runs over the picture: the light behind it holds still, the machine is the player's */
  hush: (on: boolean) => void;
}

export interface DeskIO {
  slides: DeskSlide[];
  anchors: (HTMLAnchorElement | null)[];
  /** a project as slides, in the page's language */
  deck: (index: number) => Deck;
  words: () => FilmWords;
  /** calls back when that language changes; returns how to stop it */
  onDecks: (fn: () => void) => () => void;
  /** the hero's ink progress for the desk, 0..1 */
  develop: () => number;
  /** the text block on the stage; the desk keeps clear of it */
  text: () => HTMLElement | null;
  /** font-family of the site's handwriting face */
  hand: () => string;
  /** hands the projector over to the page; null when it is gone */
  bind: (api: DeskApi | null) => void;
  /** a project is being shown, or (null) the desk is back */
  stage: (stage: Stage | null) => void;
  /** next to a slide that waits to be pushed in (host px, left middle), or null */
  push: (at: { x: number; y: number } | null) => void;
  /** where the desk's hint goes (host px, top centre) */
  hint: (at: { x: number; y: number }) => void;
  /** slides can be picked up */
  ready: (on: boolean) => void;
  /** the slide the pointer or the keyboard is on (its title is shown under it), or -1 */
  caption: (index: number) => void;
  /** where that title goes (host px, top centre) */
  captionAt: (at: { x: number; y: number }) => void;
}

/* ------------------------------ numbers ------------------------------ */

const VENT = new THREE.Color(0x1d1d21);
const HOT = new THREE.Color(1, 0.8, 0.5);
const SLOT = new THREE.Color(0x050506);
/** the slot's own light, before the lamp is on */
const EMBER = new THREE.Color(1, 0.25, 0.03);
const LED_OFF = new THREE.Color(0x3a2a24);
const LED_ON = new THREE.Color(1, 0.48, 0.16);
/** the room's light on the things on the desk, and the window's */
const ENV = 1.15;
const SUN = 1.6;

const REST_Y = S_T / 2;
/** how high a slide is held, is pressed, and rises under the pointer */
const LIFT = 2.6;
const PRESS = 1.0;
const PEEK = 0.55;
/** a slide carried over the projector is raised by this much: it clears the top by a couple of centimetres */
const OVER_Y = TOP + 1.9 - LIFT;
/** it starts up this far (cm) before its edge reaches the projector */
const NEAR = 0.8;
/** how far a slide over the slot has already stood up */
const STAND = 0.6;
/** the slot takes hold of a slide this close to it (cm), and lets go this far away */
const SNAP_IN = 3.0;
const SNAP_OUT = 4.3;
/** how much of the pointer's speed turns a slide held off its centre */
const SWING = 0.5;
/** a finger rests this long on a slide before it is picked up (ms) */
const HOLD = 190;

/** from the lens to the wall */
const THROW = 100;

/* a slide at the gate: heights are its middle's, over where it sits when it is home */
/** its lower edge is level with the face plate */
const MOUTH = PLATE_Y + S / 2 - HOME_Y;
/** it waits over the slot */
const ABOVE = MOUTH + GAP;
/** pulled out this far, it is free to go back to the desk */
const CLEAR = ABOVE + 0.3;
/** this close to home the gate's springs take it the rest of the way */
const CLICK = 0.5;
/** pushed this far to the side (cm) or pulled this far up, it comes away from the slot again */
const AWAY_X = 4.2;
const AWAY_Y = 3.2;
/** it has to be held over the slot this long (ms), and no faster than this (cm/s): passing over it is not meant */
const DWELL = 60;
const PASSING = 48;

/** one slide follows the other through the gate this far behind (cm of film): the bare lamp shows between them */
const PITCH = 5.55;
/** the gate's opening, and what it is taller by for an upright slide */
const OPEN_W = 3.72;
const OPEN_ADD = 0.12;
const OPEN_H = 2.4 + OPEN_ADD;

/* desk compositions, in cm around the projector's body centre: [x, z, yaw].
 * The light comes from the top, a little from the left: the slides keep clear of the projector's shadow. */
const WIDE = {
  slides: [
    [-10.8, -6.8, -0.11],
    [-10.3, -0.3, 0.08],
    [-10.7, 6.2, -0.06],
    [11.5, -6.1, 0.12],
    [11.0, 0.4, -0.07],
    [11.4, 6.9, 0.09],
  ],
  box: { x0: -14.1, x1: 15.2, z0: -12.4, z1: 12.2 }, // down to the cable and the shadow, so the hint goes under them
};
const TALL = {
  slides: [
    [-6.2, 13.9, -0.08],
    [0.0, 14.4, 0.06],
    [6.2, 13.8, -0.05],
    [-6.1, 19.8, 0.09],
    [0.1, 19.4, -0.06],
    [6.3, 19.9, 0.08],
  ],
  box: { x0: -11.5, x1: 11.5, z0: -12.4, z1: 23.2 },
};

/** over the projector (relative to its body centre): a slide let go here goes in */
const onProjector = (x: number, z: number, m = 0) =>
  Math.abs(x) < BODY_W / 2 + 1.2 + m && z > -BODY_L / 2 - LENS_L - 1.2 - m && z < BODY_L / 2 + 1.2 + m;

/** what a slide lying on the desk cannot lie across */
const OBSTACLES: Box2[] = [
  { x: 0, z: 0, hx: BODY_W / 2 + 0.3, hz: BODY_L / 2 + 0.3, yaw: 0 },
  { x: 0, z: -BODY_L / 2 - LENS_L / 2, hx: LENS_R + 0.3, hz: LENS_L / 2 + 0.3, yaw: 0 },
];

const clamp = (v: number, m: number) => (v < -m ? -m : v > m ? m : v);
const buzz = (ms: number) => {
  try {
    // a browser refuses (and says so in the console) until the page has been tapped once
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (active && !active.hasBeenActive) return;
    navigator.vibrate?.(ms);
  } catch {
    /* not here */
  }
};

/** the light in front of the picture, against how it is seen from behind the projector */
const SHOW = {
  /** the beam: how much of it, how much what is bright stands out in it, and as bright as it may get before the text */
  beam: 1.2,
  crisp: 2.1,
  most: 0.26,
  /** the dust in it */
  dust: 4,
  /** the wall away from the picture */
  bounce: 0.5,
  /** the lamp with nothing before it: one's eyes are used to the dark there */
  bare: 0.8,
};
/** how strongly the wall glows around the picture */
const GLOW = 0.8;
/** how uneven the haze in the room is */
const HAZE = 0.5;

/** 0..1 with a slow start and a slow end */
const ramp = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/* ------------------------------ the room ------------------------------ */

/**
 * What the things on the desk reflect: a dim room with a pale ceiling, the
 * bright sheet below, a window high up where the light comes from and a long
 * low strip of light opposite it for the dark metal to catch.
 */
function createEnvironment(renderer: THREE.WebGLRenderer) {
  const room = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uSun: { value: SUN_DIR } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun;
      varying vec3 vDir;
      float panel(vec3 d, vec3 n, vec3 up, float w, float h, float soft) {
        float k = dot(d, n);
        if (k <= 0.0) return 0.0;
        vec3 t1 = normalize(cross(up, n));
        vec3 t2 = cross(n, t1);
        vec2 q = abs(vec2(dot(d, t1), dot(d, t2)) / k) - vec2(w, h);
        float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        return 1.0 - smoothstep(-soft, soft, dist);
      }
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(vec3(0.24, 0.24, 0.26), vec3(0.5, 0.51, 0.54), smoothstep(-0.05, 0.85, d.y));
        col = mix(col, vec3(0.52, 0.51, 0.49), 1.0 - smoothstep(-0.25, 0.02, d.y));
        col += vec3(1.0, 0.97, 0.92) * 5.5 * panel(d, uSun, vec3(0.0, 0.0, 1.0), 0.2, 0.2, 0.05);
        col += vec3(0.85, 0.9, 1.0) * 1.3 * panel(d, normalize(vec3(0.75, 0.42, 0.5)), vec3(0.0, 1.0, 0.0), 0.55, 0.09, 0.04);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const geo = new THREE.SphereGeometry(20, 48, 24);
  room.add(new THREE.Mesh(geo, mat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(room, 0, 0.1, 100);
  pmrem.dispose();
  geo.dispose();
  mat.dispose();
  return target;
}

/* ------------------------------ the scene ------------------------------ */

export function createProjector(ctx: SceneCtx, io: DeskIO): SceneHandle {
  const { renderer, host } = ctx;
  let dirty = true;
  let disposed = false;
  const kick = () => {
    dirty = true;
    ctx.invalidate();
  };
  /** no motion of its own (reduced motion): everything is where it is going */
  const still = ctx.reduced;

  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.setClearColor(PAPER, 1);
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const clear = new THREE.Color();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 2000);
  camera.rotation.order = "YXZ";
  const view = new View();
  /** the view from above, whatever the camera is doing: the hand works on the desk */
  const above = new THREE.PerspectiveCamera(FOV, 1, 0.5, 2000);
  above.rotation.set(-Math.PI / 2, 0, 0);

  const env = createEnvironment(renderer);
  scene.environment = env.texture;
  scene.environmentIntensity = ENV;

  // the window. Its shadows on the sheet are drawn by the sheet itself (desk.ts);
  // the shadow map is for what falls on the projector and on the slides
  const sun = new THREE.DirectionalLight(0xffffff, SUN);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(ctx.width < 720 ? 1024 : 2048);
  sun.shadow.radius = 3;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  /* ---- the projector ---- */

  const projDev = { value: 0 };
  const model = buildProjector(projDev, aniso);
  scene.add(model.group);
  // the light in the slot: it falls on a slide held over it, and on the one inside
  const gateLight = new THREE.PointLight(0xffc58a, 0, 16, 2);
  gateLight.position.set(WELL.x, PLATE_Y - 0.3, WELL.z + 0.28);
  model.group.add(gateLight);
  // the dark room's own light: what leaks out of the lamp house, and what the picture throws back from the wall
  const spill = new THREE.PointLight(0xffb878, 0, 34, 2);
  spill.position.set(VENTS.x, PLATE_Y + 2.6, VENTS.z0 + ((VENTS.n - 1) * VENTS.pitch) / 2);
  model.group.add(spill);
  const bounce = new THREE.DirectionalLight(0xffffff, 0);
  scene.add(bounce, bounce.target);
  /** the light that gets through the gate, taken as a whole */
  const through = new THREE.Color(1, 1, 1);

  /* ---- the sheet, curving up into the wall ---- */

  const deskMat = createDeskMaterial(io.slides.length, { points: model.cable.getPoints(34), r: model.cableR });
  const desk = new THREE.Mesh(new THREE.BufferGeometry(), deskMat);
  scene.add(desk);

  const buildSweep = (zw: number) => {
    const prof: [number, number][] = [[400, 0]];
    const zc = zw + SWEEP_R;
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * (Math.PI / 2);
      prof.push([zc - Math.sin(a) * SWEEP_R, SWEEP_R - Math.cos(a) * SWEEP_R]);
    }
    prof.push([zw, 400]);
    const pos: number[] = [];
    const idx: number[] = [];
    prof.forEach(([z, y], i) => {
      pos.push(-500, y, z, 500, y, z);
      if (i) {
        const a = (i - 1) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    desk.geometry.dispose();
    desk.geometry = g;
  };

  /* ---- the picture on the wall, the beam and the dust in it ---- */

  const pic = createPicture();
  const beam = createBeam(pic);
  const dust = createDust(260, pic);
  const air = createAir(beam.mesh);
  scene.add(pic.mesh, beam.mesh, air.mesh, dust.points);

  /* ---- the slides ---- */

  interface Slide {
    data: DeskSlide;
    i: number;
    group: THREE.Group;
    parts: SlideParts;
    dev: { value: number };
    /** its film: the project's first slide, small, and its colour taken as a whole */
    stock: Stock;
    img: HTMLImageElement | null;
    film: THREE.CanvasTexture;
    tone: THREE.Color;
    /** its place in the composition */
    home: { x: number; z: number; yaw: number };
    /** where it lies, relative to the projector's body centre */
    at: { x: number; z: number; yaw: number };
    /** what it keeps of the hand's motion (cm/s, rad/s) */
    vel: { x: number; z: number; w: number };
    moved: boolean;
    /** stacking order on the desk, 0 = bottom */
    rank: number;
    lift: Spring;
    floor: Spring;
    /** 0..1, drawn to the slot */
    pull: Spring;
    /** standing up over the slot (rad) */
    stand: Spring;
    tiltX: Spring;
    tiltZ: Spring;
    /** at the slot: 0 = as it is on the desk, 1 = upright in front of the gate; there, its place and its turn */
    gate: { b: Spring; x: Spring; y: Spring; roll: Spring; half: number };
    /** turn it lands with as it develops */
    spin: number;
    /** how much of a shadow it throws on the sheet */
    cast: number;
    /** the space between it and the projector (cm), negative when it is over it */
    gap: number;
    /** let go and coming down: where the pointer left it, and the point under that at its last height */
    drop: { cx: number; cy: number; x: number; z: number } | null;
  }

  const zero = (): Spring => ({ x: 0, v: 0 });
  /** how light the room is, for what the film mirrors */
  const roomLight = { value: 1 };
  const slides: Slide[] = io.slides.map((data, i) => {
    const dev = { value: 0 };
    const parts = buildSlide(dev, aniso, data.tint, roomLight);
    scene.add(parts.group);
    deskMat.uniforms.uSlideTint.value[i].set(data.tint);
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 480;
    const film = new THREE.CanvasTexture(canvas);
    film.colorSpace = THREE.SRGBColorSpace;
    film.anisotropy = aniso;
    // on the film, and in the light that falls through it
    parts.film.map = film;
    parts.film.emissiveMap = film;
    parts.film.color.set(0xffffff);
    deskMat.uniforms[`uTex${i}`].value = film;
    const s: Slide = {
      data,
      i,
      group: parts.group,
      parts,
      dev,
      stock: stockOf(data.slug, data.theme, data.tint),
      img: null,
      film,
      tone: new THREE.Color(data.tint),
      home: { x: 0, z: 0, yaw: 0 },
      at: { x: 0, z: 0, yaw: 0 },
      vel: { x: 0, z: 0, w: 0 },
      moved: false,
      rank: i,
      lift: zero(),
      floor: zero(),
      pull: zero(),
      stand: zero(),
      tiltX: zero(),
      tiltZ: zero(),
      gate: { b: zero(), x: zero(), y: zero(), roll: zero(), half: Math.PI },
      spin: (i % 2 ? 1 : -1) * 0.28,
      cast: 0,
      gap: 10,
      drop: null,
    };
    if (data.image) {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        if (disposed) return;
        s.img = img;
        develop(s);
        if (load?.s === s) load.reel.setCover(img);
      };
      img.src = data.image;
    }
    return s;
  });
  const stack = slides.slice();

  /** draws a slide's film: the first slide of its project, as it will be on the wall */
  function develop(s: Slide) {
    const c = s.film.image as HTMLCanvasElement;
    const g = c.getContext("2d");
    if (!g || disposed) return;
    paintCover(g, c.width, c.height, c.height / 720, s.img, io.deck(s.i), s.stock);
    toneOf(c, s.tone);
    s.film.needsUpdate = true;
    kick();
  }
  const developAll = () => {
    slides.forEach((s) => {
      develop(s);
      // and again in its own typeface, once that is here
      void loadFaces(io.deck(s.i), s.stock).then(() => develop(s));
    });
  };
  developAll();
  const offDecks = io.onDecks(developAll);

  const write = (s: Slide) => {
    paintMount(s.parts.canvas, { index: s.data.index, label: s.data.label, tint: s.data.tint }, io.hand());
    s.parts.tex.needsUpdate = true;
    kick();
  };
  slides.forEach(write);
  // the mounts are written in the site's hand; write them again once it has loaded
  const family = io.hand();
  if (family && document.fonts?.load) {
    const sample = io.slides.map((d) => d.index + d.label).join("");
    document.fonts
      .load(`500 40px ${family}`, sample)
      .then(() => !disposed && slides.forEach(write))
      .catch(() => {});
  }

  /* ---- layout ---- */

  const L = {
    w: 1,
    h: 1,
    /** cm per CSS px on the desk */
    k: 0.05,
    /** the top-down camera's height */
    H: 80,
    wide: true,
    proj: new THREE.Vector2(),
    /** where slides may be put down, relative to the projector */
    bounds: { x0: -30, x1: 30, z0: -20, z1: 20 },
    /** the wall's z */
    zw: -120,
    /** the lens's tip */
    tip: new THREE.Vector3(),
  };

  const boxOf = (s: Slide): Box2 => ({ x: s.at.x, z: s.at.z, hx: S / 2 + 0.12, hz: S / 2 + 0.12, yaw: s.at.yaw });

  /**
   * A slide on the desk stays on it and off the projector: over `dt` seconds it
   * is moved back to where it may lie (at once with dt = Infinity). Returns how
   * deep it was in the projector.
   */
  const contain = (s: Slide, dt: number) => {
    let deep = 0;
    const box = boxOf(s);
    for (const o of OBSTACLES) {
      const m = pushOut(box, o);
      if (!m) continue;
      deep = Math.max(deep, m.depth);
      const step = Math.min(m.depth, 70 * dt);
      s.at.x = box.x += m.x * step;
      s.at.z = box.z += m.z * step;
      const vn = s.vel.x * m.x + s.vel.z * m.z;
      if (vn < 0) {
        s.vel.x -= 1.25 * vn * m.x;
        s.vel.z -= 1.25 * vn * m.z;
      }
    }
    // let go beyond the desk's part of the stage (over the text, off the edge): it comes back, it does not jump
    const b = L.bounds;
    const ex = s.at.x < b.x0 ? b.x0 - s.at.x : s.at.x > b.x1 ? b.x1 - s.at.x : 0;
    const ez = s.at.z < b.z0 ? b.z0 - s.at.z : s.at.z > b.z1 ? b.z1 - s.at.z : 0;
    const e = Math.hypot(ex, ez);
    if (e > 0) {
      const k = Math.min(1, ((9 * e + 5) * dt) / e);
      s.at.x += ex * k;
      s.at.z += ez * k;
      const brake = dt === Infinity ? 0 : Math.exp(-26 * dt);
      if (s.vel.x * ex < 0) s.vel.x *= brake;
      if (s.vel.z * ez < 0) s.vel.z *= brake;
    }
    return deep;
  };

  /** how far a slide lying like this is from where it may lie: beyond the desk's edge, into the projector */
  const amiss = (box: Box2) => {
    const b = L.bounds;
    let v = Math.max(0, b.x0 - box.x, box.x - b.x1) + Math.max(0, b.z0 - box.z, box.z - b.z1);
    for (const o of OBSTACLES) v += pushOut(box, o)?.depth ?? 0;
    return v;
  };

  /* ---- state ---- */

  let forced = 0; // develop forced to 1 (a slide got keyboard focus)
  let devLast = -1;
  let readyLast: boolean | null = null;
  let dragEndedAt = -1e9;
  /** under the mouse, and under the keyboard */
  let hover: Slide | null = null;
  let focused: Slide | null = null;
  const hoverAt = { x: 0, y: 0 };
  let captionFor = -1;
  /** the slot asks for the slide held over the projector */
  const invite = zero();

  /** 0 = from above, 1 = level behind the projector */
  const level = zero();
  let levelTo = 0;
  /** from there to the picture: how far of the way, in time */
  let near = 0;
  /** the lamp: switched on or off, when, and how bright it is */
  const lamp = { on: false, at: 0, x: 0 };
  const rocker: Spring = { x: 0.13, v: 0 };
  /** the projector takes a knock when a slide falls home (cm), and the picture shakes with it */
  const knock = zero();
  /** how far out of focus the picture is, signed: the dial turns past sharp and comes back */
  const focus: Spring = { x: 0.42, v: 0 };
  /** the light at a change of slides: a little more of it when one falls into place, and what gets in beside it */
  let surge = 0;
  const leak = { x: 0, side: -1, seed: 0 };
  /** changes in quick succession must not flash: 1 = it has been a while */
  let calm = 1;
  /** something plays over the picture: the light holds still for it */
  let hushed = false;
  /** the machine is too slow to have the light move while one reads */
  let tired = false;
  let drawnAt = 0;
  /** the picture's size in front of it (px per cm of film), and the gate's height */
  const size: Spring = { x: 200, v: 0 };
  const open: Spring = { x: OPEN_H, v: 0 };

  interface Load {
    s: Slide;
    /** the hand that pushes it, or null: it goes by itself */
    d: Drag | null;
    /** where that hand was when the slide got to the slot (client px) */
    cx: number;
    cy: number;
    /** how high it is wanted */
    to: number;
    /** and how fast it sinks when nobody holds it (cm/s) */
    fall: number;
    phase: Stage["phase"];
    /** when it fell home */
    homeAt: number;
    /** a press while it runs hurries it along */
    rate: number;
    reel: Reel;
    page: number;
    /** the slides stand one behind the other; this is which of them is in the gate, on its way too */
    pos: Spring;
    landed: boolean;
    /** jumping far, the one that leaves stands next to the one that comes */
    ghost: { cell: number; page: number } | null;
    /** the film is held: where it was then */
    held: number | null;
  }
  let load: Load | null = null;

  interface Drag {
    s: Slide;
    id: number;
    touch: boolean;
    /** where the pointer went down, and where it is (client px) */
    sx: number;
    sy: number;
    cx: number;
    cy: number;
    /** the point of the slide that is held, in the slide's own frame */
    g: { x: number; z: number };
    /** pressed for good (a finger has to rest first) */
    held: boolean;
    /** off the desk and following the pointer */
    on: boolean;
    timer: number;
    /** that point on its way to the pointer, relative to the projector */
    qx: Spring;
    qz: Spring;
    target: THREE.Vector2;
    /** the turn it was picked up with, and how fast it swings now */
    yaw0: number;
    w: number;
    over: boolean;
    snapped: boolean;
    /** since when it is over the slot, or 0 */
    since: number;
    /** pulled away from the slot, it has to leave it before the slot takes it again */
    away: boolean;
  }
  let drag: Drag | null = null;

  /* dev only: a slide held in a pose without a pointer, a record of the frames of a drag,
   * and a clock that can be stepped by hand (a page in the background gets no frames) */
  let pose: { i: number; kind: "held" | "over" | "snap" } | null = null;
  let trace: Record<string, number>[] | null = null;
  let traced: Slide | null = null;
  let frozen: number | null = null;
  const clock = () => frozen ?? performance.now();

  /** the size the slides are typeset for */
  const format = () => {
    const r = view.shown(view.tall ? [2.4, 3.6] : [3.6, 2.4]);
    return { w: r.w, h: r.h, tall: view.tall };
  };
  const windowOf = (l: Load): [number, number] => l.reel.pages[l.page]?.win ?? [3.6, 2.4];

  /** what depends on how far the gate is open: the picture's plane, the beam and the dust in it */
  let opened = 0;
  const aperture = (force: boolean) => {
    if (!force && opened === open.x) return;
    opened = open.x;
    pic.build(view.m, [OPEN_W, open.x]);
    const r = LENS_R * 0.7;
    beam.build(L.tip, view.pic, r, OPEN_W * view.m, open.x * view.m);
    const du = dust.mat.uniforms;
    du.uFrom.value.copy(L.tip);
    du.uTo.value.copy(view.pic);
    du.uNear.value.set(r, (r * open.x) / OPEN_W);
    du.uFar.value.set((OPEN_W * view.m) / 2, (open.x * view.m) / 2);
  };

  const layout = (w: number, h: number) => {
    L.w = w;
    L.h = h;
    const hr = host.getBoundingClientRect();
    const tr = io.text()?.getBoundingClientRect();
    // the stylesheet decides (the same media query lays out the text)
    L.wide = getComputedStyle(host).getPropertyValue("--desk-layout").trim() === "wide";
    const comp = L.wide ? WIDE : TALL;
    const top = 64; // the floating nav
    let region: { x: number; y: number; w: number; h: number };
    if (L.wide) {
      const left = tr && tr.width ? tr.right - hr.left + 28 : w * 0.42;
      region = { x: left, y: top, w: Math.max(200, w - left - 28), h: Math.max(160, h - top - 56) };
    } else {
      const below = tr && tr.height ? tr.bottom - hr.top + 18 : h * 0.42;
      region = { x: 14, y: below, w: w - 28, h: Math.max(160, h - below - 58) };
    }
    const bw = comp.box.x1 - comp.box.x0;
    const bh = comp.box.z1 - comp.box.z0;
    const pxPerCm = Math.min(34, Math.min(region.w / bw, region.h / bh) * 0.94);
    L.k = 1 / pxPerCm;
    L.H = (h * L.k) / (2 * Math.tan((FOV / 2) * DEG));
    const cx = region.x + region.w / 2;
    const cy = region.y + region.h / 2;
    L.proj.set((cx - w / 2) * L.k - (comp.box.x0 + comp.box.x1) / 2, (cy - h / 2) * L.k - (comp.box.z0 + comp.box.z1) / 2);
    model.group.position.set(L.proj.x, 0, L.proj.y);
    io.hint({ x: cx, y: Math.min(h - 34, cy + (bh * pxPerCm) / 2 + 14) });

    // slides may be put down anywhere in the desk's part of the stage
    const m = S * 0.62;
    L.bounds = {
      x0: (region.x - w / 2) * L.k - L.proj.x + m,
      x1: (region.x + region.w - w / 2) * L.k - L.proj.x - m,
      z0: (region.y - h / 2) * L.k - L.proj.y + m,
      z1: (region.y + region.h - h / 2) * L.k - L.proj.y - m,
    };
    slides.forEach((s, i) => {
      const [x, z, yaw] = comp.slides[i % comp.slides.length];
      s.home = { x, z, yaw };
      if (!s.moved) s.at = { x, z, yaw };
      else if (drag?.s !== s) for (let k = 0; k < 4; k++) contain(s, Infinity);
    });

    above.aspect = w / h;
    above.position.set(0, L.H, 0);
    above.updateProjectionMatrix();
    above.updateMatrixWorld();

    // the wall, far beyond the top of the view, and the picture on it
    const lensTip = L.proj.y - BODY_L / 2 - LENS_L;
    L.zw = Math.min(lensTip - THROW, (-h / 2) * L.k - SWEEP_R - 12);
    buildSweep(L.zw);
    L.tip.set(L.proj.x, LENS_Y, lensTip);
    view.layout({ w, h, ratio: renderer.getPixelRatio(), proj: L.proj, top: L.H, wall: L.zw });
    pic.mesh.position.copy(view.pic);
    aperture(true);
    dust.mat.uniforms.uScale.value = 0.1 * h * renderer.getPixelRatio();
    dust.mat.uniforms.uFine.value = 1.5 * renderer.getPixelRatio();
    deskMat.uniforms.uProj.value.copy(L.proj);
    deskMat.uniforms.uLens.value.set(L.proj.x, lensTip + 0.3);
    deskMat.uniforms.uPic.value.copy(view.pic);
    deskMat.uniforms.uWall.value = L.zw;
    deskMat.uniforms.uBack.value.set(0, (L.proj.y - L.zw) / (view.pic.y - TOP / 2));
    bounce.position.copy(view.pic);
    bounce.target.position.set(L.proj.x, TOP, L.proj.y);

    // the window's shadows cover what the camera sees from above
    const half = (Math.max(w, h) * L.k) / 2 + 6;
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -half;
    sc.right = sc.top = half;
    sc.near = 20;
    sc.far = 220;
    sc.updateProjectionMatrix();
    sun.target.position.set(0, 0, 0);
    sun.position.copy(SUN_DIR).multiplyScalar(110);

    camera.aspect = w / h;
    if (load) {
      load.reel.refit(format(), renderer.getPixelRatio());
      size.x = view.shown(windowOf(load)).s;
      size.v = 0;
      tell();
    }
    devLast = -1; // re-place everything
    dirty = true;
  };

  /* ---- the look of it: camera, lights, what is in the gate ---- */

  const tmpV = new THREE.Vector3();
  const seenA = { now: null as Seen | null, tone: new THREE.Color() };
  const seenB = { now: null as Seen | null, tone: new THREE.Color() };

  /** which film stands in the gate, and where */
  const inGate = () => {
    seenA.now = seenB.now = null;
    if (!load) return;
    const l = load;
    const g = l.s.group.position;
    // the lens turns it over: what is above the axis is thrown below it
    const x = -(g.x - view.gate.x);
    const y = -(g.y - HOME_Y);
    const put = (to: typeof seenA, page: number, dy: number) => {
      const one = l.reel.seen(page, y + dy) ?? { map: null, x: 0, y: y + dy, roll: 0, win: [3.6, 2.4], drop: 0.3, dense: 200 };
      to.tone.copy(l.reel.tone(page));
      if (page === 0 && !one.map) {
        // until its fine copy is there: the film as it lies on the desk
        one.map = l.s.film;
        one.dense = 200;
        to.tone.copy(l.s.tone);
      }
      one.x = x;
      one.roll = l.s.gate.roll.x;
      to.now = one as Seen;
    };
    const last = Math.max(0, l.reel.pages.length - 1);
    const c = Math.floor(l.pos.x + 1e-4);
    const part = l.pos.x - c;
    const at = (cell: number) => (l.ghost?.cell === cell ? l.ghost.page : cell);
    if (c >= 0 && c <= last) put(seenA, at(c), part * PITCH);
    if (part > 1e-3 && c + 1 >= 0 && c + 1 <= last) put(seenB, at(c + 1), (part - 1) * PITCH);
  };

  const applyLook = () => {
    const e = clamp01(level.x);
    const n = ramp(near);
    const r = load || near ? view.shown(load ? windowOf(load) : [3.6, 2.4]) : null;
    view.frame(camera, e, n, size.x, r ? r.x + r.w / 2 : L.w / 2, r ? r.y + r.h / 2 : L.h / 2);

    // the room goes dark as the view comes down, and darker still in front of the picture
    const room = lerp(1, 0.021, smooth(e)) * lerp(1, 0.04, smooth(span(n, 0, 0.7)));
    const light = lamp.x;
    const inside = n > 0.995; // only the picture is left in the view
    const du = deskMat.uniforms;
    du.uRoom.value = room;
    du.uLamp.value = light;
    du.uProjDev.value = projDev.value;
    renderer.setClearColor(clear.copy(PAPER).multiplyScalar(room), 1);
    // in the dark the lamp's own stray light still finds the projector's back
    scene.environmentIntensity = ENV * Math.max(room, 0.1 * light);
    sun.intensity = SUN * room;
    roomLight.value = room;

    aperture(false);
    inGate();
    pic.show(seenA.now, seenB.now);
    lightThrough(seenA.now, seenA.tone, seenB.now, seenB.tone, [OPEN_W, open.x], through);

    const pilot = Math.max(clamp01(invite.x) * 0.42, light);
    model.lamp.color.copy(VENT).lerp(HOT, light);
    model.gate.color.copy(SLOT).lerp(EMBER, smooth(clamp01(invite.x)) * 0.9).lerp(HOT, light);
    model.led.color.copy(LED_OFF).lerp(LED_ON, lamp.on ? 1 : 0);
    model.flare.vents.opacity = light * 0.5;
    model.flare.lens.opacity = light * 0.6;
    model.flare.led.opacity = lamp.on ? 0.7 : 0;
    model.rocker.rotation.x = rocker.x;
    model.dial.rotation.y = focus.x * 2.4;
    model.ring.rotation.y = focus.x * 1.2;
    model.group.position.y = knock.x;
    gateLight.intensity = 7 * pilot * projDev.value;
    spill.intensity = 9 * light * projDev.value;
    // the wall lights the room in the colours of what is on it
    bounce.color.copy(through);
    bounce.intensity = 1.05 * light;
    du.uBounce.value.copy(through).multiplyScalar(0.085 * light * lerp(1, SHOW.bounce, n));

    const pu = pic.mat.uniforms;
    pu.uLamp.value = light * (1 + 0.22 * surge);
    pu.uFocus.value = Math.min(0.6, Math.abs(focus.x));
    pu.uBreath.value = clamp(focus.x, 0.6);
    pu.uBare.value = lerp(1, SHOW.bare * calm, n);
    pu.uLeak.value.set(leak.x * lerp(0.6, 1, n), leak.side, leak.seed);
    pu.uGlow.value = GLOW;
    pu.uSlip.value = knock.x * 7;
    pu.uPixel.value = 1 / (view.now * renderer.getPixelRatio());
    pic.mesh.position.y = view.pic.y + knock.x * 7;
    const time = (clock() / 1000) % 3600;
    // in front of the picture the eye is used to its light: a dark slide shows its beam as well as a bright one
    const seen = 0.3 * through.r + 0.6 * through.g + 0.1 * through.b;
    beam.mat.uniforms.uBeam.value = light * lerp(0.42, SHOW.beam / (0.075 + seen * seen * 16), n) * (1 + 0.5 * surge);
    beam.mat.uniforms.uCrisp.value = lerp(1, SHOW.crisp, n);
    beam.mat.uniforms.uMost.value = lerp(1, SHOW.most, n);
    beam.mat.uniforms.uHaze.value = HAZE;
    beam.mat.uniforms.uTime.value = time;
    dust.mat.uniforms.uBeam.value = light * lerp(1, SHOW.dust, n) * (1 + surge);
    dust.mat.uniforms.uTime.value = time;
    pic.mesh.visible = light > 0.001;
    beam.mesh.visible = dust.points.visible = light > 0.001;
    model.group.visible = !inside;
    renderer.shadowMap.autoUpdate = !inside;
    for (const s of slides) s.group.visible = !inside;

    // what the slides throw on the sheet
    const A = du.uSlideA.value;
    const B = du.uSlideB.value;
    for (const s of slides) {
      const g = s.group;
      A[s.i].set(g.position.x, g.position.z, Math.cos(g.rotation.y), Math.sin(g.rotation.y));
      // the higher it is, the more of the window sees past it
      const up = Math.max(0, g.position.y - REST_Y);
      B[s.i].set(up, s.cast * (1 - 0.3 * smooth(span(up, 3, 10))), 1, 0);
    }
  };

  /* ---- helpers ---- */

  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const ndc = new THREE.Vector2();
  const hitAt = new THREE.Vector3();
  const P = new THREE.Vector2();

  /** pointer (client px) to the point under it at height y, relative to the projector, as seen from above */
  const deskPoint = (cx: number, cy: number, y: number, out: THREE.Vector2) => {
    const r = host.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, above);
    plane.constant = -y;
    if (!ray.ray.intersectPlane(plane, hitAt)) return false;
    out.set(hitAt.x - L.proj.x, hitAt.z - L.proj.y);
    return true;
  };

  const setOver = (over: boolean) => {
    if (over) host.dataset.over = "";
    else delete host.dataset.over;
  };

  /** to the top of the pile */
  const raise = (s: Slide) => {
    stack.splice(stack.indexOf(s), 1);
    stack.push(s);
    stack.forEach((x, i) => (x.rank = i));
  };

  /** how high a slide is over where it lies */
  const heightOf = (s: Slide) => {
    // whatever it is doing, it is never inside the projector: over its edge it is over its top
    const clear = (TOP + 0.45) * (1 - smooth(span(s.gap, -0.3, 0)));
    // it lands as it develops
    return Math.max(clear, Math.max(0, s.floor.x) + Math.max(0, s.lift.x) + (1 - s.dev.value) * 1.6);
  };

  /** a slide on the desk, in the hand or at the slot */
  const place = (s: Slide) => {
    const settle = 1 - s.dev.value;
    const pull = s.pull.x;
    const h = heightOf(s);
    const lean = Math.min(1, h / 0.45); // flat on the sheet it cannot lean
    s.group.position.set(L.proj.x + lerp(s.at.x, 0, pull), REST_Y + s.rank * 0.02 + h, L.proj.y + lerp(s.at.z, GATE_Z, pull));
    s.group.rotation.set((s.tiltX.x + s.stand.x) * lean, s.at.yaw + settle * s.spin, s.tiltZ.x * lean);
    s.cast = s.dev.value;
    // drawn to the slot, the slot's light comes up through the film
    const p = clamp01(pull);
    let glow = 0.5 * p * p;

    const gate = s.gate;
    const b = clamp01(gate.b.x);
    if (b > 0) {
      // from there to the gate: it stands up facing us and turns head over heels, for the lens to put right
      const g = s.group;
      const G = view.gate;
      g.position.lerp(tmpV.set(G.x + gate.x.x, HOME_Y + gate.y.x, G.z), b);
      qa.setFromAxisAngle(X, lerp(g.rotation.x, Math.PI / 2, b));
      qb.setFromAxisAngle(Y, lerp(s.at.yaw, gate.half, b));
      const roll = lerp(g.rotation.z, gate.roll.x, b);
      g.quaternion.setFromAxisAngle(Z, roll).multiply(qa).multiply(qb);
      s.cast *= 1 - smooth(span(b, 0, 0.5));
      // held up against the wall, its picture is lit from behind
      glow = lerp(glow, 0.16 + 0.62 * lamp.x, b);
    }
    s.parts.film.emissiveIntensity = glow;
  };
  const X = new THREE.Vector3(1, 0, 0);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(0, 0, 1);
  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();

  /* ---- showing a project ---- */

  let told = "";
  /** the page around the drawing hears of every change of what is shown */
  const tell = () => {
    if (!load) {
      // the page comes back with the light, not before it
      if (told && level.x < 0.3) {
        told = "";
        io.stage(null);
      }
      return;
    }
    const l = load;
    const rect = view.shown(windowOf(l));
    const is = l.phase === "show" && near > 0.86;
    const key = [l.s.i, l.phase, is, l.page, l.reel.pages.length, l.reel.edition, rect.x, rect.y, rect.w, rect.h].join();
    if (key === told) return;
    told = key;
    io.stage({
      slide: l.s.i,
      phase: l.phase,
      near: is,
      page: l.page,
      pages: l.reel.pages.map(({ kind, text, src }) => ({ kind, text, src })),
      rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
    });
  };

  let hinted = false;
  const pushHint = (on: boolean) => {
    if (on === hinted) return;
    hinted = on;
    if (!on) {
      io.push(null);
      return;
    }
    tmpV.set(view.gate.x + S / 2 + 0.9, HOME_Y + ABOVE - 0.6, view.gate.z).project(camera);
    io.push({ x: (tmpV.x * 0.5 + 0.5) * L.w, y: (-tmpV.y * 0.5 + 0.5) * L.h });
  };

  const rest = (s: Slide) => {
    s.vel.x = s.vel.z = s.vel.w = 0;
    for (const sp of [s.lift, s.floor, s.pull, s.stand, s.tiltX, s.tiltZ]) sp.x = sp.v = 0;
  };

  const lampTo = (on: boolean) => {
    if (lamp.on === on) return;
    lamp.on = on;
    lamp.at = clock();
  };

  /** a slide is over the slot, in the hand (`d`) or on its own way there: the view goes level, and it goes in */
  const start = (s: Slide, d: Drag | null, now = false) => {
    if (load) return;
    raise(s);
    s.drop = null;
    s.vel.x = s.vel.z = s.vel.w = 0;
    const g = s.gate;
    if (g.b.x < 0.02) {
      for (const sp of [g.x, g.roll]) sp.x = sp.v = 0;
      g.y.x = ABOVE;
      g.y.v = 0;
      g.half = (d ? d.g.x : s.home.x) > 0 ? Math.PI : -Math.PI;
    }
    load = {
      s,
      d,
      cx: d?.cx ?? 0,
      cy: d?.cy ?? 0,
      to: ABOVE,
      fall: 3,
      phase: "in",
      homeAt: 0,
      rate: 1,
      reel: new Reel({
        deck: io.deck(s.i),
        stock: s.stock,
        words: io.words(),
        cover: s.img,
        fmt: format(),
        ratio: renderer.getPixelRatio(),
        aniso,
        changed: () => {
          if (disposed) return;
          if (load && load.page !== load.reel.index) {
            // typeset again: the same place has another number now
            load.page = load.reel.index;
            load.pos = { x: load.page, v: 0 };
            load.ghost = null;
          }
          tell();
          kick();
        },
      }),
      page: 0,
      pos: zero(),
      landed: true,
      ghost: null,
      held: null,
    };
    levelTo = 1;
    size.x = view.shown([3.6, 2.4]).s;
    size.v = 0;
    focus.x = 0.42;
    focus.v = 0;
    host.dataset.level = "";
    if (now) {
      // the visitor came for this one: no desk first
      level.x = 1;
      level.v = 0;
      g.b.x = 1;
      s.dev.value = 1;
    }
    tell();
    kick();
  };

  /** the desk again; whatever slide was at the slot goes to where the desk wants it */
  const stop = () => {
    if (!load) return;
    pushHint(false);
    load.reel.dispose();
    load = null;
    hushed = tired = false;
    levelTo = 0;
    near = 0;
    lampTo(false);
    delete host.dataset.level;
    tell();
    kick();
  };

  /** it falls home: from here on it is shown */
  const seat = (l: Load) => {
    pushHint(false);
    l.phase = "show";
    l.d = null;
    l.homeAt = clock();
    l.s.gate.y.v = Math.min(l.s.gate.y.v, -9);
    knock.v = still ? 0 : -3.4;
    if (!still) {
      surge = 1;
      leak.x = 0.9;
      leak.side = -1;
      leak.seed = l.s.i * 2.3;
    }
    l.reel.turn(0);
    buzz(14);
    tell();
  };

  const leave = () => {
    if (!load || load.phase === "out") return;
    if (drag) {
      window.clearTimeout(drag.timer);
      drag = null;
      delete host.dataset.dragging;
      setOver(false);
      dragEndedAt = performance.now();
    }
    pushHint(false);
    load.phase = "out";
    load.d = null;
    load.held = null;
    load.rate = 1;
    load.reel.quiet();
    tell();
    kick();
  };

  let turnedAt = -1e9;
  const go = (page: number) => {
    const l = load;
    const n = l?.reel.pages.length ?? 0;
    if (!l || l.phase !== "show" || !n) return;
    const to = Math.max(0, Math.min(n - 1, page));
    if (to === l.page && l.held === null) return;
    const now = clock();
    if (Math.abs(to - l.page) > 1) {
      // far away: the one that leaves is put next to the one that comes
      const side = Math.sign(to - l.page);
      l.ghost = { cell: to - side, page: l.page };
      l.pos.x = to - side + (l.pos.x - l.page);
    } else if (l.ghost && l.ghost.cell === to) l.ghost = null;
    // the first change after a while has all its light; one right after the other has next to none
    if (now - turnedAt < 700) calm = Math.min(calm, 0.12);
    turnedAt = now;
    leak.seed = to * 1.7 + 0.6;
    l.page = to;
    l.landed = false;
    l.reel.turn(to);
    tell();
    kick();
  };

  const turn = (by: number) => {
    const l = load;
    if (!l || l.phase !== "show") return;
    if (l.page + by >= l.reel.pages.length && l.reel.pages.length) {
      leave();
      return;
    }
    if (l.page + by < 0) {
      // nothing before the first one: it only gives a little
      l.pos.v = -1.6;
      l.landed = false;
      kick();
      return;
    }
    go(l.page + by);
  };

  /** the film follows the finger; let go, a short push or a flick is enough for the next slide */
  let pulled = { x: 0, t: 0, v: 0 };
  const pull = (dy: number | null) => {
    const l = load;
    if (!l || l.phase !== "show") return;
    const now = performance.now();
    if (dy === null) {
      if (l.held === null) return;
      l.held = null;
      const v = now - pulled.t < 90 ? pulled.v : 0;
      l.pos.v = clamp(v, 9);
      const off = l.pos.x - l.page;
      // thrown back the way it came, it stays
      const by = Math.abs(v) > 0.45 ? (v * off > 0 ? Math.sign(v) : 0) : Math.abs(off) > Math.min(0.15, 44 / (PITCH * size.x)) ? Math.sign(off) : 0;
      const want = l.page + by;
      l.landed = false;
      if (want >= l.reel.pages.length) leave();
      else go(want);
      kick();
      return;
    }
    if (l.held === null) {
      l.held = l.pos.x;
      pulled = { x: l.pos.x, t: now, v: 0 };
    }
    const last = l.reel.pages.length - 1;
    let x = l.held - dy / (PITCH * size.x);
    // past the ends it only gives a little
    if (x < 0) x = -0.22 * (1 - Math.exp(x * 2.4));
    if (x > last) x = last + 0.22 * (1 - Math.exp((last - x) * 2.4));
    const dt = (now - pulled.t) / 1000;
    if (dt > 0.004) pulled = { x, t: now, v: lerp(pulled.v, (x - pulled.x) / dt, 0.5) };
    l.pos.x = x;
    l.pos.v = 0;
    kick();
  };

  io.bind({
    open: (i, now) => {
      const s = slides[i];
      if (!s) return;
      forced = 1;
      if (load && load.s !== s) stop();
      start(s, null, now);
    },
    turn,
    go,
    pull,
    leave,
    hush: (on) => {
      hushed = on;
    },
  });

  /* ---- pointer ---- */

  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions | undefined][] = [];
  const on = <E extends Event>(t: EventTarget, type: string, fn: (e: E) => void, o?: AddEventListenerOptions) => {
    t.addEventListener(type, fn as EventListener, o);
    listeners.push([t, type, fn as EventListener, o]);
  };

  /** the slide leaves the desk and follows the pointer */
  const pickUp = (d: Drag) => {
    if (d.on) return;
    window.clearTimeout(d.timer);
    d.held = d.on = true;
    host.dataset.dragging = "";
    raise(d.s);
    d.s.moved = true;
    if (d.touch) buzz(8);
    kick();
  };

  slides.forEach((s, i) => {
    const a = io.anchors[i];
    if (!a) return;
    let lastType = "mouse";

    on<PointerEvent>(a, "pointerdown", (e) => {
      lastType = e.pointerType;
      if (e.button !== 0 || !e.isPrimary || load || level.x > 0.02 || drag) return;
      if (!deskPoint(e.clientX, e.clientY, s.group.position.y, P)) return;
      const touch = e.pointerType === "touch";
      // the point it is taken by, in its own frame
      const dx = P.x - s.at.x;
      const dz = P.y - s.at.z;
      const c = Math.cos(s.at.yaw);
      const sn = Math.sin(s.at.yaw);
      const d: Drag = {
        s,
        id: e.pointerId,
        touch,
        sx: e.clientX,
        sy: e.clientY,
        cx: e.clientX,
        cy: e.clientY,
        g: { x: dx * c - dz * sn, z: dx * sn + dz * c },
        held: !touch,
        on: false,
        timer: 0,
        qx: { x: P.x, v: 0 },
        qz: { x: P.y, v: 0 },
        target: P.clone(),
        yaw0: s.at.yaw,
        w: 0,
        over: false,
        snapped: false,
        since: 0,
        away: false,
      };
      drag = d;
      s.drop = null;
      s.vel.x = s.vel.z = s.vel.w = 0;
      if (touch) {
        // a finger that rests on a slide picks it up; one that moves on is scrolling the page
        d.timer = window.setTimeout(() => {
          if (drag === d && !disposed) pickUp(d);
        }, HOLD);
      } else a.setPointerCapture?.(e.pointerId);
      kick();
    });

    on<PointerEvent>(a, "pointermove", (e) => {
      if (e.pointerType !== "touch") {
        hoverAt.x = e.clientX;
        hoverAt.y = e.clientY;
        if (hover === s && !drag) ctx.invalidate();
      }
      const d = drag;
      if (!d || d.id !== e.pointerId) return;
      d.cx = e.clientX;
      d.cy = e.clientY;
      if (!d.on) {
        const mx = e.clientX - d.sx;
        const my = e.clientY - d.sy;
        if (d.touch && !d.held) {
          if (Math.hypot(mx, my) < 10) return;
          // sideways is not a scroll: the slide comes along at once
          if (Math.abs(mx) > Math.abs(my) * 1.4) pickUp(d);
          else {
            window.clearTimeout(d.timer);
            drag = null;
          }
          return;
        }
        if (Math.hypot(mx, my) < 4) return;
        pickUp(d);
      }
      ctx.invalidate();
    });

    const release = (e: PointerEvent, cancelled: boolean) => {
      const d = drag;
      if (!d || d.id !== e.pointerId) return;
      drag = null;
      window.clearTimeout(d.timer);
      delete host.dataset.dragging;
      setOver(false);
      if (a.hasPointerCapture?.(e.pointerId)) a.releasePointerCapture(e.pointerId);
      kick();
      if (!d.on) return; // a click: the click handler takes it
      dragEndedAt = performance.now();
      if (load) {
        // let go at the slot it goes on by itself
        if (load.d === d) {
          load.d = null;
          load.fall = 3;
          load.to = Math.min(load.to, s.gate.y.x);
        }
        return;
      }
      // decided by where it was let go: over the projector it goes in. Thrown from elsewhere it never does
      if (!cancelled && d.over) {
        start(s, null);
        return;
      }
      // it comes down along the line of sight, to where it was seen when it was let go
      s.drop = !still && deskPoint(d.cx, d.cy, s.group.position.y, P) ? { cx: d.cx, cy: d.cy, x: P.x, z: P.y } : null;
      if (cancelled || still) s.vel.x = s.vel.z = s.vel.w = 0;
      else {
        // it keeps some of the hand's motion: a slide that is set down stays, one that is tossed slides on
        const v = Math.hypot(d.qx.v, d.qz.v);
        const k = v > 5 ? (Math.min(v, 130) / v) * 0.8 * smooth(span(v, 5, 14)) : 0;
        s.vel.x = d.qx.v * k;
        s.vel.z = d.qz.v * k;
        s.vel.w = k ? clamp(d.w * 0.6, 5) : 0;
      }
    };
    on<PointerEvent>(a, "pointerup", (e) => release(e, false));
    on<PointerEvent>(a, "pointercancel", (e) => release(e, true));
    on<PointerEvent>(a, "lostpointercapture", (e) => release(e, true));

    // once a finger holds a slide, moving it must not scroll the page
    on<TouchEvent>(
      a,
      "touchmove",
      (e) => {
        if (drag?.on && drag.touch && drag.s === s && e.cancelable) e.preventDefault();
      },
      { passive: false }
    );
    // a long press is how a slide is picked up, not a request for the link's menu
    on<MouseEvent>(a, "contextmenu", (e) => {
      if (lastType === "touch") e.preventDefault();
    });

    on<MouseEvent>(a, "click", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab and the like: the browser's
      e.preventDefault();
      if (performance.now() - dragEndedAt < 350) return; // the end of a drag, not a click
      if (!drag && !load && level.x < 0.02) start(s, null);
    });
    on<DragEvent>(a, "dragstart", (e) => e.preventDefault());

    on<PointerEvent>(a, "pointerenter", (e) => {
      if (e.pointerType === "touch") return;
      hoverAt.x = e.clientX;
      hoverAt.y = e.clientY;
      hover = s;
      kick();
    });
    on<PointerEvent>(a, "pointerleave", () => {
      if (hover !== s) return;
      hover = null;
      kick();
    });
    on<FocusEvent>(a, "focus", () => {
      forced = 1;
      let keys = true;
      try {
        keys = a.matches(":focus-visible");
      } catch {
        /* an old browser: treat it as the keyboard's */
      }
      focused = keys ? s : null;
      kick();
    });
    on<FocusEvent>(a, "blur", () => {
      if (focused !== s) return;
      focused = null;
      kick();
    });
  });

  // seen it before: a press while it runs by itself hurries it along
  on<PointerEvent>(host.ownerDocument, "pointerdown", (e) => {
    if (load && !load.d && e.isPrimary && near < 1) load.rate = 2.4;
  });

  // the text block can change size without the stage doing so (its font arriving, the language switching)
  const textEl = io.text();
  const textRO = textEl
    ? new ResizeObserver(() => {
        if (disposed || load || level.x) return;
        layout(L.w, L.h);
        ctx.invalidate();
      })
    : null;
  if (textEl) textRO?.observe(textEl);

  if (process.env.NODE_ENV !== "production") {
    // dev only: put it in a state, or a slide in a pose, to look at it; and record a drag
    (window as unknown as { __projector?: unknown }).__projector = {
      release: () => {
        pose = null;
        kick();
      },
      state: () => ({
        level: level.x,
        near,
        lamp: lamp.x,
        focus: focus.x,
        load: load && {
          slide: load.s.i,
          phase: load.phase,
          hand: !!load.d,
          y: load.s.gate.y.x,
          x: load.s.gate.x.x,
          b: load.s.gate.b.x,
          to: load.to,
          page: load.page,
          pos: load.pos.x,
          pages: load.reel.pages.length,
        },
        view: { gs: view.gs, m: view.m, pic: view.pic.toArray(), now: view.now },
        camera: camera.position.toArray(),
        drew,
      }),
      open: (i: number, now?: boolean) => start(slides[i], null, now),
      turn,
      go,
      leave,
      pose: (i: number, kind: "held" | "over" | "snap" | null) => {
        pose = kind ? { i, kind } : null;
        kick();
      },
      trace: (start: boolean) => {
        const out = trace;
        trace = start ? [] : null;
        return out;
      },
      /** n frames of dt seconds, now; with `own`, on a clock of their own */
      step: (dt = 1 / 60, n = 1, own = true) => {
        for (let k = 0; k < n; k++) {
          if (own) frozen = (frozen ?? performance.now()) + dt * 1000;
          dirty = true;
          update(0, dt);
        }
      },
      thaw: () => {
        frozen = null;
      },
      /** the frame as a picture, drawn `scale` times finer than the screen */
      shot: (scale = 2) => {
        const ratio = renderer.getPixelRatio();
        const draw = (r: number) => {
          renderer.setPixelRatio(r);
          renderer.setSize(L.w, L.h, false);
          dirty = true;
          update(0, 0);
        };
        draw(scale);
        const url = renderer.domElement.toDataURL("image/png");
        draw(ratio);
        return url;
      },
      layout: () => ({ ...L, proj: L.proj.toArray() }),
      /** where a point of the projector (cm from its body centre, y up) is on the stage, in CSS px */
      project: (x: number, y: number, z: number) => {
        tmpV.set(L.proj.x + x, y, L.proj.y + z).project(camera);
        return [(tmpV.x * 0.5 + 0.5) * L.w, (-tmpV.y * 0.5 + 0.5) * L.h];
      },
      slides: () => slides.map((s) => ({ ...s.at, lift: s.lift.x, floor: s.floor.x, pull: s.pull.x, moved: s.moved })),
    };
  }

  /* ---- frame ---- */

  const syncAnchors = () => {
    const r = host.getBoundingClientRect();
    slides.forEach((s, i) => {
      const a = io.anchors[i];
      if (!a) return;
      tmpV.copy(s.group.position).project(camera);
      const x = (tmpV.x * 0.5 + 0.5) * r.width;
      const y = (-tmpV.y * 0.5 + 0.5) * r.height;
      const size = (S / L.k) * (L.H / (L.H - s.group.position.y));
      a.style.width = a.style.height = `${size.toFixed(1)}px`;
      a.style.transform = `translate(${(x - size / 2).toFixed(1)}px, ${(y - size / 2).toFixed(1)}px) rotate(${(-s.group.rotation.y).toFixed(3)}rad)`;
      a.style.zIndex = String(1 + s.rank);
      if (i === captionFor) io.captionAt({ x, y: Math.min(r.height - 40, y + size * 0.56 + 8) });
    });
  };

  // a device that cannot keep up draws fewer pixels, not fewer frames
  let drew = false;
  let slow = 0;

  const update = (_t: number, dt: number) => {
    if (disposed) return;
    if (drew && dt > 0 && frozen === null) {
      slow = dt > 0.036 ? slow + 1 : Math.max(0, slow - 2);
      if (slow >= 24) {
        slow = 0;
        // in front of a slide its text has to stay sharp: there the light stops moving instead
        const r = near < 1 ? renderer.getPixelRatio() : ((tired = true), 1);
        if (r > 1) {
          renderer.setPixelRatio(Math.max(1, r - 0.5));
          renderer.setSize(L.w, L.h, false);
          dirty = true;
        }
      }
    }
    drew = false;
    const now = clock();
    let moving = false;

    /** a spring on its way; true while it still moves */
    const ease = (sp: Spring, to: number, omega: number, zeta: number) => {
      if (sp.x === to && sp.v === 0) return;
      if (still) {
        sp.x = to;
        sp.v = 0;
        dirty = true;
        return;
      }
      springTo(sp, to, omega, zeta, dt);
      if (Math.abs(sp.x - to) < 1e-3 && Math.abs(sp.v) < 2e-2) {
        sp.x = to;
        sp.v = 0;
      }
      moving = true;
    };

    // develop with the hero's ink
    const d = Math.max(io.develop(), forced);
    if (d !== devLast) {
      devLast = d;
      projDev.value = smooth(span(d, 0, 0.45));
      slides.forEach((s, i) => (s.dev.value = smooth(span(d, 0.3 + i * 0.1, 0.55 + i * 0.1))));
      const ready = d >= 0.85;
      if (ready !== readyLast) {
        readyLast = ready;
        io.ready(ready);
      }
      dirty = true;
    }

    // the slide in the hand: the point it is held by goes to the pointer, the rest of it swings behind
    const hand = drag?.on ? drag : null;
    if (hand) {
      const s = hand.s;
      moving = true;
      if (deskPoint(hand.cx, hand.cy, s.group.position.y, P)) hand.target.copy(P);
      let yaw = s.at.yaw;
      if (still) {
        hand.qx.x = hand.target.x;
        hand.qz.x = hand.target.y;
        hand.qx.v = hand.qz.v = hand.w = 0;
        yaw = hand.over ? 0 : hand.yaw0;
      } else if (dt > 0) {
        springTo(hand.qx, hand.target.x, 85, 0.9, dt);
        springTo(hand.qz, hand.target.y, 85, 0.9, dt);
        // over the projector it straightens up for the slot; elsewhere it hangs from the fingers
        const ref = hand.over ? 0 : hand.yaw0;
        const kappa = hand.over ? 420 : 165;
        const gamma = hand.over ? 33 : 11.5;
        let w = hand.w;
        const n = Math.max(1, Math.ceil(dt / 0.004));
        const h = dt / n;
        for (let k = 0; k < n; k++) {
          const c = Math.cos(yaw);
          const sn = Math.sin(yaw);
          // its centre, from the held point: what trails behind
          const dx = -(hand.g.x * c + hand.g.z * sn);
          const dz = -(-hand.g.x * sn + hand.g.z * c);
          const drive = -SWING * (hand.qx.v * dz - hand.qz.v * dx);
          w += (drive - gamma * w - kappa * angleDelta(ref, yaw)) * h;
          yaw += w * h;
        }
        const off = angleDelta(ref, yaw);
        if (Math.abs(off) > 0.62) {
          yaw = ref + Math.sign(off) * 0.62; // it cannot swing right round in the fingers
          w = 0;
        }
        hand.w = w;
      }
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      s.at.yaw = yaw;
      s.at.x = hand.qx.x - (hand.g.x * c + hand.g.z * sn);
      s.at.z = hand.qz.x - (-hand.g.x * sn + hand.g.z * c);

      if (!load) {
        const wasOver = hand.over;
        const wasSnapped = hand.snapped;
        const far = Math.hypot(s.at.x, s.at.z - GATE_Z);
        if (hand.away && far > SNAP_OUT) hand.away = false;
        hand.over = onProjector(s.at.x, s.at.z, wasOver ? 0.8 : 0);
        hand.snapped = hand.over && !hand.away && far < (wasSnapped ? SNAP_OUT : SNAP_IN);
        if (hand.over !== wasOver) setOver(hand.over);
        if (hand.snapped && !wasSnapped && hand.touch) buzz(6);
        // held there, and not just passing: the view goes level with it
        if (!hand.snapped) hand.since = 0;
        else if (still || Math.hypot(hand.qx.v, hand.qz.v) < PASSING) {
          if (!hand.since) hand.since = now;
          if (still || now - hand.since >= DWELL) start(s, hand);
        }
      }
    }
    // the slot's own light: it asks for the slide held over the projector, and stays on for the one going in
    ease(invite, load && load.phase !== "out" ? 1 : hand?.over ? (hand.snapped ? 1 : 0.5) : 0, 18, 0.9);

    /* ---- the slide at the slot, and what is shown of its project ---- */

    if (load) {
      const l = load;
      const g = l.s.gate;
      if (l.phase === "in") {
        moving = true;
        dirty = true;
        /** how far its lower edge is in the slot, and how free it still is to move about */
        const deep = MOUTH - g.y.x;
        const free = 1 - smooth(span(deep, -0.9, 0.3));
        const upright = g.b.x > 0.93 || still;
        let side = 0;
        let off = false;
        if (l.d) {
          const d = l.d;
          if (level.x < 0.62 && !still) {
            // the view is on its way: the hand is not pushing yet
            l.cx = d.cx;
            l.cy = d.cy;
          }
          side = (d.cx - l.cx) / view.gs;
          const want = ABOVE - (d.cy - l.cy) / view.gs;
          off = deep < 0 && (Math.abs(side) > AWAY_X || want > ABOVE + AWAY_Y);
          const stepTo = clamp(Math.max(want, upright ? -1 : ABOVE) - l.to, still ? 99 : 60 * dt);
          l.to += stepTo;
        } else if (upright && (level.x > 0.88 || still)) {
          l.fall = Math.min(l.fall + 17 * dt * l.rate, 9.5);
          l.to = still ? 0 : l.to - l.fall * dt * l.rate;
        }
        if (off) {
          // pulled away: the desk comes back, with the slide still in the hand
          if (l.d) l.d.away = true;
          stop();
        } else {
          // the springs of the gate hold it back a little where it meets them
          const at = l.to + 0.2 * Math.exp(-Math.pow((l.to - 3.05) / 0.42, 2));
          ease(g.y, Math.max(0, at), 55, 0.9);
          ease(g.x, side * free, 50, 0.85);
          ease(g.roll, clamp(-side * 0.05 - g.x.v * 0.004, 0.22) * free, 24, 0.55);
          ease(focus, 0.3, 6, 1);
          pushHint(!!l.d && !l.d.away && level.x > 0.8 && deep < 0.9);
          if (l.to < CLICK && g.y.x < CLICK + 0.15) seat(l);
        }
      } else if (l.phase === "show") {
        const since = now - l.homeAt;
        ease(g.y, 0, 46, 0.55);
        if (g.y.x < 0) {
          g.y.x *= -0.3;
          g.y.v *= -0.35;
        }
        ease(g.x, 0, 50, 0.9);
        ease(g.roll, 0, 40, 0.9);
        // a slide on the move is not where the lens is set to: it is found again once it stands
        if (still || since > 90) ease(focus, l.landed || l.held !== null ? 0 : 0.1, l.landed ? 8 : 14, l.landed ? 0.5 : 1);
        if (near < 1 && (still || (since > 320 && level.x > 0.985))) {
          near = still ? 1 : Math.min(1, near + (dt / 1.15) * l.rate);
          dirty = true;
        }
        if (near < 1 || l.reel.running) moving = true;
        if (l.held === null) ease(l.pos, l.page, 15.5, 0.84);
        if (!l.landed && l.held === null && Math.abs(l.pos.x - l.page) < 0.02) {
          // it drops into place: a small knock, and the picture has to be found again
          l.landed = true;
          l.ghost = null;
          if (!still) {
            focus.x += 0.1;
            knock.v -= 1.2;
            surge = calm;
          }
        }
        // on the move light gets in beside it, at the edge it comes from
        const fast = still ? 0 : clamp01(Math.abs(l.pos.v) / 7 - 0.1) * calm;
        if (fast > leak.x) leak.x = fast;
        if (fast > 0.05) leak.side = l.pos.v > 0 ? -1 : 1;
        const win = windowOf(l);
        ease(size, view.shown(win).s, 13, 1);
        ease(open, view.tall ? Math.max(win[1], 2.4) + OPEN_ADD : OPEN_H, 15, 1);
        tell();
      } else {
        // out: back from the picture, then up out of the slot, and the lamp goes off behind it
        moving = true;
        dirty = true;
        near = still ? 0 : Math.max(0, near - (dt / 0.72) * l.rate);
        ease(l.pos, l.page, 15.5, 0.84);
        ease(focus, 0.3, 5, 1);
        ease(g.x, 0, 30, 0.9);
        ease(g.roll, 0, 30, 0.9);
        if (near < 0.42) ease(g.y, CLEAR + 1, 12.5, 0.92);
        if (g.y.x > 3.5) lampTo(false);
        if (near <= 0 && g.y.x > CLEAR) {
          const s = l.s;
          rest(s);
          s.at = { ...s.home };
          s.moved = false;
          s.lift.x = LIFT;
          s.floor.x = OVER_Y;
          stop();
        }
      }
    }
    if (load && load.phase !== "out" && (level.x > 0.2 || still)) lampTo(true);
    if (leak.x || surge || calm < 1) {
      leak.x *= Math.exp(-3.4 * dt);
      surge *= Math.exp(-4.6 * dt);
      calm = Math.min(1, calm + dt / 0.9);
      if (leak.x < 0.004) leak.x = 0;
      if (surge < 0.004) surge = 0;
      moving = true;
    }
    if (!load) ease(open, OPEN_H, 15, 1);
    ease(level, levelTo, levelTo ? 10 : 8.5, 1);
    if (!load && told) tell();
    ease(knock, 0, 46, 0.22);
    ease(rocker, lamp.on ? -0.13 : 0.13, 42, 0.45);
    if (lamp.on && lamp.x < 1) {
      // the bulb strikes: it flares, fails, and holds
      const f = still ? 1 : (now - lamp.at) / 440;
      lamp.x = f >= 1 ? 1 : smooth(clamp01(f * 1.6)) * (f < 0.18 ? 0.7 : f < 0.3 ? 0.15 : f < 0.52 ? 0.85 : f < 0.62 ? 0.5 : 1);
      dirty = true;
      if (f < 1) moving = true;
    } else if (!lamp.on && lamp.x > 0) {
      lamp.x *= still ? 0 : Math.exp(-15 * dt);
      if (lamp.x < 0.002) lamp.x = 0;
      moving = true;
      dirty = true;
    }

    // every slide: what it keeps of the hand's motion, where it may lie, how high it is and how it leans
    for (const s of slides) {
      const mine = drag?.s === s ? drag : null;
      const held = !!mine?.on;
      const posed = pose?.i === s.i ? pose.kind : null;
      let over = false;
      let snapped = held && mine.snapped;

      if (!held && !posed) {
        if (!still && dt > 0 && (s.vel.x || s.vel.z || s.vel.w)) {
          // sliding on the paper stops it; in the air next to nothing does
          const mu = lerp(1.6, 6.5, 1 - clamp01(s.lift.x));
          const k = Math.exp(-mu * dt);
          s.at.x += (s.vel.x * (1 - k)) / mu;
          s.at.z += (s.vel.z * (1 - k)) / mu;
          s.at.yaw += (s.vel.w * (1 - k)) / mu;
          s.vel.x *= k;
          s.vel.z *= k;
          s.vel.w *= k;
          if (Math.hypot(s.vel.x, s.vel.z) < 0.2 && Math.abs(s.vel.w) < 0.03) s.vel.x = s.vel.z = s.vel.w = 0;
          moving = true;
        }
        if (s.moved) {
          // let go over the projector without going in (a cancelled touch): it comes off it before it comes down
          const x = s.at.x;
          const z = s.at.z;
          over = contain(s, still ? Infinity : dt) > 0.4;
          if (x !== s.at.x || z !== s.at.z) {
            dirty = true;
            if (!still) moving = true;
          }
        }
      }
      if (posed) {
        snapped = posed === "snap";
        if (posed === "over") s.at = { x: 3.2, z: 2.4, yaw: 0 };
        if (posed === "snap") s.at = { x: 0.6, z: GATE_Z + 0.5, yaw: 0 };
      }
      const box = boxOf(s);
      s.gap = Math.min(gapTo(box, OBSTACLES[0]), gapTo(box, OBSTACLES[1]));

      const here = load?.s === s;
      ease(s.gate.b, here && (load?.d || still || s.floor.x > OVER_Y * 0.7) ? 1 : 0, here ? 13 : 9.5, 0.95);
      const up = held || !!posed || here || s.gate.b.x > 0.12;
      // in the hand it goes up before its edge reaches the projector, and stays up while any of it is over it
      if (up) over = s.gap < NEAR || here || s.gate.b.x > 0.12;
      const peek = !drag && !load && (s === hover || s === focused) && s.dev.value > 0.99;
      const liftTo = up ? LIFT : mine?.held ? PRESS : peek ? PEEK : 0;
      ease(s.lift, liftTo, liftTo ? 30 : 24, liftTo ? 0.5 : 0.62);
      if (!liftTo && s.lift.x < 0) {
        // down: it meets the sheet and comes up off it once, a little
        s.lift.x = -s.lift.x;
        s.lift.v = -s.lift.v;
      }
      ease(s.floor, over ? OVER_Y : 0, over ? 42 : 26, over ? 1 : 0.8);
      if (s.drop) {
        // let go, it comes down along the line of sight: it lands where it was seen, not nearer the middle of the view
        if (deskPoint(s.drop.cx, s.drop.cy, REST_Y + s.rank * 0.02 + heightOf(s), P)) {
          s.at.x += P.x - s.drop.x;
          s.at.z += P.y - s.drop.z;
          s.drop.x = P.x;
          s.drop.z = P.y;
        }
        if (held || (!s.lift.x && !s.lift.v && !s.floor.x && !s.floor.v)) s.drop = null;
      }
      // the slot takes it almost all the way: what is left of the hand's motion keeps it alive
      const drawn = held ? mine.over : posed === "over" || posed === "snap";
      ease(s.pull, snapped ? 0.92 : drawn ? 0.16 : 0, snapped ? 30 : 22, snapped ? 0.6 : 0.9);
      ease(s.stand, snapped ? STAND : 0, 22, 0.62);

      // it leans into the way it is carried; lying under the pointer it rocks to where the pointer presses
      let tx = 0;
      let tz = 0;
      const c = Math.cos(s.at.yaw);
      const sn = Math.sin(s.at.yaw);
      if (held && mine) {
        const vx = mine.qx.v * c - mine.qz.v * sn;
        const vz = mine.qx.v * sn + mine.qz.v * c;
        // from above a lean only shows once it is steep: the leading edge dips well into the motion
        tx = clamp(vz * 0.009, 0.4);
        tz = clamp(-vx * 0.009, 0.4);
      } else if (posed === "held") {
        tx = 0.11;
        tz = -0.14;
      } else if ((peek && s === hover) || (mine && !mine.touch)) {
        if (deskPoint(mine ? mine.cx : hoverAt.x, mine ? mine.cy : hoverAt.y, s.group.position.y, P)) {
          const dx = P.x - s.at.x;
          const dz = P.y - s.at.z;
          const k = mine ? 0.12 : 0.085;
          tx = clamp((dx * sn + dz * c) / (S / 2), 1) * k;
          tz = -clamp((dx * c - dz * sn) / (S / 2), 1) * k;
        }
      }
      ease(s.tiltX, tx, held ? 22 : 26, held ? 0.5 : 0.7);
      ease(s.tiltZ, tz, held ? 22 : 26, held ? 0.5 : 0.7);
    }

    // slides lying on the desk make room for each other
    for (let i = 0; i < slides.length; i++) {
      for (let j = i + 1; j < slides.length; j++) {
        const a = slides[i];
        const b = slides[j];
        const down = (s: Slide) =>
          load?.s !== s && s.gate.b.x < 0.05 && drag?.s !== s && pose?.i !== s.i && s.lift.x < 0.6 && s.floor.x < 0.5 && s.dev.value > 0.99;
        if (!down(a) || !down(b)) continue;
        const boxA = boxOf(a);
        const boxB = boxOf(b);
        const ways = pushWays(boxA, boxB);
        if (!ways) continue;
        // the one put down last (on top) keeps more of its place
        const fair = a.rank > b.rank ? 0.3 : 0.7;
        // they part the shortest way that leaves both where they may lie: between the desk's edge and the
        // projector there is only room in single file, so the short way is often shut for one of them, or both
        const offA = amiss(boxA) + 0.02;
        const offB = amiss(boxB) + 0.02;
        let m = ways[0];
        let share = fair;
        search: for (const way of ways) {
          for (const part of [fair, 0, 1]) {
            const da = way.depth * part;
            const db = way.depth * (1 - part);
            if (
              amiss({ ...boxA, x: boxA.x + way.x * da, z: boxA.z + way.z * da }) <= offA &&
              amiss({ ...boxB, x: boxB.x - way.x * db, z: boxB.z - way.z * db }) <= offB
            ) {
              m = way;
              share = part;
              break search;
            }
          }
        }
        const step = still ? m.depth : Math.min(m.depth, (26 * m.depth + 5) * dt);
        if (step <= 0) continue;
        a.at.x += m.x * step * share;
        a.at.z += m.z * step * share;
        b.at.x -= m.x * step * (1 - share);
        b.at.z -= m.z * step * (1 - share);
        // pushed off their centres, they turn a little
        const turn = clamp(((a.at.x - b.at.x) * m.z - (a.at.z - b.at.z) * m.x) * 0.012 * step, 0.03);
        a.at.yaw += turn;
        b.at.yaw -= turn;
        a.moved = b.moved = true;
        if (still) dirty = true;
        else moving = true;
      }
    }

    for (const s of slides) place(s);

    // which title is shown
    const cap = !drag?.on && !load && level.x < 0.01 ? hover ?? focused : null;
    const ci = cap && cap.dev.value > 0.99 ? cap.i : -1;
    if (ci !== captionFor) {
      captionFor = ci;
      io.caption(ci);
      dirty = true;
    }

    if (drag) traced = drag.s;
    if (trace && traced) {
      const s = traced;
      trace.push({
        t: now,
        dt,
        held: hand ? 1 : 0,
        over: hand?.over ? 1 : 0,
        snap: hand?.snapped ? 1 : 0,
        px: hand ? hand.target.x : NaN,
        pz: hand ? hand.target.y : NaN,
        qx: hand ? hand.qx.x : NaN,
        qz: hand ? hand.qz.x : NaN,
        x: s.at.x,
        z: s.at.z,
        yaw: s.at.yaw,
        gx: s.group.position.x - L.proj.x,
        gy: s.group.position.y,
        gz: s.group.position.z - L.proj.y,
        lift: s.lift.x,
        floor: s.floor.x,
        pull: s.pull.x,
        stand: s.stand.x,
        tx: s.tiltX.x,
        tz: s.tiltZ.x,
        vx: s.vel.x,
        vz: s.vel.z,
        level: level.x,
        near,
        gateY: s.gate.y.x,
        gateX: s.gate.x.x,
        b: s.gate.b.x,
        load: load ? 1 : 0,
      });
    }

    if (moving) dirty = true;
    // while one looks at a slide the dust and the haze go on, at half the pace of the screen
    if (load && !still && !hushed && !tired && now - drawnAt > 30) dirty = true;
    if (!dirty) return;
    dirty = false;
    drawnAt = now;
    applyLook();
    air.draw(near >= 1 && beam.mesh.visible, renderer, scene, camera, L.w, L.h);
    renderer.render(scene, camera);
    drew = true;
    if (!load && !level.x) syncAnchors();
  };

  return {
    update,
    resize: (w, h) => {
      layout(w, h);
      update(0, 0);
    },
    dispose: () => {
      disposed = true;
      if (drag) window.clearTimeout(drag.timer);
      listeners.forEach(([t, type, fn, o]) => t.removeEventListener(type, fn, o));
      textRO?.disconnect();
      delete host.dataset.dragging;
      setOver(false);
      load?.reel.dispose();
      load = null;
      offDecks();
      io.bind(null);
      delete host.dataset.level;
      slides.forEach((s) => {
        s.parts.tex.dispose();
        s.film.dispose();
        releaseSlideGeometry();
      });
      model.dispose();
      air.dispose();
      env.dispose();
      disposeObject(scene);
      if (process.env.NODE_ENV !== "production") delete (window as unknown as { __projector?: unknown }).__projector;
    },
  };
}
