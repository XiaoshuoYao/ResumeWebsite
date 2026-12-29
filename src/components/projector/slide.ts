import * as THREE from "three";
import { S, S_T, SUN_DIR, WIN_H, WIN_W, WIN_Z, ink } from "./kit";

/**
 * A 35 mm slide: a moulded mount with a real window, and the film a little
 * below its face. The mount is written on by hand (number and name), carries
 * the projectionist's thumb spot and a stripe in its project's colour.
 */

export interface SlidePaint {
  index: string;
  label: string;
  tint: string;
}

export interface SlideParts {
  group: THREE.Group;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  film: THREE.MeshStandardMaterial;
}

let mountGeo: THREE.ExtrudeGeometry | null = null;
let filmGeo: THREE.PlaneGeometry | null = null;
let users = 0;

function geometries() {
  if (!mountGeo || !filmGeo) {
    const r = 0.22;
    const h = S / 2;
    const shape = new THREE.Shape();
    shape.moveTo(-h + r, -h);
    shape.lineTo(h - r, -h);
    shape.absarc(h - r, -h + r, r, -Math.PI / 2, 0, false);
    shape.lineTo(h, h - r);
    shape.absarc(h - r, h - r, r, 0, Math.PI / 2, false);
    shape.lineTo(-h + r, h);
    shape.absarc(-h + r, h - r, r, Math.PI / 2, Math.PI, false);
    shape.lineTo(-h, -h + r);
    shape.absarc(-h + r, -h + r, r, Math.PI, Math.PI * 1.5, false);
    // the window (shape y is north, so it sits at -WIN_Z)
    const w = WIN_W / 2;
    const l = WIN_H / 2;
    const c = -WIN_Z;
    const k = 0.09;
    const win = new THREE.Path();
    win.moveTo(-w + k, c - l);
    win.lineTo(w - k, c - l);
    win.absarc(w - k, c - l + k, k, -Math.PI / 2, 0, false);
    win.lineTo(w, c + l - k);
    win.absarc(w - k, c + l - k, k, 0, Math.PI / 2, false);
    win.lineTo(-w + k, c + l);
    win.absarc(-w + k, c + l - k, k, Math.PI / 2, Math.PI, false);
    win.lineTo(-w, c - l + k);
    win.absarc(-w + k, c - l + k, k, Math.PI, Math.PI * 1.5, false);
    shape.holes.push(win);
    const bevel = 0.024;
    mountGeo = new THREE.ExtrudeGeometry(shape, {
      depth: S_T - bevel * 2,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelOffset: -bevel,
      bevelSegments: 2,
      curveSegments: 8,
    });
    mountGeo.translate(0, 0, -(S_T / 2 - bevel));
    mountGeo.rotateX(-Math.PI / 2);
    filmGeo = new THREE.PlaneGeometry(WIN_W + 0.14, WIN_H + 0.14);
    filmGeo.rotateX(-Math.PI / 2);
    filmGeo.translate(0, -0.012, WIN_Z);
  }
  return { mountGeo, filmGeo };
}

/**
 * Film is glossy and never quite flat in its mount. Seen from straight above
 * it mirrors the dim ceiling; tipped a few degrees it catches the lights
 * around the room, and a band of light runs over it from the edge that went
 * down, brightest towards the window. `room` is how light the room is.
 */
function glossy<M extends THREE.Material>(m: M, room: { value: number }): M {
  const base = m.onBeforeCompile;
  const to = new THREE.Vector2(SUN_DIR.x, SUN_DIR.z).normalize();
  m.onBeforeCompile = (shader, renderer) => {
    base.call(m, shader, renderer);
    shader.uniforms.uGlint = room;
    shader.vertexShader = shader.vertexShader
      .replace("void main() {", "varying vec3 vGlintN;\nvoid main() {")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        // bowed: its normal leans out by a few degrees towards the window's edges
        vGlintN = mat3(modelMatrix) * normalize(vec3(position.x * 0.06, 1.0, (position.z - (${WIN_Z.toFixed(3)})) * 0.06));`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform float uGlint;\nvarying vec3 vGlintN;\nvoid main() {")
      .replace(
        "#include <opaque_fragment>",
        `{
          vec3 gr = reflect(vec3(0.0, -1.0, 0.0), normalize(vGlintN));
          float off = acos(clamp(gr.y, -1.0, 1.0));
          float band = smoothstep(0.23, 0.31, off) * (1.0 - smoothstep(0.34, 0.46, off));
          float walls = smoothstep(0.5, 1.25, off) * 0.5;
          float flat_ = length(gr.xz);
          float side = flat_ > 1e-4 ? 0.5 + 0.5 * dot(gr.xz / flat_, vec2(${to.x.toFixed(4)}, ${to.y.toFixed(4)})) : 0.5;
          vec3 lights = mix(vec3(0.6, 0.68, 0.8) * 0.26, vec3(1.0, 0.97, 0.92) * 0.72, side * side);
          outgoingLight += (lights * band + vec3(0.1) * walls) * uGlint;
        }
        #include <opaque_fragment>`
      );
  };
  return m;
}

