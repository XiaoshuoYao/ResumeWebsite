"use client";

import { useRef } from "react";
import * as THREE from "three";
import { disposeObject, useThreeScene } from "./useThreeScene";

/**
 * Unwaking — "every comic panel is a live viewport".
 *
 * One 3D city, rendered three times per frame through three different cameras,
 * each scissored into the rectangle of a DOM "panel". Everything is drawn in
 * thresholded black/white with a stipple grain that re-rolls a few times a
 * second, the way hand-inked frames boil.
 */

const VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vW;
  varying vec3 vBox;
  varying vec3 vHalf;
  varying vec3 vLocalN;
  varying float vDepth;

  void main() {
    #ifdef USE_INSTANCING
      mat4 m = modelMatrix * instanceMatrix;
    #else
      mat4 m = modelMatrix;
    #endif
    vec3 sc = vec3(length(m[0].xyz), length(m[1].xyz), length(m[2].xyz));
    vBox = position * sc;
    vHalf = sc * 0.5;
    vLocalN = normal;
    vN = normalize(mat3(m) * normal);
    vec4 w = m * vec4(position, 1.0);
    vW = w.xyz;
    vec4 mv = viewMatrix * w;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uLight;
  uniform float uSeed;
  uniform float uLine;
  uniform float uPR;
  uniform vec2 uFog;
  uniform float uGround;

  varying vec3 vN;
  varying vec3 vW;
  varying vec3 vBox;
  varying vec3 vHalf;
  varying vec3 vLocalN;
  varying float vDepth;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  void main() {
    vec3 n = normalize(vN);
    float l = dot(n, uLight);
    float tone;

    if (uGround > 0.5) {
      // streets: black, with dashed centre lines
      float gap = 3.4;
      float cx = abs(fract(vW.x / gap) - 0.5) * gap;
      float cz = abs(fract(vW.z / gap) - 0.5) * gap;
      float dash = step(0.5, fract((cx < cz ? vW.z : vW.x) * 0.9));
      tone = (min(cx, cz) < 0.035 && dash > 0.5) ? 1.0 : 0.03;
    } else if (n.y > 0.5) {
      tone = 0.985; // roofs catch the light
    } else {
      bool lit = l > 0.08;
      vec2 uv = vec2(abs(n.x) > 0.5 ? vW.z : vW.x, vW.y);
      vec2 g = uv / vec2(0.42, 0.52);
      vec2 cell = floor(g);
      vec2 f = fract(g);
      float frame = max(step(f.x, 0.16), step(f.y, 0.18));
      float r = hash(cell * 1.37 + 5.0);
      float pattern = lit
        ? ((frame > 0.5 || r > 0.8) ? 0.0 : 0.985)
        : ((frame < 0.5 && r > 0.88) ? 1.0 : 0.02);
      // far away the window grid would only shimmer — let it dissolve into stipple
      float fw = max(fwidth(g.x), fwidth(g.y));
      float detail = 1.0 - smoothstep(0.3, 0.75, fw);
      tone = mix(lit ? 0.62 : 0.06, pattern, detail);

      // inked box edges, constant width on screen
      vec3 d = (vHalf - abs(vBox)) / max(fwidth(vBox), vec3(1e-5));
      d += step(0.5, abs(vLocalN)) * 1e5;
      if (min(d.x, min(d.y, d.z)) < uLine * uPR) tone = lit ? 0.0 : tone;
    }

    // distance dissolves into the white of the page
    float fog = smoothstep(uFog.x, uFog.y, vDepth);
    tone = mix(tone, 1.0, fog * (uGround > 0.5 ? 0.9 : 1.0));

    vec2 px = floor(gl_FragCoord.xy / uPR);
    float grain = hash(px + uSeed * 17.0);
    float t2 = smoothstep(0.16, 0.84, tone) * 1.03 - 0.015;
    gl_FragColor = vec4(vec3(step(grain, t2)), 1.0);
  }
`;

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export default function ComicScene() {
  const hostRef = useRef<HTMLDivElement>(null);

  useThreeScene(hostRef, (ctx) => {
    const { renderer, host } = ctx;
    const stage = host.parentElement!;
    const panels = Array.from(stage.querySelectorAll<HTMLElement>(".comic-panel"));
    const pr = renderer.getPixelRatio();

    const scene = new THREE.Scene();
    const uniforms = {
      uLight: { value: new THREE.Vector3(0.62, 0.66, 0.42).normalize() },
      uSeed: { value: 0 },
      uLine: { value: 1.1 },
      uPR: { value: pr },
      uFog: { value: new THREE.Vector2(14, 44) },
      uGround: { value: 0 },
    };
    const inkMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms });
    const groundMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { ...uniforms, uGround: { value: 1 } },
    });

    /* ---- the city ---- */
    const GAP = 3.4;
    const rand = mulberry32(11);
    const boxes: number[][] = []; // x, y, z, sx, sy, sz
    const TOWER = { i: 1, j: 2, h: 15.5 };
    for (let i = -6; i <= 6; i++) {
      for (let j = -6; j <= 6; j++) {
        const dist = Math.hypot(i, j);
        let h = 2.2 + rand() * rand() * 17 * Math.max(0.25, 1 - dist / 9);
        if (rand() < 0.12) h += 6;
        let w = 1.75 + rand() * 0.85;
        let d = 1.75 + rand() * 0.85;
        const x = i * GAP + (rand() - 0.5) * 0.3;
        const z = j * GAP + (rand() - 0.5) * 0.3;
        if (i === TOWER.i && j === TOWER.j) {
          h = TOWER.h;
          w = d = 2.5;
        }
        boxes.push([x, h / 2, z, w, h, d]);
        const isTower = i === TOWER.i && j === TOWER.j;
        if (!isTower && h > 7 && rand() < 0.75) {
          const h2 = 1.2 + rand() * 4.5;
          boxes.push([x, h + h2 / 2, z, w * 0.62, h2, d * 0.62]);
          if (rand() < 0.55) boxes.push([x, h + h2 + 1.1, z, 0.07, 2.2, 0.07]);
        } else if (!isTower && rand() < 0.4) {
          boxes.push([x + w * 0.2, h + 0.2, z - d * 0.15, w * 0.3, 0.4, d * 0.3]); // roof unit
        }
      }
    }
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const city = new THREE.InstancedMesh(boxGeo, inkMat, boxes.length);
    const mtx = new THREE.Matrix4();
    boxes.forEach((b, k) => {
      mtx.makeScale(b[3], b[4], b[5]);
      mtx.setPosition(b[0], b[1], b[2]);
      city.setMatrixAt(k, mtx);
    });
    city.instanceMatrix.needsUpdate = true;
    city.frustumCulled = false;
    scene.add(city);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(140, 140), groundMat);
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);

    /* ---- a small figure on the edge of a roof ---- */
    const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const figure = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, black);
      m.position.set(x, y, z);
      figure.add(m);
      return m;
    };
    add(new THREE.BoxGeometry(0.075, 0.5, 0.09), -0.055, 0.25, 0);
    add(new THREE.BoxGeometry(0.075, 0.5, 0.09), 0.055, 0.25, 0);
    const torso = add(new THREE.BoxGeometry(0.25, 0.46, 0.13), 0, 0.71, 0);
    add(new THREE.BoxGeometry(0.06, 0.4, 0.07), -0.17, 0.72, 0.01);
    add(new THREE.BoxGeometry(0.06, 0.4, 0.07), 0.17, 0.72, 0.01);
    const head = add(new THREE.SphereGeometry(0.098, 16, 12), 0, 1.06, 0.01);
    const tx = TOWER.i * GAP;
    const tz = TOWER.j * GAP;
    figure.position.set(tx + 0.75, TOWER.h, tz + 1.12);
    scene.add(figure);

    /* ---- three cameras, one per panel ---- */
    const camStreet = new THREE.PerspectiveCamera(74, 1, 0.05, 200);
    const camAbove = new THREE.PerspectiveCamera(30, 1, 1, 200);
    camAbove.up.set(0, 0, -1);
    const camRoof = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
    const cams: Record<string, { cam: THREE.PerspectiveCamera; fog: [number, number] }> = {
      street: { cam: camStreet, fog: [16, 46] },
      above: { cam: camAbove, fog: [400, 500] },
      roof: { cam: camRoof, fog: [16, 52] },
    };
    // pointer "look around", eased, per panel
    const look = panels.map(() => ({ x: 0, y: 0 }));
    const target = new THREE.Vector3();

    const update = (t: number, dt: number) => {
      uniforms.uSeed.value = Math.floor(t * 7);

      const hostRect = host.getBoundingClientRect();
      renderer.setScissorTest(false);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.setScissorTest(true);
      renderer.setClearColor(0xffffff, 1);

      // breathing
      torso.scale.y = 1 + Math.sin(t * 1.3) * 0.012;
      head.position.y = 1.06 + Math.sin(t * 1.3) * 0.006;

      panels.forEach((el, k) => {
        const r = el.getBoundingClientRect();
        const w = r.width;
        const h = r.height;
        if (w < 2 || h < 2 || r.bottom < 0 || r.top > window.innerHeight) return;
        const x = r.left - hostRect.left;
        const y = hostRect.height - (r.top - hostRect.top) - h;

        // where is the pointer inside this panel?
        const lx = (ctx.pointer.x - x) / w;
        const ly = (ctx.pointer.y - (r.top - hostRect.top)) / h;
        const inside = lx >= 0 && lx <= 1 && ly >= 0 && ly <= 1;
        const lk = look[k];
        const e = 1 - Math.exp(-dt * 4);
        lk.x += ((inside ? lx - 0.5 : 0) - lk.x) * e;
        lk.y += ((inside ? ly - 0.5 : 0) - lk.y) * e;

        const kind = el.dataset.cam || "street";
        const { cam, fog } = cams[kind];
        if (kind === "street") {
          // standing in the street, head tilted back
          const a = t * 0.045 + 0.6 + lk.x * 1.1;
          cam.position.set(GAP * 0.5, 0.42, GAP * 0.5);
          target.set(GAP * 0.5 + Math.cos(a) * 4, 8.5 - lk.y * 9, GAP * 0.5 + Math.sin(a) * 4);
          cam.lookAt(target);
        } else if (kind === "above") {
          // drifting high above the grid
          const px = Math.sin(t * 0.05) * 7 + lk.x * 5;
          const pz = Math.cos(t * 0.037) * 5 + lk.y * 5;
          cam.position.set(px, 58, pz);
          target.set(px, 0, pz);
          cam.lookAt(target);
          cam.rotateZ(0.32);
        } else {
          // behind the figure, looking out over everything
          const sway = Math.sin(t * 0.21) * 0.25;
          cam.position.set(tx - 1.15 + sway, TOWER.h + 1.5, tz - 1.9);
          target.set(tx + 3.2 + lk.x * 5, TOWER.h - 0.6 - lk.y * 5, tz + 9);
          cam.lookAt(target);
        }
        cam.aspect = w / h;
        cam.updateProjectionMatrix();
        uniforms.uFog.value.set(fog[0], fog[1]);
        // a hair larger than the panel so no paper-white sliver shows at fractional sizes
        renderer.setViewport(x - 0.5, y - 0.5, w + 1, h + 1);
        renderer.setScissor(x - 0.5, y - 0.5, w + 1, h + 1);
        renderer.clear();
        renderer.render(scene, cam);
      });
    };

    return {
      update,
      dispose: () => {
        disposeObject(scene);
      },
    };
  });

  return (
    <div className="comic-stage" aria-hidden="true">
      <div className="comic-panel comic-panel--a" data-cam="street" />
      <div className="comic-panel comic-panel--b" data-cam="above" />
      <div className="comic-panel comic-panel--c" data-cam="roof" />
      <div ref={hostRef} className="comic-stage__canvas" />
    </div>
  );
}
