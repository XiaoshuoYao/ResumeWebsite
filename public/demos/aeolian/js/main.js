// 主循环、镜头、输入、HUD、调试接口
(function (A) {
  'use strict';
  const W = A.world, T = A.tools, S = A.structure, D = A.debris, P = A.particles, M = A.mat, G = A.gfx;
  const GY = W.GY;
  const $ = (id) => document.getElementById(id);
  const canvas = $('view');

  const cam = (A.cam = {
    yaw: W.scene.cam.yaw, pitch: W.scene.cam.pitch, dist: W.scene.cam.dist, target: W.scene.cam.target.slice(), fov: (36 * Math.PI) / 180, aspect: 1,
    eye: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1],
    view: new Float32Array(16), proj: new Float32Array(16), viewProj: new Float32Array(16),
  });
  const mouse = { x: 0, y: 0, in: false, l: false, r: false, m: false };
  const sl = 1 / Math.hypot(-0.7, 0.55, 0.45);
  const env = {
    time: 0, frame: 0, debug: 0, style: 1, // style：1 = 卡通，0 = 写实
    sunDir: [-0.7 * sl, 0.55 * sl, 0.45 * sl, 0], sunCol: [3.15, 2.62, 2.0, 1],
    brush: [0, 0, 0, 0], brushCol: [0, 0, 0, 0], fireA: T.fireA, fireB: T.fireB,
  };
  const TOOL = {
    water: { col: [0.35, 0.65, 1.0] },
    wind: { col: [1.0, 0.86, 0.55] },
    fire: { col: [1.0, 0.42, 0.12] },
  };

  let paused = false, simTime = 0, structAcc = 0, structHot = 2, manual = false;
  const tmpT = [0, 0, 0], hit = {};

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
    if (w < 16 || h < 16) return;
    const k = Math.min(1, Math.sqrt(2.6e6 / (w * h)));
    w = Math.max(16, Math.floor(w * k)); h = Math.max(16, Math.floor(h * k));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    cam.aspect = w / h;
    // 竖屏 / 窄窗：放宽纵向视角，保证整段墙还在画面里
    cam.fov = Math.min(1.45, 2 * Math.atan(Math.tan((18 * Math.PI) / 180) * Math.max(1, 1.5 / cam.aspect)));
  }

  function updateCamera() {
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    cam.eye[0] = cam.target[0] + cam.dist * Math.sin(cam.yaw) * cp;
    cam.eye[1] = Math.max(GY + 3, cam.target[1] + cam.dist * sp);
    cam.eye[2] = cam.target[2] + cam.dist * Math.cos(cam.yaw) * cp;
    const sh = Math.min(D.shake, 1.2) * 1.6;
    tmpT[0] = cam.target[0] + (Math.random() - 0.5) * sh;
    tmpT[1] = cam.target[1] + (Math.random() - 0.5) * sh;
    tmpT[2] = cam.target[2] + (Math.random() - 0.5) * sh;
    M.lookAt(cam.view, cam.eye, tmpT, cam);
    M.perspective(cam.proj, cam.fov, cam.aspect, 2, 9000);
    M.mul(cam.viewProj, cam.proj, cam.view);
  }

  function updateBrush() {
    if (manual) return;
    const b = T.brush;
    b.hit = false;
    if (!mouse.in || mouse.r || mouse.m) return;
    const th = Math.tan(cam.fov / 2);
    const nx = ((mouse.x / canvas.clientWidth) * 2 - 1) * th * cam.aspect;
    const ny = (1 - (mouse.y / canvas.clientHeight) * 2) * th;
    let dx = cam.fwd[0] + cam.right[0] * nx + cam.up[0] * ny;
    let dy = cam.fwd[1] + cam.right[1] * nx + cam.up[1] * ny;
    let dz = cam.fwd[2] + cam.right[2] * nx + cam.up[2] * ny;
    const l = 1 / Math.hypot(dx, dy, dz);
    dx *= l; dy *= l; dz *= l;
    if (!W.raycast(cam.eye[0], cam.eye[1], cam.eye[2], dx, dy, dz, 5000, hit)) return;
    b.hit = true; b.ground = !!hit.ground; b.onTile = !!hit.onTile; // onTile：落在铺着的瓦上（见 tiles.js 的 W.raycast）
    b.x = hit.x; b.y = hit.y; b.z = hit.z;
    b.nx = hit.nx; b.ny = hit.ny; b.nz = hit.nz;
    b.dx = dx; b.dy = dy; b.dz = dz;
    const rl = Math.hypot(cam.right[0], cam.right[2]) || 1;
    b.rx = cam.right[0] / rl; b.rz = cam.right[2] / rl;
    b.r = A.clamp(hit.t * 0.04, 2.5, 18); // 镜头越近，作用越集中
  }

  function simStep(dt) {
    T.step(dt);
    W.stepLoose(45000);
    W.scanChanges();
    A.tiles.step(dt); // 瓦：搁不住的放掉、荷载跟上、湿了的晾干
    W.stepFresh(dt);
    if (T.busy || D.frags.length || W.looseActive() > 0 || (A.statics && A.statics.busy)) structHot = 2.5;
    else if (structHot < 0.3 && S.pending()) structHot = 0.3;
    structHot -= dt;
    structAcc += dt;
    // 惰性模式（民居）下每拍只算一部分，所以拍子打得密一些
    if (structAcc >= (structHot > 0 ? (S.lazy ? 0.06 : 0.12) : 1.0)) {
      structAcc = 0;
      if (A.statics) A.statics.quiet = !T.busy;
      const list = S.analyze();
      for (const ex of list) {
        const f = D.spawn(ex);
        if (f && A.audio) A.audio.crack(f.mass);
      }
    }
    if (A.statics) A.statics.animate(dt);
    D.step(dt);
    A.tiles.phys(dt); // 瓦的刚体：醒着的瓦走一步（木头刚体这一步的位姿已经定了）
    P.step(dt);
    simTime += dt;
  }
  A.simStep = simStep;

  // ---------------- HUD ----------------
  function setTool(m) {
    T.mode = m;
    for (const k of Object.keys(TOOL)) $('t-' + k).classList.toggle('on', k === m);
  }
  A.setTool = setTool;
  function setStyle(v) {
    env.style = v ? 1 : 0;
    $('style').textContent = 'Style: ' + (env.style ? 'Toon' : 'Realistic');
    document.body.classList.toggle('toon', !!env.style);
    try { localStorage.setItem('aeolian.style', String(env.style)); } catch (e) { /* 存不了就算了 */ }
  }
  A.setStyle = setStyle;

  // 开场先让零星浮土落定，免得一进来就有东西在掉
  function settle() { for (let k = 0; k < 240 && W.looseActive() > 0; k++) W.stepLoose(1e6); }

  function reset() {
    W.reset(); T.reset(); D.reset(); P.clear();
    A.tiles.build(); // 瓦按屋面重新铺一遍（只有民居有）
    S.reset();
    structHot = 2; structAcc = 0;
    S.analyze(true);
    // 民居：再分析一遍。椽子头、墙皮上那几撮半透明的碎边第一遍还认不出来是碎渣（第二遍才散成浮土），
    // 在开场落定里让它们掉干净，不然开场头一秒会掉一点土、受力分析也一直醒着
    if (A.tiles.n) S.analyze(true);
    settle();
    T.seedAge(); // 木头开局的风化底子（只管显示）
    W.captureRest();
  }
  A.reset = reset;

  function bindInput() {
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      mouse.x = e.offsetX; mouse.y = e.offsetY; mouse.in = true;
      if (e.button === 0) mouse.l = true;
      else if (e.button === 2) mouse.r = true;
      else if (e.button === 1) { mouse.m = true; e.preventDefault(); }
      if (A.audio) A.audio.unlock();
    });
    canvas.addEventListener('pointerup', (e) => {
      if (e.button === 0) mouse.l = false;
      else if (e.button === 2) mouse.r = false;
      else if (e.button === 1) mouse.m = false;
    });
    canvas.addEventListener('pointercancel', () => { mouse.l = mouse.r = mouse.m = false; });
    canvas.addEventListener('pointermove', (e) => {
      const dx = e.movementX || 0, dy = e.movementY || 0;
      mouse.x = e.offsetX; mouse.y = e.offsetY; mouse.in = true;
      if (mouse.r) {
        cam.yaw -= dx * 0.005;
        cam.pitch = A.clamp(cam.pitch + dy * 0.005, 0.02, 1.4);
      } else if (mouse.m) {
        const k = cam.dist * 0.0016;
        for (let a = 0; a < 3; a++) cam.target[a] += (-cam.right[a] * dx + cam.up[a] * dy) * k;
        cam.target[0] = A.clamp(cam.target[0], 10, W.NX - 10);
        cam.target[1] = A.clamp(cam.target[1], GY, GY + 70);
        cam.target[2] = A.clamp(cam.target[2], 10, W.NZ - 10);
      }
    });
    canvas.addEventListener('pointerleave', () => { mouse.in = false; });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      cam.dist = A.clamp(cam.dist * Math.exp(e.deltaY * 0.0011), 14, 700); // 拉得够近就能钻进屋里看
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.key === '1') setTool('water');
      else if (e.key === '2') setTool('wind');
      else if (e.key === '3') setTool('fire');
      else if (e.key === 'r' || e.key === 'R') reset();
      else if (e.key === ' ') { paused = !paused; e.preventDefault(); }
      else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('nohud');
      else if (e.key === 'n' || e.key === 'N') env.debug = (env.debug + 1) % 3;
      else if (e.key === 'v' || e.key === 'V') setStyle(!env.style);
    });
    for (const k of Object.keys(TOOL)) $('t-' + k).addEventListener('click', () => setTool(k));
    $('reset').addEventListener('click', reset);
    $('style').addEventListener('click', () => setStyle(!env.style));
    window.addEventListener('resize', resize);
  }

  // 风向指示：主风向相对镜头朝向转多少（箭头朝上 = 顺着视线往画面里吹）
  let windDeg = 0;
  function updateWindHud() {
    const w = W.scene.wind;
    let fx = cam.target[0] - cam.eye[0], fz = cam.target[2] - cam.eye[2];
    const l = Math.hypot(fx, fz) || 1;
    fx /= l; fz /= l;
    // 画面右方 = 视线方向顺时针转 90°（俯视）
    const deg = Math.round((Math.atan2(w[0] * -fz + w[1] * fx, w[0] * fx + w[1] * fz) * 180) / Math.PI);
    // 角度接着上一次转（不在 ±180° 处跳一整圈，免得箭头绕远路转回来）
    const d = ((((deg - windDeg) % 360) + 540) % 360) - 180;
    if (d) { windDeg += d; $('wind-arrow').style.transform = 'rotate(' + windDeg + 'deg)'; }
  }

  let last = 0, hudAcc = 0;
  function renderFrame() {
    const b = T.brush, tc = TOOL[T.mode].col;
    env.time = simTime;
    env.frame++;
    env.brush[0] = b.x; env.brush[1] = b.y; env.brush[2] = b.z; env.brush[3] = b.r * (T.mode === 'water' ? T.RAIN_R : T.mode === 'wind' ? 1.5 : 1.15);
    let show = b.hit;
    // 雨：圈画在雨真正落到的地方（指着挑檐底下、屋里，圈就跳到上面挡雨的屋面 / 檐口上）
    if (show && T.mode === 'water') {
      if (T.rainLand(b.x, b.y, b.z, hit)) { env.brush[0] = hit.x; env.brush[1] = hit.y; env.brush[2] = hit.z; } else show = false;
    }
    env.brushCol[0] = tc[0]; env.brushCol[1] = tc[1]; env.brushCol[2] = tc[2];
    env.brushCol[3] = show ? (T.active ? 0.5 : 1.0) : 0;
    updateWindHud();
    G.render(cam, env);
  }

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    resize();
    updateCamera();
    updateBrush();
    T.active = mouse.l && T.brush.hit && !manual ? true : manual ? T.active : false;
    if (!paused && dt > 0) simStep(dt);
    renderFrame();
    if (A.audio) A.audio.update(dt);

    hudAcc += dt;
    if (hudAcc > 0.4) {
      hudAcc = 0;
      if (G.error) { $('err').textContent = G.error; $('err').style.display = 'block'; }
    }
    requestAnimationFrame(frame);
  }

  // ---------------- 调试接口（控制台里用 A.debug.*） ----------------
  A.debug = {
    carveBox(x0, y0, z0, x1, y1, z1) {
      for (let z = z0; z <= z1; z++)
        for (let y = Math.max(y0, GY); y <= y1; y++)
          for (let x = x0; x <= x1; x++) W.clearVox(x + W.NX * (y + W.NY * z));
      W.mark(x0 - 1, y0 - 1, z0 - 1, x1 + 1, W.NY - 1, z1 + 1);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) W.wakeAround(x, y1, z);
      structHot = 3;
    },
    wetBox(x0, y0, z0, x1, y1, z1, v) {
      for (let z = z0; z <= z1; z++)
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) { const i = x + W.NX * (y + W.NY * z); if (W.den[i] > 0.3) W.wet[i] = v; }
      W.mark(x0, y0, z0, x1, y1, z1);
      W.growBox(T.wetBox, x0, y0, z0, x1, y1, z1);
      structHot = 3;
    },
    step(n, dt) { for (let i = 0; i < n; i++) simStep(dt || 1 / 60); },
    // view 只对火有用：风按场景主风向吹，雨从天上斜着落，都不看视线
    aim(mode, x, y, z, r, secs, view) {
      const b = T.brush, v = view || [0, 0, -1];
      setTool(mode);
      b.hit = true; b.ground = false; b.x = x; b.y = y; b.z = z;
      b.nx = -v[0]; b.ny = -v[1]; b.nz = -v[2]; b.dx = v[0]; b.dy = v[1]; b.dz = v[2];
      b.rx = 1; b.rz = 0; b.r = r;
      manual = true; T.active = true;
      for (let i = 0; i < secs * 60; i++) simStep(1 / 60);
      T.active = false; manual = false;
    },
    stats() {
      const t = W.totals();
      return {
        intact: Math.round(t.intact), loose: Math.round(t.loose), frags: D.frags.length, inst: D.instCount,
        drops: T.dropCount(), particles: P.count, looseActive: W.looseActive(), struct: S.info.last, s2: Math.round(S.info.s2), s3: Math.round(S.info.s3),
      };
    },
    render() { resize(); updateCamera(); renderFrame(); },
    // 照 frame() 走一拍（鼠标 → 笔刷 → 工具 → 模拟 → 画），不等 requestAnimationFrame：浏览器面板藏起来时测鼠标用
    frame(n, dt) {
      for (let k = 0; k < (n || 1); k++) {
        updateCamera(); updateBrush();
        T.active = mouse.l && T.brush.hit && !manual ? true : manual ? T.active : false;
        simStep(dt || 1 / 60);
      }
      resize(); renderFrame();
    },
    view(yaw, pitch, dist, tx, ty, tz) {
      cam.yaw = yaw; cam.pitch = pitch; cam.dist = dist;
      if (tx !== undefined) { cam.target[0] = tx; cam.target[1] = ty; cam.target[2] = tz; }
    },
    pause(v) { paused = v; },
  };

  async function boot() {
    try {
      resize();
      W.reset();
      A.tiles.build();
      S.init();
      S.reset();
      S.analyze(true);
      settle();
      T.seedAge();
      W.captureRest();
      await G.init(canvas);
      bindInput();
      setTool('water');
      let st = 1;
      try { if (localStorage.getItem('aeolian.style') === '0') st = 0; } catch (e) { /* 忽略 */ }
      setStyle(st);
      $('loading').style.display = 'none';
      if (G.error) { $('err').textContent = G.error; $('err').style.display = 'block'; }
      last = performance.now();
      requestAnimationFrame(frame);
      A.booted = true;
    } catch (e) {
      console.error(e);
      $('loading').style.display = 'none';
      $('err').textContent = 'Failed to start: ' + (e && e.message ? e.message : e) + '\nThis demo needs a browser with WebGPU (Chrome / Edge 113+).';
      $('err').style.display = 'block';
    }
  }
  boot();
})(window.A);
