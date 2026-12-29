import * as THREE from "three";
import {
  BODY_L,
  BODY_W,
  LENS_L,
  LENS_R,
  LENS_Y,
  PAPER,
  PENUMBRA,
  S,
  SHIFT,
  SWEEP_R,
  TOP,
  WIN_H,
  WIN_W,
  WIN_Z,
} from "./kit";

/**
 * The sheet itself. It is drawn in the page's paper colour, exactly, and
 * shaded where something stands on it or is held over it.
 *
 * The shadows are worked out per pixel from the shapes that throw them (the
 * projector's body and lens as boxes, every slide as a rounded square with a
 * window), not from a shadow map: each stays crisp where the object touches
 * the sheet and softens with its height, and a slide's film lets its colours
 * through onto the paper.
 */

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);

export interface DeskMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uPaper: { value: THREE.Color };
    uRoom: { value: number };
    uProj: { value: THREE.Vector2 };
    uProjDev: { value: number };
    uLamp: { value: number };
    uLens: { value: THREE.Vector2 };
    /** x, z, cos(yaw), sin(yaw) */
    uSlideA: { value: THREE.Vector4[] };
    /** height over the sheet, strength, 1 = has a picture, unused */
    uSlideB: { value: THREE.Vector4[] };
    uSlideTint: { value: THREE.Color[] };
    uBounce: { value: THREE.Color };
    uPic: { value: THREE.Vector3 };
    uWall: { value: number };
    uBack: { value: THREE.Vector2 };
    [tex: string]: { value: unknown };
  };
}

/** the cable on the sheet: points along it, relative to the projector (y is the height of its axis) */
export interface DeskCable {
  points: THREE.Vector3[];
  r: number;
}

