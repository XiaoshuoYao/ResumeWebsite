"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { disposeObject, useThreeScene, type SceneCtx } from "./useThreeScene";
import { balloonHandoff } from "./stage";

/**
 * Balloon — the game's own world instead of a backdrop: a wind-blown meadow
 * under a painted sky, the hill with the golden tree, the windmill that
 * watches you, a village, and one red balloon.
 *
 * - Reading the page is a walk through the meadow while noon turns to dusk.
 *   Every passage of the write-up has its own camera position (see PATH), and
 *   the subject of each shot sits on the side the text leaves free.
 * - The balloon is never moved directly. As in the game it is pulled by a
 *   continuous attraction towards the cursor, so wind, inertia and its string
 *   stay alive; press and swipe to throw it. While the cursor is over the
 *   text, or resting, it drifts back to the open side of the page.
 */

/* ------------------------------ terrain ------------------------------ */

const HILL = new THREE.Vector2(24, -56);
const MILL = new THREE.Vector2(-48, -62);

function terrainH(x: number, z: number) {
  let h = 0.9 * Math.sin(x * 0.045 + 1.3) * Math.cos(z * 0.038 + 0.4) + 0.45 * Math.sin(x * 0.09 + z * 0.07 + 2.0);
  const dx = x - HILL.x;
  const dz = z - HILL.y;
  h += 9.5 * Math.exp(-(dx * dx + dz * dz) / (2 * 17 * 17));
  const mx = x - MILL.x;
  const mz = z - MILL.y;
  h += 4.5 * Math.exp(-(mx * mx + mz * mz) / (2 * 13 * 13));
  return h;
}

const TERRAIN_GLSL = /* glsl */ `
  float terrainH(vec2 p) {
    float h = 0.9 * sin(p.x * 0.045 + 1.3) * cos(p.y * 0.038 + 0.4) + 0.45 * sin(p.x * 0.09 + p.y * 0.07 + 2.0);
    vec2 d = p - vec2(${HILL.x.toFixed(1)}, ${HILL.y.toFixed(1)});
    h += 9.5 * exp(-dot(d, d) / (2.0 * 17.0 * 17.0));
    vec2 m = p - vec2(${MILL.x.toFixed(1)}, ${MILL.y.toFixed(1)});
    h += 4.5 * exp(-dot(m, m) / (2.0 * 13.0 * 13.0));
    return h;
  }
`;

const NOISE_GLSL = /* glsl */ `
  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) {
      s += a * noise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return s;
  }
`;

/* -------------------------------- sky -------------------------------- */

