"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { disposeObject, useThreeScene, type SceneCtx } from "./useThreeScene";

/* ------------------------------------------------------------------ *
 *  The UE5 MCP plugin page: an Unreal Editor being driven by an agent.
 *
 *  The write-up scrolls past as the agent's session; this component is
 *  the editor it is talking to. Every heading of the write-up (h2 and
 *  h3, in order) is one step: the editor switches tab, opens a drawer,
 *  zooms onto the panel being talked about and plays what the plugin
 *  does there. The level viewport is a small live three.js scene.
 *
 *  Everything that reads as the plugin's own output (layer names, paths,
 *  limits, identifiers) is quoted from the write-up; the level, its
 *  actors and their values are stand-in furniture.
 * ------------------------------------------------------------------ */

type Tab = "level" | "mcp" | "dt" | "bp";
type Drawer = "none" | "content" | "log";
interface Step {
  tab: Tab;
  drawer: Drawer;
  focus: string;
  view: string;
}

/** smallest logical size of the mock editor; below it, panels would clip their content */
const MIN_W = 940;
const MIN_H = 884;

/** index 0 is the title; then one entry per heading of the write-up, in document order */
const STEPS: Step[] = [
  { tab: "level", drawer: "none", focus: "all", view: "idle" }, //          title
  { tab: "level", drawer: "content", focus: "all", view: "connect" }, //    Overview
  { tab: "mcp", drawer: "none", focus: "layers", view: "layers" }, //       Architecture
  { tab: "mcp", drawer: "none", focus: "layers", view: "layers" }, //       · Five-Layer Design
  { tab: "mcp", drawer: "none", focus: "threads", view: "threads" }, //     · Threading Model
  { tab: "level", drawer: "none", focus: "details", view: "reflect" }, //   Core Technical Highlights
  { tab: "level", drawer: "none", focus: "details", view: "reflect" }, //   · Reflection
  { tab: "level", drawer: "none", focus: "spawn", view: "patch" }, //     · Property Patch Engine
  { tab: "dt", drawer: "none", focus: "table", view: "table" }, //          · DataTable & DataAsset CRUD
  { tab: "bp", drawer: "none", focus: "graph", view: "graph" }, //          · Blueprint Graph
  { tab: "level", drawer: "content", focus: "snap", view: "snapshot" }, //  · Snapshot System
  { tab: "level", drawer: "log", focus: "log", view: "log" }, //            · Log Capture
  { tab: "mcp", drawer: "none", focus: "resources", view: "resources" }, // · Resource Management
  { tab: "level", drawer: "none", focus: "all", view: "idle" }, //          Key Metrics (English only)
];

/** how long each beat of a view lasts, in ms; the beats loop */
const BEATS: Record<string, number[]> = {
  connect: [1900, 1900, 1900, 2200],
  layers: [650, 650, 650, 650, 900, 1700],
  threads: [1200, 1300, 1500, 1500, 1700],
  reflect: [1600, 1600, 2000],
  patch: [2400, 3000, 2200],
  table: [2000, 2000, 2000, 2000],
  graph: [2200, 2400, 2400],
  snapshot: [2400, 2200, 2600],
  resources: [2000, 2000, 2800],
};
/** the beat shown when motion is reduced */
const REST: Record<string, number> = { connect: 3, layers: 5, threads: 4, reflect: 2, patch: 1, table: 0, graph: 2, snapshot: 2, resources: 1 };

const TEXT = {
  en: {
    see: ["inspect live actors", "query asset metadata", "understand blueprint graphs"],
    tools: "31 tools · 12 domains",
    layers: [
      ["HTTP Server", "HttpServerModule · port 8765, auto-retry to 8774"],
      ["JSON-RPC 2.0 Protocol Layer", "standard error codes · 4 MCP methods"],
      ["Tool Registry", "JSON Schema-driven · unified request & response envelopes"],
      ["Service Layer", "RuntimeState / ResourceStore / LogBuffer / SnapshotStore / ToolMetrics"],
      ["Tool Implementation Layer", "12 domains · 31 tools (consolidated from 68)"],
    ],
    request: "request",
    response: "response",
    worker: "HTTP worker thread",
    waits: "waits",
    direct: "already on GameThread → run directly",
    runs: "reflection · asset registry · world queries",
    lock: "lock → copy a snapshot → read lock-free",
    resolve: ["direct lookup", "Blueprint soft path, _C suffix", "short name, linear search"],
    types: "scalars · enums · containers · refs · structs, mapped recursively",
    patchState: ["dry-run preview", "applied", "undone"],
    validate: "validated before write",
    schema: "schema derived from",
    graph: ["nodes", "pins", "implicit edges"],
    scan: "scanning assets · classes · blueprints · materials",
    lru: "max 3 snapshots in memory · all metadata resident",
    ring: "pre-allocated · O(1) writes",
    entries: "entries",
    result: "tool result",
    stored: "stored as a resource",
    ttl: "TTL 5 minutes · lazy cleanup",
    flush: "flush: 60s interval + 10 call threshold",
    demo: "stand-in level",
  },
  zh: {
    see: ["检查 Actor", "查询资产元数据", "理解蓝图图表"],
    tools: "31 个工具 · 12 个功能域",
    layers: [
      ["HTTP Server", "HttpServerModule · 端口 8765，自动重试至 8774"],
      ["JSON-RPC 2.0 协议层", "标准错误码体系 · 4 种 MCP 方法"],
      ["工具注册表", "JSON Schema 驱动 · 统一请求与响应信封"],
      ["服务层", "RuntimeState / ResourceStore / LogBuffer / SnapshotStore / ToolMetrics"],
      ["工具实现层", "12 个功能域 · 31 个工具（由初版 68 个收敛）"],
    ],
    request: "请求",
    response: "响应",
    worker: "HTTP 工作线程",
    waits: "同步等待",
    direct: "已在 GameThread → 直接执行",
    runs: "反射 API · 资产注册表 · 世界查询",
    lock: "加锁 → 拷贝快照 → 无锁读取",
    resolve: ["直接查找", "蓝图软路径，_C 后缀", "短名称，线性搜索"],
    types: "标量 · 枚举 · 容器 · 引用 · 结构体，递归映射",
    patchState: ["dry-run 预览", "已写入", "已撤销"],
    validate: "写入前校验",
    schema: "Schema 推导自",
    graph: ["节点", "引脚", "隐式边"],
    scan: "扫描 资产 · 类 · 蓝图 · 材质",
    lru: "内存中最多 3 份快照 · 全量元数据常驻",
    ring: "预分配 · O(1) 写入",
    entries: "条",
    result: "工具结果",
    stored: "存储为资源",
    ttl: "TTL 5 分钟 · 惰性清理",
    flush: "刷盘：60 秒间隔 + 10 次调用阈值",
    demo: "示意关卡",
  },
};

