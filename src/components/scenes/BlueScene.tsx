"use client";

import { useRef } from "react";
import * as THREE from "three";
import { disposeObject, useThreeScene, type SceneCtx } from "./useThreeScene";
import { measureStory, storyAt, type Story } from "./story";

/**
 * BLUE — one ship, built the way the game builds them: a graph of parts.
 *
 * The ship hangs in front of the trailer's light, and every passage of the
 * write-up shows it in another state:
 *   verbs      → the See / Aim / Move / Fire / Detect parts are called out
 *   graph      → the ship comes apart into vertices and edges
 *   build      → a holographic part is previewed, validated, confirmed
 *   state / snap → the same loop, read as build states and as snapping
 *   fracture   → a part is destroyed, connected components drift apart
 * The fracture is not scripted: the scene runs a connected-component search on
 * its own part graph, the way the game does.
 */

/* ----------------------------- background ---------------------------- */

const SPACE_VERT = /* glsl */ `
  varying vec2 vNdc;
  void main() {
    vNdc = position.xy;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

const SPACE_FRAG = /* glsl */ `
  precision highp float;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform vec3 uLight;
  uniform float uTime;
  varying vec2 vNdc;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float hash3(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 5; i++) {
      s += a * noise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
    vec3 dir = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);

    float ca = dot(dir, uLight);
    float a = acos(clamp(ca, -1.0, 1.0));
    vec3 e0 = normalize(cross(uLight, vec3(0.0, 1.0, 0.0)));
    vec3 e1 = cross(e0, uLight);
    vec2 ring = normalize(vec2(dot(dir, e0), dot(dir, e1)) + 1e-5);

    // deep blue, lighter towards the light
    vec3 col = mix(vec3(0.003, 0.006, 0.02), vec3(0.012, 0.032, 0.105), smoothstep(-0.5, 1.0, ca));

    // the light: hard wedges of peach and steel blue streaming out of one point
    float broad = noise(ring * 4.0 + 3.0) * 0.62 + noise(ring * 9.0 + 11.0) * 0.38;
    float fine = noise(ring * 21.0 + 5.0) * 0.6 + noise(ring * 47.0 + uTime * 0.015) * 0.4;
    float wedge = smoothstep(0.5, 0.58, broad);
    float streak = smoothstep(0.52, 0.66, fine);
    float warm = smoothstep(0.4, 0.5, noise(ring * 2.3 + 20.0));
    float reach = exp(-a * 1.05) * smoothstep(0.0, 0.06, a);
    float amt = (wedge * 0.7 + streak * 0.3 * (0.3 + wedge)) * reach;
    // cool rays add to the sky; warm ones replace it, or they wash out to grey-pink
    vec3 cool = col + vec3(0.36, 0.5, 0.8) * amt;
    vec3 hot = vec3(1.0, 0.55, 0.29) * (amt * 1.15 + 0.015);
    col = mix(cool, hot, warm * smoothstep(0.0, 0.22, amt));
    col += vec3(0.05, 0.09, 0.22) * exp(-a * 2.4);

    // the source itself
    col += vec3(1.0, 0.95, 0.9) * (exp(-a * a * 1400.0) * 2.0 + exp(-a * 14.0) * 0.7);

    // a dark red nebula on the far side
    vec3 nd = normalize(vec3(-0.72, -0.08, 0.69));
    float nb = smoothstep(0.2, 0.95, dot(dir, nd));
    float nn = fbm(dir.xy * 2.6 + dir.z * 1.7 + 4.0);
    col += vec3(0.3, 0.025, 0.04) * nb * smoothstep(0.45, 0.85, nn) * 0.4 + vec3(0.02, 0.006, 0.04) * nb * nn;

    // stars
    vec3 p = dir * 230.0;
    vec3 ip = floor(p);
    float h = hash3(ip);
    float star = step(0.9962, h) * smoothstep(0.44, 0.0, length(fract(p) - 0.5)) * (0.35 + 0.65 * fract(h * 917.0));
    col += vec3(0.85, 0.9, 1.0) * star * (1.0 - 0.75 * exp(-a * 3.0));

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

const PLUME_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const PLUME_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uPower;
  varying vec2 vUv;
  void main() {
    float along = 1.0 - vUv.y; // 0 at the nozzle
    float flick = 0.85 + 0.15 * sin(uTime * 31.0 + vUv.x * 40.0);
    float a = pow(1.0 - along, 2.4) * 0.55 * flick * uPower;
    vec3 c = mix(vec3(0.75, 0.9, 1.0), vec3(0.2, 0.42, 1.0), along);
    gl_FragColor = vec4(c * a, a);
  }