const SKY_VERT = /* glsl */ `
  varying vec2 vNdc;
  void main() {
    vNdc = position.xy;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  precision highp float;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform vec3 uSun;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunCol;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShade;
  uniform float uTime;
  varying vec2 vNdc;
  ${NOISE_GLSL}

  // one bank of cumulus: soft flat bases, tops built from rounded billows
  vec2 cumulus(vec2 p, float base, float amp, float freq, float seed) {
    float x = p.x * freq + seed;
    float env = smoothstep(0.40, 0.68, fbm(vec2(x * 0.8, seed * 3.1)));
    float w = noise(vec2(x * 1.7, seed)) * 2.4;
    float b = 0.52 * abs(sin(x * 2.9 + w)) + 0.30 * abs(sin(x * 6.7 + seed + w * 0.6)) + 0.18 * abs(sin(x * 14.3 + seed * 2.0));
    float top = base + amp * env * (0.22 + 0.78 * b);
    float y = p.y + (noise(p * vec2(freq * 26.0, 60.0) + seed) - 0.5) * 0.012;
    float d = smoothstep(base - 0.012, base + 0.05, y) * (1.0 - smoothstep(top - 0.014, top, y)) * step(0.002, env);
    // light from above; a second, lower row of billows in half-shade
    float b2 = 0.6 * abs(sin(x * 4.1 + 1.3 + w)) + 0.4 * abs(sin(x * 9.3 + seed));
    float inner = base + amp * env * (0.1 + 0.5 * b2);
    float shade = clamp((y - base) / max(top - base, 0.001), 0.0, 1.0);
    shade = shade * 0.75 + 0.25 * smoothstep(inner - 0.02, inner + 0.01, y);
    return vec2(d, shade);
  }

  void main() {
    vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
    vec3 dir = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
    float el = dir.y;
    float az = atan(dir.x, -dir.z);

    float t = pow(1.0 - clamp(el, 0.0, 1.0), 2.6);
    vec3 col = mix(uZenith, uHorizon, t);

    float sd = max(dot(dir, uSun), 0.0);
    col += uSunCol * (pow(sd, 900.0) * 1.6 + pow(sd, 60.0) * 0.38 + pow(sd, 6.0) * 0.2);

    if (el > -0.02) {
      vec2 p = vec2(az + uTime * 0.0025, el);
      vec2 far = cumulus(p, 0.03, 0.10, 2.6, 3.7);
      vec2 mid = cumulus(p + vec2(uTime * 0.0015, 0.0), 0.11, 0.24, 1.35, 11.3);
      vec2 near = cumulus(p + vec2(uTime * 0.003, 0.0), 0.36, 0.30, 0.95, 23.9);

      float glow = pow(sd, 3.0);
      vec3 lit = mix(uCloudLit, uSunCol, glow * 0.5);
      vec3 cFar = mix(mix(uCloudShade, uHorizon, 0.6), mix(lit, uHorizon, 0.45), smoothstep(0.1, 0.7, far.y));
      vec3 cMid = mix(uCloudShade, lit, smoothstep(0.12, 0.62, mid.y));
      vec3 cNear = mix(uCloudShade, lit, smoothstep(0.15, 0.7, near.y));
      col = mix(col, cFar, far.x * 0.8);
      col = mix(col, cMid, mid.x * 0.97);
      col = mix(col, cNear, near.x * 0.94);
    }

    // haze right on the horizon line
    col = mix(col, uHorizon, smoothstep(0.05, -0.02, el));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------- grass ------------------------------- */

const GRASS_VERT = /* glsl */ `
  attribute vec2 aOffset;
  attribute vec4 aRand;
  uniform vec3 uCam;
  uniform float uTime;
  uniform float uTile;
  uniform vec2 uFog;
  uniform vec3 uPush; // xz = balloon ground position, z = strength
  varying float vT;
  varying float vFog;
  varying float vTint;
  varying float vWave;
  ${NOISE_GLSL}
  ${TERRAIN_GLSL}

  void main() {
    vec2 wp = mod(aOffset - uCam.xz + uTile * 0.5, uTile) - uTile * 0.5 + uCam.xz;
    float dist = length(wp - uCam.xz);
    float edge = 1.0 - smoothstep(uTile * 0.34, uTile * 0.5, dist);
    float clump = noise(wp * 0.11 + 7.0);
    float hgt = (0.34 + aRand.y * 0.46) * (0.7 + clump * 0.6) * edge * smoothstep(0.5, 1.8, dist);

    float t = position.y;
    float ang = aRand.x * 6.2832;
    vec2 face = vec2(cos(ang), sin(ang));

    // wind: slow rolling gusts plus a quick shiver
    float gust = noise(wp * 0.07 + vec2(uTime * 0.55, uTime * 0.2));
    float w = gust * 1.1 + 0.18 * sin(uTime * 3.1 + wp.x * 1.3 + wp.y * 0.9 + aRand.w * 6.0);
    vec2 windDir = normalize(vec2(1.0, 0.32));
    float bend = (0.22 + w * 0.75) * t * t * hgt;

    vec3 p = vec3(wp.x, terrainH(wp), wp.y);
    p.xz += face * position.x * (0.03 + aRand.z * 0.028) * (1.0 - t * 0.9);
    p.y += t * hgt * (1.0 - 0.28 * bend * bend);
    p.xz += windDir * bend + vec2(-face.y, face.x) * (aRand.w - 0.5) * 0.35 * t * t * hgt;

    // the balloon's wake parts the grass
    vec2 away = p.xz - uPush.xy;
    float pd = length(away);
    p.xz += (away / max(pd, 0.001)) * uPush.z * exp(-pd * pd * 1.2) * t * t * 0.7;

    vT = t;
    vTint = 0.8 + clump * 0.26 + (aRand.z - 0.5) * 0.14;
    vWave = w * t;
    vec4 mv = viewMatrix * vec4(p, 1.0);
    vFog = clamp((-mv.z - uFog.x) / (uFog.y - uFog.x), 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const GRASS_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uBase;
  uniform vec3 uMid;
  uniform vec3 uTip;
  uniform vec3 uFogCol;
  uniform vec3 uTintDay;
  varying float vT;
  varying float vFog;
  varying float vTint;
  varying float vWave;
  void main() {
    vec3 c = mix(uBase, uMid, smoothstep(0.0, 0.5, vT));
    c = mix(c, uTip, smoothstep(0.45, 1.0, vT));
    c *= vTint;
    c += vWave * 0.05;
    c *= uTintDay;
    c = mix(c, uFogCol, vFog);
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------ balloon ------------------------------ */

const BALLOON_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

// matte rubber: soft wrap lighting, a warm glow where the sun shines through
// the rim, one gentle highlight
const BALLOON_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uCol;
  uniform vec3 uSunView;
  uniform vec3 uGlow;
  uniform vec3 uTintDay;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 n = normalize(vN);
    vec3 v = normalize(vV);
    float wrap = dot(n, normalize(vec3(-0.35, 0.75, 0.55))) * 0.5 + 0.5;
    vec3 c = mix(uCol * 0.66, uCol * 1.06, smoothstep(0.15, 0.95, wrap));
    float fres = pow(1.0 - max(dot(n, v), 0.0), 2.2);
    float back = max(dot(n, uSunView), 0.0);
    c += uGlow * fres * (0.22 + 0.5 * back);
    float spec = smoothstep(0.90, 0.985, dot(n, normalize(vec3(-0.42, 0.52, 0.74))));
    c = mix(c, vec3(1.0, 0.9, 0.84), spec * 0.5);
    c *= uTintDay;
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ------------------------------ helpers ------------------------------ */

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number) => t * t * (3 - 2 * t);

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

/** A faceted blob: the game's foliage is made of chunky low-poly masses. */
function blob(radius: number, rand: () => number, squash = 0.8) {
  const g = new THREE.IcosahedronGeometry(radius, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = 0.82 + rand() * 0.36;
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * squash, pos.getZ(i) * k);
  }
  g.computeVertexNormals();
  return g;
}

interface Key {
  pos: [number, number, number]; // x, eye height above the ground, z
  look: [number, number, number];
}

// One shot per stop of the page: the opening, each passage of the write-up,
// and the end. The subject sits on the side the text leaves free.
const PATH: Key[] = [
  { pos: [0, 1.7, 8], look: [5, 13, -40] }, //          title left      → the golden tree, right
  { pos: [-2, 2.0, 2], look: [-3, 27, -50] }, //        video, centred  → mostly sky
  { pos: [-4, 1.5, -6], look: [-27, 7, -50] }, //       text right      → meadow and far windmill, left
  { pos: [4, 2.4, -28], look: [25, 15, -74] }, //       text left       → under the golden tree, right
  { pos: [-14, 3.0, -44], look: [-53, 8.5, -76] }, //   text right      → the windmill, left
  { pos: [-20, 5.0, -70], look: [-6, 7, -118] }, //     text left       → the village, right
  { pos: [-12, 7.0, -84], look: [-12, 12, -140] }, //   text right      → the sunset, left
  { pos: [-12, 12, -92], look: [-22, 21, -140] }, //    the end         → up and out
];

function nearPath(x: number, z: number, r: number) {
  for (let i = 0; i < PATH.length; i++) {
    const a = PATH[i].pos;
    const b = PATH[Math.min(i + 1, PATH.length - 1)].pos;
    for (let k = 0; k <= 4; k++) {
      const px = a[0] + ((b[0] - a[0]) * k) / 4;
      const pz = a[2] + ((b[2] - a[2]) * k) / 4;
      if ((px - x) * (px - x) + (pz - z) * (pz - z) < r * r) return true;
    }
  }
  return false;
}

const DAY = {
  zenith: [new THREE.Color("#6f97ea"), new THREE.Color("#5560b4")],
  horizon: [new THREE.Color("#eef1fb"), new THREE.Color("#ffc9a0")],
  sun: [new THREE.Color("#fff6dc"), new THREE.Color("#ff9a52")],
  cloudLit: [new THREE.Color("#ffffff"), new THREE.Color("#ffd9b8")],
  cloudShade: [new THREE.Color("#a9b9ea"), new THREE.Color("#8d7fb4")],
  tint: [new THREE.Color("#ffffff"), new THREE.Color("#eeb58c")],
  light: [new THREE.Color("#fff3d6"), new THREE.Color("#ffa866")],
  hemiSky: [new THREE.Color("#cfe0ff"), new THREE.Color("#f2c0a2")],
  hemiGround: [new THREE.Color("#8aa05a"), new THREE.Color("#7a6452")],
  window: [new THREE.Color("#5d6a86"), new THREE.Color("#ffd27a")],
};
const WHITE = new THREE.Color("#ffffff");
const SUN_DAY = new THREE.Vector3(0.42, 0.6, -0.68).normalize();
const SUN_DUSK = new THREE.Vector3(-0.2, 0.085, -0.97).normalize();

function buildScene(ctx: SceneCtx, cursorEl: HTMLElement | null) {
  const { renderer } = ctx;
  const small = ctx.width < 760;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75));
  renderer.setSize(ctx.width, ctx.height, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const fog = new THREE.Fog(DAY.horizon[0], 34, 210);
  scene.fog = fog;
  const fogCol = fog.color; // shared with the grass shader
  const camera = new THREE.PerspectiveCamera(46, ctx.width / ctx.height, 0.1, 600);

  const hemi = new THREE.HemisphereLight(DAY.hemiSky[0], DAY.hemiGround[0], 1.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(DAY.light[0], 2.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -72;
  sc.right = 72;
  sc.top = 72;
  sc.bottom = -72;
  sc.near = 10;
  sc.far = 220;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.5;
  scene.add(sun, sun.target);
  const shadowCenter = new THREE.Vector3(-10, 6, -68);

  /* ---- sky ---- */
  const skyU = {
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uSun: { value: SUN_DAY.clone() },
    uZenith: { value: DAY.zenith[0].clone() },
    uHorizon: { value: DAY.horizon[0].clone() },
    uSunCol: { value: DAY.sun[0].clone() },
    uCloudLit: { value: DAY.cloudLit[0].clone() },
    uCloudShade: { value: DAY.cloudShade[0].clone() },
    uTime: { value: 0 },
  };
  const sky = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: skyU, depthTest: false, depthWrite: false })
  );
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);

  /* ---- ground ---- */
  const rand = mulberry(20250301);
  const groundGeo = new THREE.PlaneGeometry(460, 460, 150, 150);
  groundGeo.rotateX(-Math.PI / 2);
  groundGeo.translate(0, 0, -150);
  {
    const pos = groundGeo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const a = new THREE.Color("#8cbc40");
    const b = new THREE.Color("#c4d95c");
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = terrainH(x, z);
      pos.setY(i, h);
      const n = 0.5 + 0.5 * Math.sin(x * 0.07 + Math.sin(z * 0.05) * 2) * Math.cos(z * 0.06 + 1.7);
      c.copy(a).lerp(b, clamp01(n * 0.7 + h * 0.035));
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    groundGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    groundGeo.computeVertexNormals();
  }
  // short painted strokes, so the meadow beyond the real blades is not flat colour
  const groundTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d")!;
    g.fillStyle = "#dedfd2";
    g.fillRect(0, 0, 256, 256);
    const r = mulberry(7);
    for (let i = 0; i < 2400; i++) {
      const x = r() * 256;
      const y = r() * 256;
      const l = 5 + r() * 10;
      const v = 190 + Math.floor(r() * 65);
      const lean = (r() - 0.3) * 6;
      g.strokeStyle = `rgba(${v},${v},${Math.floor(v * 0.84)},${(0.3 + r() * 0.45).toFixed(2)})`;
      g.lineWidth = 1 + r() * 1.5;
      for (let ox = -256; ox <= 256; ox += 256)
        for (let oy = -256; oy <= 256; oy += 256) {
          g.beginPath();
          g.moveTo(x + ox, y + oy);
          g.lineTo(x + ox + lean, y + oy - l);
          g.stroke();
        }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(64, 64);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  })();
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ vertexColors: true, map: groundTex }));
  ground.receiveShadow = true;
  scene.add(ground);

  /* ---- grass ---- */
  const BLADES = small ? 30000 : 110000;
  const TILE = small ? 30 : 44;
  const blade = new THREE.InstancedBufferGeometry();
  blade.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -0.78, 0.38, 0, 0.78, 0.38, 0, -0.5, 0.72, 0, 0.5, 0.72, 0, 0, 1, 0]), 3)
  );
  blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5, 4, 5, 6]);
  {
    const off = new Float32Array(BLADES * 2);
    const rnd = new Float32Array(BLADES * 4);
    for (let i = 0; i < BLADES; i++) {
      off[i * 2] = rand() * TILE;
      off[i * 2 + 1] = rand() * TILE;
      rnd[i * 4] = rand();
      rnd[i * 4 + 1] = rand();
      rnd[i * 4 + 2] = rand();
      rnd[i * 4 + 3] = rand();
    }
    blade.setAttribute("aOffset", new THREE.InstancedBufferAttribute(off, 2));
    blade.setAttribute("aRand", new THREE.InstancedBufferAttribute(rnd, 4));
    blade.instanceCount = BLADES;
  }
  const grassU = {
    uCam: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uTile: { value: TILE },
    uFog: { value: new THREE.Vector2(34, 210) },
    uPush: { value: new THREE.Vector3() },
    uBase: { value: new THREE.Color("#4a8a2c") },
    uMid: { value: new THREE.Color("#8cbc38") },
    uTip: { value: new THREE.Color("#c4d955") },
    uFogCol: { value: fogCol },
    uTintDay: { value: DAY.tint[0].clone() },
  };
  const grass = new THREE.Mesh(
    blade,
    new THREE.ShaderMaterial({ vertexShader: GRASS_VERT, fragmentShader: GRASS_FRAG, uniforms: grassU, side: THREE.DoubleSide })
  );
  grass.frustumCulled = false;
  scene.add(grass);

  /* ---- the golden tree on the hill ---- */
  const world = new THREE.Group();
  scene.add(world);
  const glowing: THREE.MeshLambertMaterial[] = [];
  const lambert = (hex: string, flat = true, glow = 0) => {
    const m = new THREE.MeshLambertMaterial({ color: hex, flatShading: flat });
    // leaves and cloth let the sun through: without this anything back-lit goes muddy
    if (glow) {
      m.emissive.set(hex).multiplyScalar(glow);
      glowing.push(m);
    }
    return m;
  };
  const cast = (m: THREE.Mesh) => {
    m.castShadow = true;
    return m;
  };

  const barkMat = lambert("#5b3524");
  const limb = (from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number) => {
    const len = from.distanceTo(to);
    const g = new THREE.CylinderGeometry(r1, r0, len, 7, 1);
    g.translate(0, len / 2, 0);
    const m = cast(new THREE.Mesh(g, barkMat));
    m.position.copy(from);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    return m;
  };

  const tree = new THREE.Group();
  tree.position.set(HILL.x, terrainH(HILL.x, HILL.y) - 0.3, HILL.y);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  tree.add(
    limb(V(0, 0, 0), V(0.5, 4.2, 0.2), 1.55, 1.0),
    limb(V(0.5, 4.2, 0.2), V(-0.4, 7.2, 0), 1.0, 0.7),
    limb(V(-0.4, 7, 0), V(-6.5, 10.2, 1.5), 0.6, 0.22),
    limb(V(-0.4, 7, 0), V(5.8, 10.6, -1.5), 0.62, 0.22),
    limb(V(-0.2, 7, 0), V(0.8, 11.8, 2.2), 0.55, 0.2),
    limb(V(0.2, 5.2, 0.1), V(6.5, 7.6, 2.5), 0.42, 0.16),
    limb(V(0.3, 5.6, 0), V(-5.2, 7.4, -2.4), 0.4, 0.16)
  );
  const gold = ["#f6c832", "#eab52a", "#ffd94f", "#e2a425", "#f9d23f"].map((h) => lambert(h, true, 0.42));
  const crown: [number, number, number, number][] = [
    [-7.5, 10.6, 1.8, 3.4], [-3.6, 12.2, 0.4, 4.0], [0.8, 13.2, 1.6, 4.4], [5.2, 12.2, -1.2, 4.0],
    [8.8, 10.4, -0.6, 3.2], [-5.6, 9.4, -2.6, 3.0], [2.6, 10.6, 3.6, 3.4], [-1.4, 10.4, -3.4, 3.4],
    [6.4, 8.6, 2.8, 2.6], [-9.6, 9.0, -0.4, 2.3], [3.8, 14.2, -1.2, 2.8], [-2.2, 14.0, 2.0, 2.8],
    [10.6, 9.2, 1.2, 2.0], [-6.2, 8.2, 3.2, 2.1],
  ];
  crown.forEach(([x, y, z, r], i) => {
    const m = cast(new THREE.Mesh(blob(r, rand, 0.72), gold[i % gold.length]));
    m.position.set(x, y, z);
    m.rotation.set(rand() * 3, rand() * 3, rand() * 3);
    tree.add(m);
  });
  world.add(tree);

  /* ---- small trees and bushes ---- */
  const greens = ["#4a9a3c", "#62ad3e", "#3a873c", "#80bb42"].map((h) => lambert(h, true, 0.3));
  const smallTree = (x: number, z: number, s: number) => {
    const g = new THREE.Group();
    g.position.set(x, terrainH(x, z) - 0.1, z);
    g.scale.setScalar(s);
    g.add(limb(V(0, 0, 0), V(0.15, 2.6, 0), 0.34, 0.2));
    const puffs: [number, number, number, number][] = [[0, 3.6, 0, 1.7], [-1.1, 3.0, 0.4, 1.2], [1.1, 3.1, -0.3, 1.25], [0.2, 4.6, 0.2, 1.1]];
    puffs.forEach(([px, py, pz, r], i) => {
      const m = cast(new THREE.Mesh(blob(r, rand, 0.85), greens[(i + Math.floor(rand() * 4)) % greens.length]));
      m.position.set(px, py, pz);
      g.add(m);
    });
    world.add(g);
  };
  const spots: [number, number, number][] = [
    [40, -50, 1.5], [9, -74, 1.7], [2, -60, 1.3], [-66, -50, 1.8], [-40, -88, 2.2], [52, -82, 2.4],
    [-50, -100, 2.0], [34, -100, 2.3], [-62, -104, 2.6], [70, -60, 2.0], [30, -34, 1.2], [-60, -34, 1.6],
    [-30, -22, 1.3], [44, -128, 2.6], [-52, -136, 2.4], [-76, -78, 2.4],
  ];
  spots.forEach(([x, z, s]) => smallTree(x, z, s));
  for (let i = 0; i < 40; i++) {
    const x = (rand() - 0.5) * 170;
    const z = -14 - rand() * 120;
    const r = 0.5 + rand() * 0.7;
    if (nearPath(x, z, 8)) continue;
    const m = cast(new THREE.Mesh(blob(r, rand, 0.7), greens[i % greens.length]));
    m.position.set(x, terrainH(x, z) + 0.2, z);
    world.add(m);
  }

  /* ---- the windmill that watches the balloon ---- */
  const mill = new THREE.Group();
  mill.position.set(MILL.x, terrainH(MILL.x, MILL.y) - 0.2, MILL.y);
  mill.rotation.y = 1.05; // face the path
  const wall = lambert("#f1e7d2", true);
  const timber = lambert("#6a3f2a");
  const roofMat = lambert("#e0703a");
  const stone = lambert("#9a9a93");
  const base = cast(new THREE.Mesh(new THREE.CylinderGeometry(3.0, 3.3, 1.6, 8), stone));
  base.position.y = 0.8;
  const body = cast(new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.9, 7.4, 8), wall));
  body.position.y = 5.3;
  const band = cast(new THREE.Mesh(new THREE.CylinderGeometry(2.62, 2.7, 0.3, 8), timber));
  band.position.y = 3.6;
  const band2 = cast(new THREE.Mesh(new THREE.CylinderGeometry(2.12, 2.18, 0.3, 8), timber));
  band2.position.y = 8.2;
  const roof = cast(new THREE.Mesh(new THREE.ConeGeometry(2.75, 3.0, 8), roofMat));
  roof.position.y = 10.5;
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.9, 0.2), timber);
  door.position.set(0, 2.5, 3.0);
  mill.add(base, body, band, band2, roof, door);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, 7.5, 0.2), timber);
    post.position.set(Math.sin(a) * 2.47, 5.3, Math.cos(a) * 2.47);
    post.rotation.y = a;
    post.rotation.x = -0.12;
    mill.add(post);
  }
  // eyes
  const eyeWhite = new THREE.MeshLambertMaterial({ color: "#ffffff" });
  const eyeBlack = new THREE.MeshBasicMaterial({ color: "#1a1418" });
  const pupils: THREE.Mesh[] = [];
  [-0.72, 0.72].forEach((ex) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.56, 18, 14), eyeWhite);
    e.position.set(ex, 7.3, 2.05);
    const pu = new THREE.Mesh(new THREE.SphereGeometry(0.25, 14, 10), eyeBlack);
    pu.position.set(0, 0, 0.42);
    e.add(pu);
    pupils.push(pu);
    mill.add(e);
  });
  // sails
  const sails = new THREE.Group();
  sails.position.set(0, 6.2, 2.75);
  const cloth = lambert("#f6ecd2", false, 0.5);
  cloth.side = THREE.DoubleSide;
  const hub = cast(new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.9, 8), timber));
  hub.rotation.x = Math.PI / 2;
  sails.add(hub);
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = (i / 4) * Math.PI * 2 + 0.3;
    const spar = cast(new THREE.Mesh(new THREE.BoxGeometry(0.22, 7.4, 0.22), timber));
    spar.position.y = 3.7;
    const sheet = cast(new THREE.Mesh(new THREE.PlaneGeometry(1.7, 5.0), cloth));
    sheet.position.set(1.0, 4.6, 0.02);
    arm.add(spar, sheet);
    for (let k = 0; k < 4; k++) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.12, 0.12), timber);
      bar.position.set(0.95, 2.3 + k * 1.55, 0.08);
      arm.add(bar);
    }
    const rim = new THREE.Mesh(new THREE.BoxGeometry(0.12, 5.0, 0.12), timber);
    rim.position.set(1.88, 4.6, 0.08);
    arm.add(rim);
    sails.add(arm);
  }
  mill.add(sails);
  world.add(mill);

  /* ---- the village ---- */
  const windowMat = new THREE.MeshBasicMaterial({ color: DAY.window[0].clone() });
  const gable = (w: number, h: number, d: number) => {
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2, 0);
    shape.lineTo(w / 2, 0);
    shape.lineTo(0, h);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false });
    g.translate(0, 0, -d / 2);
    return g;
  };
  const cottage = (x: number, z: number, rot: number, s: number) => {
    const g = new THREE.Group();
    g.position.set(x, terrainH(x, z) - 0.15, z);
    g.rotation.y = rot;
    g.scale.setScalar(s);
    const walls = cast(new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.4, 4.6), wall));
    walls.position.y = 1.7;
    const attic = cast(new THREE.Mesh(gable(4.6, 2.6, 6.4), wall));
    attic.position.y = 3.4;
    attic.rotation.y = Math.PI / 2;
    const rf = cast(new THREE.Mesh(gable(5.8, 3.2, 7.4), roofMat));
    rf.position.y = 3.3;
    rf.rotation.y = Math.PI / 2;
    const chim = cast(new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.4, 0.8), stone));
    chim.position.set(1.7, 5.2, 0.6);
    g.add(walls, attic, rf, chim);
    for (const bx of [-3.2, -1.1, 1.1, 3.2]) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.4, 0.12), timber);
      beam.position.set(bx, 1.7, 2.32);
      g.add(beam);
    }
    const sill = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.22, 0.12), timber);
    sill.position.set(0, 3.3, 2.32);
    g.add(sill);
    for (const wx of [-2.15, 2.15]) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.2), windowMat);
      win.position.set(wx, 1.9, 2.34);
      g.add(win);
    }
    const dr = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.0, 0.1), timber);
    dr.position.set(0, 1.0, 2.33);
    g.add(dr);
    world.add(g);
  };
  cottage(4, -126, 0.35, 1.25);
  cottage(17, -134, -0.2, 1.1);
  cottage(26, -122, -0.7, 1.2);
  cottage(60, -104, -0.9, 1.3);
  cottage(-70, -122, 0.8, 1.3);

  /* ---- drifting golden leaves ---- */
  const LEAVES = small ? 50 : 110;
  const leafGeo = new THREE.BufferGeometry();
  const leafPos = new Float32Array(LEAVES * 3);
  const leafSeed: number[] = [];
  for (let i = 0; i < LEAVES; i++) leafSeed.push(rand(), rand(), rand(), rand());
  leafGeo.setAttribute("position", new THREE.BufferAttribute(leafPos, 3));
  const dot = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.55, "rgba(255,255,255,1)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const leafMat = new THREE.PointsMaterial({ color: "#ffd65a", map: dot, size: 0.26, sizeAttenuation: true, transparent: true, depthWrite: false, fog: true });
  const leaves = new THREE.Points(leafGeo, leafMat);
  leaves.frustumCulled = false;
  scene.add(leaves);

  /* ---- fireflies for the evening ---- */
  const FLIES = small ? 40 : 90;
  const flyGeo = new THREE.BufferGeometry();
  const flyPos = new Float32Array(FLIES * 3);
  const flySeed: number[] = [];
  for (let i = 0; i < FLIES; i++) flySeed.push(rand(), rand(), rand(), rand());
  flyGeo.setAttribute("position", new THREE.BufferAttribute(flyPos, 3));
  const flyMat = new THREE.PointsMaterial({
    color: "#ffe9a0",
    map: dot,
    size: 0.2,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const flies = new THREE.Points(flyGeo, flyMat);
  flies.frustumCulled = false;
  scene.add(flies);

  /* ---- the balloon ---- */
  const R = 0.52;
  const profile: THREE.Vector2[] = [];
  for (let i = 0; i <= 30; i++) {
    const a = (i / 30) * Math.PI;
    const y = -Math.cos(a); // -1 bottom → 1 top
    const low = Math.max(0, -y);
    const r = Math.sin(a) * (1 - 0.3 * Math.pow(low, 1.4));
    profile.push(new THREE.Vector2(Math.max(r, 0.0001) * R, (y < 0 ? y * 1.22 : y * 1.02) * R));
  }
  const balloon = new THREE.Group();
  const balloonU = {
    uCol: { value: new THREE.Color("#e2452b") },
    uSunView: { value: new THREE.Vector3(0, 0, -1) },
    uGlow: { value: new THREE.Color("#ff8a4a") },
    uTintDay: { value: new THREE.Color("#ffffff") },
  };
  const skin = new THREE.Mesh(
    new THREE.LatheGeometry(profile, 48),
    new THREE.ShaderMaterial({ vertexShader: BALLOON_VERT, fragmentShader: BALLOON_FRAG, uniforms: balloonU })
  );
  const knot = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.11, 10), new THREE.MeshBasicMaterial({ color: "#b93520" }));
  knot.position.y = -1.22 * R - 0.03;
  knot.rotation.x = Math.PI;
  balloon.add(skin, knot);
  scene.add(balloon);

  const NR = 16;
  const SEG = 0.13;
  const rope = Array.from({ length: NR }, () => new THREE.Vector3());
  const ropePrev = Array.from({ length: NR }, () => new THREE.Vector3());
  const ropeGeo = new THREE.BufferGeometry();
  const ropeVerts = new Float32Array(NR * 2 * 3);
  ropeGeo.setAttribute("position", new THREE.BufferAttribute(ropeVerts, 3));
  const ropeIdx: number[] = [];
  for (let i = 0; i < NR - 1; i++) ropeIdx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  ropeGeo.setIndex(ropeIdx);
  const ropeMesh = new THREE.Mesh(ropeGeo, new THREE.MeshBasicMaterial({ color: "#f3ead6", side: THREE.DoubleSide }));
  ropeMesh.frustumCulled = false;
  scene.add(ropeMesh);

  /* ---- state ---- */
  const bPos = new THREE.Vector3();
  const bVel = new THREE.Vector3();
  let started = false;
  let sCam = -1;
  let lastScroll = window.scrollY;
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const target = new THREE.Vector3();
  const scr = new THREE.Vector3();
  const onScreen = { x: 0, y: 0, r: 0, at: 0 };
  const sunDir = new THREE.Vector3();
  const prevPointer = { x: 0, y: 0, has: false };
  const mix = (pair: THREE.Color[], t: number, out: THREE.Color) => out.copy(pair[0]).lerp(pair[1], t);
  let lastMove = -1e9;
  let cursorScale = 1;

  const onAnyMove = () => {
    lastMove = performance.now();
  };
  window.addEventListener("pointermove", onAnyMove, { passive: true });

  /* The page tells the scene where the reader is: the stops are the opening,
     the middle of every passage, and the end of the page. */
  let stops: number[] = [0, 1];
  let blocks: HTMLElement[] = [];
  let measuredAt = -1;
  let covered = false;
  const home = { x: 0.5, y: 0.1 };
  const measure = () => {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const y = window.scrollY;
    const article = ctx.host.closest(".project") ?? document;
    const sections = Array.from(article.querySelectorAll<HTMLElement>(".project-section"));
    const hero = article.querySelector<HTMLElement>(".project-hero__inner");
    blocks = hero ? [hero, ...sections] : sections;
    const list = [vh / 2];
    for (const el of sections) {
      const r = el.getBoundingClientRect();
      list.push(r.top + y + r.height / 2);
    }
    list.push(Math.max(document.documentElement.scrollHeight - vh / 2, vh / 2 + 1));
    for (let i = 1; i < list.length; i++) if (list[i] <= list[i - 1]) list[i] = list[i - 1] + 1;
    stops = list;

    // where is the text right now, and which side does it leave open?
    let best: DOMRect | null = null;
    let bestArea = 0;
    covered = false;
    const p = ctx.pointer;
    for (const el of blocks) {
      const r = el.getBoundingClientRect();
      const vis = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      if (vis <= 0) continue;
      if (vis * r.width > bestArea) {
        bestArea = vis * r.width;
        best = r;
      }
      if (p.x > r.left - 36 && p.x < r.right + 36 && p.y > r.top - 36 && p.y < r.bottom + 36) covered = true;
    }
    if (best && bestArea > vh * 90) {
      const gapL = best.left;
      const gapR = vw - best.right;
      if (Math.max(gapL, gapR) < 150) {
        // text fills the width (phones): keep to the upper corner
        home.x = 0.5;
        home.y = 0.62;
      } else if (gapR >= gapL) {
        home.x = ((best.right + vw) / 2 / vw) * 2 - 1;
        home.y = 0.12;
      } else {
        home.x = (best.left / 2 / vw) * 2 - 1;
        home.y = 0.12;
      }
    } else {
      home.y = 0.1;
    }
  };

  const samplePath = (sPos: number, outPos: THREE.Vector3, outLook: THREE.Vector3) => {
    const i = Math.min(PATH.length - 2, Math.max(0, Math.floor(sPos)));
    const a = PATH[i];
    const b = PATH[i + 1];
    const t = smooth(clamp01(sPos - i));
    const x = lerp(a.pos[0], b.pos[0], t);
    const z = lerp(a.pos[2], b.pos[2], t);
    outPos.set(x, terrainH(x, z) + lerp(a.pos[1], b.pos[1], t), z);
    outLook.set(lerp(a.look[0], b.look[0], t), lerp(a.look[1], b.look[1], t), lerp(a.look[2], b.look[2], t));
  };

  const resize = (w: number, h: number) => {
    camera.aspect = w / h;
    // keep the horizontal field of view generous on tall phones
    camera.fov = w / h < 0.8 ? 62 : 46;
    camera.updateProjectionMatrix();
    measuredAt = -1;
  };

  const update = (t: number, dt: number) => {
    if (measuredAt < 0 || t - measuredAt > 0.12) {
      measure();
      measuredAt = t;
    }
    const yv = window.scrollY + window.innerHeight / 2;
    let si = 0;
    while (si < stops.length - 2 && yv > stops[si + 1]) si++;
    const sRaw = ((si + clamp01((yv - stops[si]) / (stops[si + 1] - stops[si]))) / (stops.length - 1)) * (PATH.length - 1);
    const scrollVel = dt > 0 ? (window.scrollY - lastScroll) / dt : 0;
    lastScroll = window.scrollY;
    sCam = sCam < 0 || dt === 0 ? sRaw : sCam + (sRaw - sCam) * (1 - Math.exp(-dt * 3.0));

    /* camera */
    samplePath(sCam, camPos, camLook);
    const px = ctx.pointer.nx;
    const py = ctx.pointer.ny;
    camLook.x += px * 1.6;
    camLook.y -= py * 1.0;
    camPos.y += Math.sin(t * 0.6) * 0.03;
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    camera.updateMatrixWorld();

    /* time of day: noon until the golden tree, dusk by the last passage */
    const day = smooth(clamp01((sCam - 2.4) / 3.8));
    sunDir.copy(SUN_DAY).lerp(SUN_DUSK, day).normalize();
    mix(DAY.zenith, day, skyU.uZenith.value);
    mix(DAY.horizon, day, skyU.uHorizon.value);
    mix(DAY.sun, day, skyU.uSunCol.value);
    mix(DAY.cloudLit, day, skyU.uCloudLit.value);
    mix(DAY.cloudShade, day, skyU.uCloudShade.value);
    skyU.uSun.value.copy(sunDir);
    skyU.uTime.value = t;
    skyU.uInvProj.value.copy(camera.projectionMatrixInverse);
    skyU.uCamWorld.value.copy(camera.matrixWorld);
    fogCol.copy(skyU.uHorizon.value);
    mix(DAY.tint, day, grassU.uTintDay.value);
    balloonU.uTintDay.value.copy(grassU.uTintDay.value).lerp(WHITE, 0.45);
    balloonU.uSunView.value.copy(sunDir).transformDirection(camera.matrixWorldInverse);
    mix(DAY.light, day, sun.color);
    sun.intensity = lerp(2.3, 1.9, day);
    mix(DAY.hemiSky, day, hemi.color);
    mix(DAY.hemiGround, day, hemi.groundColor);
    hemi.intensity = lerp(1.7, 1.35, day);
    sun.position.copy(shadowCenter).addScaledVector(tmp.copy(sunDir).setY(Math.max(sunDir.y, 0.24)).normalize(), 110);
    sun.target.position.copy(shadowCenter);
    const glow = lerp(1, 0.4, day);
    for (const m of glowing) m.emissiveIntensity = glow;
    mix(DAY.window, smooth(clamp01((day - 0.35) / 0.4)), windowMat.color);
    flyMat.opacity = smooth(clamp01((day - 0.55) / 0.4)) * 0.95;

    /* grass */
    grassU.uCam.value.copy(camera.position);
    grassU.uTime.value = t;

    /* balloon: attraction towards the cursor, never direct control */
    camera.getWorldDirection(fwd);
    right.crossVectors(fwd, camera.up).normalize();
    up.crossVectors(right, fwd).normalize();
    const D = 6.4;
    const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * D;
    const halfW = halfH * camera.aspect;
    // it follows the cursor over open sky; over the text, or left alone, it
    // wanders back to the side the text leaves free
    const follow = !covered && performance.now() - lastMove < 5000;
    const tx = follow ? px : home.x + Math.sin(t * 0.31) * 0.07;
    const ty = follow ? -py : home.y + Math.sin(t * 0.43 + 1.0) * 0.1;
    target
      .copy(camera.position)
      .addScaledVector(fwd, D)
      .addScaledVector(right, tx * halfW * 0.94)
      .addScaledVector(up, ty * halfH * 0.88 + (follow ? 0.75 : 0));

    if (!started || dt === 0) {
      bPos.copy(target);
      if (!started && !ctx.reduced) {
        // arriving through the page transition, the balloon that filled the screen
        // shrinks onto this one, so it is already waiting in its place in the open
        // sky; on a plain page load it rises into view
        const since = balloonHandoff.since;
        balloonHandoff.since = 0;
        if (!since || performance.now() - since > 12000) bPos.addScaledVector(up, -halfH * 1.7);
      }
      bVel.set(0, 0, 0);
      for (let i = 0; i < NR; i++) {
        rope[i].copy(bPos).addScaledVector(up, -1.22 * R - i * SEG);
        ropePrev[i].copy(rope[i]);
      }
      started = true;
    }
    if (dt > 0) {
      // spring towards the target, drag, buoyant bob, a little wind
      tmp.copy(target).sub(bPos);
      const k = ctx.pointer.down ? 5.5 : follow ? 9.5 : 3.2;
      bVel.addScaledVector(tmp, k * dt);
      bVel.multiplyScalar(Math.exp(-dt * 2.6));
      bVel.y += Math.sin(t * 1.3) * 0.5 * dt;
      bVel.addScaledVector(right, (Math.sin(t * 0.7) + 0.6 * Math.sin(t * 1.9 + 1.3)) * 0.35 * dt);
      // swipe: while pressed, the pointer's motion is a push
      if (ctx.pointer.down && prevPointer.has) {
        const sx = (ctx.pointer.x - prevPointer.x) / Math.max(1, ctx.width);
        const sy = (ctx.pointer.y - prevPointer.y) / Math.max(1, ctx.height);
        bVel.addScaledVector(right, sx * halfW * 26).addScaledVector(up, -sy * halfH * 26);
      }
      // scrolling pulls the camera through the air; the balloon lags behind it
      bVel.addScaledVector(up, THREE.MathUtils.clamp(scrollVel / 2400, -1, 1) * -1.4 * dt);
      bPos.addScaledVector(bVel, dt);
      // never through the meadow
      const floor = terrainH(bPos.x, bPos.z) + 1.22 * R + 0.25;
      if (bPos.y < floor) {
        bPos.y = floor;
        if (bVel.y < 0) bVel.y *= -0.35;
      }
      prevPointer.x = ctx.pointer.x;
      prevPointer.y = ctx.pointer.y;
      prevPointer.has = true;
    }

    balloon.position.copy(bPos);
    // lean into the motion
    tmp.copy(bVel).applyQuaternion(camera.quaternion.clone().invert());
    balloon.quaternion.copy(camera.quaternion);
    balloon.rotateZ(THREE.MathUtils.clamp(-tmp.x * 0.09, -0.5, 0.5));
    balloon.rotateX(THREE.MathUtils.clamp(-tmp.y * 0.05, -0.3, 0.3));

    /* string */
    const knotPos = tmp.set(0, -1.22 * R - 0.08, 0).applyQuaternion(balloon.quaternion).add(bPos);
    if (dt > 0) {
      for (let i = 1; i < NR; i++) {
        const cur = rope[i];
        const prev = ropePrev[i];
        const vx = (cur.x - prev.x) * 0.985;
        const vy = (cur.y - prev.y) * 0.985;
        const vz = (cur.z - prev.z) * 0.985;
        prev.copy(cur);
        cur.x += vx + Math.sin(t * 1.7 + i * 0.5) * 0.0006;
        cur.y += vy - 7.5 * dt * dt;
        cur.z += vz;
      }
      rope[0].copy(knotPos);
      for (let it = 0; it < 5; it++) {
        for (let i = 1; i < NR; i++) {
          const a = rope[i - 1];
          const b = rope[i];
          tmp2.copy(b).sub(a);
          const d = tmp2.length() || 0.0001;
          const diff = (d - SEG) / d;
          if (i === 1) b.addScaledVector(tmp2, -diff);
          else {
            a.addScaledVector(tmp2, diff * 0.5);
            b.addScaledVector(tmp2, -diff * 0.5);
          }
        }
        rope[0].copy(knotPos);
      }
    } else rope[0].copy(knotPos);
    for (let i = 0; i < NR; i++) {
      const w = 0.013;
      const p = rope[i];
      ropeVerts[i * 6] = p.x - right.x * w;
      ropeVerts[i * 6 + 1] = p.y - right.y * w;
      ropeVerts[i * 6 + 2] = p.z - right.z * w;
      ropeVerts[i * 6 + 3] = p.x + right.x * w;
      ropeVerts[i * 6 + 4] = p.y + right.y * w;
      ropeVerts[i * 6 + 5] = p.z + right.z * w;
    }
    ropeGeo.attributes.position.needsUpdate = true;

    // grass parts under a low balloon
    const gy = terrainH(bPos.x, bPos.z);
    const low = clamp01(1 - (bPos.y - 1.22 * R - gy) / 1.6);
    grassU.uPush.value.set(bPos.x, bPos.z, low * 1.4);

    /* the windmill */
    sails.rotation.z = -t * 0.42;
    pupils.forEach((pu) => {
      const eye = pu.parent as THREE.Object3D;
      eye.getWorldPosition(tmp);
      tmp2.copy(bPos).sub(tmp).normalize();
      tmp2.applyQuaternion(mill.getWorldQuaternion(new THREE.Quaternion()).invert());
      pu.position.set(tmp2.x * 0.3, tmp2.y * 0.3, Math.sqrt(Math.max(0.02, 0.42 * 0.42 - 0.09 * (tmp2.x * tmp2.x + tmp2.y * tmp2.y))));
    });

    /* leaves fall from the crown and ride the wind */
    for (let i = 0; i < LEAVES; i++) {
      const s0 = leafSeed[i * 4];
      const s1 = leafSeed[i * 4 + 1];
      const s2 = leafSeed[i * 4 + 2];
      const s3 = leafSeed[i * 4 + 3];
      const life = (t * (0.035 + s3 * 0.03) + s0) % 1;
      const x0 = tree.position.x + (s1 - 0.6) * 24;
      const z0 = tree.position.z + (s2 - 0.5) * 10;
      const y0 = tree.position.y + 9 + s3 * 5;
      leafPos[i * 3] = x0 + life * (22 + s1 * 26) + Math.sin(t * 1.2 + s0 * 20) * 0.8;
      leafPos[i * 3 + 1] = Math.max(terrainH(leafPos[i * 3], z0) + 0.2, y0 - life * (11 + s2 * 6) + Math.sin(t * 2 + s1 * 30) * 0.4);
      leafPos[i * 3 + 2] = z0 + life * (5 + s2 * 12) + Math.cos(t * 0.9 + s2 * 20) * 0.6;
    }
    leafGeo.attributes.position.needsUpdate = true;

    for (let i = 0; i < FLIES; i++) {
      const s0 = flySeed[i * 4];
      const s1 = flySeed[i * 4 + 1];
      const s2 = flySeed[i * 4 + 2];
      const s3 = flySeed[i * 4 + 3];
      // a ring around the camera, never right in front of the lens
      const ang = s0 * Math.PI * 2;
      const rad = 9 + s1 * 34;
      const x = camera.position.x + Math.sin(ang) * rad + Math.sin(t * 0.5 + s1 * 30) * 1.4;
      const z = camera.position.z - Math.cos(ang) * rad + Math.cos(t * 0.4 + s2 * 30) * 1.4;
      flyPos[i * 3] = x;
      flyPos[i * 3 + 1] = terrainH(x, z) + 0.5 + s2 * 3.2 + Math.sin(t * 0.9 + s3 * 40) * 0.5;
      flyPos[i * 3 + 2] = z;
    }
    flyGeo.attributes.position.needsUpdate = true;

    /* the cursor ring: wider the harder it pulls, tight while pressed */
    if (cursorEl) {
      const pull = follow ? clamp01(target.distanceTo(bPos) / 3.2) : 0;
      const want = ctx.pointer.down ? 0.55 : 1 + pull * 1.5;
      cursorScale += (want - cursorScale) * (dt > 0 ? 1 - Math.exp(-dt * 12) : 1);
      cursorEl.style.setProperty("--ring", cursorScale.toFixed(3));
    }

    // where the balloon is on screen and how big, for the page transition's hand-over
    scr.copy(bPos).applyMatrix4(camera.matrixWorldInverse);
    const depth = Math.max(0.1, -scr.z);
    scr.copy(bPos).project(camera);
    onScreen.x = (scr.x * 0.5 + 0.5) * ctx.width;
    onScreen.y = (0.5 - scr.y * 0.5) * ctx.height;
    onScreen.r = (R * ctx.height) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth);
    onScreen.at = performance.now();
    balloonHandoff.now = onScreen;

    renderer.render(scene, camera);
  };

  return {
    update,
    resize,
    dispose: () => {
      if (balloonHandoff.now === onScreen) balloonHandoff.now = null;
      window.removeEventListener("pointermove", onAnyMove);
      disposeObject(scene);
      dot.dispose();
      groundTex.dispose();
    },
  };
}