export function buildSlide(dev: { value: number }, aniso: number, tint: string, room: { value: number }): SlideParts {
  const g = geometries();
  users++;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 640;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  // the lid's uv are its own centimetres
  tex.repeat.set(1 / S, 1 / S);
  tex.offset.set(0.5, 0.5);

  const face = ink(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.74 }), dev);
  const edge = ink(new THREE.MeshStandardMaterial({ color: 0xe9e6de, roughness: 0.7 }), dev);
  const film = glossy(
    ink(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(tint),
        roughness: 0.16,
        metalness: 0,
        side: THREE.DoubleSide,
        envMapIntensity: 1.25,
        // light from under it (the slot, the lamp) comes through in the picture's colours
        emissive: new THREE.Color(1, 0.9, 0.78),
        emissiveIntensity: 0,
      }),
      dev
    ),
    room
  );
  const mount = new THREE.Mesh(g.mountGeo, [face, edge]);
  mount.castShadow = true;
  const pane = new THREE.Mesh(g.filmGeo, film);
  const group = new THREE.Group();
  group.rotation.order = "YXZ";
  group.add(mount, pane);
  return { group, canvas, tex, film };
}

export function releaseSlideGeometry() {
  users = Math.max(0, users - 1);
  if (users) return;
  mountGeo?.dispose();
  filmGeo?.dispose();
  mountGeo = filmGeo = null;
}

/** the mount's face: the canvas covers the whole 50 x 50 mm, north up */
export function paintMount(canvas: HTMLCanvasElement, data: SlidePaint, hand: string) {
  const g = canvas.getContext("2d");
  if (!g) return;
  const N = canvas.width;
  const u = N / 50; // px per mm
  g.fillStyle = "#f3f0e9";
  g.fillRect(0, 0, N, N);

  // the window is cut out of the mount; around it the moulding steps down once
  const wx = (25 - (WIN_W * 10) / 2) * u;
  const wy = (25 + WIN_Z * 10 - (WIN_H * 10) / 2) * u;
  const ww = WIN_W * 10 * u;
  const wh = WIN_H * 10 * u;
  g.save();
  g.shadowColor = "rgba(40, 34, 28, 0.3)";
  g.shadowBlur = 1.1 * u;
  g.fillStyle = "#2a2a2c";
  g.fillRect(wx, wy, ww, wh);
  g.restore();
  g.lineWidth = 0.22 * u;
  g.strokeStyle = "rgba(60, 52, 44, 0.16)";
  g.strokeRect(wx - 1.6 * u, wy - 1.6 * u, ww + 3.2 * u, wh + 3.2 * u);
  g.strokeStyle = "rgba(255, 255, 255, 0.7)";
  g.strokeRect(wx - 1.6 * u + 0.25 * u, wy - 1.6 * u + 0.25 * u, ww + 3.2 * u, wh + 3.2 * u);

  // its project's colour along the top
  g.fillStyle = data.tint;
  g.globalAlpha = 0.92;
  g.fillRect(wx - 1.6 * u, 3.1 * u, 9 * u, 1.5 * u);
  g.globalAlpha = 1;

  // handwriting under the window
  const family = hand || "cursive";
  g.fillStyle = "#26262b";
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
  g.font = `600 ${6.2 * u}px ${family}`;
  g.fillText(data.index, wx + 3.2 * u, 44.9 * u);
  let size = 7.2;
  g.font = `500 ${size * u}px ${family}`;
  const room = ww - g.measureText(data.index).width - 7 * u;
  while (size > 4 && g.measureText(data.label).width > room) {
    size -= 0.3;
    g.font = `500 ${size * u}px ${family}`;
  }
  g.textAlign = "right";
  g.fillText(data.label, wx + ww, 44.9 * u);

  // the projectionist's thumb spot, bottom left as the slide is read
  g.fillStyle = "#e0492c";
  g.beginPath();
  g.arc(wx + 0.2 * u, 43.2 * u, 1.3 * u, 0, Math.PI * 2);
  g.fill();
}