export function createDeskMaterial(count: number, cable: DeskCable): DeskMaterial {
  const n = Math.max(1, count);
  const cn = cable.points.length;
  let cx0 = Infinity;
  let cz0 = Infinity;
  let cz1 = -Infinity;
  for (const p of cable.points) {
    cx0 = Math.min(cx0, p.x);
    cz0 = Math.min(cz0, p.z);
    cz1 = Math.max(cz1, p.z + p.y * SHIFT.y);
  }
  const uniforms: Record<string, { value: unknown }> = {
    uPaper: { value: PAPER.clone() },
    uRoom: { value: 1 },
    uProj: { value: new THREE.Vector2() },
    uProjDev: { value: 0 },
    uLamp: { value: 0 },
    uLens: { value: new THREE.Vector2() },
    uSlideA: { value: Array.from({ length: n }, () => new THREE.Vector4(0, 0, 1, 0)) },
    uSlideB: { value: Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSlideTint: { value: Array.from({ length: n }, () => new THREE.Color(0x000000)) },
    uCable: { value: cable.points },
    /** what the picture on the wall throws back into the room: its colour and strength, where it is, the wall's z */
    uBounce: { value: new THREE.Color(0, 0, 0) },
    uPic: { value: new THREE.Vector3() },
    uWall: { value: -100 },
    /** how far (cm per cm of height) that light throws the projector's shadow towards the viewer */
    uBack: { value: new THREE.Vector2(0, 3.5) },
  };
  for (let i = 0; i < n; i++) uniforms[`uTex${i}`] = { value: null };

  // samplers cannot be picked by a loop index: one block per slide
  const slides = Array.from({ length: n }, (_, i) => /* glsl */ `
    {
      vec4 A = uSlideA[${i}];
      vec4 B = uSlideB[${i}];
      vec2 d0 = q - A.xy;
      if (B.y > 0.001 && dot(d0, d0) < 600.0) {
        vec2 d = d0 - B.x * SHIFT;
        vec2 lp = vec2(A.z * d.x - A.w * d.y, A.w * d.x + A.z * d.y);
        float blur = 0.035 + B.x * PEN;
        float k = cover(sdBox(lp, vec2(${f(S / 2)}), 0.2), blur) * B.y;
        if (k > 0.002) {
          // the film: what the light picks up on its way through
          vec2 wp = lp - vec2(0.0, ${f(WIN_Z)});
          float w = cover(sdBox(wp, vec2(${f(WIN_W / 2)}, ${f(WIN_H / 2)}), 0.08), blur);
          vec3 film = uSlideTint[${i}];
          if (B.z > 0.5) {
            vec2 uv = vec2(wp.x / ${f(WIN_W)} + 0.5, 0.5 - wp.y / ${f(WIN_H)});
            film = textureLod(uTex${i}, uv, log2(1.0 + blur * 520.0)).rgb;
          }
          vec3 through = SHADE + (1.0 - SHADE) * min(film * 1.15, 1.0) * 0.92;
          vis = min(vis, mix(vec3(1.0), mix(SHADE, through, w), k));
        }
        // lying on the sheet: a dark line under its edge
        vec2 l0 = vec2(A.z * d0.x - A.w * d0.y, A.w * d0.x + A.z * d0.y);
        float e = 1.0 - min(max(sdBox(l0, vec2(${f(S / 2)}), 0.2), 0.0) / 0.42, 1.0);
        amb *= 1.0 - 0.26 * e * e * e * B.y * (1.0 - smoothstep(0.0, 0.9, B.x));
      }
    }`).join("\n");

  const samplers = Array.from({ length: n }, (_, i) => `uniform sampler2D uTex${i};`).join("\n");

  const lensZ = -BODY_L / 2 - LENS_L / 2 + 0.3;

  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uPaper;
      uniform float uRoom;
      uniform vec2 uProj;
      uniform float uProjDev;
      uniform float uLamp;
      uniform vec2 uLens;
      uniform vec4 uSlideA[${n}];
      uniform vec4 uSlideB[${n}];
      uniform vec3 uSlideTint[${n}];
      uniform vec3 uCable[${cn}];
      uniform vec3 uBounce;
      uniform vec3 uPic;
      uniform float uWall;
      uniform vec2 uBack;
      ${samplers}
      varying vec3 vWorld;

      const vec2 SHIFT = vec2(${f(SHIFT.x)}, ${f(SHIFT.y)});
      const float PEN = ${f(PENUMBRA)};
      // what is left of the sheet's light where the window is hidden and only the room lights it
      const vec3 SHADE = vec3(0.585, 0.6, 0.645);

      float sdBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      float cover(float d, float blur) {
        return 1.0 - smoothstep(-blur, blur, d);
      }
      // a box from y0 up to y1, in a light that moves a shadow shift (cm) and softens its edge by pen (cm) per cm
      // of height: how far inside its shadow we are at height y, in widths of that height's soft edge
      float depth(vec2 q, vec2 c, vec2 b, float r, float y, vec2 shift, float pen) {
        return sdBox(q - c - y * shift, b, r) / (0.05 + y * pen);
      }
      float thrown(vec2 q, vec2 c, vec2 b, float r, float y0, float y1, vec2 shift, float pen) {
        vec2 mid = c + 0.5 * (y0 + y1) * shift;
        vec2 ext = b + 0.5 * (y1 - y0) * abs(shift) + (0.05 + y1 * pen);
        if (sdBox(q - mid, ext, r) > 0.0) return 0.0;
        // of all its heights the one that hides the most (the measure has a single low: narrow in on it)
        float lo = 0.0;
        float hi = 1.0;
        for (int i = 0; i < 7; i++) {
          float a = mix(lo, hi, 0.3333);
          float e = mix(lo, hi, 0.6667);
          if (depth(q, c, b, r, mix(y0, y1, a), shift, pen) < depth(q, c, b, r, mix(y0, y1, e), shift, pen)) hi = e;
          else lo = a;
        }
        return 1.0 - smoothstep(-1.0, 1.0, depth(q, c, b, r, mix(y0, y1, 0.5 * (lo + hi)), shift, pen));
      }
      // the room's own light is held back close to anything standing on the sheet
      float halo(vec2 q, vec2 c, vec2 b, float r, float reach) {
        float a = 1.0 - min(max(sdBox(q - c, b, r), 0.0) / reach, 1.0);
        return a * a * a;
      }
      float toSegment(vec2 p, vec2 a, vec2 b) {
        vec2 pa = p - a;
        vec2 ba = b - a;
        return length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0));
      }
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
      }

      void main() {
        vec2 q = vWorld.xz;
        vec3 vis = vec3(1.0);
        float amb = 1.0;

        vec2 bodyB = vec2(${f(BODY_W / 2)}, ${f(BODY_L / 2)});
        if (uProjDev > 0.001) {
          vec2 p = q - uProj;
          vec2 lensC = vec2(0.0, ${f(lensZ)});
          vec2 lensB = vec2(${f(LENS_R)}, ${f(LENS_L / 2)});
          float k = thrown(p, vec2(0.0), bodyB, 1.15, 0.3, ${f(TOP)}, SHIFT, PEN);
          k = max(k, thrown(p, lensC, lensB, 0.3, ${f(LENS_Y - LENS_R * 0.7)}, ${f(LENS_Y + LENS_R * 0.7)}, SHIFT, PEN));
          float h = 0.36 * halo(p, vec2(0.0), bodyB - 0.2, 1.0, 2.4) + 0.08 * halo(p, lensC, lensB, 0.3, 1.8);

          // the cable: a thin line of shade that parts from it where it leaves the sheet
          if (p.x > ${f(cx0 - 1.5)} && p.y > ${f(cz0 - 1.5)} && p.y < ${f(cz1 + 1.5)}) {
            float line = 0.0;
            float near = 9.0;
            for (int i = 0; i < ${cn - 1}; i++) {
              vec3 a = uCable[i];
              vec3 b = uCable[i + 1];
              float y = 0.5 * (a.y + b.y);
              float soft = 0.045 + y * PEN;
              float d = toSegment(p, a.xz + a.y * SHIFT, b.xz + b.y * SHIFT) - ${f(cable.r)};
              line = max(line, (1.0 - smoothstep(-soft, soft, d)) * ${f(cable.r)} / (${f(cable.r)} + y * PEN * 1.6));
              if (y < 0.6) near = min(near, toSegment(p, a.xz, b.xz) - ${f(cable.r)});
            }
            k = max(k, line * 0.9);
            float c = 1.0 - min(max(near, 0.0) / 0.34, 1.0);
            h = max(h, 0.2 * c * c);
          }

          vis = mix(vis, SHADE, k * uProjDev);
          amb *= 1.0 - h * uProjDev;
        }
        ${slides}

        vec3 lin = uPaper * vis * amb * uRoom;

        if (uLamp > 0.001) {
          // the lamp is on: what spills out of the lens ahead of it, and a little around the lamp house
          vec2 e = q - uLens;
          float ahead = -e.y;
          float wide = 1.5 + max(ahead, 0.0) * 0.3;
          float g = exp(-(e.x * e.x) / (wide * wide)) * smoothstep(-1.5, 5.0, ahead) * exp(-max(ahead, 0.0) / 60.0);
          lin += uLamp * vec3(1.0, 0.9, 0.74) * 0.045 * g * (1.0 - smoothstep(0.0, ${f(SWEEP_R)}, vWorld.y));
          vec2 b = q - uProj - vec2(-0.6, 3.4);
          lin += uLamp * vec3(1.0, 0.78, 0.5) * 0.012 * exp(-dot(b, b) / 220.0);

          // the picture lights the room in its own colours: most where the sheet faces it, and the projector
          // stands in that light with a long soft shadow towards us
          float R = ${f(SWEEP_R)};
          vec3 n = vWorld.y < 0.001 ? vec3(0.0, 1.0, 0.0) : (vWorld.y > R ? vec3(0.0, 0.0, 1.0) : normalize(vec3(0.0, R - vWorld.y, uWall + R - vWorld.z)));
          vec3 toP = uPic - vWorld;
          float d2 = dot(toP, toP);
          float geo = max(dot(n, toP) * inversesqrt(max(d2, 1.0)), 0.0) * 12000.0 / (d2 + 6000.0);
          float kb = thrown(q - uProj, vec2(0.0), bodyB, 1.15, 0.3, ${f(TOP)}, uBack, 0.9) * uProjDev;
          lin += uPaper * uBounce * min(geo, 0.9) * (1.0 - 0.94 * kb);
        }

        gl_FragColor = vec4(lin, 1.0);
        #include <colorspace_fragment>
        // only where it is shaded, so blank paper stays the page's exact colour
        float shaded = step(0.0005, 1.0 - min(vis.g * amb, 1.0)) + step(0.001, uLamp) + step(uRoom, 0.999);
        gl_FragColor.rgb += (hash(gl_FragCoord.xy) - 0.5) / 255.0 * min(shaded, 1.0);
      }`,
  }) as DeskMaterial;
}