`;

/* ------------------------------ helpers ------------------------------ */

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number) => t * t * (3 - 2 * t);
const ramp = (v: number, a: number, b: number) => smooth(clamp01((v - a) / (b - a)));

function mulberry(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, srgb = true) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d")!, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Connected components of the part graph once some parts are gone. */
function components(ids: string[], edges: [string, string][], removed: Set<string>) {
  const adj = new Map<string, string[]>();
  for (const id of ids) adj.set(id, []);
  for (const [a, b] of edges) {
    if (removed.has(a) || removed.has(b)) continue;
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const id of ids) {
    if (removed.has(id) || seen.has(id)) continue;
    const comp: string[] = [];
    const queue = [id];
    seen.add(id);
    while (queue.length) {
      const cur = queue.pop()!;
      comp.push(cur);
      for (const n of adj.get(cur)!) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

interface Shot {
  az: number;
  el: number;
  dist: number;
  target: [number, number, number];
  /** how far the ship is pushed to the right of the frame (fraction of the width) */
  shift: number;
}

// one shot per stop: opening, each passage, the end
const SHOTS: Shot[] = [
  { az: 0.62, el: -0.07, dist: 31, target: [-1.2, 0.3, 0], shift: 0.25 }, //  title: the light behind the ship
  { az: 1.0, el: 0.1, dist: 50, target: [-1.2, 0, 0], shift: 0.34 }, //      film
  { az: 0.36, el: 0.46, dist: 31, target: [-1.2, 0, 0], shift: 0.21 }, //    verbs
  { az: -0.42, el: 0.36, dist: 35, target: [-1.3, 0, 0], shift: 0.23 }, //   graph
  { az: 0.95, el: 0.62, dist: 13.5, target: [-0.3, 1.0, 0], shift: 0.25 }, // build: looking back along the hull
  { az: 0.45, el: 0.5, dist: 12.5, target: [-0.5, 1.0, 0], shift: 0.3 }, //   states
  { az: 0.0, el: 1.2, dist: 9.2, target: [-0.75, 1.1, 0], shift: 0.31 }, //   snap: straight down on the port
  { az: 2.25, el: 0.2, dist: 33, target: [-2.6, 0, 0], shift: 0.22 }, //     fracture
  { az: 2.75, el: 0.06, dist: 52, target: [-2.6, 0, 0], shift: 0.1 }, //     end
];

const TEXT = {
  en: {
    see: "See",
    aim: "Aim",
    fire: "Fire",
    move: "Move",
    detect: "Detect",
    vertex: "Part = vertex",
    edge: "Connection = edge",
    build: ["1 · Client-side preview", "2 · Server validation", "3 · Authoritative confirmation", ""],
    valid: "Valid",
    invalid: "Invalid",
    snapped: "Snapped",
    comps: (n: number) => `Connected components: ${n}`,
  },
  zh: {
    see: "看 See",
    aim: "瞄 Aim",
    fire: "射 Fire",
    move: "动 Move",
    detect: "探 Detect",
    vertex: "零件 = 顶点",
    edge: "连接 = 边",
    build: ["1 · 客户端预览", "2 · 服务器校验", "3 · 权威确认", ""],
    valid: "有效",
    invalid: "无效",
    snapped: "已吸附",
    comps: (n: number) => `连通分量：${n}`,
  },
};
const STATES = ["Flight", "Free", "Selected", "Attaching", "Deletion"];

function buildScene(ctx: SceneCtx, labelHost: HTMLElement | null, captionEl: HTMLElement | null) {
  const { renderer } = ctx;
  const narrow = () => ctx.width < 900;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(ctx.width, ctx.height, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, ctx.width / ctx.height, 0.1, 400);
  const rand = mulberry(1977);
  const LIGHT = new THREE.Vector3(-0.78, 0.26, -0.57).normalize();

  /* ---- what the hull reflects: the light, the blue, and a lot of dark ---- */
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(60, 16, 12), new THREE.MeshBasicMaterial({ color: "#05080f", side: THREE.BackSide })));
  const envPanel = (hex: string, power: number, dir: THREE.Vector3, size: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(power), side: THREE.DoubleSide }));
    m.position.copy(dir).normalize().multiplyScalar(40);
    m.lookAt(0, 0, 0);
    envScene.add(m);
  };
  envPanel("#fff0de", 16, LIGHT, 24);
  envPanel("#e6ebf7", 3.2, new THREE.Vector3(0.7, 0.25, 0.7), 34);
  envPanel("#ffb48a", 4, new THREE.Vector3(0.1, 1, -0.2), 16);
  envPanel("#3f72ff", 3, new THREE.Vector3(0.3, -1, 0.1), 34);
  envPanel("#dfe6f5", 2.4, new THREE.Vector3(-0.5, 0.2, 0.85), 26);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(envScene, 0.035);
  scene.environment = envRT.texture;
  pmrem.dispose();
  disposeObject(envScene);

  const key = new THREE.DirectionalLight("#fff1e2", 3.4);
  key.position.copy(LIGHT).multiplyScalar(40);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera;
  sc.left = -13;
  sc.right = 13;
  sc.top = 13;
  sc.bottom = -13;
  sc.near = 10;
  sc.far = 80;
  key.shadow.bias = -0.0008;
  key.shadow.normalBias = 0.03;
  const studio = new THREE.DirectionalLight("#f6f4ff", 2.3);
  const fill = new THREE.DirectionalLight("#4d7dff", 0.5);
  fill.position.set(6, -30, 10);
  const rim = new THREE.DirectionalLight("#ffb48a", 0.6);
  rim.position.set(4, 30, -12);
  scene.add(key, key.target, studio, studio.target, fill, rim, new THREE.HemisphereLight("#c9d6ff", "#0a0f1e", 0.3));

  /* ---- background ---- */
  const spaceU = {
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uLight: { value: LIGHT.clone() },
    uTime: { value: 0 },
  };
  const space = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({ vertexShader: SPACE_VERT, fragmentShader: SPACE_FRAG, uniforms: spaceU, depthTest: false, depthWrite: false, toneMapped: false })
  );
  space.frustumCulled = false;
  space.renderOrder = -10;
  scene.add(space);

  /* ---- surfaces ---- */
  const hullTex = canvasTexture(512, (g, s) => {
    g.fillStyle = "#e6e8ec";
    g.fillRect(0, 0, s, s);
    const r = mulberry(3);
    // panels of slightly different whites
    for (let y = 0; y < s; y += 128) {
      let x = 0;
      while (x < s) {
        const w = Math.min(s - x, 96 + Math.floor(r() * 3) * 80);
        const v = 226 + Math.floor(r() * 20);
        g.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
        g.fillRect(x, y, w, 128);
        if (r() < 0.22) {
          g.fillStyle = "rgba(70,80,100,0.35)";
          g.fillRect(x + 14, y + 20, 30, 10);
        }
        g.strokeStyle = "rgba(70,80,100,0.3)";
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, y + 0.5, w, 128);
        x += w;
      }
    }
  });
  const hullBump = canvasTexture(
    512,
    (g, s) => {
      g.fillStyle = "#808080";
      g.fillRect(0, 0, s, s);
      const r = mulberry(3);
      for (let y = 0; y < s; y += 128) {
        let x = 0;
        while (x < s) {
          const w = Math.min(s - x, 96 + Math.floor(r() * 3) * 80);
          r();
          r();
          g.strokeStyle = "#3a3a3a";
          g.lineWidth = 2;
          g.strokeRect(x + 0.5, y + 0.5, w, 128);
          x += w;
        }
      }
    },
    false
  );
  const foilBump = canvasTexture(
    256,
    (g, s) => {
      const r = mulberry(9);
      g.fillStyle = "#808080";
      g.fillRect(0, 0, s, s);
      for (let i = 0; i < 900; i++) {
        const x = r() * s;
        const y = r() * s;
        const v = Math.floor(96 + r() * 80);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + (r() - 0.5) * 44, y + (r() - 0.5) * 44);
        g.lineTo(x + (r() - 0.5) * 44, y + (r() - 0.5) * 44);
        g.closePath();
        g.fill();
      }
    },
    false
  );
  const solarTex = canvasTexture(256, (g, s) => {
    g.fillStyle = "#2c323d";
    g.fillRect(0, 0, s, s);
    const r = mulberry(5);
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 4; x++) {
        const v = 104 + Math.floor(r() * 26);
        g.fillStyle = `rgb(${v - 4},${v + 4},${v + 20})`;
        g.fillRect(x * 64 + 2, y * 32 + 2, 60, 28);
      }
    g.strokeStyle = "rgba(20,24,32,0.7)";
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(i * 64, 0);
      g.lineTo(i * 64, s);
      g.stroke();
    }
  });
  const radTex = canvasTexture(128, (g, s) => {
    g.fillStyle = "#d9dce2";
    g.fillRect(0, 0, s, s);
    g.fillStyle = "#b5bac4";
    for (let i = 0; i < 8; i++) g.fillRect(0, i * 16, s, 3);
  });
  const glowTex = canvasTexture(128, (g, s) => {
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.55)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  });
  const meshTex = canvasTexture(128, (g, s) => {
    g.fillStyle = "#e9b040";
    g.fillRect(0, 0, s, s);
    g.strokeStyle = "rgba(60,36,6,0.85)";
    g.lineWidth = 2;
    for (let i = -s; i < s * 2; i += 16) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i + s, s);
      g.moveTo(i, s);
      g.lineTo(i + s, 0);
      g.stroke();
    }
  });
  meshTex.repeat.set(2, 1.5);
  foilBump.repeat.set(4, 3);
  const textures = [hullTex, hullBump, foilBump, solarTex, radTex, glowTex, meshTex];

  const hull = new THREE.MeshStandardMaterial({ color: "#e6e9ef", map: hullTex, bumpMap: hullBump, bumpScale: 0.8, roughness: 0.5, metalness: 0.18 });
  const shell = new THREE.MeshStandardMaterial({ color: "#e8ebf0", roughness: 0.48, metalness: 0.18, flatShading: true });
  const ribMat = new THREE.LineBasicMaterial({ color: "#2a2f38" });
  const goldMesh = new THREE.MeshStandardMaterial({ color: "#ffffff", map: meshTex, roughness: 0.4, metalness: 0.9, envMapIntensity: 1.8 });
  const hullFlat = hull.clone();
  hullFlat.flatShading = true;
  const hullDark = new THREE.MeshStandardMaterial({ color: "#8d949f", roughness: 0.55, metalness: 0.35 });
  const band = new THREE.MeshStandardMaterial({ color: "#474e5b", roughness: 0.5, metalness: 0.55 });
  const gold = new THREE.MeshStandardMaterial({ color: "#f0b84a", roughness: 0.34, metalness: 1, bumpMap: foilBump, bumpScale: 1.1, envMapIntensity: 2.2 });
  const alu = new THREE.MeshStandardMaterial({ color: "#b3bac4", roughness: 0.38, metalness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: "#23262c", roughness: 0.42, metalness: 0.85, side: THREE.DoubleSide });
  const glass = new THREE.MeshStandardMaterial({ color: "#0a1222", roughness: 0.08, metalness: 0.9, envMapIntensity: 1.6 });
  const solar = new THREE.MeshStandardMaterial({ color: "#ffffff", map: solarTex, roughness: 0.3, metalness: 0.75, envMapIntensity: 1.4 });
  const radiator = new THREE.MeshStandardMaterial({ color: "#ffffff", map: radTex, roughness: 0.6, metalness: 0.2, emissive: "#ff5a1e", emissiveIntensity: 0.05 });
  const hot = new THREE.MeshBasicMaterial({ color: new THREE.Color("#a9d4ff").multiplyScalar(3) });
  const lensGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color("#4d8dff").multiplyScalar(2.2) });

  /* ---- ship ---- */
  const ship = new THREE.Group();
  scene.add(ship);

  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  /** a cylinder (or cone frustum) lying along X: rBack at -X, rFront at +X */
  const cylX = (rBack: number, rFront: number, len: number, seg = 28, open = false, thetaStart = 0, thetaLen = Math.PI * 2) => {
    const g = new THREE.CylinderGeometry(rFront, rBack, len, seg, 1, open, thetaStart, thetaLen);
    g.rotateZ(-Math.PI / 2);
    return g;
  };
  /** an octagonal prism along X with a flat face on top */
  const octX = (r: number, len: number) => {
    const g = cylX(r, r, len, 8);
    g.rotateX(Math.PI / 8);
    return g;
  };
  const strut = (parent: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material) => {
    const len = a.distanceTo(b);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  interface Part {
    id: string;
    group: THREE.Group;
    home: THREE.Vector3;
    /** where it goes when the ship is laid out as a graph */
    out: THREE.Vector3;
  }
  const parts: Part[] = [];
  const part = (id: string, x: number, y: number, z: number, ox: number, oy: number, oz: number) => {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    ship.add(group);
    const p: Part = { id, group, home: V(x, y, z), out: V(ox, oy, oz) };
    parts.push(p);
    return group;
  };

  const APO = 1.25 * Math.cos(Math.PI / 8); // distance of the core's flat faces

  // core
  const core = part("core", 0, 0, 0, 0, 0, 0);
  add(core, octX(1.25, 2.6), hullFlat);
  add(core, octX(1.275, 0.24), band, 0.85);
  add(core, octX(1.31, 0.12), hullDark, 1.3);
  add(core, octX(1.31, 0.12), hullDark, -1.3);
  for (const px of [-0.75, 0.6]) add(core, new THREE.CylinderGeometry(0.44, 0.44, 0.06, 24), dark, px, APO + 0.02, 0);
  add(core, new THREE.CylinderGeometry(0.44, 0.44, 0.06, 24), dark, 0, -APO - 0.02, 0);

  // command module: a geodesic sphere, as on the ships in the trailer
  const SPH = 1.4;
  const cabin = part("cabin", 2.85, 0, 0, 3.8, 0, 0);
  const geodesic = new THREE.IcosahedronGeometry(SPH, 2);
  add(cabin, geodesic, shell);
  const ribs = new THREE.LineSegments(new THREE.EdgesGeometry(geodesic, 1), ribMat);
  ribs.scale.setScalar(1.004);
  cabin.add(ribs);
  add(cabin, cylX(0.84, 0.84, 0.5, 24), hullDark, -1.45);
  add(cabin, cylX(0.6, 0.52, 0.34, 24), dark, SPH - 0.04);
  add(cabin, cylX(0.38, 0.38, 0.36, 24), glass, SPH - 0.02);
  // a patch of gold mesh on the flank
  add(cabin, new THREE.SphereGeometry(SPH + 0.02, 20, 12, 0.95, 1.2, 0.7, 0.95), goldMesh);

  // sensor head — See
  const sensor = part("sensor", 0.6, APO + 0.9, 0, 0.3, 3.1, 0);
  add(sensor, new THREE.CylinderGeometry(0.05, 0.09, 0.9, 10), alu, 0, -0.45, 0);
  const sensorHead = new THREE.Group();
  sensor.add(sensorHead);
  add(sensorHead, new THREE.BoxGeometry(0.56, 0.34, 0.44), hull, 0, 0.14, 0);
  add(sensorHead, cylX(0.14, 0.16, 0.2, 20), glass, 0.34, 0.14, 0);
  add(sensorHead, new THREE.TorusGeometry(0.165, 0.018, 8, 24), lensGlow, 0.44, 0.14, 0).rotation.y = Math.PI / 2;

  // turret — Aim + Fire
  const turret = part("turret", 2.85, SPH + 0.33, 0, 4.1, 3.0, 0);
  add(turret, new THREE.CylinderGeometry(0.55, 0.62, 0.3, 24), hullDark, 0, -0.2, 0);
  const turretHead = new THREE.Group();
  turret.add(turretHead);
  add(turretHead, new THREE.BoxGeometry(0.85, 0.46, 0.72), hull, 0.05, 0.18, 0);
  add(turretHead, new THREE.BoxGeometry(0.3, 0.3, 0.74), band, -0.3, 0.2, 0);
  const barrels = new THREE.Group();
  barrels.position.set(0.4, 0.2, 0);
  turretHead.add(barrels);
  for (const bz of [-0.17, 0.17]) {
    add(barrels, cylX(0.06, 0.06, 1.05, 12), dark, 0.52, 0, bz);
    add(barrels, cylX(0.09, 0.09, 0.2, 12), dark, 1.0, 0, bz);
  }

  // dish — Detect
  const dish = part("dish", 2.85, -SPH - 0.68, 0, 4.1, -3.1, 0);
  add(dish, new THREE.CylinderGeometry(0.05, 0.05, 0.7, 8), alu, 0, 0.35, 0);
  const dishHead = new THREE.Group();
  dishHead.rotation.z = -2.05;
  dish.add(dishHead);
  const parabola: THREE.Vector2[] = [];
  for (let i = 0; i <= 14; i++) {
    const rr = (i / 14) * 0.9;
    parabola.push(new THREE.Vector2(rr, rr * rr * 0.42));
  }
  const dishMat = hull.clone();
  dishMat.side = THREE.DoubleSide;
  dishMat.map = null;
  dishMat.bumpMap = null;
  add(dishHead, new THREE.LatheGeometry(parabola, 36), dishMat);
  add(dishHead, new THREE.CylinderGeometry(0.025, 0.025, 0.6, 6), alu, 0, 0.3, 0);
  add(dishHead, new THREE.BoxGeometry(0.12, 0.1, 0.12), dark, 0, 0.62, 0);

  // weapon pods
  for (const side of [1, -1]) {
    const pod = part(side > 0 ? "podR" : "podL", 0.1, -0.1, side * 2.0, 0.1, -0.1, side * 3.6);
    add(pod, new THREE.BoxGeometry(0.5, 0.22, 0.8), hullDark, 0, 0, -side * 0.55);
    add(pod, new THREE.BoxGeometry(2.3, 0.86, 0.86), hull);
    add(pod, new THREE.BoxGeometry(0.5, 0.88, 0.88), band, -0.6);
    add(pod, new THREE.BoxGeometry(0.08, 0.74, 0.74), dark, 1.19);
    for (const ty of [-0.19, 0.19]) for (const tz of [-0.19, 0.19]) add(pod, cylX(0.13, 0.13, 0.06, 16), glass, 1.25, ty, tz);
  }

  // spine truss
  const spine = part("spine", -3.3, 0, 0, -4.4, 0, 0);
  {
    const h = 0.42;
    const corners: [number, number][] = [[h, h], [h, -h], [-h, -h], [-h, h]];
    for (const [cy, cz] of corners) strut(spine, V(-2, cy, cz), V(2, cy, cz), 0.045, alu);
    for (let i = 0; i <= 5; i++) {
      const x = -2 + i * 0.8;
      for (let k = 0; k < 4; k++) {
        const [ay, az] = corners[k];
        const [by, bz] = corners[(k + 1) % 4];
        strut(spine, V(x, ay, az), V(x, by, bz), 0.03, alu);
        if (i < 5) strut(spine, V(x, ay, az), V(x + 0.8, by, bz), 0.022, alu);
      }
    }
    add(spine, cylX(0.13, 0.13, 4.0, 12), gold);
  }

  // propellant tanks, wrapped in foil
  for (const side of [1, -1]) {
    const tank = part(side > 0 ? "tankT" : "tankB", -3.3, side * 1.02, 0, -4.4, side * 2.7, 0);
    for (const tx of [-0.85, 0.85]) {
      const g = new THREE.CapsuleGeometry(0.52, 0.7, 10, 28);
      g.rotateZ(Math.PI / 2);
      add(tank, g, gold, tx);
      add(tank, cylX(0.535, 0.535, 0.07, 28), dark, tx - 0.22);
      add(tank, cylX(0.535, 0.535, 0.07, 28), dark, tx + 0.22);
    }
  }

  // solar ribbons: four long segmented arrays in an X around the spine
  const RIBBONS: [string, number][] = [
    ["solarA", 0.62],
    ["solarB", Math.PI - 0.62],
    ["solarC", Math.PI + 0.62],
    ["solarD", -0.62],
  ];
  for (const [id, phi] of RIBBONS) {
    const dy = Math.sin(phi);
    const dz = Math.cos(phi);
    const arr = part(id, -3.3, dy * 4.9, dz * 4.9, -4.4, dy * 8.4, dz * 8.4);
    const wing = new THREE.Group();
    wing.rotation.x = -phi; // local +Z points away from the spine
    wing.rotateY(-0.16); // swept back
    wing.rotateZ(0.55); // feathered
    arr.add(wing);
    strut(wing, V(0, 0, -4.25), V(0, 0, 4.3), 0.04, alu);
    for (let i = 0; i < 8; i++) {
      const z = -2.85 + i * 0.96;
      add(wing, new THREE.BoxGeometry(0.84, 0.025, 0.86), solar, 0, 0.035, z);
      add(wing, new THREE.BoxGeometry(0.9, 0.02, 0.9), hullDark, 0, 0.008, z);
    }
  }

  // radiators — Thermal
  for (const side of [1, -1]) {
    const rad = part(side > 0 ? "radT" : "radB", -5.85, side * 2.0, 0, -7.6, side * 3.6, 0);
    add(rad, new THREE.BoxGeometry(1.15, 2.1, 0.05), radiator);
    add(rad, new THREE.BoxGeometry(0.1, 0.5, 0.1), alu, 0, -side * 1.2, 0);
  }

  // engine block — Move
  const engine = part("engine", -6.0, 0, 0, -8.2, 0, 0);
  add(engine, octX(1.3, 0.2), hullDark, 0.6);
  add(engine, cylX(1.0, 1.2, 1.0, 24), hull, 0);
  add(engine, cylX(1.215, 1.23, 0.36, 24), gold, 0.26);
  const plumeU = { uTime: { value: 0 }, uPower: { value: 1 } };
  const plumeMat = new THREE.ShaderMaterial({
    vertexShader: PLUME_VERT,
    fragmentShader: PLUME_FRAG,
    uniforms: plumeU,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const glowMat = new THREE.SpriteMaterial({ map: glowTex, color: "#8fc2ff", blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false });
  const glows: THREE.Sprite[] = [];
  const bell = (y: number, z: number, throat: number, exit: number, len: number) => {
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= 12; i++) {
      const k = i / 12;
      pts.push(new THREE.Vector2(throat + (exit - throat) * Math.pow(k, 0.6), k * len));
    }
    const g = new THREE.LatheGeometry(pts, 28);
    g.rotateZ(Math.PI / 2); // opens towards -X
    add(engine, g, dark, -0.5, y, z);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(throat * 2.1, 20), hot);
    disc.rotation.y = -Math.PI / 2;
    disc.position.set(-0.5 - len * 0.3, y, z);
    engine.add(disc);
    const plume = new THREE.Mesh(new THREE.CylinderGeometry(exit * 0.2, exit * 0.82, len * 3.4, 20, 1, true), plumeMat);
    plume.rotation.z = -Math.PI / 2; // +Y (uv.y = 1) to +X, i.e. the wide end at the nozzle
    plume.position.set(-0.5 - len * 0.75 - len * 1.7, y, z);
    engine.add(plume);
    const s = new THREE.Sprite(glowMat);
    s.position.set(-0.5 - len, y, z);
    s.scale.setScalar(exit * 4.2);
    engine.add(s);
    glows.push(s);
  };
  for (const ang of [Math.PI / 2, (Math.PI * 7) / 6, (Math.PI * 11) / 6]) bell(Math.sin(ang) * 0.62, Math.cos(ang) * 0.62, 0.2, 0.6, 1.25);

  /* ---- the part graph ---- */
  const EDGES: [string, string][] = [
    ["core", "cabin"], ["core", "sensor"], ["cabin", "turret"], ["cabin", "dish"], ["core", "podL"], ["core", "podR"],
    ["core", "spine"], ["spine", "tankT"], ["spine", "tankB"], ["spine", "engine"],
    ["spine", "solarA"], ["spine", "solarB"], ["spine", "solarC"], ["spine", "solarD"],
    ["tankT", "engine"], ["tankB", "engine"], ["engine", "radT"], ["engine", "radB"],
  ];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const edgeMat = new THREE.MeshBasicMaterial({ color: "#7fb0ff", transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false });
  const edgeGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 6, 1, true);
  const edgeUp = V(0, 1, 0);
  const edgeTubes = EDGES.map(() => {
    const m = new THREE.Mesh(edgeGeo, edgeMat);
    m.frustumCulled = false;
    m.renderOrder = 5;
    m.visible = false;
    ship.add(m);
    return m;
  });
  const nodeGeo = new THREE.BufferGeometry();
  const nodePos = new Float32Array(parts.length * 3);
  nodeGeo.setAttribute("position", new THREE.BufferAttribute(nodePos, 3));
  const nodeMat = new THREE.PointsMaterial({ map: glowTex, color: "#ffffff", size: 22, sizeAttenuation: false, transparent: true, opacity: 0, depthTest: false, toneMapped: false });
  const nodes = new THREE.Points(nodeGeo, nodeMat);
  nodes.frustumCulled = false;
  nodes.renderOrder = 6;
  ship.add(nodes);

  // what happens when the spine is shot away
  const lost = new Set(["spine"]);
  const comps = components(parts.map((p) => p.id), EDGES, lost);
  const spineHome = byId.get("spine")!.home;
  const fracture = new Map<string, { centre: THREE.Vector3; drift: THREE.Vector3; axis: THREE.Vector3; angle: number }>();
  for (const comp of comps) {
    const centre = new THREE.Vector3();
    for (const id of comp) centre.add(byId.get(id)!.home);
    centre.multiplyScalar(1 / comp.length);
    const drift = centre.clone().sub(spineHome);
    drift.y += (rand() - 0.5) * 1.5;
    drift.normalize().multiplyScalar(2.6 + rand() * 2.2);
    const f = { centre, drift, axis: V(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize(), angle: (rand() - 0.5) * 1.3 };
    for (const id of comp) fracture.set(id, f);
  }
  const blast = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: "#ffd2a6", blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, toneMapped: false }));
  blast.position.copy(spineHome);
  ship.add(blast);
  const DEBRIS = 60;
  const debrisGeo = new THREE.BufferGeometry();
  const debrisPos = new Float32Array(DEBRIS * 3);
  const debrisDir: THREE.Vector3[] = [];
  for (let i = 0; i < DEBRIS; i++) debrisDir.push(V(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(1.5 + rand() * 6));
  debrisGeo.setAttribute("position", new THREE.BufferAttribute(debrisPos, 3));
  const debrisMat = new THREE.PointsMaterial({ map: glowTex, color: "#ffc28f", size: 0.16, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const debris = new THREE.Points(debrisGeo, debrisMat);
  debris.frustumCulled = false;
  ship.add(debris);

  /* ---- the part being built ---- */
  const PORT = V(-0.75, APO + 0.05, 0);
  const newPart = (solid: boolean) => {
    const g = new THREE.Group();
    const geos: [THREE.BufferGeometry, THREE.Material, number, number, number][] = [
      [new THREE.BoxGeometry(0.95, 0.5, 0.72), hull, 0, 0.25, 0],
      [new THREE.BoxGeometry(0.22, 0.52, 0.74), band, -0.25, 0.25, 0],
      [cylX(0.16, 0.16, 0.5, 16), dark, 0.42, 0.3, 0.17],
      [cylX(0.16, 0.16, 0.5, 16), dark, 0.42, 0.3, -0.17],
    ];
    for (const [geo, mat, x, y, z] of geos) {
      if (solid) add(g, geo, mat, x, y, z);
      else {
        const fillMesh = new THREE.Mesh(geo, holoFill);
        fillMesh.position.set(x, y, z);
        const wire = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), holoWire);
        wire.position.set(x, y, z);
        g.add(fillMesh, wire);
      }
    }
    ship.add(g);
    return g;
  };
  const holoFill = new THREE.MeshBasicMaterial({ color: "#3b7bff", transparent: true, opacity: 0.4, depthWrite: false, toneMapped: false });
  const holoWire = new THREE.LineBasicMaterial({ color: "#e4eeff", transparent: true, opacity: 0.9, toneMapped: false });
  const ghost = newPart(false);
  const built = newPart(true);
  // attachment points on the port surface (Voronoi sites)
  const SITES = [V(-0.75, 0, 0), V(-0.3, 0, 0.32), V(-0.3, 0, -0.32), V(-1.1, 0, 0.3), V(-1.1, 0, -0.3)].map((p) => p.setY(APO + 0.07));
  const siteGeo = new THREE.BufferGeometry().setFromPoints(SITES);
  const siteMat = new THREE.PointsMaterial({ map: glowTex, color: "#9cc4ff", size: 12, sizeAttenuation: false, transparent: true, opacity: 0, depthTest: false, toneMapped: false });
  const sites = new THREE.Points(siteGeo, siteMat);
  sites.renderOrder = 6;
  ship.add(sites);
  const cellTex = canvasTexture(256, (g, size) => {
    const img = g.createImageData(size, size);
    // the canvas covers x -1.25..-0.2 (u) and z -0.44..0.44 (v) of the port face
    for (let py = 0; py < size; py++)
      for (let px = 0; px < size; px++) {
        const x = -1.25 + (px / (size - 1)) * 1.05;
        const z = -0.44 + (py / (size - 1)) * 0.88;
        let d1 = 1e9;
        let d2 = 1e9;
        for (const sp of SITES) {
          const d = Math.hypot(sp.x - x, sp.z - z);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
        const edge = px < 2 || py < 2 || px > size - 3 || py > size - 3 || d2 - d1 < 0.012;
        const o = (py * size + px) * 4;
        img.data[o] = 150;
        img.data[o + 1] = 190;
        img.data[o + 2] = 255;
        img.data[o + 3] = edge ? 235 : 26;
      }
    g.putImageData(img, 0, 0);
  });
  cellTex.wrapS = cellTex.wrapT = THREE.ClampToEdgeWrapping;
  const cellMat = new THREE.MeshBasicMaterial({ map: cellTex, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const cells = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 0.88), cellMat);
  cells.rotation.x = -Math.PI / 2;
  cells.scale.y = -1; // canvas rows run towards +z
  cells.position.set(-0.725, APO + 0.062, 0);
  cells.renderOrder = 4;
  ship.add(cells);
  const pick = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: "#ffffff", transparent: true, opacity: 0, depthTest: false, toneMapped: false }));
  pick.scale.setScalar(0.22);
  pick.renderOrder = 7;
  ship.add(pick);

  /* ---- callouts ---- */
  interface Label {
    el: HTMLElement;
    text: HTMLElement;
    world: () => THREE.Vector3;
    weight: () => number;
    wide: boolean;
    dx: number;
    /** measured width of the words, and how far they were pushed back into the frame */
    tw: number;
    tkey: string;
    nudge: number;
  }
  const labels: Label[] = [];
  const tmpW = new THREE.Vector3();
  /** dx, dy: where the words sit relative to the point, in px; no offset = a caption above it */
  const label = (world: () => THREE.Vector3, weight: () => number, dx = 0, dy = 0) => {
    if (!labelHost) return null;
    const wide = dx === 0 && dy === 0;
    const el = document.createElement("div");
    el.className = "blue-label" + (wide ? " blue-label--wide" : "");
    const text = document.createElement("span");
    if (wide) el.append(text);
    else {
      const dot = document.createElement("i");
      const lead = document.createElement("u");
      lead.style.width = `${(Math.hypot(dx, dy) - 5).toFixed(1)}px`;
      lead.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(4)}rad) translateX(5px)`;
      text.style.left = `${dx}px`;
      text.style.top = `${dy}px`;
      text.style.transform = dx < 0 ? "translate(calc(-100% - 10px), -50%)" : "translate(10px, -50%)";
      el.append(dot, lead, text);
    }
    labelHost.appendChild(el);
    const l: Label = { el, text, world, weight, wide, dx, tw: 0, tkey: "", nudge: 0 };
    labels.push(l);
    return l;
  };
  const partPos = (id: string, dx = 0, dy = 0, dz = 0) => () => byId.get(id)!.group.getWorldPosition(tmpW).add(tmpV.set(dx, dy, dz).applyQuaternion(ship.quaternion));
  const tmpV = new THREE.Vector3();
  let sCam = -1;
  let u = 0; // build loop clock
  const verbs = () => ramp(sCam, 1.55, 1.9) * (1 - ramp(sCam, 2.25, 2.5));
  const graph = () => ramp(sCam, 2.5, 2.95) * (1 - ramp(sCam, 3.3, 3.65));
  const building = () => ramp(sCam, 3.6, 3.95) * (1 - ramp(sCam, 6.35, 6.6));
  const broken = () => ramp(sCam, 6.55, 7.0);
  const lSee = label(partPos("sensor", 0.1, 0.25, 0), verbs, -44, -74);
  const lAim = label(partPos("turret", -0.1, 0.4, 0), verbs, -26, -86);
  const lFire = label(() => barrels.localToWorld(tmpW.set(1.1, 0, 0)), verbs, 30, -62);
  const lMove = label(partPos("engine", -1.5, 0.75, 0), verbs, -34, -78);
  const lDetect = label(partPos("dish", 0.35, -0.3, 0), verbs, 56, 44);
  const lVertex = label(partPos("turret", 0, 0.2, 0), graph, 36, -60);
  const lEdge = label(
    () => byId.get("cabin")!.group.getWorldPosition(tmpW).lerp(byId.get("dish")!.group.getWorldPosition(tmpV), 0.5),
    graph,
    -20,
    92
  );
  const lBuild = label(() => ghost.getWorldPosition(tmpW).add(tmpV.set(0, 0.85, 0)), building);
  const lComps = label(() => blast.getWorldPosition(tmpW), broken);

  /* ---- state ---- */
  let story: Story = measureStory(ctx.host);
  let measuredAt = -1;
  let captionKey = "";
  const camPos = new THREE.Vector3();
  const camTarget = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const ident = new THREE.Quaternion();
  const proj = new THREE.Vector3();
  const ghostPos = new THREE.Vector3();
  let viewShift = -1;
  let viewLift = -1;

  // the shots were framed at 1440×900: on other screens, back off and re-centre so the ship
  // still sits in whatever the text column leaves free
  let fitW = 0;
  let fitH = 0;
  let fitDist = 1;
  let fitShift = 0;
  const fit = () => {
    if (ctx.width === fitW && ctx.height === fitH) return;
    fitW = ctx.width;
    fitH = ctx.height;
    if (narrow()) {
      fitDist = 1.25;
      fitShift = 0;
      return;
    }
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const gutter = Math.min(Math.max(1.25 * rem, fitW * 0.06), 6.5 * rem);
    const free = Math.max(0.2, (fitW - gutter - 33 * rem) / fitW);
    fitDist = Math.min(1.7, Math.max(0.82, 0.918 / (free * (fitW / fitH))));
    fitShift = 0.5 - free / 2 - 0.213;
  };

  /** push the ship to the right of the text; on phones lift it above the title instead */
  const setShift = (shift: number, lift: number) => {
    const sx = narrow() ? 0 : shift;
    const sy = narrow() ? lift : 0;
    if (Math.abs(sx - viewShift) < 0.0005 && Math.abs(sy - viewLift) < 0.0005) return;
    viewShift = sx;
    viewLift = sy;
    if (sx === 0 && sy === 0) camera.clearViewOffset();
    else camera.setViewOffset(ctx.width, ctx.height, -ctx.width * sx, ctx.height * sy, ctx.width, ctx.height);
  };

  const resize = (w: number, h: number) => {
    camera.aspect = w / h;
    camera.fov = w / h < 0.8 ? 52 : 34;
    viewShift = -1;
    viewLift = -1;
    camera.updateProjectionMatrix();
    measuredAt = -1;
  };

  const locale = () => ((ctx.host.closest(".project") as HTMLElement | null)?.dataset.locale === "zh" ? "zh" : "en");

  /** the caption strip: where in the film are we */
  const caption = () => {
    if (!captionEl) return;
    const n = story.sections.length;
    const idx = Math.min(n, Math.max(0, Math.round(storyAt(story))));
    const article = ctx.host.closest(".project");
    const heading = idx === 0 ? article?.querySelector(".project-hero__sub") : story.sections[idx - 1]?.querySelector("h2");
    const text = heading?.textContent ?? "";
    const key = idx + "|" + text;
    if (key === captionKey) return;
    captionKey = key;
    const num = captionEl.querySelector(".blue-caption__idx");
    const line = captionEl.querySelector(".blue-caption__text");
    const bar = captionEl.querySelector<HTMLElement>(".blue-caption__bar i");
    if (num) num.textContent = `${String(idx).padStart(2, "0")} / ${String(n).padStart(2, "0")}`;
    if (line) line.textContent = text;
    if (bar) bar.style.transform = `scaleX(${n ? idx / n : 0})`;
  };

  const update = (t: number, dt: number) => {
    if (measuredAt < 0 || t - measuredAt > 0.25) {
      story = measureStory(ctx.host);
      measuredAt = t;
    }
    const sRaw = (storyAt(story) / (story.stops.length - 1)) * (SHOTS.length - 1);
    sCam = sCam < 0 || dt === 0 ? sRaw : sCam + (sRaw - sCam) * (1 - Math.exp(-dt * 2.6));
    const T = TEXT[locale()];

    /* camera */
    const i = Math.min(SHOTS.length - 2, Math.max(0, Math.floor(sCam)));
    const k = smooth(clamp01(sCam - i));
    const a = SHOTS[i];
    const b = SHOTS[i + 1];
    const az = lerp(a.az, b.az, k) + ctx.pointer.nx * 0.07 + Math.sin(t * 0.11) * 0.03;
    const el = lerp(a.el, b.el, k) - ctx.pointer.ny * 0.04 + Math.sin(t * 0.09) * 0.015;
    fit();
    const dist = lerp(a.dist, b.dist, k) * fitDist;
    camTarget.set(lerp(a.target[0], b.target[0], k), lerp(a.target[1], b.target[1], k), lerp(a.target[2], b.target[2], k));
    camPos.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(dist).add(camTarget);
    camera.position.copy(camPos);
    camera.lookAt(camTarget);
    setShift(lerp(a.shift, b.shift, k) + fitShift, 0.2 * (1 - ramp(sCam, 0, 0.7)));
    camera.updateMatrixWorld();
    studio.position
      .copy(camPos)
      .addScaledVector(tmpV.setFromMatrixColumn(camera.matrixWorld, 0), -dist * 0.55)
      .addScaledVector(tmpW.setFromMatrixColumn(camera.matrixWorld, 1), dist * 0.5);
    studio.target.position.copy(camTarget);
    spaceU.uInvProj.value.copy(camera.projectionMatrixInverse);
    spaceU.uCamWorld.value.copy(camera.matrixWorld);
    spaceU.uTime.value = t;

    /* the ship breathes */
    ship.rotation.set(Math.sin(t * 0.17) * 0.035, Math.sin(t * 0.11) * 0.05, Math.sin(t * 0.13) * 0.03);
    turretHead.rotation.y = Math.sin(t * 0.35) * 0.55;
    barrels.rotation.z = 0.12 + Math.sin(t * 0.5 + 1) * 0.1;
    sensorHead.rotation.y = Math.sin(t * 0.6) * 0.7;
    dishHead.rotation.y = t * 0.25;
    plumeU.uTime.value = t;

    /* parts: assembled → graph → assembled → fractured */
    const g = graph();
    const f = broken();
    for (const p of parts) {
      const grp = p.group;
      grp.position.copy(p.home).lerp(p.out, g);
      grp.quaternion.copy(ident);
      grp.scale.setScalar(1);
      const fr = fracture.get(p.id);
      if (f > 0 && fr) {
        q.setFromAxisAngle(fr.axis, fr.angle * f);
        grp.position.sub(fr.centre).applyQuaternion(q).add(fr.centre).addScaledVector(fr.drift, f);
        grp.quaternion.copy(q);
      } else if (f > 0) {
        grp.scale.setScalar(Math.max(0.0001, 1 - ramp(f, 0, 0.25)));
      }
    }
    plumeU.uPower.value = 1 - f * 0.85;
    for (const s of glows) s.material.opacity = 1 - f * 0.8;
    const flash = f > 0 && f < 1 ? Math.sin(Math.PI * clamp01(f * 1.6)) : 0;
    blast.material.opacity = flash;
    blast.scale.setScalar(2 + f * 12);
    debrisMat.opacity = f > 0 ? 0.9 * (1 - f * 0.5) : 0;
    if (f > 0) {
      for (let d = 0; d < DEBRIS; d++) {
        debrisPos[d * 3] = spineHome.x + debrisDir[d].x * f;
        debrisPos[d * 3 + 1] = spineHome.y + debrisDir[d].y * f;
        debrisPos[d * 3 + 2] = spineHome.z + debrisDir[d].z * f;
      }
      debrisGeo.attributes.position.needsUpdate = true;
    }

    // vertices and edges
    edgeMat.opacity = g * 0.9;
    nodeMat.opacity = g;
    for (const m of edgeTubes) m.visible = g > 0;
    if (g > 0) {
      parts.forEach((p, n) => {
        nodePos[n * 3] = p.group.position.x;
        nodePos[n * 3 + 1] = p.group.position.y;
        nodePos[n * 3 + 2] = p.group.position.z;
      });
      EDGES.forEach(([ea, eb], n) => {
        const pa = byId.get(ea)!.group.position;
        const pb = byId.get(eb)!.group.position;
        const m = edgeTubes[n];
        tmpV.copy(pb).sub(pa);
        const len = Math.max(tmpV.length(), 1e-4);
        m.position.copy(pa).lerp(pb, 0.5);
        m.scale.set(1, len, 1);
        m.quaternion.setFromUnitVectors(edgeUp, tmpV.multiplyScalar(1 / len));
      });
      nodeGeo.attributes.position.needsUpdate = true;
    }

    /* the build loop: preview → validate → confirm → delete */
    const bw = building();
    u = (u + dt) % 7.2;
    let phase = 3; // 0 preview, 1 validating, 2 confirmed, 3 nothing
    let valid = true;
    let snapped = false;
    let stateIdx = 0;
    ghost.visible = false;
    built.visible = false;
    if (bw > 0.01) {
      if (u < 2.5) {
        phase = 0;
        // hover in, wander over an invalid spot, find a site, snap
        const hover = V(-0.75 + Math.sin(u * 2.1) * 0.25, PORT.y + 0.55, 0.9 - ramp(u, 0.2, 1.9) * 0.9 + Math.sin(u * 3.3) * 0.06);
        const far = V(0.8, PORT.y + 2.2, 2.4);
        ghostPos.copy(far).lerp(hover, ramp(u, 0, 0.9));
        valid = u > 1.45;
        snapped = u > 2.0;
        ghostPos.lerp(PORT, ramp(u, 1.95, 2.15));
        ghost.rotation.y = (Math.PI / 2) * (ramp(u, 1.0, 1.12) + ramp(u, 1.5, 1.62) + 2) + (1 - ramp(u, 0, 0.9)) * 0.6;
        stateIdx = u < 0.7 ? 1 : u < 1.95 ? 2 : 3;
      } else if (u < 3.7) {
        phase = 1;
        ghostPos.copy(PORT);
        ghost.rotation.y = 0;
        snapped = true;
        stateIdx = 3;
      } else if (u < 5.8) {
        phase = 2;
        stateIdx = 0;
      } else if (u < 6.6) {
        phase = 3;
        valid = false;
        ghostPos.copy(PORT);
        ghost.rotation.y = 0;
        stateIdx = 4;
      } else stateIdx = 0;

      const showGhost = phase < 2 || (u >= 5.8 && u < 6.6);
      ghost.visible = showGhost;
      built.visible = phase === 2;
      built.position.copy(PORT);
      const pop = phase === 2 ? 1 + 0.12 * Math.exp(-(u - 3.7) * 9) : 1;
      built.scale.setScalar(pop * bw);
      ghost.position.copy(ghostPos);
      ghost.scale.setScalar(bw);
      const pulse = phase === 1 ? 0.5 + 0.5 * Math.sin(u * 14) : 1;
      const fade = u >= 5.8 ? 1 - ramp(u, 5.9, 6.6) : 1;
      holoFill.color.set(valid ? (phase === 1 ? "#ff9d4d" : "#3b7bff") : "#ff3b2e");
      holoWire.color.set(valid ? (phase === 1 ? "#fff0e0" : "#e4eeff") : "#ffd9d4");
      holoFill.opacity = (0.3 + 0.25 * pulse) * fade * bw;
      holoWire.opacity = (0.6 + 0.4 * pulse) * fade * bw;
    }
    const snapW = ramp(sCam, 5.5, 5.9) * (1 - ramp(sCam, 6.35, 6.6));
    siteMat.opacity = Math.max(bw * 0.35, snapW);
    cellMat.opacity = snapW * 0.9;
    let nearest = SITES[0];
    for (const sp of SITES) if (sp.distanceToSquared(ghostPos) < nearest.distanceToSquared(ghostPos)) nearest = sp;
    pick.position.copy(nearest);
    pick.material.opacity = phase === 0 && valid ? snapW : 0;

    /* callouts */
    if (lSee) {
      lSee.text.textContent = T.see;
      lAim!.text.textContent = T.aim;
      lFire!.text.textContent = T.fire;
      lMove!.text.textContent = T.move;
      lDetect!.text.textContent = T.detect;
      lVertex!.text.textContent = T.vertex;
      lEdge!.text.textContent = T.edge;
      lComps!.text.textContent = T.comps(comps.length);
      const lb = lBuild!;
      let mode = "build";
      if (sCam > 5.5) {
        mode = "snap";
        lb.text.textContent = phase === 0 ? (snapped ? T.snapped : valid ? T.valid : T.invalid) : phase === 1 ? T.snapped : "";
        lb.el.dataset.tone = phase === 0 && !valid ? "bad" : "ok";
      } else if (sCam > 4.5) {
        mode = "state";
        if (lb.el.dataset.mode !== "state" || lb.el.dataset.idx !== String(stateIdx)) {
          lb.text.innerHTML = STATES.map((s, n) => (n === stateIdx ? `<b>${s}</b>` : s)).join(" · ");
          lb.el.dataset.idx = String(stateIdx);
        }
        lb.el.dataset.tone = stateIdx === 4 ? "bad" : "ok";
      } else {
        lb.text.textContent = T.build[phase];
        lb.el.dataset.tone = "ok";
      }
      lb.el.dataset.mode = mode;
      const hidden = lb.text.textContent === "";
      for (const l of labels) {
        const w = l.weight() * (l === lb && hidden ? 0 : 1);
        if (w < 0.01 || narrow()) {
          l.el.style.opacity = "0";
          continue;
        }
        proj.copy(l.world()).project(camera);
        const x = (proj.x * 0.5 + 0.5) * ctx.width;
        const y = (-proj.y * 0.5 + 0.5) * ctx.height;
        l.el.style.opacity = proj.z < 1 ? w.toFixed(2) : "0";
        l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        // keep the words inside the frame
        const key = l.text.textContent ?? "";
        if (key !== l.tkey || measuredAt === t) {
          l.tkey = key;
          l.tw = l.text.offsetWidth;
        }
        const left = l.wide ? x - l.tw / 2 : l.dx < 0 ? x + l.dx - 10 - l.tw : x + l.dx + 10;
        const nudge = Math.round(Math.max(8 - left, Math.min(0, ctx.width - 8 - (left + l.tw))));
        if (nudge !== l.nudge) {
          l.nudge = nudge;
          l.text.style.marginLeft = nudge ? `${nudge}px` : "";
        }
      }
    }

    caption();

    renderer.render(scene, camera);
  };

  // with reduced motion the ship is a single still frame, but the strip is text:
  // it keeps naming the passage being read
  const onScroll = () => {
    story = measureStory(ctx.host);
    caption();
  };
  if (ctx.reduced) window.addEventListener("scroll", onScroll, { passive: true });

  return {
    update,
    resize,
    dispose: () => {
      window.removeEventListener("scroll", onScroll);
      for (const l of labels) l.el.remove();
      disposeObject(scene);
      for (const tx of textures) tx.dispose();
      cellTex.dispose();
      envRT.dispose();
    },
  };
}

export default function BlueScene() {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);

  useThreeScene(hostRef, (ctx) => buildScene(ctx, labelsRef.current, captionRef.current), { alpha: false });

  return (
    <>
      <div ref={hostRef} className="blue-space" aria-hidden="true" />
      <div ref={labelsRef} className="blue-labels" aria-hidden="true" />
      <div ref={captionRef} className="blue-caption" aria-hidden="true">
        <span className="blue-caption__idx" />
        <span className="blue-caption__text" />
        <span className="blue-caption__bar">
          <i />
        </span>
      </div>
    </>
  );
}