const MENUS = ["File", "Edit", "Window", "Tools", "Build", "Select", "Actor", "Help"];
const TABS: [Tab, string][] = [
  ["level", "Lvl_Demo"],
  ["mcp", "MCP Server"],
  ["dt", "DT_SpawnWaves"],
  ["bp", "BP_Spawner"],
];
const ACTORS: [string, string][] = [
  ["DirectionalLight", "DirectionalLight"],
  ["SkyAtmosphere", "SkyAtmosphere"],
  ["SM_Floor", "StaticMeshActor"],
  ["SM_Wall_01", "StaticMeshActor"],
  ["SM_Wall_02", "StaticMeshActor"],
  ["SM_Block", "StaticMeshActor"],
  ["SM_Cylinder", "StaticMeshActor"],
  ["BP_Spawner", "Edit BP_Spawner"],
  ["PlayerStart", "PlayerStart"],
];
const ASSETS: [string, string][] = [
  ["Lvl_Demo", "level"],
  ["BP_Spawner", "bp"],
  ["BP_Crate", "bp"],
  ["DT_SpawnWaves", "table"],
  ["M_Grid", "mat"],
  ["M_Crate", "mat"],
  ["SM_Block", "mesh"],
  ["SM_Cylinder", "mesh"],
];
const ROWS: [string, string, string, string][] = [
  ["Wave_01", "BP_Crate", "4", "2.0"],
  ["Wave_02", "BP_Crate", "8", "1.5"],
  ["Wave_03", "BP_Crate", "12", "1.0"],
  ["Wave_04", "BP_Crate", "16", "0.5"],
];
const OPS = ["UPSERT", "REPLACE", "RENAME", "DELETE"];
/** which row each operation lands on */
const OP_ROW = [3, 1, 2, 0];
const LOG_THREADS = ["GameThread", "RenderThread", "TaskGraph", "GameThread", "AudioThread", "GameThread", "TaskGraph", "RenderThread", "GameThread", "GameThread"];
const LOG_WIDTHS = [62, 44, 71, 38, 55, 80, 47, 66, 52, 74];

/* ------------------------------------------------------------------ */
/*  the level viewport                                                 */
/* ------------------------------------------------------------------ */

interface Live {
  view: string;
  beat: number;
}

