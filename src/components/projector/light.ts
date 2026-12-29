import * as THREE from "three";

/**
 * Light that is thrown: the picture on the wall, the beam that carries it and
 * the dust floating in the beam.
 */

/** what one slide in the gate looks like from the wall's side */
export interface Seen {
  map: THREE.Texture | null;
  /** where its window is, in cm of film from the lens axis, the way the wall shows it (upright, up is up) */
  x: number;
  y: number;
  /** turned in the gate (rad) */
  roll: number;
  /** the film's window, in cm */
  win: [number, number];
  /** the mount's middle below the window's middle */
  drop: number;
  /** texels per cm of film */
  dense: number;
  /** a video: three.js hands its colours over as they are stored */
  coded?: boolean;
}

export interface Picture {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  mat: THREE.ShaderMaterial;
  /** two slides fit between the lamp and the wall at most: the one that goes and the one that comes */
  show: (a: Seen | null, b: Seen | null) => void;
  /** cm on the wall per cm of film, and the gate's opening */
  build: (m: number, opening: [number, number]) => void;
}

/** the plane the light falls on is this much bigger than the gate's opening: room for its glow */
const GROW = 2.4;

const SHAPES = /* glsl */ `
      // the corners of a mount's window (cm)
      const float WINDOW = 0.05;
      float sdBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
      }
      vec3 linear(vec3 c) {
        return mix(pow(c * 0.9478672986 + 0.0521327014, vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045))));
      }`;

/** smooth noise, 0..1 */
const NOISE = /* glsl */ `
      float cloud(vec2 p) {
        vec2 i = floor(p);
        vec2 f = p - i;
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }`;

/** what stands in the gate, for everything the light passes on its way */
const GATE = /* glsl */ `
      uniform sampler2D mapA;
      uniform sampler2D mapB;
      uniform vec4 uA;
      uniform vec4 uB;
      uniform vec4 uWinA;
      uniform vec4 uWinB;
      uniform vec2 uGate;
      /** the lamp with nothing before it, against the lamp behind a slide */
      uniform float uBare;
      /** light that gets in beside a slide on the move: how much, at which edge (-1 below, 1 above), its pattern */
      uniform vec3 uLeak;
      ${SHAPES}
      vec3 leak(vec2 p) {
        if (uLeak.x < 0.002) return vec3(0.0);
        float d = max(uGate.y - p.y * uLeak.y, 0.0);
        float w = 0.6 + 0.4 * sin(p.x * 1.9 + uLeak.z) * sin(p.x * 0.7 + uLeak.z * 2.1);
        return uLeak.x * w * (vec3(1.0, 0.5, 0.16) * exp(-d / (0.15 * w)) + vec3(0.8, 0.17, 0.035) * exp(-d / (0.55 * w)));
      }`;

/**
 * The light on its way: what is in the gate, as the beam and its dust need it.
 * Near the lens the light of the whole picture is still mixed; it comes apart
 * into the picture on the way to the wall. `soft`: over how many cm of film.
 */
const AFLOAT = /* glsl */ `
      ${GATE}
      vec3 past(sampler2D map, vec4 at, vec4 win, vec2 p, float soft, inout float open) {
        if (at.y > 50.0) return vec3(1.0);
        vec2 d = p - at.xy;
        float c = cos(at.z);
        float s = sin(at.z);
        vec2 q = vec2(c * d.x + s * d.y, c * d.y - s * d.x);
        float mount = 1.0 - smoothstep(-soft, soft, sdBox(q + vec2(0.0, at.w), vec2(2.5), 0.2));
        if (mount < 0.002) return vec3(1.0);
        open *= 1.0 - mount;
        float film = 1.0 - smoothstep(-soft, soft, sdBox(q, win.xy, WINDOW));
        vec3 col = vec3(0.0);
        if (film > 0.002) {
          col = textureLod(map, clamp(q / (2.0 * win.xy) + 0.5, 0.0, 1.0), max(log2(soft * win.z), 0.0)).rgb;
          if (win.w > 0.5) col = linear(col);
        }
        return mix(vec3(1.0), col * film, mount);
      }
      vec3 afloat(vec2 p, float soft) {
        float open = 1.0;
        vec3 c = past(mapA, uA, uWinA, p, soft, open) * past(mapB, uB, uWinB, p, soft, open);
        return c * mix(1.0, uBare, open) + leak(p);
      }`;