export default function BalloonScene() {
  const hostRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);

  useThreeScene(hostRef, (ctx) => buildScene(ctx, cursorRef.current), { alpha: false });

  // The game's cursor is its main feedback channel, so the page gets one too
  // (mouse only; it steps aside over the video, where it could not follow).
  useEffect(() => {
    const el = cursorRef.current;
    if (!el || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const root = document.documentElement;
    root.classList.add("balloon-cursor-on");
    const move = (e: PointerEvent) => {
      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      const tgt = e.target as Element | null;
      const overFrame = !!tgt?.closest?.("iframe, video");
      el.dataset.state = overFrame ? "hidden" : tgt?.closest?.("a, button") ? "link" : e.buttons ? "hold" : "idle";
    };
    const down = () => {
      if (el.dataset.state !== "hidden") el.dataset.state = "hold";
    };
    const up = (e: PointerEvent) => move(e);
    const leave = () => {
      el.dataset.state = "hidden";
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", down, { passive: true });
    window.addEventListener("pointerup", up, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      root.classList.remove("balloon-cursor-on");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      document.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <>
      <div ref={hostRef} className="balloon-world" aria-hidden="true" />
      <div ref={cursorRef} className="balloon-cursor" data-state="hidden" aria-hidden="true">
        <i />
      </div>
    </>
  );
}