function gridTexture(base: string, line: string, cells: number) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = line;
  g.lineWidth = 3;
  g.strokeRect(0, 0, 256, 256);
  g.lineWidth = 1;
  g.globalAlpha = 0.45;
  const step = 256 / cells;
  for (let i = 1; i < cells; i++) {
    g.beginPath();
    g.moveTo(i * step, 0);
    g.lineTo(i * step, 256);
    g.moveTo(0, i * step);
    g.lineTo(256, i * step);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function buildViewport(ctx: SceneCtx, live: { current: Live }) {
  const { renderer } = ctx;
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#cfe0f3", 24, 78);
  const camera = new THREE.PerspectiveCamera(46, ctx.width / ctx.height, 0.1, 200);

  scene.add(new THREE.HemisphereLight("#e4eeff", "#8d9096", 1.0));
  const sun = new THREE.DirectionalLight("#fff3df", 2.7);
  sun.position.set(9, 13, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -14;
  sun.shadow.camera.right = sun.shadow.camera.top = 14;
  sun.shadow.camera.far = 40;
  sun.shadow.bias = -0.0006;
  scene.add(sun);

  // the grey prototype grid every new level starts with
  const textures: THREE.Texture[] = [];
  const gridMat = (base: string, line: string, rx: number, ry: number) => {
    const tex = gridTexture(base, line, 4);
    tex.repeat.set(rx, ry);
    textures.push(tex);
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, metalness: 0 });
  };
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    return m;
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), gridMat("#c6c9cf", "#8e939b", 80, 80));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  box(11, 3, 0.6, gridMat("#6b6f77", "#494c53", 5.5, 1.5), -1.2, 1.5, -5.2);
  box(0.6, 3, 9, gridMat("#6b6f77", "#494c53", 4.5, 1.5), -6.4, 1.5, -1);
  box(2.2, 1.1, 2.2, gridMat("#d3d6db", "#9a9fa7", 1.1, 0.55), 3.6, 0.55, -2.6);
  const orange = new THREE.MeshStandardMaterial({ color: "#f2a13a", roughness: 0.55 });
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 2.3, 40), orange);
  cyl.position.set(-3.1, 1.15, -2.2);
  cyl.castShadow = cyl.receiveShadow = true;
  scene.add(cyl);

  // BP_Spawner: the selected actor
  const SP = new THREE.Vector3(0.9, 0, 1.3);
  const spawner = new THREE.Group();
  spawner.position.copy(SP);
  scene.add(spawner);
  const padGeo = new THREE.CylinderGeometry(0.82, 0.92, 0.2, 40);
  const pad = new THREE.Mesh(padGeo, new THREE.MeshStandardMaterial({ color: "#3b3f47", roughness: 0.5, metalness: 0.6 }));
  pad.position.y = 0.1;
  pad.castShadow = pad.receiveShadow = true;
  const ringMat = new THREE.MeshStandardMaterial({ color: "#ffb24a", emissive: "#ff8a1e", emissiveIntensity: 1.4, roughness: 0.4 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.045, 10, 48), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.215;
  // selection outline: the same shape, pushed out and drawn from the inside
  const outline = new THREE.Mesh(padGeo, new THREE.MeshBasicMaterial({ color: "#ffa200", side: THREE.BackSide, toneMapped: false }));
  outline.position.y = 0.1;
  outline.scale.set(1.07, 1.5, 1.07);
  spawner.add(pad, ring, outline);

  // translate gizmo, always on top
  const gizmo = new THREE.Group();
  gizmo.position.set(0, 0.24, 0);
  const arrow = (color: string, dir: THREE.Vector3) => {
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false, toneMapped: false });
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.9, 8), mat);
    shaft.position.y = 0.45;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.24, 12), mat);
    head.position.y = 1.0;
    shaft.renderOrder = head.renderOrder = 10;
    g.add(shaft, head);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    gizmo.add(g);
  };
  arrow("#ff3b30", new THREE.Vector3(1, 0, 0));
  arrow("#34d058", new THREE.Vector3(0, 0, -1));
  arrow("#2f7bff", new THREE.Vector3(0, 1, 0));
  const hub = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), new THREE.MeshBasicMaterial({ color: "#ffffff", depthTest: false, toneMapped: false }));
  hub.renderOrder = 11;
  gizmo.add(hub);
  spawner.add(gizmo);

  // what it spawns
  const N = 18;
  const crateGeo = new THREE.BoxGeometry(0.36, 0.36, 0.36);
  const crateMats = ["#f0b23a", "#e99a2c", "#f6c65a"].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 }));
  const crates = Array.from({ length: N }, (_, i) => {
    const mesh = new THREE.Mesh(crateGeo, crateMats[i % crateMats.length]);
    mesh.castShadow = true;
    mesh.visible = false;
    scene.add(mesh);
    return { mesh, vel: new THREE.Vector3(), spin: new THREE.Vector3(), age: 0, alive: false, rest: false };
  });
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const LIFE = 7;
  const spawn = (settled: boolean) => {
    const c = crates.find((k) => !k.alive);
    if (!c) return;
    c.alive = true;
    c.rest = settled;
    c.age = settled ? rand() * 3 : 0;
    c.mesh.visible = true;
    c.mesh.scale.setScalar(1);
    const ang = rand() * Math.PI * 2;
    const sp = 1.1 + rand() * 1.5;
    if (settled) {
      const r = 1.3 + rand() * 2.2;
      c.mesh.position.set(SP.x + Math.cos(ang) * r, 0.18, SP.z + Math.sin(ang) * r);
      c.mesh.rotation.set(0, rand() * 3, 0);
      c.vel.set(0, 0, 0);
    } else {
      c.mesh.position.set(SP.x, 0.45, SP.z);
      c.vel.set(Math.cos(ang) * sp, 4.4 + rand() * 1.2, Math.sin(ang) * sp);
      c.spin.set(rand() * 6 - 3, rand() * 6 - 3, rand() * 6 - 3);
    }
  };
  for (let i = 0; i < 6; i++) spawn(true);

  const target = new THREE.Vector3(-0.6, 0.9, -0.8);
  let since = 0;
  let pulse = 0;

  return {
    resize: (w: number, h: number) => {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
    update: (t: number, dt: number) => {
      const { view, beat } = live.current;
      // the patched property is the spawner's delay: when the patch lands, it visibly spawns faster
      const delay = view === "patch" && beat === 1 ? 0.5 : 2.0;
      since += dt;
      if (since >= delay) {
        since = 0;
        pulse = 1;
        spawn(false);
      }
      pulse = Math.max(0, pulse - dt * 2.5);
      ringMat.emissiveIntensity = 1.1 + pulse * 3;
      ring.scale.setScalar(1 + pulse * 0.12);

      for (const c of crates) {
        if (!c.alive) continue;
        c.age += dt;
        if (!c.rest) {
          c.vel.y -= 9.8 * dt;
          c.mesh.position.addScaledVector(c.vel, dt);
          c.mesh.rotation.x += c.spin.x * dt;
          c.mesh.rotation.y += c.spin.y * dt;
          c.mesh.rotation.z += c.spin.z * dt;
          if (c.mesh.position.y < 0.18) {
            c.mesh.position.y = 0.18;
            if (Math.abs(c.vel.y) < 1.2) {
              c.rest = true;
              c.mesh.rotation.x = Math.round(c.mesh.rotation.x / (Math.PI / 2)) * (Math.PI / 2);
              c.mesh.rotation.z = Math.round(c.mesh.rotation.z / (Math.PI / 2)) * (Math.PI / 2);
            } else {
              c.vel.y *= -0.38;
              c.vel.x *= 0.7;
              c.vel.z *= 0.7;
              c.spin.multiplyScalar(0.6);
            }
          }
        }
        const fade = 1 - Math.min(1, Math.max(0, (c.age - LIFE) / 0.5));
        c.mesh.scale.setScalar(Math.max(0.0001, fade));
        if (fade <= 0) {
          c.alive = false;
          c.mesh.visible = false;
        }
      }

      const az = 0.72 + Math.sin(t * 0.13) * 0.1 + ctx.pointer.nx * 0.03;
      const el = 0.25;
      const dist = ctx.width / ctx.height < 1 ? 15.5 : 12.2;
      camera.position.set(target.x + Math.sin(az) * Math.cos(el) * dist, target.y + Math.sin(el) * dist, target.z + Math.cos(az) * Math.cos(el) * dist);
      camera.lookAt(target);
      renderer.render(scene, camera);
    },
    dispose: () => {
      disposeObject(scene);
      for (const tx of textures) tx.dispose();
    },
  };
}