/**
 * What the lamp throws on the wall. It is worked out from what is in the gate:
 * the opening lets the lamp through, a mount stops it, its film colours it. An
 * empty gate is a white field; a slide on its way in is first the shadow of its
 * mount and then its picture, wherever it is at that moment.
 */
export function createPicture(): Picture {
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  blank.needsUpdate = true;
  const slide = () => ({ value: new THREE.Vector4(0, 99, 0, 0) });
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      mapA: { value: blank as THREE.Texture },
      mapB: { value: blank as THREE.Texture },
      /** x, y, roll, the mount's middle under the window's */
      uA: slide(),
      uB: slide(),
      /** half the window, texels per cm, 1 = colours still coded */
      uWinA: { value: new THREE.Vector4(1.8, 1.2, 400, 0) },
      uWinB: { value: new THREE.Vector4(1.8, 1.2, 400, 0) },
      uGate: { value: new THREE.Vector2(1.86, 1.26) },
      /** size of the plane in cm of film, cm of wall per cm of film */
      uPlane: { value: new THREE.Vector2(1, 1) },
      uM: { value: 20 },
      uLamp: { value: 0 },
      uFocus: { value: 0 },
      uBare: { value: 1 },
      uLeak: { value: new THREE.Vector3() },
      /** the dial's turn, signed: the size of the picture goes with it a little */
      uBreath: { value: 0 },
      /** how strongly the wall around it glows */
      uGlow: { value: 1 },
      /** the picture's place against the wall's (cm): the wall stays when the projector is knocked */
      uSlip: { value: 0 },
      /** cm of film per screen pixel */
      uPixel: { value: 0.004 },
    },
    vertexShader: /* glsl */ `
      ${AFLOAT}
      uniform vec2 uPlane;
      varying vec2 vP;
      varying vec3 vGlow;
      void main() {
        vP = position.xy * uPlane;
        // Every part of the picture lights the wall next to it, in its own colour. That light is soft all over, so
        // it is gathered here, at the corners of a coarse net, and not for every pixel.
        vec3 sum = vec3(0.0);
        vec2 cell = 2.0 * uGate / vec2(12.0, 9.0);
        for (float j = 0.5; j < 9.0; j++) {
          for (float i = 0.5; i < 12.0; i++) {
            vec2 at = vec2(i, j) * cell - uGate;
            float d = length(vP - at);
            // a dark slide in a dark room still glows for the eye
            vec3 l = pow(afloat(at, 0.16), vec3(0.8));
            sum += l * (exp(-d / 0.24) * 0.62 + exp(-d / 0.75) * 0.05);
          }
        }
        vGlow = sum * cell.x * cell.y * vec3(1.0, 0.94, 0.84);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GATE}
      ${NOISE}
      uniform float uM;
      uniform float uLamp;
      uniform float uFocus;
      uniform float uBreath;
      uniform float uGlow;
      uniform float uSlip;
      uniform float uPixel;
      varying vec2 vP;
      varying vec3 vGlow;

      vec3 read(sampler2D map, vec2 uv, float lod, float coded) {
        vec3 c = textureLod(map, uv, lod).rgb;
        return coded > 0.5 ? linear(c) : c;
      }
      // what is left of the lamp's light behind a slide; open: how much of it meets no slide at all; lies: how much of
      // it does not lie in the shadow of a mount
      vec3 through(sampler2D map, vec4 at, vec4 win, vec2 p, inout float open, inout float lies) {
        if (at.y > 50.0) return vec3(1.0);
        vec2 d = p - at.xy;
        float c = cos(at.z);
        float s = sin(at.z);
        vec2 q = vec2(c * d.x + s * d.y, c * d.y - s * d.x);
        float soft = max(uPixel * 0.75, 0.13 * uFocus);
        float mount = 1.0 - smoothstep(-soft, soft, sdBox(q + vec2(0.0, at.w), vec2(2.5), 0.2));
        if (mount < 0.002) return vec3(1.0);
        open *= 1.0 - mount;
        // the window is cut out of card: its edge is not a ruler's, and the lens breaks the light there into colours
        float e = sdBox(q, win.xy, WINDOW) + (cloud(q * 14.0) - 0.5) * 0.0028;
        float edge = max(soft, 0.006);
        vec3 film = 1.0 - smoothstep(vec3(-edge), vec3(edge), e - vec3(0.0014, 0.0, -0.0014));
        vec3 col = vec3(0.0);
        if (film.r > 0.002) {
          vec2 uv = q / (2.0 * win.xy) + 0.5;
          // out of focus the picture is soft and its colours part a little
          float lod = max(log2(max(uPixel * win.z, 1e-3)), 0.0) + uFocus * 6.5;
          vec2 split = (uv - 0.5) * 0.0065 * uFocus;
          col = vec3(textureLod(map, uv + split, lod).r, textureLod(map, uv, lod).g, textureLod(map, uv - split, lod).b);
          if (win.w > 0.5) col = linear(col);
          // the grain of the film
          float n = hash(floor(q * 330.0)) + hash(floor(q * 210.0 + 7.0)) - 1.0;
          col *= 1.0 + n * 0.06 * (1.0 - smoothstep(0.0, 0.12, uFocus)) * (1.0 - smoothstep(0.004, 0.012, uPixel));
          // light runs on: next to what is bright it is never dark. The small copies of the picture are blocky,
          // so they are read between their dots
          float far = log2(max(0.13 * win.z, 1.0));
          vec2 t = 0.065 / win.xy;
          vec3 wide = 0.25 * (read(map, uv + vec2(t.x, t.y * 0.4), far, win.w) + read(map, uv + vec2(-t.x * 0.4, t.y), far, win.w)
            + read(map, uv - vec2(t.x, t.y * 0.4), far, win.w) + read(map, uv - vec2(-t.x * 0.4, t.y), far, win.w));
          vec3 close = read(map, uv, log2(max(0.022 * win.z, 1.0)), win.w);
          vec3 run = (max(close - col, 0.0) * 0.12 + wide * 0.08);
          col += run / (1.0 + 14.0 * run); // dark letters on a bright ground stay dark
          // the base of the film is never quite black: that is how one sees a black slide's frame in the dark
          col = col * 0.99 + vec3(0.0068, 0.0061, 0.0054);
        }
        lies *= mix(1.0, film.g, mount);
        return mix(vec3(1.0), col * film, mount);
      }
      // the wall it all falls on: a rough coat of paint
      float coat(vec2 w) {
        return cloud(w * 5.3) * 0.45 + cloud(w * 11.7 + 5.0) * 0.55;
      }
      void main() {
        vec2 p = vP / (1.0 + 0.016 * uBreath);
        float d = sdBox(p, uGate, 0.07);
        // the gate itself lies a little out of the film's plane: its own edge is never as sharp
        float edge = max(uPixel, 0.011) + 0.15 * uFocus;
        float inside = 1.0 - smoothstep(-edge, edge, d);
        vec3 lit = vec3(0.0);
        float lies = 0.0;
        if (inside > 0.001) {
          float open = 1.0;
          lies = 1.0;
          lit = through(mapA, uA, uWinA, p, open, lies) * through(mapB, uB, uWinB, p, open, lies);
          // the lamp stands behind the middle of the film: there it is brightest and whitest
          vec2 r = (p - vec2(0.09, -0.05)) / 1.8;
          float fall = 1.0 - exp(-1.25 * dot(r, r));
          vec3 lamp = mix(vec3(1.22, 1.2, 1.15), vec3(0.5, 0.455, 0.39), fall);
          lit = lit * mix(lamp, vec3(0.76, 0.68, 0.555) * lamp * uBare, open) + leak(p) * (1.0 - smoothstep(-0.17, 0.02, d));
        }
        // nothing of the glow is left at the plane's edge
        float room = 1.0 - smoothstep(0.45, 1.0, max(d, 0.0) / (${(GROW - 1).toFixed(2)} * min(uGate.x, uGate.y)));
        vec3 col = (lit * inside + vGlow * uGlow * room * mix(1.0, 0.06, inside * lies)) * uLamp;
        // the wall's surface stays where it is while the film moves over it
        vec2 w = vP * uM + vec2(0.0, uSlip);
        float near = 1.0 - smoothstep(0.0045, 0.012, uPixel);
        col *= 1.0 + (((coat(w) - coat(w + vec2(0.04, -0.06))) * 0.1) * near + (cloud(w * 0.31) - 0.5) * 0.07);
        // the brightest parts do not clip, they fill up
        col = mix(col, 0.72 + 0.28 * (1.0 - exp((0.72 - col) / 0.28)), step(0.72, col));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
        gl_FragColor.rgb += (hash(gl_FragCoord.xy) - 0.5) / 255.0; // no rings in the dark parts
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true, // after the wall, not under it
    depthWrite: false,
    depthTest: false, // the glow reaches down to where the sheet starts to curve
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 48, 36), mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  const u = mat.uniforms;
  const put = (s: Seen | null, k: "A" | "B") => {
    u[`map${k}`].value = s?.map ?? blank;
    if (!s) {
      u[`u${k}`].value.set(0, 99, 0, 0);
      return;
    }
    u[`u${k}`].value.set(s.x, s.y, s.roll, s.drop);
    u[`uWin${k}`].value.set(s.win[0] / 2, s.win[1] / 2, s.dense, s.coded ? 1 : 0);
  };
  return {
    mesh,
    mat,
    show: (a, b) => {
      put(a, "A");
      put(b, "B");
    },
    build: (m, opening) => {
      u.uM.value = m;
      u.uGate.value.set(opening[0] / 2, opening[1] / 2);
      const pad = (GROW - 1) * Math.min(opening[0], opening[1]);
      u.uPlane.value.set(opening[0] + pad, opening[1] + pad);
      mesh.scale.set(m, m, 1);
    },
  };
}

/** how much of the lamp gets through the gate, by colour: what the room is lit by */
export function lightThrough(a: Seen | null, toneA: THREE.Color, b: Seen | null, toneB: THREE.Color, opening: [number, number], out: THREE.Color) {
  const N = 24;
  out.setRGB(0, 0, 0);
  for (let i = 0; i < N; i++) {
    const y = ((i + 0.5) / N - 0.5) * opening[1];
    let r = 1;
    let g = 1;
    let bl = 1;
    for (const [s, tone] of [
      [a, toneA],
      [b, toneB],
    ] as const) {
      if (!s) continue;
      const q = y - s.y;
      if (Math.abs(q + s.drop) > 2.5) continue;
      const film = Math.abs(q) < s.win[1] / 2 ? Math.min(1, s.win[0] / opening[0]) : 0;
      r *= film * tone.r;
      g *= film * tone.g;
      bl *= film * tone.b;
    }
    out.r += r / N;
    out.g += g / N;
    out.b += bl / N;
  }
  return out;
}

/** the part of the picture's settings that says what is in the gate, for whatever else the light passes */
function gateOf(picture: Picture) {
  const { mapA, mapB, uA, uB, uWinA, uWinB, uGate, uBare, uLeak } = picture.mat.uniforms;
  return { mapA, mapB, uA, uB, uWinA, uWinB, uGate, uBare, uLeak };
}

/**
 * The lit air between the lens and the wall. Every line of sight is followed
 * through it, and at each step it is as bright and as coloured as the light
 * that passes there: the picture hangs in the beam as it does on the wall, and
 * the edge of a mount that is pushed in moves through both at once.
 */
export function createBeam(picture: Picture) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...gateOf(picture),
      uBeam: { value: 0 },
      uTime: { value: 0 },
      /** how uneven the haze in the room is */
      uHaze: { value: 0 },
      /** > 1: what is bright in the picture stands out in the air, its ground does not fog it */
      uCrisp: { value: 1 },
      /** as bright as it gets */
      uMost: { value: 1 },
      uFrom: { value: new THREE.Vector3() },
      uTo: { value: new THREE.Vector3(0, 0, -1) },
      /** half its size at the lens and at the wall */
      uNear: { value: new THREE.Vector2(1, 1) },
      uFar: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${AFLOAT}
      uniform float uBeam;
      uniform float uTime;
      uniform float uHaze;
      uniform float uCrisp;
      uniform float uMost;
      uniform vec3 uFrom;
      uniform vec3 uTo;
      uniform vec2 uNear;
      uniform vec2 uFar;
      varying vec3 vW;

      // the haze that shows the light: it hangs in slow, wide folds
      float haze(vec3 p) {
        float a = sin(p.x * 0.23 + p.y * 0.11 + uTime * 0.21 + 1.7 * sin(p.z * 0.07 - uTime * 0.13));
        float b = sin(p.y * 0.31 - p.x * 0.09 - uTime * 0.17 + 1.9 * sin(p.x * 0.05 + p.z * 0.045 + uTime * 0.09));
        return 1.0 + uHaze * a * b;
      }

      // the part of the line where a + b * s <= 0
      void clip(float a, float b, inout vec2 span) {
        if (b > 1e-6) span.y = min(span.y, -a / b);
        else if (b < -1e-6) span.x = max(span.x, -a / b);
        else if (a > 0.0) span.y = -1.0;
      }
      void main() {
        vec3 o = cameraPosition;
        vec3 ray = normalize(vW - o);
        // how far along the beam, and how far off its axis, both as a line in s
        vec3 way = uTo - uFrom;
        vec2 t = vec2(o.z - uFrom.z, ray.z) / way.z;
        vec4 off = vec4(o.xy - uFrom.xy - way.xy * t.x, ray.xy - way.xy * t.y);
        vec4 half_ = vec4(uNear + (uFar - uNear) * t.x, (uFar - uNear) * t.y);
        vec2 span = vec2(0.0, 1e5);
        clip(-t.x, -t.y, span);
        clip(t.x - 1.0, t.y, span);
        clip(off.x - half_.x, off.z - half_.z, span);
        clip(-off.x - half_.x, -off.z - half_.z, span);
        clip(off.y - half_.y, off.w - half_.w, span);
        clip(-off.y - half_.y, -off.w - half_.w, span);
        if (span.y <= span.x) discard;

        const float N = 20.0;
        float step_ = (span.y - span.x) / N;
        // each pixel starts elsewhere in the first step, so the steps do not show
        float s = span.x + step_ * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec3 sum = vec3(0.0);
        for (float i = 0.0; i < N; i++) {
          float along = t.x + t.y * s;
          vec2 size = half_.xy + half_.zw * s;
          vec2 at = (off.xy + off.zw * s) / size;
          float soft = uNear.x * (1.0 - along) / size.x * uGate.x + 0.03;
          // the same light on a larger field is weaker; the rim of the beam is soft
          vec2 rim = 1.0 - smoothstep(vec2(0.82), vec2(1.0), abs(at));
          sum += pow(afloat(at * uGate, soft), vec3(uCrisp)) * rim.x * rim.y * haze(o + ray * s) / (size.x * size.y);
          s += step_;
        }
        vec3 col = sum * step_ * vec3(1.0, 0.955, 0.87) * uBeam;
        gl_FragColor = vec4(col / (1.0 + col / uMost) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  /** r: half its width at the lens; w, h: the picture */
  const build = (from: THREE.Vector3, at: THREE.Vector3, r: number, w: number, h: number) => {
    const u = mat.uniforms;
    const k = (r * h) / w;
    u.uFrom.value.copy(from);
    u.uTo.value.copy(at);
    u.uNear.value.set(r, k);
    u.uFar.value.set(w / 2, h / 2);
    // drawn where one looks out of it again: its sides, turned inwards, and the wall's end
    const ring = (c: THREE.Vector3, x: number, y: number, z: number) => [
      [c.x - x, c.y - y, z],
      [c.x + x, c.y - y, z],
      [c.x + x, c.y + y, z],
      [c.x - x, c.y + y, z],
    ];
    const near = ring(from, r, k, from.z);
    const far = ring(at, w / 2, h / 2, at.z + 0.4);
    const pos: number[] = [];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 4; i++) quad(near[i], near[(i + 1) % 4], far[(i + 1) % 4], far[i]);
    quad(far[0], far[1], far[2], far[3]);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    mesh.geometry.dispose();
    mesh.geometry = g;
  };
  return { mesh, mat, build };
}

/**
 * In front of the picture the beam fills the view, and it is soft all over: it
 * is drawn at half the size there, on its own, and laid over the picture.
 */
export function createAir(beam: THREE.Mesh) {
  const LAYER = 1;
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const mat = new THREE.ShaderMaterial({
    uniforms: { air: { value: target.texture } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D air;
      varying vec2 vUv;
      ${SHAPES}
      void main() {
        gl_FragColor = vec4(texture2D(air, vUv).rgb + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  const old = new THREE.Color();
  return {
    mesh,
    /** `on`: the beam is drawn here, and not with everything else */
    draw: (on: boolean, renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number) => {
      mesh.visible = false;
      beam.layers.set(on ? LAYER : 0);
      if (!on) return;
      const r = renderer.getPixelRatio() / 2;
      const tw = Math.max(1, Math.round(w * r));
      const th = Math.max(1, Math.round(h * r));
      if (target.width !== tw || target.height !== th) target.setSize(tw, th);
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(old);
      renderer.setClearColor(0x000000, 1);
      renderer.setRenderTarget(target);
      camera.layers.set(LAYER);
      renderer.render(scene, camera);
      camera.layers.set(0);
      renderer.setRenderTarget(null);
      renderer.setClearColor(old, alpha);
      mesh.visible = true;
    },
    dispose: () => target.dispose(),
  };
}

/** dust in the beam: each mote has a place in it (how far along, where across) and drifts around that */
export function createDust(count: number, picture: Picture) {
  const seed: number[] = [];
  const pos: number[] = [];
  let r = 20241224;
  const rnd = () => {
    r = (r * 1664525 + 1013904223) >>> 0;
    return r / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    // more of them near the lens, where the beam is narrow and bright
    seed.push(0.04 + 0.7 * Math.pow(rnd(), 1.5), rnd() * 2 - 1, rnd() * 2 - 1, rnd());
    pos.push(0, 0, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("seed", new THREE.Float32BufferAttribute(seed, 4));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...gateOf(picture),
      uBeam: { value: 0 },
      uTime: { value: 0 },
      uFrom: { value: new THREE.Vector3() },
      uTo: { value: new THREE.Vector3() },
      uNear: { value: new THREE.Vector2(1, 1) },
      uFar: { value: new THREE.Vector2(1, 1) },
      uScale: { value: 1 },
      /** the size of the smallest (device px) */
      uFine: { value: 1.5 },
    },
    vertexShader: /* glsl */ `
      ${AFLOAT}
      attribute vec4 seed;
      uniform float uTime;
      uniform vec3 uFrom;
      uniform vec3 uTo;
      uniform vec2 uNear;
      uniform vec2 uFar;
      uniform float uScale;
      uniform float uFine;
      varying vec3 vLight;
      void main() {
        float t = seed.x;
        vec2 across = seed.yz + 0.12 * vec2(sin(uTime * 0.31 + seed.w * 40.0), cos(uTime * 0.23 + seed.w * 71.0));
        vec2 ext = mix(uNear, uFar, t);
        vec3 p = mix(uFrom, uTo, t) + vec3(across * ext, 0.0);
        p.y += 0.6 * sin(uTime * 0.17 + seed.w * 23.0);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        // lit only inside the beam, brighter where it is narrow, and each one glints as it turns
        float inside = (1.0 - smoothstep(0.82, 1.0, abs(across.x))) * (1.0 - smoothstep(0.82, 1.0, abs(across.y)));
        float glint = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.7 + seed.w * 1.6) + seed.w * 90.0), 3.0);
        // it has the colour of the bit of the picture that falls on it
        vLight = afloat(across * uGate, uNear.x * (1.0 - t) / ext.x * uGate.x + 0.03) * inside * glint * mix(1.0, 0.25, t);
        // one close to the eye is large, and as faint as it is large
        float px = uScale * (0.5 + seed.w) * (seed.w > 0.93 ? 4.0 : 1.0) / max(-mv.z, 1.0);
        gl_PointSize = clamp(px, uFine, uFine * 30.0);
        vLight *= min(1.0, pow(uFine * 5.0 / px, 1.4));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uBeam;
      varying vec3 vLight;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float a = 1.0 - smoothstep(0.1, 0.5, length(c));
        gl_FragColor = vec4(vec3(1.0, 0.95, 0.85) * a * vLight * uBeam, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  points.visible = false;
  points.renderOrder = 3;
  return { points, mat };
}