/* ------------------------------------------------------------------ */
/*  the editor                                                         */
/* ------------------------------------------------------------------ */

export default function EditorScene() {
  const stageRef = useRef<HTMLDivElement>(null);
  const mockRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [beat, setBeat] = useState(0);
  const [locale, setLocale] = useState<"en" | "zh">("en");
  const live = useRef<Live>({ view: "idle", beat: 0 });

  const { tab, drawer, focus, view } = STEPS[step];
  live.current.view = view;
  live.current.beat = beat;
  const T = TEXT[locale];

  useThreeScene(glRef, (ctx) => buildViewport(ctx, live));

  /* which heading of the write-up is being read */
  useEffect(() => {
    const article = stageRef.current?.closest(".project") as HTMLElement | null;
    if (!article) return;
    let raf = 0;
    let marked: Element | null = null;
    let navH = -1;
    const measure = () => {
      raf = 0;
      const nav = document.querySelector<HTMLElement>(".site-nav");
      if (nav && nav.offsetHeight !== navH) {
        navH = nav.offsetHeight;
        article.style.setProperty("--nav", `${navH}px`);
      }
      const heads = Array.from(article.querySelectorAll(".project-section h2, .project-section h3"));
      const box = stageRef.current?.getBoundingClientRect();
      const strip = !!box && box.width > window.innerWidth * 0.9;
      const line = strip && box ? box.bottom + (window.innerHeight - box.bottom) * 0.4 : window.innerHeight * 0.46;
      let idx = 0;
      for (let i = 0; i < heads.length; i++) if (heads[i].getBoundingClientRect().top < line) idx = i + 1;
      const active = idx > 0 ? heads[idx - 1] : null;
      if (active !== marked) {
        marked?.removeAttribute("data-live");
        active?.setAttribute("data-live", "");
        marked = active;
      }
      setStep(Math.min(idx, STEPS.length - 1));
      setLocale(article.dataset.locale === "zh" ? "zh" : "en");
    };
    const queue = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    // the language switch swaps the write-up underneath us
    const mo = new MutationObserver(queue);
    mo.observe(article, { attributes: true, attributeFilter: ["data-locale"] });
    const body = article.querySelector(".project-body");
    if (body) mo.observe(body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
      mo.disconnect();
      marked?.removeAttribute("data-live");
      article.style.removeProperty("--nav");
    };
  }, []);

  /* the beats of the current view */
  useEffect(() => {
    const beats = BEATS[view];
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!beats || reduced) {
      setBeat(beats ? REST[view] ?? 0 : 0);
      return;
    }
    setBeat(0);
    let i = 0;
    let timer = window.setTimeout(function next() {
      i = (i + 1) % beats.length;
      setBeat(i);
      timer = window.setTimeout(next, beats[i]);
    }, beats[0]);
    return () => window.clearTimeout(timer);
  }, [view]);

  /* zoom onto the panel being talked about */
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const mock = mockRef.current;
    if (!stage || !mock) return;
    const place = () => {
      const pad = 0;
      const sw = Math.max(1, stage.clientWidth - pad * 2);
      const sh = Math.max(1, stage.clientHeight - pad * 2);
      // the editor is laid out at a size where its type is legible and every panel
      // has room for what it shows (MIN_W x MIN_H), then scaled to the stage
      const L = Math.max(sw, MIN_W, Math.ceil((MIN_H * sw) / sh));
      const H = Math.round((L * sh) / sw);
      mock.style.width = `${L}px`;
      mock.style.height = `${H}px`;
      let s = sw / L;
      mock.style.setProperty("--s", s.toFixed(3));
      let tx = pad;
      let ty = pad;
      const el = focus === "all" ? null : (mock.querySelector(`[data-focus="${focus}"]`) as HTMLElement | null);
      if (el && el.offsetParent) {
        let x = 0;
        let y = 0;
        for (let n: HTMLElement | null = el; n && n !== mock; n = n.offsetParent as HTMLElement | null) {
          x += n.offsetLeft;
          y += n.offsetTop;
        }
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        s = Math.min(2.3, Math.min(sw / w, sh / h) * 0.9);
        tx = pad + sw / 2 - (x + w / 2) * s;
        ty = pad + sh / 2 - (y + h / 2) * s;
        // never show past the editor's own edges if it can be helped
        tx = Math.min(pad, Math.max(tx, pad + sw - L * s));
        ty = Math.min(pad, Math.max(ty, pad + sh - H * s));
        if (L * s < sw) tx = pad + (sw - L * s) / 2;
        if (H * s < sh) ty = pad + (sh - H * s) / 2;
      }
      mock.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${s.toFixed(4)})`;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [focus, tab, drawer, view, locale]);

  const dirty = view === "patch" && beat === 1;
  const th = view === "threads" ? beat : -1;
  const rs = view === "resources" ? beat : -1;
  const on = (cond: boolean) => (cond ? "" : undefined);

  return (
    <div ref={stageRef} className="ue-stage" aria-hidden="true">
      <div ref={mockRef} className="ue-mock" data-tab={tab} data-drawer={drawer} data-view={view} data-beat={beat}>
        {/* ---- window chrome ---- */}
        <div className="ue-menubar">
          <i className="ue-logo" />
          {MENUS.map((m) => (
            <span key={m}>{m}</span>
          ))}
          <em>DemoProject · {T.demo}</em>
          <b className="ue-winbtns">
            <i />
            <i />
            <i />
          </b>
        </div>
        <div className="ue-tabs">
          {TABS.map(([id, label]) => (
            <span key={id} className="ue-tab" data-kind={id} data-on={on(tab === id)} data-ping={on(view === "connect" && id === "bp" && beat >= 2)}>
              <i />
              {label}
              {id === "level" && dirty ? "*" : ""}
              {id === "bp" && <q className="ue-callout">{T.see[2]}</q>}
            </span>
          ))}
        </div>
        <div className="ue-toolbar">
          <span className="ue-btn ue-btn--icon" data-glyph="save" />
          <span className="ue-btn ue-btn--icon" data-glyph="browse" />
          <i className="ue-sep" />
          {tab === "level" && (
            <>
              <span className="ue-btn ue-btn--drop">Selection Mode</span>
              <span className="ue-btn ue-btn--icon ue-btn--drop" data-glyph="add" />
              <i className="ue-sep" />
              <span className="ue-play">
                <i data-glyph="play" />
                <i data-glyph="step" />
                <i data-glyph="stop" />
              </span>
              <i className="ue-sep" />
              <span className="ue-btn ue-btn--drop">Platforms</span>
            </>
          )}
          {tab === "mcp" && (
            <>
              <span className="ue-btn ue-btn--live">Listening · port 8765</span>
              <span className="ue-btn">JSON-RPC 2.0</span>
              <span className="ue-btn">{T.tools}</span>
            </>
          )}
          {tab === "dt" && (
            <>
              <span className="ue-btn">Add</span>
              <span className="ue-btn">Duplicate</span>
              <span className="ue-btn">Remove</span>
              <i className="ue-sep" />
              <span className="ue-btn">Reimport</span>
            </>
          )}
          {tab === "bp" && (
            <>
              <span className="ue-btn ue-btn--ok">Compile</span>
              <span className="ue-btn ue-btn--drop">Diff</span>
              <i className="ue-sep" />
              <span className="ue-btn">Find</span>
              <span className="ue-btn">Class Settings</span>
              <span className="ue-btn">Class Defaults</span>
            </>
          )}
          <span className="ue-btn ue-btn--drop ue-toolbar__end">Settings</span>
        </div>

        <div className="ue-main">
          <div className="ue-center">
            {/* ---- level viewport: always mounted, the canvas lives here ---- */}
            <div className="ue-viewport" data-focus="viewport">
              <div className="ue-viewport__sky" />
              <div ref={glRef} className="ue-viewport__gl" />
              <div className="ue-viewport__bar">
                <span className="ue-chip" data-glyph="menu" />
                <span className="ue-chip">Perspective</span>
                <span className="ue-chip">Lit</span>
                <span className="ue-chip">Show</span>
                <b />
                <span className="ue-chip">10</span>
                <span className="ue-chip">10°</span>
                <span className="ue-chip">0.25</span>
                <span className="ue-chip">4</span>
              </div>
              <div className="ue-viewport__axis">
                <i />
                <i />
                <i />
              </div>
            </div>

            {/* ---- the plugin's own tab ---- */}
            <div className="ue-plugin">
              <div className="ue-layers" data-focus="layers">
                <header>
                  <span data-on={on(view === "layers" && beat < 5)}>{T.request} ↓</span>
                  <span data-on={on(view === "layers" && beat === 5)}>↑ {T.response}</span>
                </header>
                {T.layers.map(([name, note], i) => (
                  <div key={i} className="ue-layer" data-on={on(view === "layers" && (beat === 5 || i <= beat))} data-head={on(view === "layers" && i === beat)}>
                    <b>L{i + 1}</b>
                    <span>{name}</span>
                    <small>{note}</small>
                  </div>
                ))}
                <div className="ue-tools" data-on={on(view === "layers" && beat >= 4)}>
                  {Array.from({ length: 31 }, (_, i) => (
                    <i key={i} style={{ transitionDelay: `${i * 18}ms` }} />
                  ))}
                </div>
              </div>

              <div className="ue-threads" data-focus="threads">
                <div className="ue-lane" data-lane="worker">
                  <label>{T.worker}</label>
                  <span className="ue-node" data-on={on(th >= 0)}>
                    {T.request}
                  </span>
                  <span className="ue-node ue-node--code" data-on={on(th >= 1)}>
                    RunOnGameThread()
                  </span>
                  <span className="ue-node ue-node--wait" data-on={on(th === 2 || th === 3)}>
                    FEvent · {T.waits}
                  </span>
                  <span className="ue-node" data-on={on(th >= 4)}>
                    {T.response}
                  </span>
                </div>
                <div className="ue-hop" data-on={on(th >= 2)}>
                  <code>AsyncTask(ENamedThreads::GameThread)</code>
                  <small>{T.direct}</small>
                </div>
                <div className="ue-lane" data-lane="game">
                  <label>GameThread</label>
                  <span className="ue-node ue-node--run" data-on={on(th >= 3)}>
                    {T.runs}
                  </span>
                </div>
                <div className="ue-locks">
                  {["LogBuffer", "ResourceStore", "SnapshotStore", "ToolMetrics"].map((s) => (
                    <span key={s}>
                      <b>{s}</b>
                      <code>FCriticalSection</code>
                    </span>
                  ))}
                  <small>{T.lock}</small>
                </div>
              </div>

              <div className="ue-res" data-focus="resources">
                <div className="ue-res__row">
                  <label>{T.result}</label>
                  <div className="ue-res__bar">
                    <i />
                    <u>
                      <code>max_result_bytes</code> 64KB
                    </u>
                  </div>
                </div>
                <div className="ue-res__store" data-on={on(rs >= 1)}>
                  <b>ResourceStore</b>
                  <span>{T.stored}</span>
                  <code>ue5mcp://resources/{"{guid}"}</code>
                </div>
                <div className="ue-res__ttl" data-on={on(rs >= 2)}>
                  <svg viewBox="0 0 40 40">
                    <circle cx="20" cy="20" r="16" />
                    <circle cx="20" cy="20" r="16" className="ue-res__arc" />
                  </svg>
                  <span>{T.ttl}</span>
                </div>
                <div className="ue-res__metrics">
                  <b>ToolMetrics</b>
                  <span>{T.flush}</span>
                  <em>
                    {Array.from({ length: 10 }, (_, i) => (
                      <i key={i} style={{ animationDelay: `${i * 0.28}s` }} />
                    ))}
                  </em>
                </div>
              </div>
            </div>

            {/* ---- DataTable editor ---- */}
            <div className="ue-dt">
              <div className="ue-dt__core" data-focus="table">
                <div className="ue-dt__schema">
                  <span>Row Struct</span>
                  <b>FSpawnWave</b>
                  <small>
                    {T.schema} <code>UScriptStruct</code>
                  </small>
                </div>
                <div className="ue-dt__ops">
                  {OPS.map((op, i) => (
                    <span key={op} data-op={op} data-on={on(view === "table" && beat === i)}>
                      {op}
                    </span>
                  ))}
                </div>
                <div className="ue-grid">
                  <div className="ue-grid__head">
                    <span />
                    <span>Row Name</span>
                    <span>Spawn Class</span>
                    <span>Count</span>
                    <span>Delay</span>
                  </div>
                  {ROWS.map((r, i) => (
                    <div key={r[0]} className="ue-grid__row" data-op={view === "table" && OP_ROW[beat] === i ? OPS[beat] : undefined}>
                      <span>{i + 1}</span>
                      <span>
                        {r[0]}
                        {i === 2 && <ins>Wave_Final</ins>}
                      </span>
                      <span>{r[1]}</span>
                      <span>{r[2]}</span>
                      <span>{r[3]}</span>
                    </div>
                  ))}
                </div>
                <div className="ue-dt__foot">
                  <span>
                    <b>StructJsonConverter</b> struct ↔ JSON
                  </span>
                  <span className="ue-ok">{T.validate}</span>
                </div>
              </div>
            </div>

            {/* ---- Blueprint editor ---- */}
            <div className="ue-bp">
              <aside>
                <h6>My Blueprint</h6>
                <p>Graphs</p>
                <span data-kind="graph">EventGraph</span>
                <p>Functions</p>
                <span data-kind="fn">ConstructionScript</span>
                <p>Variables</p>
                <span data-kind="struct">SpawnConfig</span>
                <span data-kind="obj">SpawnClass</span>
              </aside>
              <div className="ue-graph">
                <div className="ue-board" data-focus="graph">
                <ol className="ue-graph__legend">
                  {T.graph.map((g, i) => (
                    <li key={g} data-on={on(view === "graph" && beat === i)}>
                      {g}
                    </li>
                  ))}
                </ol>
                <svg className="ue-wires" viewBox="0 0 540 350">
                  <path className="ue-wire ue-wire--exec" d="M154 89 C 214 89, 238 89, 298 89" />
                  <path className="ue-wire ue-wire--delegate" d="M154 289 C 244 289, 208 109, 298 109" />
                  <path className="ue-wire ue-wire--float" d="M196 188 C 252 188, 242 129, 298 129" />
                  <path className="ue-wire ue-wire--exec" d="M154 309 C 250 309, 252 279, 348 279" />
                </svg>
                <div className="ue-n ue-n--event" style={{ left: 28, top: 56, width: 140 }}>
                  <h6>Event BeginPlay</h6>
                  <p className="ue-pin ue-pin--out" data-pin="exec" />
                  <q>PersistentGuid</q>
                </div>
                <div className="ue-n ue-n--fn" style={{ left: 284, top: 56, width: 190 }}>
                  <h6>Set Timer by Event</h6>
                  <p className="ue-pin" data-pin="exec">
                    <b className="ue-pin ue-pin--out" data-pin="exec" />
                  </p>
                  <p className="ue-pin" data-pin="delegate">
                    Event
                  </p>
                  <p className="ue-pin" data-pin="float">
                    Time
                    <b className="ue-pin ue-pin--out" data-pin="struct">
                      Return Value
                    </b>
                  </p>
                  <p className="ue-pin" data-pin="bool">
                    Looping
                  </p>
                  <q>PersistentGuid</q>
                  <q className="ue-n__pinid">NodeId:PinName:Direction</q>
                </div>
                <div className="ue-n ue-n--var" style={{ left: 60, top: 176, width: 150 }}>
                  <p className="ue-pin ue-pin--out" data-pin="float">
                    Spawn Config Delay
                  </p>
                </div>
                <div className="ue-n ue-n--event" style={{ left: 28, top: 256, width: 140 }}>
                  <h6>OnSpawnTick</h6>
                  <p className="ue-pin ue-pin--out" data-pin="delegate" />
                  <p className="ue-pin ue-pin--out" data-pin="exec" />
                  <q>PersistentGuid</q>
                </div>
                <div className="ue-n ue-n--fn" style={{ left: 334, top: 246, width: 196 }}>
                  <h6>Spawn Actor from Class</h6>
                  <p className="ue-pin" data-pin="exec">
                    <b className="ue-pin ue-pin--out" data-pin="exec" />
                  </p>
                  <p className="ue-pin" data-pin="class">
                    Class
                    <b className="ue-pin ue-pin--out" data-pin="obj">
                      Return Value
                    </b>
                  </p>
                  <p className="ue-pin" data-pin="struct">
                    Spawn Transform
                  </p>
                  <q>PersistentGuid</q>
                </div>
                </div>
                <em className="ue-graph__mark">BLUEPRINT</em>
              </div>
            </div>
          </div>

          {/* ---- Outliner + Details ---- */}
          <div className="ue-side">
            <div className="ue-panel ue-outliner" data-ping={on(view === "connect" && (beat === 0 || beat === 3))}>
              <div className="ue-panel__tab">
                <span>Outliner</span>
              </div>
              <div className="ue-search">Search…</div>
              <div className="ue-rows">
                <div className="ue-row ue-row--head">
                  <span>Item Label</span>
                  <span>Type</span>
                </div>
                <div className="ue-row ue-row--root">
                  <span>Lvl_Demo (Editor)</span>
                </div>
                {ACTORS.map(([name, type]) => (
                  <div key={name} className="ue-row" data-sel={on(name === "BP_Spawner")}>
                    <span>{name}</span>
                    <span>{type}</span>
                  </div>
                ))}
              </div>
              <div className="ue-panel__foot">{ACTORS.length} actors (1 selected)</div>
              <q className="ue-callout">{T.see[0]}</q>
            </div>

            <div className="ue-panel ue-details" data-focus="details">
              <div className="ue-panel__tab">
                <span>Details</span>
              </div>
              <div className="ue-details__name">
                <i />
                BP_Spawner <small>(Self)</small>
              </div>
              <div className="ue-resolve">
                {["/Script/Module.ClassName", "/Game/...", "TObjectIterator"].map((p, i) => (
                  <p key={p} data-on={on(view === "reflect" && beat === i)} data-done={on(view === "reflect" && beat > i)}>
                    <b>{i + 1}</b>
                    <code>{p}</code>
                    <small>{T.resolve[i]}</small>
                  </p>
                ))}
              </div>
              <div className="ue-search">Search…</div>
              <div className="ue-pills">
                {["General", "Actor", "LOD", "Misc", "Physics", "Rendering", "Streaming"].map((p) => (
                  <span key={p}>{p}</span>
                ))}
                <span data-on="">All</span>
              </div>
              <div className="ue-cat">Transform</div>
              {(
                [
                  ["Location", "FVector", ["90.0", "130.0", "0.0"]],
                  ["Rotation", "FRotator", ["0.0°", "0.0°", "0.0°"]],
                  ["Scale", "FVector", ["1.0", "1.0", "1.0"]],
                ] as [string, string, string[]][]
              ).map(([label, type, v]) => (
                <div key={label} className="ue-prop">
                  <label>
                    {label}
                    <q>{type}</q>
                  </label>
                  <span className="ue-xyz">
                    {v.map((n, i) => (
                      <i key={i}>{n}</i>
                    ))}
                  </span>
                </div>
              ))}
              <div className="ue-group" data-focus="spawn">
              <div className="ue-cat">Spawn Config</div>
              <div className="ue-prop">
                <label>
                  Spawn Class<q>TSubclassOf</q>
                </label>
                <span className="ue-field ue-field--drop">BP_Crate</span>
              </div>
              <div className="ue-prop ue-prop--target">
                <label>
                  Delay<q>float</q>
                </label>
                <span className="ue-field ue-field--num">
                  <b>2.0</b>
                  <b>0.5</b>
                </span>
                <i className="ue-reset" />
                <div className="ue-patch">
                  <code>SpawnConfig.Delay</code>
                  <span>{T.patchState[Math.min(beat, 2)]}</span>
                  <small>
                    {"{ "}old, new{" }"} · Modify + MarkPackageDirty
                  </small>
                </div>
              </div>
              <div className="ue-prop">
                <label>
                  Waves<q>TArray</q>
                </label>
                <span className="ue-field">4 Array elements</span>
              </div>
              </div>
              <div className="ue-cat">Rendering</div>
              <div className="ue-prop">
                <label>
                  Visible<q>bool</q>
                </label>
                <span className="ue-check" />
              </div>
              <div className="ue-details__types">{T.types}</div>
            </div>
          </div>
        </div>

        {/* ---- bottom drawer: Content Browser / Output Log ---- */}
        <div className="ue-drawer">
          <div className="ue-cb" data-ping={on(view === "connect" && (beat === 1 || beat === 3))}>
            <div className="ue-cb__tree">
              <span>All</span>
              <span>Content</span>
              <span data-on="">Demo</span>
            </div>
            <div className="ue-cb__core" data-focus="snap">
              <div className="ue-tiles">
                {ASSETS.map(([name, kind], i) => (
                  <span key={name} data-kind={kind} style={{ animationDelay: `${i * 0.2}s` }}>
                    <i />
                    {name}
                  </span>
                ))}
              </div>
              <div className="ue-snap">
                <small>{T.scan}</small>
                <code>{"{Saved}"}/UEMCP/Snapshots/</code>
                <p data-on={on(view === "snapshot" && beat >= 1)}>
                  <span>.meta.json</span>
                  <span>.json</span>
                </p>
                <p className="ue-snap__lru" data-on={on(view === "snapshot" && beat >= 2)}>
                  <i />
                  <i />
                  <i />
                  <em>LRU</em>
                </p>
                <small>{T.lru}</small>
              </div>
            </div>
            <q className="ue-callout">{T.see[1]}</q>
          </div>

          <div className="ue-log">
            <div className="ue-log__core" data-focus="log">
              <div className="ue-log__lines">
                <div>
                  {[0, 1].map((k) =>
                    LOG_THREADS.map((th, i) => (
                      <p key={`${k}-${i}`} data-thread={th}>
                        <b>{th}</b>
                        <i style={{ width: `${LOG_WIDTHS[i]}%` }} />
                      </p>
                    ))
                  )}
                </div>
              </div>
              <div className="ue-ring">
                <code>FOutputDevice</code>
                <svg viewBox="0 0 120 120">
                  <circle cx="60" cy="60" r="46" className="ue-ring__track" />
                  <circle cx="60" cy="60" r="46" className="ue-ring__fill" />
                  <g className="ue-ring__head">
                    <circle cx="60" cy="14" r="5" />
                  </g>
                  <text x="60" y="58">5,000</text>
                  <text x="60" y="74" className="ue-ring__unit">
                    {T.entries}
                  </text>
                </svg>
                <code>WriteIndex % MaxCapacity</code>
                <small>{T.ring}</small>
              </div>
            </div>
          </div>
        </div>

        <div className="ue-status">
          <span data-on={on(drawer === "content")}>Content Drawer</span>
          <span data-on={on(drawer === "log")}>Output Log</span>
          <span className="ue-cmd">Cmd</span>
          <span className="ue-console">Enter Console Command</span>
          <b />
          <span className="ue-mcp" data-ping={on(view === "connect" && beat === 3)}>
            MCP · 8765
            <q className="ue-callout">{T.tools}</q>
          </span>
          <span className="ue-saved">{dirty ? "1 Unsaved" : "All Saved"}</span>
          <span>Revision Control</span>
        </div>
      </div>

    </div>
  );
}
