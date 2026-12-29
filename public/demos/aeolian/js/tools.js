// 三种侵蚀：雨（斜着落下的雨点溅蚀 + 沿面径流 + 墙脚溅蚀 + 泥沙淤积 + 浸湿软化）
//           风蚀（按场景主风向吹：迎风面磨蚀，软层先掉，贴地最强，吹干；上风有墙挡着的吹不到）
//           火烧（热场：熏黑 → 烧结，湿土爆裂剥落，木头会自己烧下去）
(function (A) {
  'use strict';
  const C = A.cfg, W = A.world, P = A.particles, K = P.K;
  const NX = W.NX, NY = W.NY, NZ = W.NZ, GY = W.GY, SY = W.SY, SZ = W.SZ, G = C.G;
  const den = W.den, wet = W.wet, burn = W.burn, temp = W.temp, loose = W.loose, timber = W.timber, hard = W.hard;
  const T = (A.tools = { mode: 'water', active: false, power: 1, busy: 0 });
  const TI = A.tiles; // 实体瓦（不在体素里；挡雨、挡风、算不算屋里都问它，见 tiles.js 的 rayCover）
  const brush = (T.brush = { hit: false, ground: false, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, r: 6, dx: 0, dy: 0, dz: -1, rx: 1, rz: 0 });
  T.fireA = [0, 0, 0, 0];
  T.fireB = [0, 0, 0, 0];
  const wetBox = (T.wetBox = W.mkBox()), hotBox = (T.hotBox = W.mkBox());
  const wetShow = W.wetShow;
  const g3 = [0, 0, 0], hit = {};
  const rnd = () => Math.random() - 0.5;
  const WIND = W.scene.wind; // 主风向（水平单位向量，指向下风）

  const KS = 0.28; // 每滴雨的溅蚀量
  const KE = 0.15; // 径流冲刷系数
  const VT = 30; // 水膜沿墙面的流速（体素/秒）
  const KW = 1.75; // 风蚀系数
  const SPALL = 0.03; // 受热剥落概率
  // 木头被蚀的快慢（相对一般的夯土）。风沙磨木头比磨夯土慢得多：一分钟大风（默认镜头距离的笔刷）把露在外面的椽头
  // 磨掉两成左右的截面（椽子半径才 2 格，磨圆、磨细一圈就是这么多），同样的风夯土往里吃进去十几二十倍深，
  // 所以墙蚀空了木头还支棱在外面。雨水冲不动结实的木头，只给一点点。
  // 放在 T 上是为了调试时能临时改回去对比（原来是 0.02 / 0.012）
  T.timberWind = 0.025;
  T.timberWater = 0.012;

  // 风沙打磨对软硬的反应。夯层"上实下虚"的差别对水很要紧，对风沙却不大：
  // 真实的风蚀面是圆润的，层理只留下很浅的起伏，所以这里把按层的那部分硬度差大半抵掉，
  // 只留团块状的软硬不均（吹出不规则的浅坑）
  const WP = 1.2, LIFT_KEEP = 0.35, COMB_KEEP = 0.15;
  const windSoft = new Float32Array(256);
  for (let h = 1; h < 256; h++) windSoft[h] = Math.pow(128 / h, WP);
  const windY = new Float32Array(NY);
  for (let y = 0; y < NY; y++) {
    const t = (y + 0.5 - GY) / 3, li = Math.floor(t), lf = t - li;
    const lift = 0.82 + 0.42 * A.ihash(li, 7, 13), comb = 0.7 + 0.6 * lf; // 与 world.js 里的硬度公式一致
    windY[y] = Math.pow(Math.pow(lift, 1 - LIFT_KEEP) * Math.pow(comb, 1 - COMB_KEEP), WP);
  }
  // 迎风锥：正对来风的一束，加上下左右斜着的几束，各探一近一远两格。
  // 凹槽和小坑被两边挡住，吃到的沙少，越深越慢；凸出来的棱四面受风，很快被磨圆
  const CONE = [[0, 0, 2], [0.84, 0, 1], [-0.84, 0, 1], [0, 0.84, 1], [0, -0.84, 1], [0.6, 0.6, 0.75], [0.6, -0.6, 0.75], [-0.6, 0.6, 0.75], [-0.6, -0.6, 0.75]];
  const coneN = new Int32Array(9), coneF = new Int32Array(9), coneW = new Float32Array(9);
  const coneNy = new Int32Array(9), coneFy = new Int32Array(9);
  // 再往外一圈（6 格）：又深又窄的洞里风进不去，所以风只能吹出浅碟，钻不出隧道
  const RING = [[0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]];
  const ringO = new Int32Array(4), ringY = new Int32Array(4);
  let coneSum = 0;
  for (let k = 0; k < 9; k++) { coneW[k] = CONE[k][2]; coneSum += CONE[k][2]; }
  function buildCone(ux, uz) {
    for (let k = 0; k < 13; k++) {
      const c = k < 9 ? CONE[k] : RING[k - 9], v = c[0], sd = c[1];
      let dx = ux - sd * uz, dy = v, dz = uz + sd * ux;
      const l = 1 / Math.hypot(dx, dy, dz);
      dx *= l; dy *= l; dz *= l;
      if (k < 9) {
        coneNy[k] = Math.round(dy * 1.6);
        coneFy[k] = Math.round(dy * 3);
        coneN[k] = Math.round(dx * 1.6) + NX * coneNy[k] + SZ * Math.round(dz * 1.6);
        coneF[k] = Math.round(dx * 3) + NX * coneFy[k] + SZ * Math.round(dz * 3);
      } else {
        ringY[k - 9] = Math.round(dy * 6);
        ringO[k - 9] = Math.round(dx * 6) + NX * ringY[k - 9] + SZ * Math.round(dz * 6);
      }
    }
  }
  buildCone(-WIND[0], -WIND[1]); // 风向是定的，锥只建一次

  // 上风遮挡：从这一格往上风方向水平地探一小把射线（正中一根，两边各偏 5°、10° 两根），
  // 探到实土就算这根被挡。上风有整面墙挡着的（下风墙的里皮、屋里）吹不到；
  // 墙上开了洞，洞的风影里才吹得进来。偏开的几根让风影边上有一圈过渡：气流绕过洞边会散开一点。
  // 近处 7 格以内归上面的迎风锥管（凹坑、小坑的遮挡），这里只看更远的；地面不算遮挡（沙贴着地跳）
  const SH_L = 96, SH_S0 = 7, CS = A.cfg.CELL, CNX = W.CNX, CNY = W.CNY, coarse = W.coarse;
  const SH_A = [0, 5, -5, 10, -10], SH_W = [0.4, 0.2, 0.2, 0.1, 0.1];
  const shX = new Float32Array(5), shZ = new Float32Array(5);
  for (let k = 0; k < 5; k++) {
    const a = (SH_A[k] * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    shX[k] = -(WIND[0] * c - WIND[1] * s); shZ[k] = -(WIND[0] * s + WIND[1] * c);
  }
  // 一根水平射线往上风探：碰到实土返回 true。粗网格里空着的格子整格跳过（粗网格只在渲染时更新，
  // 挖开的地方它还当有土，照样逐格细查，所以不会把洞看漏）
  function windBlocked(px, py, pz, dx, dz, s0) {
    // 铺着的瓦（tiles.js 的实体瓦，不在体素里）也挡风：从这一格起（不从 s0 起 —— 椽子顶上离瓦只有一两格）穿过盖着瓦的屋面就算挡住
    if (TI.n && TI.rayCover(px, py, pz, dx, 0, dz, SH_L) >= 0) return true;
    const y = py | 0, row = NX * y, cy = (y / CS) | 0;
    const ix = 1 / (Math.abs(dx) < 1e-6 ? 1e-6 : dx), iz = 1 / (Math.abs(dz) < 1e-6 ? 1e-6 : dz);
    for (let s = s0; s <= SH_L; ) {
      const fx = px + dx * s, fz = pz + dz * s;
      if (fx < 0 || fx >= NX || fz < 0 || fz >= NZ) return false;
      const xi = fx | 0, zi = fz | 0, cx = (xi / CS) | 0, cz = (zi / CS) | 0;
      if (!coarse[cx + CNX * (cy + CNY * cz)]) {
        const bx = ((dx > 0 ? cx + 1 : cx) * CS - fx) * ix, bz = ((dz > 0 ? cz + 1 : cz) * CS - fz) * iz;
        s += (bx < bz ? bx : bz) + 0.02;
        continue;
      }
      if (den[xi + row + SZ * zi] >= 0.3) return true;
      s += 1;
    }
    return false;
  }
  // 被上风挡住的份额：0 = 全露在风里，1 = 全挡住
  function windShade(px, py, pz) {
    let blk = 0;
    for (let k = 0; k < 5; k++) if (windBlocked(px, py, pz, shX[k], shZ[k], SH_S0)) blk += SH_W[k];
    return blk;
  }
  T.windShade = (x, y, z) => windShade(x + 0.5, y + 0.5, z + 0.5);
  // 挨着的几格遮挡差不多：每帧按 2×2×2 的小块算一次，块里共用（省下大半射线）
  // （缓存盒子边长 64 格，够笔刷半径 × 1.5 到 31；再大的就不缓存，逐格算）
  const SHB = 32, shCache = new Float32Array(SHB * SHB * SHB);
  let shX0 = 0, shY0 = 0, shZ0 = 0, shOn = true;
  function shadeCached(x, y, z) {
    if (!shOn) return windShade(x + 0.5, y + 0.5, z + 0.5);
    const bx = (x - shX0) >> 1, by = (y - shY0) >> 1, bz = (z - shZ0) >> 1;
    const k = bx + SHB * (by + SHB * bz);
    let v = shCache[k];
    if (v < 0) v = shCache[k] = windShade(shX0 + 2 * bx + 1, shY0 + 2 * by + 1, shZ0 + 2 * bz + 1);
    return v;
  }

  // ------------------------------------------------------------ 木头的风化（W.age，只管显示）
  // 风吹（露在主风里的面）、雨打、水膜流过、湿了再晾干，都给木头加一点"旧"。每一下都很小，
  // 得连着吹、淋几十秒才看得出来（单位：0..255 的风化字节）。和砖的灰缝一样用自己的随机数（小数部分按概率进位），
  // 不打乱别处 Math.random 的次序；算强度、算冲刷的地方都不读它
  const AGE_WIND = 22;   // 风：强度 1、正对风口、平整迎风面，每秒加多少
  const AGE_RAIN = 18;   // 雨点：打击力度 × 落点权重 每 1 份加多少
  const AGE_RUN = 44;    // 水膜流过：每 1 份水 · 秒
  const AGE_DRY = 60;    // 湿木头晾干：每晾掉 1 份水
  const AGE_MAX = 250;
  // 风只能把木头吹到发银灰为止（这个值以下）；再往上的那一段留给水：淋过、泡过又晾干的才会留下发暗的水渍。
  // 着色器里就按这条线分：线以下只发灰、起棱、细裂，过了线才画水渍
  const AGE_WIND_MAX = 168;
  const age = W.age, ageBox = W.mkBox(), AG6 = [1, -1, SY, -SY, SZ, -SZ];
  let ageSeed = 2468, ageAcc = 0;
  const arnd = () => ((ageSeed = (Math.imul(ageSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216; // 0..1
  // 着色时是在表面往里 0.8 格处取值的：表面这一格涨了，挨着的木头至少跟到它的 85%（只跟一层，不会一路往里传）
  function ageAdd(i, x, y, z, a, cap) {
    const a0 = age[i], mx = cap || AGE_MAX;
    if (a0 >= mx || !(a > 0)) return;
    const f = Math.floor(a), v = Math.min(mx, a0 + f + (arnd() < a - f ? 1 : 0));
    if (v === a0) return;
    age[i] = v;
    const t = (v * 0.85) | 0;
    for (let k = 0; k < 6; k++) { const j = i + AG6[k]; if (timber[j] && age[j] < t && den[j] >= 0.3) age[j] = t; }
    W.growBox(ageBox, x - 1, y - 1, z - 1, x + 1, y + 1, z + 1);
  }
  // 磨掉了一整格木头：它的风化留给挨着的木头（风沙磨过的面还是旧的，不会越磨越新）
  function passAge(i, x, y, z) {
    const a = age[i];
    for (let k = 0; k < 6; k++) { const j = i + AG6[k]; if (timber[j] && age[j] < a) age[j] = a; }
    W.growBox(ageBox, x - 1, y - 1, z - 1, x + 1, y + 1, z + 1);
  }
  // 雨点东一下西一下：攒在自己的范围里，每 0.25 秒交给渲染器传一次（不然每拍都要重传一大片）
  function flushAge(dt) {
    ageAcc += dt;
    if (ageAcc < 0.25) return;
    ageAcc = 0;
    const b = ageBox;
    if (b.x1 < b.x0) return;
    W.markT(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1);
    W.resetBox(b);
  }

  // 开局的风化底子：每一格露在外面的木头往四周打一把射线（朝天、斜上、水平、斜下，再迎着主风打三根），
  // 看它见不见得着外面 —— 挑檐下的椽头、过梁的外皮、伸出墙外的梁头发灰，屋里的柱、梁只沾一点。
  // 留足往上长的余地（最多到 0.45 左右）。同一个场景每次重置盖出来的房子一样，算一次存起来
  const SEED_DIR = [];
  {
    const add = (x, y, z, w, wd) => { const l = Math.hypot(x, y, z); SEED_DIR.push([x / l, y / l, z / l, w, wd]); };
    add(0, 1, 0, 1.5, 0);
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4, c = Math.cos(a), s = Math.sin(a);
      add(c, 1, s, 1, 0); add(c, 0, s, 0.8, 0); add(c, -0.4, s, 0.8, 0);
    }
    for (const d of [0, 25, -25]) {
      const a = (d * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      add(-(WIND[0] * c - WIND[1] * s), 0.15, -(WIND[0] * s + WIND[1] * c), 1, 1);
    }
  }
  // 一根射线走 L 格见不见得着外面（出了场地、到了顶算见得着；碰到实心的、地面算挡住）
  function rayOpen(px, py, pz, dx, dy, dz, L) {
    if (TI.n && TI.rayCover(px, py, pz, dx, dy, dz, L) >= 0) return false; // 瓦底下的木头算在屋里
    const ix = 1 / (Math.abs(dx) < 1e-6 ? 1e-6 : dx), iy = 1 / (Math.abs(dy) < 1e-6 ? 1e-6 : dy), iz = 1 / (Math.abs(dz) < 1e-6 ? 1e-6 : dz);
    for (let s = 1.2; s <= L; ) {
      const fx = px + dx * s, fy = py + dy * s, fz = pz + dz * s;
      if (fx < 0 || fx >= NX || fz < 0 || fz >= NZ || fy >= NY) return true;
      if (fy < GY) return false;
      const xi = fx | 0, yi = fy | 0, zi = fz | 0, cx = (xi / CS) | 0, cy = (yi / CS) | 0, cz = (zi / CS) | 0;
      if (!coarse[cx + CNX * (cy + CNY * cz)]) {
        const bx = ((dx > 0 ? cx + 1 : cx) * CS - fx) * ix, by = ((dy > 0 ? cy + 1 : cy) * CS - fy) * iy, bz = ((dz > 0 ? cz + 1 : cz) * CS - fz) * iz;
        s += Math.max(Math.min(bx, by, bz), 0) + 0.02;
        continue;
      }
      if (den[xi + NX * (yi + NY * zi)] >= 0.5) return false;
      s += 0.9;
    }
    return true;
  }
  const seedCache = { idx: null, val: null };
  T.seedTime = 0;
  T.seedAge = function () {
    if (!seedCache.idx) {
      const t0 = performance.now();
      const list = [];
      for (let z = 1; z < NZ - 1; z++)
        for (let y = GY; y < NY - 1; y++) {
          let i = 1 + NX * (y + NY * z);
          for (let x = 1; x < NX - 1; x++, i++) {
            if (!timber[i] || den[i] < 0.02) continue;
            if (den[i + 1] < 0.5 || den[i - 1] < 0.5 || den[i + SY] < 0.5 || den[i - SY] < 0.5 || den[i + SZ] < 0.5 || den[i - SZ] < 0.5) list.push(i);
          }
        }
      const n = list.length, v = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const i = list[k], px = (i % NX) + 0.5, py = (((i / NX) | 0) % NY) + 0.5, pz = ((i / SZ) | 0) + 0.5;
        let sky = 0, sw = 0, wnd = 0, ww = 0;
        for (const d of SEED_DIR) {
          const o = rayOpen(px, py, pz, d[0], d[1], d[2], 110) ? 1 : 0;
          if (d[4]) { wnd += o; ww++; } else { sky += o * d[3]; sw += d[3]; }
        }
        v[k] = 0.02 + 0.85 * (sky / sw) + 0.14 * (wnd / ww);
      }
      // 抹匀两遍：射线是一根一根的，挨着的几格结果会跳；按表面上的邻居（26 邻域里也在名单里的）平均
      const slot = new Map();
      for (let k = 0; k < n; k++) slot.set(list[k], k);
      const tmp = new Float32Array(n);
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < n; k++) {
          const i = list[k];
          let s = v[k], c = 1;
          for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
              for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy && !dz) continue;
                const q = slot.get(i + dx + SY * dy + SZ * dz);
                if (q !== undefined) { s += v[q]; c++; }
              }
          tmp[k] = s / c;
        }
        v.set(tmp);
      }
      const idx = [], val = [];
      for (let k = 0; k < n; k++) { idx.push(list[k]); val.push(Math.round(255 * Math.min(0.45, v[k]))); }
      // 表面往里一格的木头跟到 85%
      const inner = new Map();
      for (let k = 0; k < n; k++) {
        const i = list[k], a = val[k] * 0.85;
        for (let q = 0; q < 6; q++) {
          const j = i + AG6[q];
          if (!timber[j] || slot.has(j)) continue;
          if (!(inner.get(j) >= a)) inner.set(j, a);
        }
      }
      for (const [j, a] of inner) { idx.push(j); val.push(Math.round(a)); }
      seedCache.idx = Int32Array.from(idx); seedCache.val = Uint8Array.from(val);
      T.seedTime = performance.now() - t0;
    }
    const idx = seedCache.idx, val = seedCache.val;
    for (let k = 0; k < idx.length; k++) if (timber[idx[k]]) age[idx[k]] = val[k];
    W.markT(0, 0, 0, NX - 1, NY - 1, NZ - 1);
  };

  function softWater(i) {
    if (timber[i]) return T.timberWater;
    if (mat[i] && loose[i] < 128) return MWATER[mat[i]] * (1 + 2.5 * wet[i]); // 砖：这里算的是掏灰缝的快慢（见 wearJoint）
    let s = loose[i] > 127 ? 4.5 : 128 / hard[i];
    s *= 1 + 2.5 * wet[i];
    const bk = (burn[i] - 0.4) * 2.2; // 烧结过的土很耐水
    if (bk > 0) s *= 1 - 0.85 * (bk > 1 ? 1 : bk);
    return s;
  }

  // ------------------------------------------------------------ 砖：灰缝
  // 风雨磨不动砖本身，磨的是砖缝里的泥：每一格砖记着它周围的灰缝掉了多少（W.mort，0..240），
  // 磨掉的这点泥不算土量（灰缝在格子的分界面上，本来就不占格子）。
  // 灰缝掉得差不多了、两三面露在外面的砖（墙角、砖垛的棱、上面的土已经掏空了的那一皮）会整块松脱掉下来，一次一块
  const MORT_K = 90;        // 磨掉 1 格夯土的力度，能把灰缝掏掉多少（0..255）
  const MORT_MAX = 240;     // 在墙上的砖灰缝最多掉到这么多（255 留给落地的散砖）
  const POP_M = 150;        // 灰缝掉到这么多以上才会松
  const POP_P = 0.03;       // 每查一次（每 10 拍）松脱的概率（乘上露出来的面数 − 2 和灰缝的程度）
  // 只露两面（墙面上的一块、上面的土刚被掏空的那一皮）的砖：三面挨着别的砖、压着灰缝，灰缝要掏到底才偶尔掉一块
  const mat = W.mat, mort = W.mort, tidA = W.tid, MWATER = W.matWater, MWIND = W.matWind;
  const popCand = new Set();
  let jointSeed = 777, popTick = 0;
  const jrnd = () => ((jointSeed = (Math.imul(jointSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216; // 0..1，自己的随机数
  function wearJoint(i, x, y, z, amt) {
    if (tidA[i]) return; // 落地的散砖没有灰缝
    const m0 = mort[i];
    if (m0 >= MORT_MAX) { popCand.add(i); return; }
    const f = amt * MORT_K, a = Math.floor(f);
    const m1 = Math.min(MORT_MAX, m0 + a + (jrnd() < f - a ? 1 : 0));
    if (m1 === m0) return;
    mort[i] = m1;
    W.markT(x, y, z, x, y, z);
    if (m1 >= POP_M) popCand.add(i);
  }
  // 看看灰缝掏空了的砖里有没有该掉的
  const pbuf = new Int32Array(512), PD6 = [1, -1, SY, -SY, SZ, -SZ];
  T.popStats = { checked: 0, popped: 0 };
  function checkPops() {
    if (!popCand.size || ++popTick < 10) return;
    popTick = 0;
    const seen = new Set();
    for (const i of popCand) {
      if (!mat[i] || tidA[i] || den[i] < 0.5) { popCand.delete(i); continue; }
      const key = W.unitKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      const n = W.unitVox(i, pbuf);
      if (!n) continue;
      const own = new Set();
      for (let k = 0; k < n; k++) own.add(pbuf[k]);
      const tot = [0, 0, 0, 0, 0, 0], open = [0, 0, 0, 0, 0, 0];
      let ms = 0, mn = 0;
      for (let k = 0; k < n; k++) {
        const v = pbuf[k];
        let ex = false;
        for (let d = 0; d < 6; d++) {
          const j = v + PD6[d];
          if (own.has(j)) continue;
          tot[d]++;
          if (den[j] < 0.3 || loose[j] > 127) { open[d]++; ex = true; }
        }
        if (ex) { ms += mort[v]; mn++; }
      }
      let faces = 0;
      for (let d = 0; d < 6; d++) if (tot[d] && open[d] >= 0.6 * tot[d]) faces++;
      const mm = mn ? ms / mn : 0;
      T.popStats.checked++;
      if (faces < 2 || mm < POP_M) continue;
      const fk = faces >= 3 ? faces - 2 : mm >= MORT_MAX - 5 ? 0.12 : 0;
      if (fk && jrnd() < POP_P * fk * Math.min(1, (mm - POP_M) / (MORT_MAX - POP_M) + 0.15)) {
        W.popQ.push(i);
        T.popStats.popped++;
        for (let k = 0; k < n; k++) popCand.delete(pbuf[k]);
      }
    }
  }

  // ------------------------------------------------------------ 瓦
  // 瓦面挡雨：上面压着瓦的那一格（瓦底下的泥）雨点打不着、也溅不湿；瓦面上的水顺着瓦垄往前檐（drain）流得很快，
  // 从檐口滴下去。平屋面坡度小，搭接处总会渗下去一点：瓦面上有水流过时，底下那格泥按 SEEP 慢慢变潮（只是潮，不冲）。
  // 风不磨瓦，是一块一块往上掀：只有"迎风那一边是空的"（檐口、山墙边、已经掀掉的洞的下风侧）的块才吃得住风，
  // 四面都被别的瓦压着的掀不动。吃风攒够了就整块飞走（W.stripQ，debris.js 放出去），飞一小段落地，摔得快的会碎。
  // 底下的泥被冲走、切走了一大半的瓦（悬着的）也会掉下去（W.tileCand，见 checkTiles）
  const TILE = 2, TL = W.house.tile, DRN = TL.drain;
  const TILE_RUN = 24;      // 瓦面上的水顺瓦垄往檐口流的速度（体素/秒）；泥面上风推着走只有 RUN = 5
  const TILE_LOSS = 0.04;   // 瓦面上的水膜每秒少掉多少（瓦不吸水；泥面上是 0.22）
  const SEEP = 0.06;        // 渗漏：瓦面上流过 1 份水，底下那格泥每秒潮多少
  const SEEP_MAX = 0.45;    // 渗漏最多把瓦底下的泥润到这么潮
  const LIFT_T = 0.8;       // 一块瓦掀起来要攒的风量（迎风边全空、正对风口、强度 1 时约 0.8 秒；笔刷大了强度小，见 applyWind 的 I）
  const LIFT_RUB = 0.35;    // 落了地的散瓦没有泥粘着，掀起来容易得多（倍数）
  const covered = (i) => mat[i + SY] === TILE && den[i + SY] >= 0.5; // 上面压着瓦
  const tileLift = new Map(); // 每块瓦攒了多少风（按 W.unitKey）
  T.tileStats = { stripped: 0, hung: 0 };
  let tileTick = 0, tileSeed = 4242;
  const trnd = () => ((tileSeed = (Math.imul(tileSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216; // 0..1，自己的随机数
  const tbuf = new Int32Array(512);
  // 迎风的几个水平方向（+x、−x、+z、−z）各占多少：风从哪边来，哪边空着才吃风
  const UPD = [1, -1, SZ, -SZ], UPW = [Math.max(0, -WIND[0]), Math.max(0, WIND[0]), Math.max(0, -WIND[1]), Math.max(0, WIND[1])];
  // 一块瓦（tbuf[0..n)）的迎风边空出来多少（0..1+），压着东西的打折
  function tileExposure(n) {
    const own = new Set();
    for (let k = 0; k < n; k++) own.add(tbuf[k]);
    const tot = [0, 0, 0, 0], open = [0, 0, 0, 0];
    let held = 0;
    for (let k = 0; k < n; k++) {
      const v = tbuf[k];
      if (den[v + SY] >= 0.3 && !own.has(v + SY)) held++;
      for (let d = 0; d < 4; d++) {
        if (!UPW[d]) continue;
        const j = v + UPD[d];
        if (own.has(j)) continue;
        tot[d]++;
        if (den[j] < 0.5) open[d]++;
      }
    }
    let e = 0;
    for (let d = 0; d < 4; d++) if (tot[d]) e += UPW[d] * (open[d] / tot[d]);
    return e * Math.max(0, 1 - (2 * held) / n);
  }
  // 风吹到的那几块瓦：攒风，攒够了掀走。seen：这一帧笔刷里见到的瓦（unitKey → [一格, q]）
  function windTiles(seen, I, dt) {
    for (const [key, s] of seen) {
      const i = s[0], n = W.unitVox(i, tbuf);
      if (!n) continue;
      const e = tileExposure(n);
      if (e <= 0.01) continue;
      const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
      const sh = windShade(x + 0.5, y + 1.5, z + 0.5);
      if (sh > 0.999) continue;
      const rub = tidA[i] !== 0;
      const L = (tileLift.get(key) || 0) + I * (1 - s[1]) * e * (1 - sh) * dt;
      // 每块的门槛不一样（钉得牢不牢、泥粘得好不好）：按编号取一个固定的随机数
      let h = Math.imul(key ^ (key >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
      const thr = LIFT_T * (0.6 + 0.8 * (((h ^ (h >>> 15)) >>> 0) / 4294967296)) * (rub ? LIFT_RUB : 1);
      if (L < thr) { tileLift.set(key, L); continue; }
      tileLift.delete(key);
      // 掀起来往下风飞：水平 1.4 ~ 2.2 m/s，往上 0.9 ~ 1.4 m/s（飞出去十几到二十几格）
      const r = trnd(), sp = 36 + 18 * r;
      W.stripQ.push(i, WIND[0] * sp + (trnd() - 0.5) * 8, 22 + 12 * trnd(), WIND[1] * sp + (trnd() - 0.5) * 8);
      T.tileStats.stripped++;
    }
  }
  // 底下的泥没了一大半的瓦：掉下去（按块，走 popQ 那条路）
  function checkTiles() {
    if (!W.tileCand.size || ++tileTick < 10) return;
    tileTick = 0;
    const seen = new Set();
    for (const i of W.tileCand) {
      if (mat[i] !== TILE || den[i] < 0.5) continue;
      const key = W.unitKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      const n = W.unitVox(i, tbuf);
      if (!n) continue;
      let sup = 0;
      for (let k = 0; k < n; k++) { const b = tbuf[k] - SY; if (den[b] >= 0.5) sup++; }
      if (sup < 0.5 * n) { W.popQ.push(i); T.tileStats.hung++; }
    }
    W.tileCand.clear();
  }

  function erode(i, x, y, z, amt) {
    const d = den[i];
    if (d <= 0 || amt <= 0) return 0;
    if (mat[i] && loose[i] < 128) { if (W.matMortar[mat[i]]) wearJoint(i, x, y, z, amt); return 0; } // 瓦没有灰缝：雨冲、风磨都不动它
    if (d - amt < 0.2) { if (timber[i] && age[i]) passAge(i, x, y, z); amt = d; W.clearVox(i); } else den[i] = d - amt; // 剩下一点残渣就整格带走，不留看不见的"幽灵土"
    W.touch(x, y, z);
    W.wakeAround(x, y, z);
    return amt;
  }

  // ------------------------------------------------------------ 雨
  // 雨从天上落：竖直往下，顺着主风向斜一点（RAIN_LEAN）。瞄哪里只决定这阵雨的中心：
  // 雨柱从天上沿雨向穿过瞄准点，先碰到什么就打在什么上（挑檐底下、有屋顶盖着的屋里都淋不到）。
  // 竖着的墙面只有这几种方式会湿：斜雨擦着迎风面打（弱）、屋檐 / 墙顶的水顺墙面流下来（水膜），
  // 雨点打在墙根前的地上溅到墙脚（墙脚 20–30cm 那一段，夯土墙典型的墙根掏蚀）。
  // 不要为了能冲墙面把斜角调大：雨不该从侧面直接冲墙
  const RAIN_LEAN = (12 * Math.PI) / 180;
  const RAIN_R = (T.RAIN_R = 1.5); // 雨区半径 = 笔刷半径 × 这个
  const RAIN_K = 0.08; // 一滴雨的打击力度（相对原来的水枪；雨点小，单滴冲不动多少，靠的是又多又密）
  const RAIN_N = 700; // 每秒多少滴
  const FOOT_K = 0.5, FOOT_H = 7, FOOT_D = 7; // 墙脚溅：力度、最高溅几格高、离墙几格以内溅得到
  const RUN = 5; // 平顶上的水膜被风推着往下风流的速度（体素/秒），流到檐口就滴下去
  const DROP_W = 0.3; // 一滴雨落下后汇进表面水膜的水量（原来水枪一股是 1）
  const RD = (T.rainDir = [WIND[0] * Math.sin(RAIN_LEAN), -Math.cos(RAIN_LEAN), WIND[1] * Math.sin(RAIN_LEAN)]);
  const MAXD = 4096;
  const dpx = new Float32Array(MAXD), dpy = new Float32Array(MAXD), dpz = new Float32Array(MAXD);
  const dvx = new Float32Array(MAXD), dvy = new Float32Array(MAXD), dvz = new Float32Array(MAXD);
  const dw = new Float32Array(MAXD), ds = new Float32Array(MAXD), dl = new Float32Array(MAXD);
  const dtl = new Uint8Array(MAXD); // 1 = 正在瓦面上流，2 = 刚从瓦檐（瓦的边上）滴下去
  let nd = 0, wacc = 0;
  T.dropCount = () => nd;
  T.dropAt = (k) => [dpx[k], dpy[k], dpz[k], dw[k], dvx[k], dvy[k], dvz[k]]; // 调试用

  function wetGround(x, z, amt) {
    if (x < 1 || x >= NX - 1 || z < 1 || z >= NZ - 1) return;
    const i = x + NX * (GY - 1 + NY * z);
    wet[i] = Math.min(1, wet[i] + amt);
    W.growBox(wetBox, x - 1, GY - 2, z - 1, x + 1, GY, z + 1);
  }

  // 放下冲下来的泥沙。很小的一撮（< 0.002）W.deposit 会直接丢掉，雨点又多又小，
  // 一点点漏下去就不守恒了：小的先攒着，攒够了在这次的位置一起放下
  let sedPool = 0;
  function dropSed(x, y, z, s) {
    if (s <= 0) return;
    if (s < 0.01) { sedPool += s; if (sedPool < 0.01) return; s = sedPool; sedPool = 0; }
    W.deposit(x, y, z, s, 1, 0, 0);
  }

  // 墙脚溅：打在地上的雨点把泥水溅到旁边的墙脚上，离墙越近、越低越多（最高溅到 FOOT_H 格）
  function footSplash(hx, hz) {
    let sed = 0;
    for (let s = 0; s < 6; s++) {
      const a = Math.random() * 6.2832, ca = Math.cos(a), sa = Math.sin(a), u = Math.random();
      const y = GY + ((u * u * FOOT_H) | 0);
      for (let k = 1; k <= FOOT_D; k++) {
        const x = (hx + ca * k) | 0, z = (hz + sa * k) | 0;
        if (x < 2 || x >= NX - 2 || z < 2 || z >= NZ - 2) break;
        const i = x + NX * (y + NY * z);
        if (den[i] < 0.3) continue;
        const f = 1 - k / (FOOT_D + 1);
        sed += erode(i, x, y, z, KS * FOOT_K * f * softWater(i));
        if (den[i] > 0) wet[i] = Math.min(1, wet[i] + 0.3 * f);
        W.growBox(wetBox, x - 1, y - 1, z - 1, x + 1, y + 1, z + 1);
        break;
      }
    }
    return sed;
  }

  function impact(h, wx, wy, wz) {
    // 打在瓦上（tiles.js 的实体瓦，见 W.raycast）：雨全让瓦接住了，底下的木头、墙一点不沾；瓦湿一点（只管显示，慢慢晾干）。
    // 顺着瓦沟流下去、从檐口滴下来那一套这里还没有做
    if (h.onTile) {
      A.tiles.wetAt(h.x, h.z, 0.25);
      if (Math.random() < 0.4)
        P.spawn(K.SPLASH, h.x + h.nx * 0.6, h.y + h.ny * 0.6, h.z + h.nz * 0.6, h.nx * 28 + rnd() * 36, h.ny * 28 + 20 + rnd() * 30, h.nz * 28 + rnd() * 36, 0.16 + Math.random() * 0.22, 0.26, 0);
      return;
    }
    const cx = Math.floor(h.x - h.nx * 0.35), cy = Math.floor(h.y - h.ny * 0.35), cz = Math.floor(h.z - h.nz * 0.35);
    if (cx < 2 || cx >= NX - 2 || cz < 2 || cz >= NZ - 2 || cy >= NY - 2) return;
    // 雨点擦着墙面打过去，力道只剩垂直于墙面的那一份
    let cosI = -(wx * h.nx + wy * h.ny + wz * h.nz);
    if (cosI < 0.1) cosI = 0.1;
    const kI = RAIN_K * cosI, kw = cosI * cosI; // 擦边的雨点大多弹开、溅走，湿得也少得多
    let sed = 0;
    if (h.ground) {
      // 打在地上：渗进地里，溅一点到墙脚
      sed = footSplash(h.x, h.z);
      wetGround(cx, cz, 0.3);
      dropSed(h.x, GY, h.z, sed);
      if (Math.random() < 0.25)
        P.spawn(K.SPLASH, h.x, h.y + 0.6, h.z, rnd() * 36, 48 + rnd() * 30, rnd() * 36, 0.16 + Math.random() * 0.22, 0.26, 0);
      return;
    }
    if (cy >= GY) {
      for (let dz = -1; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++) {
          const y = cy + dy;
          if (y < GY) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx, z = cz + dz, i = x + NX * (y + NY * z);
            if (den[i] <= 0 || covered(i)) continue; // 瓦底下的泥：打不着
            const m = (dx ? 1 : 0) + (dy ? 1 : 0) + (dz ? 1 : 0);
            const wg = m === 0 ? 0.3 : m === 1 ? 0.07 : m === 2 ? 0.02 : 0.008;
            if (temp[i] > 0.3) quench(i, x, y, z);
            if (timber[i]) ageAdd(i, x, y, z, AGE_RAIN * kI * wg);
            sed += erode(i, x, y, z, KS * kI * wg * softWater(i));
            if (den[i] > 0) wet[i] = Math.min(1, wet[i] + 1.5 * wg * kw);
          }
        }
    }
    // 溅射：落点周围几格内、露在外面的土也会被打掉一点（只溅到落点这一侧，不隔着墙溅到背面去）
    for (let s = 0; s < 6; s++) {
      const x = cx + ((Math.random() * 9) | 0) - 4, y = cy + ((Math.random() * 8) | 0) - 2, z = cz + ((Math.random() * 9) | 0) - 4;
      if (y < GY || y >= NY - 2 || x < 2 || x >= NX - 2 || z < 2 || z >= NZ - 2) continue;
      const i = x + NX * (y + NY * z);
      if (den[i] <= 0.02 || covered(i)) continue;
      if ((x + 0.5 - h.x) * h.nx + (y + 0.5 - h.y) * h.ny + (z + 0.5 - h.z) * h.nz < -1.5) continue;
      if (den[i + 1] > 0.3 && den[i - 1] > 0.3 && den[i + SY] > 0.3 && den[i - SY] > 0.3 && den[i + SZ] > 0.3 && den[i - SZ] > 0.3) continue;
      sed += erode(i, x, y, z, KS * kI * 0.5 * softWater(i));
      if (den[i] > 0) wet[i] = Math.min(1, wet[i] + 0.3 * kw);
    }
    W.growBox(wetBox, cx - 5, Math.max(GY - 1, cy - 3), cz - 5, cx + 5, cy + 6, cz + 5);
    if (cy <= GY) wetGround(cx, cz, 0.3);
    if (Math.random() < 0.4)
      P.spawn(K.SPLASH, h.x + h.nx * 0.6, h.y + h.ny * 0.6, h.z + h.nz * 0.6, h.nx * 28 + rnd() * 36, h.ny * 28 + 20 + rnd() * 30, h.nz * 28 + rnd() * 36, 0.16 + Math.random() * 0.22, 0.26, 0);
    if (nd < MAXD) {
      const k = nd++;
      const vn = (wx * h.nx + wy * h.ny + wz * h.nz) * 40;
      dpx[k] = h.x + h.nx * 0.2; dpy[k] = h.y + h.ny * 0.2; dpz[k] = h.z + h.nz * 0.2;
      dvx[k] = wx * 40 - h.nx * vn; dvy[k] = wy * 40 - h.ny * vn; dvz[k] = wz * 40 - h.nz * vn;
      dw[k] = DROP_W * kw; ds[k] = sed; dl[k] = 0; dtl[k] = 0;
    } else dropSed(h.x, h.y, h.z, sed);
  }

  // 冷水浇在烧红的土上：急冷开裂、冒汽
  function quench(i, x, y, z) {
    const t = temp[i];
    temp[i] = t * 0.55;
    W.growBox(hotBox, x, y, z, x, y, z);
    if (Math.random() < 0.3) P.spawn(K.STEAM, x + 0.5, y + 0.5, z + 0.5, rnd() * 10, 14, rnd() * 10, 0.9 + Math.random(), 2.2, 5);
    if (t > 0.5 && !timber[i] && !mat[i] && Math.random() < 0.05) spallAt(x, y, z, 1.4);
  }

  // 雨柱：从天上顺着雨向穿过 (x, y, z) 的那条线，先碰到的表面就是雨真正落下的地方
  T.rainLand = function (x, y, z, out) {
    const up = Math.max(4, (NY + 1 - y) / -RD[1]);
    return W.raycast(x - RD[0] * up, y - RD[1] * up, z - RD[2] * up, RD[0], RD[1], RD[2], up + 160, out);
  };

  function applyWater(dt) {
    const b = brush, R = b.r * RAIN_R, wx = RD[0], wy = RD[1], wz = RD[2];
    // 垂直于雨向的一组基
    let ux = -wz, uz = wx, l = Math.hypot(ux, uz);
    if (l < 1e-3) { ux = 1; uz = 0; } else { ux /= l; uz /= l; }
    const vx = -wy * uz, vy = wz * ux - wx * uz, vz = wy * ux;
    wacc += RAIN_N * T.power * dt;
    while (wacc >= 1) {
      wacc -= 1;
      // 一阵雨中间密、往外渐渐稀（高斯分布，圈里落下约四分之三），淋出来的坑才不会是个边缘笔直的圆洞
      const r = R * 0.6 * Math.sqrt(-2 * Math.log(1 - 0.996 * Math.random())), a = Math.random() * 6.2832;
      const c = Math.cos(a) * r, s = Math.sin(a) * r;
      if (!T.rainLand(b.x + ux * c + vx * s, b.y + vy * s, b.z + uz * c + vz * s, hit)) continue;
      const L = 14 + Math.random() * 30;
      P.spawn(K.RAIN, hit.x - wx * L, hit.y - wy * L, hit.z - wz * L, wx * 230, wy * 230, wz * 230, L / 230, 0.15, 0);
      impact(hit, wx, wy, wz);
    }
  }

  // 去掉第 k 滴（最后一滴挪过来补位）
  function killDrop(k) {
    nd--;
    dpx[k] = dpx[nd]; dpy[k] = dpy[nd]; dpz[k] = dpz[nd];
    dvx[k] = dvx[nd]; dvy[k] = dvy[nd]; dvz[k] = dvz[nd];
    dw[k] = dw[nd]; ds[k] = ds[nd]; dl[k] = dl[nd]; dtl[k] = dtl[nd];
  }

  function stepDroplets(dt) {
    const h = dt * 0.5;
    for (let sub = 0; sub < 2; sub++) {
      for (let k = 0; k < nd; ) {
        let x = dpx[k], y = dpy[k], z = dpz[k], vx = dvx[k], vy = dvy[k], vz = dvz[k];
        let water = dw[k], sed = ds[k];
        let dead = x < 2 || x > NX - 2 || z < 2 || z > NZ - 2 || y > NY - 2;
        if (!dead) {
          const d = W.sampleGrad(x, y, z, g3);
          if (d < 0.06) {
            // 空中：自由下落（从挑檐滴下）
            vy -= G * h;
            x += vx * h; y += vy * h; z += vz * h;
            if (y < GY + 0.2) { y = GY + 0.2; vy = 0; }
          } else {
            let gl = Math.hypot(g3[0], g3[1], g3[2]), nx = 0, ny = 1, nz = 0;
            if (gl > 1e-4) { nx = -g3[0] / gl; ny = -g3[1] / gl; nz = -g3[2] / gl; } else gl = 1;
            if (d > 0.5) {
              const push = Math.min((d - 0.45) / Math.max(gl, 0.25), 1.2);
              x += nx * push; y += ny * push; z += nz * push;
            }
            const tl = dtl[k];
            if (tl && ny < 0.5) {
              // 从瓦边上下去的水（檐口、瓦面上的洞边）：瓦有出檐，水是滴下去的，不顺着底下的泥面流 —— 往外推开，接着自由落下
              x += nx * 1.6; y += ny * 1.6; z += nz * 1.6;
              dtl[k] = 2;
              dl[k] += h;
              if (dl[k] > 6) { dropSed(x, y, z, sed); killDrop(k); continue; }
              dpx[k] = x; dpy[k] = y; dpz[k] = z; dvx[k] = vx; dvy[k] = vy; dvz[k] = vz;
              k++;
              continue;
            }
            if (tl === 2) dtl[k] = 0; // 滴到朝上的面上了：照常流
            // 重力沿表面的切向分量把水膜往下拉
            // 朝上的面（平顶、墙顶）上再加一点风推的速度：平顶上的水才会流到檐口。瓦面上的水顺着瓦垄往前檐走，快得多
            const onT = tl === 1 && ny > 0.5;
            const k8 = Math.min(1, 9 * h), run = onT ? TILE_RUN : ny > 0.5 ? RUN * (2 * ny - 1) : 0;
            const rx = onT ? DRN[0] : WIND[0], rz = onT ? DRN[1] : WIND[1];
            vx += (nx * ny * VT + rx * run - vx) * k8;
            vy += ((ny * ny - 1) * VT - vy) * k8;
            vz += (nz * ny * VT + rz * run - vz) * k8;
            const vn = vx * nx + vy * ny + vz * nz;
            if (vn < 0) { vx -= nx * vn; vy -= ny * vn; vz -= nz * vn; }
            if (ny < -0.3) { x += nx * 0.7; y += ny * 0.7; z += nz * 0.7; }
            x += vx * h - nx * 0.04; y += vy * h - ny * 0.04; z += vz * h - nz * 0.04;
            const sp = Math.hypot(vx, vy, vz);
            const ex = Math.floor(x - nx * 0.3), ey = Math.floor(y - ny * 0.3), ez = Math.floor(z - nz * 0.3);
            if (ex > 1 && ex < NX - 2 && ez > 1 && ez < NZ - 2 && ey >= GY - 1 && ey < NY - 2) {
              const i = ex + NX * (ey + NY * ez);
              if (ey >= GY) {
                if (mat[i] === TILE && den[i] > 0.3) {
                  // 瓦面：冲不动，瓦自己湿；底下那格泥从搭接处慢慢渗潮
                  if (!tidA[i]) dtl[k] = 1;
                  if (temp[i] > 0.3) quench(i, ex, ey, ez);
                  wet[i] = Math.min(1, wet[i] + 2.2 * h * water);
                  const b = i - SY;
                  if (den[b] >= 0.3 && mat[b] !== TILE && wet[b] < SEEP_MAX) wet[b] = Math.min(SEEP_MAX, wet[b] + SEEP * h * water);
                } else if (den[i] > 0.02 && !covered(i)) {
                  if (dtl[k] === 1) dtl[k] = 0;
                  if (temp[i] > 0.3) quench(i, ex, ey, ez);
                  // 风推出来的那点慢流（平顶上的薄水层）冲不动土，只算顺坡往下的那部分
                  const se = sp > run ? sp - run : 0;
                  if (timber[i]) ageAdd(i, ex, ey, ez, AGE_RUN * h * water);
                  sed += erode(i, ex, ey, ez, KE * (se / VT) * softWater(i) * water * h);
                  if (den[i] > 0) wet[i] = Math.min(1, wet[i] + 2.2 * h * water);
                  const jx = Math.floor(x - nx * 1.3), jy = Math.floor(y - ny * 1.3), jz = Math.floor(z - nz * 1.3);
                  if (jy >= 0 && jy < NY && jx > 0 && jx < NX && jz > 0 && jz < NZ) {
                    const j = jx + NX * (jy + NY * jz);
                    if (den[j] > 0.3 && !covered(j)) wet[j] = Math.min(1, wet[j] + 1.0 * h * water);
                  }
                }
              } else wet[i] = Math.min(1, wet[i] + 1.6 * h * water);
              W.growBox(wetBox, ex - 1, ey - 1, ez - 1, ex + 1, ey + 1, ez + 1);
            }
            water -= (dtl[k] === 1 ? TILE_LOSS : ny > 0.85 && y < GY + 1.5 ? 1.4 : 0.22) * h;
            const cap = 0.5 * (sp / VT) * water + 0.01;
            if (sed > cap) {
              const dep = (sed - cap) * Math.min(1, 6 * h);
              sed -= dep;
              dropSed(x + nx * 0.5, y + ny * 0.5, z + nz * 0.5, dep);
            }
          }
          dl[k] += h;
          if (dl[k] > 6 || water < 0.05) dead = true;
        }
        if (dead) {
          dropSed(x, y, z, sed);
          killDrop(k);
          continue;
        }
        dpx[k] = x; dpy[k] = y; dpz[k] = z; dvx[k] = vx; dvy[k] = vy; dvz[k] = vz;
        dw[k] = water; ds[k] = sed;
        k++;
      }
    }
  }

  // 含水：向内渗、向下渗、表面蒸发。每帧只处理包围盒的四分之一
  let wq = 0, wshrink = 0;
  function stepWet(dt) {
    const b = wetBox;
    if (b.x1 < b.x0) return;
    const x0 = Math.max(1, b.x0 - 1), x1 = Math.min(NX - 2, b.x1 + 1);
    const y0 = Math.max(1, b.y0 - 1), y1 = Math.min(NY - 2, b.y1 + 1);
    const z0 = Math.max(1, b.z0 - 1), z1 = Math.min(NZ - 2, b.z1 + 1);
    wq = (wq + 1) & 3;
    const nz = z1 - z0 + 1, za = z0 + ((nz * wq) >> 2), zb = z0 + ((nz * (wq + 1)) >> 2) - 1;
    const h = dt * 4, DK = 1.2, GK = 0.9, EV = 0.03;
    const WLAG = 1 - Math.exp(-1.0 * h); // 画面上的湿度每秒跟上去六成多（每格四步轮到一次）
    let any = false;
    for (let z = za; z <= zb; z++)
      for (let y = y0; y <= y1; y++) {
        let i = x0 + NX * (y + NY * z);
        const ev = y < GY ? 0.6 : 1;
        for (let x = x0; x <= x1; x++, i++) {
          const w = wet[i];
          if (den[i] < 0.3) {
            if (w > 0 && den[i] < 0.02) wet[i] = 0;
            const t0 = (wet[i] * 255) | 0;
            if (wetShow[i] !== t0) { wetShow[i] = t0; any = true; }
            continue;
          }
          // 瓦和泥之间不互相渗（瓦面上的水渗到泥里只走 stepDroplets 里的 SEEP 那一份），也不算露在空气里
          let s = 0, n = 0, air = 0, j;
          const tl = mat[i] === TILE;
          j = i + 1; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; } } else air++;
          j = i - 1; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; } } else air++;
          j = i + SY; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; if (wet[j] > w) s += GK * (wet[j] - w); } } else air++;
          j = i - SY; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; } } else air++;
          j = i + SZ; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; } } else air++;
          j = i - SZ; if (den[j] >= 0.3) { if ((mat[j] === TILE) === tl) { s += wet[j]; n++; } } else air++;
          if (w <= 0 && s <= 0) { if (wetShow[i]) wetShow[i] = 0; continue; }
          let nw = w;
          if (n) nw += DK * h * (s / n - w);
          nw -= (air ? EV : EV * 0.12) * ev * h;
          if (nw < 0.003) nw = 0; else if (nw > 1) nw = 1;
          if (nw !== w) { wet[i] = nw; any = true; }
          // 露在外面的湿木头一边晾一边旧（干湿交替）：按晾掉的水量加一点风化
          if (air && timber[i] && w > 0.02) ageAdd(i, x, y, z, AGE_DRY * EV * ev * h);
          // 看上去的湿：慢慢跟上（只影响显示）
          const tg = (nw * 255) | 0, sh = wetShow[i];
          if (sh < tg) { const d = (tg - sh) * WLAG, v = sh + (d < 1 ? 1 : d); wetShow[i] = v > tg ? tg : v; any = true; }
          else if (sh > tg) wetShow[i] = tg;
        }
      }
    if (any) W.mark(x0, y0, za, x1, y1, zb);
    if (++wshrink >= 90) {
      wshrink = 0;
      W.resetBox(b);
      for (let z = z0; z <= z1; z++)
        for (let y = y0; y <= y1; y++) {
          let i = x0 + NX * (y + NY * z);
          for (let x = x0; x <= x1; x++, i++) if (wet[i] > 0.004) W.growBox(b, x, y, z, x, y, z);
        }
    }
  }

  // ------------------------------------------------------------ 风掀实体瓦（tiles.js / tilephys.js 的瓦，不是体素）
  // 铺得好好的瓦风吹不动：风得钻得进这片瓦底下才掀得起来。钻得进去 = 这一片有一条边敞着：
  //   下端（檐口第一行；或者它底下那一片没了）、上端（压在它上面的那一片没了）、侧边（合瓦：那一边底下的仰瓦没了、山墙边的梢垄；
  //   仰瓦：压着它两边的合瓦有一边没了）。仰瓦两边的合瓦都还在就掀不动 —— 先掀合瓦，才轮到它底下的仰瓦。
  //   上端还压着上一片的：得连上面那片一起撬，打个折（WL_PIN）。四面都压着、挨着的瓦，风再大、吹再久也不动。
  //   哪条边吃风看它朝哪：朝着来风的边最吃风，背风的边只吃一点（WL_EDGE0：风绕过洞口打旋）。
  //   哪一坡吃风：迎风坡全吃；背风坡只有屋脊附近（风过屋脊，背风面被吸起来）、迎风那头山墙口（横风扫过）吃一点。
  // 风是一阵一阵的（gust：随时间起伏、顺着风往下风走），掀的劲按风速的平方。每片自己攒劲，风小了慢慢泄掉（WL_DECAY）；
  // 攒够自己的门槛（按这一片的种子取：先掀哪片不按编号、不按行）就醒过来：往上、往下风的初速度，迎风那条边先起来的一个翻转，
  // 之后照刚体飞、落、碎（T.wake，不动位姿）。烧的痕迹、湿都记在这一片自己身上，跟着走。
  // 醒着的瓦、碎块在风里被风拖着走（拖曳；贴着东西时小得多）；睡着的散瓦、碎块（屋面上、墙头上、地上）风够大也攒劲，
  // 攒够了被推一下（地上的碎块只蹭一点），每片每回最多推几次，不会一直醒着。
  // 只在开着风、只算笔刷够得着的瓦；不开风一点不花
  const WL_UB = 10;         // 笔刷强度：风速 = WL_UB / 笔刷半径（夹在 0.45–1.2），再按离中心远近、阵风
  let WL_T = 0.04;       // 掀起来要攒的劲（每片 × 0.5–1.5，按种子；仰瓦 × 1.2，脊瓦（灰浆粘着）× 1.6）
  let WL_DECAY = 0.02;    // 每秒泄掉多少（风比这个弱就永远攒不够）
  const WL_PIN = 0.35;      // 上端还压着上一片
  const WL_SIDE = 0.3;      // 仰瓦一边的合瓦没了、另一边还压着
  const WL_FLANK = 0.35;    // 脊瓦两侧搁在两坡最上一行瓦上：侧边只露一点
  const WL_EDGE0 = 0.2;     // 背风那条边也吃这么一点
  const WL_SUCK = 0.55;     // 屋脊附近的吸力（离屋脊 9 格以内线性减到 0）
  const WL_MAXN = 2;        // 一步最多掀几片（大风也是一片两片地走）
  let WL_AIR = 50;        // 拖曳：风速 1 时的气流速度（体素/秒）
  let WL_DRAG = 1.2, WL_DRAG_C = 0.25; // 拖曳的快慢（每秒）：在空中 / 贴着东西
  const TIM = TI.MAX || 1;
  const wAcc = new Float32Array(TIM), wLast = new Float32Array(TIM), wPush = new Uint8Array(TIM), wFace = new Float32Array(TIM), wDn = new Int32Array(TIM);
  const shV = new Float32Array(TIM), shS = new Int32Array(TIM);
  let wTopo = -1, windT = 0, windN = 0, wSeed = 9091;
  const wrnd = () => ((wSeed = (Math.imul(wSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216; // 0..1，自己的随机数
  T.windTiles = { lifted: 0, pushed: 0, log: [], ms: 0 }; // ms：风掀瓦这一块一共花了多少毫秒（看开销用）
  // 一条边（朝外的水平法向 nx, nz）对着来风多少
  const edgeW = (nx, nz) => WL_EDGE0 + (1 - WL_EDGE0) * Math.max(0, -(nx * WIND[0] + nz * WIND[1]));
  // 还在原位挡着的：铺着的，或者醒过又睡回原位附近的
  const inPlace = (u) => !TI.hidden[u] && (TI.state[u] === 0 || (TI.state[u] === 2 && TI.near[u]));
  // 铺法上的邻居（同一垄下面那片；脊瓦：靠右山那片）、每片所在那一坡吃风的程度。重铺以后算一次
  function windTopo() {
    if (wTopo === TI.version) return;
    wTopo = TI.version;
    const R = W.roof;
    wDn.fill(-1); wFace.fill(0);
    for (let i = 0; i < TI.n; i++) {
      if (TI.gen[i]) continue;
      const kd = TI.kind[i], x = TI.opos[i * 3], z = TI.opos[i * 3 + 2], sd = TI.slope[i];
      wDn[i] = kd === 2 ? TI.at(0, TI.row[i] - 1, 0) : TI.at(sd, TI.row[i], TI.course[i] - 1);
      if (kd === 2) { wFace[i] = 1; continue; }
      // 这一坡朝外的水平法向是 (0, sd)（屋脊顺着 x）
      const fw = -sd * WIND[1];
      let f = fw > 0 ? 0.35 + 0.65 * fw : 0;
      f = Math.max(f, WL_SUCK * Math.max(0, 1 - Math.abs(z - R.ridge.z) / R.cos / 9));
      if (Math.abs(WIND[0]) > 0.05) {
        const dG = WIND[0] < 0 ? R.gables.right - x : x - R.gables.left;
        f = Math.max(f, 0.6 * Math.abs(WIND[0]) * Math.max(0, 1 - dG / 7));
      }
      wFace[i] = f;
    }
  }
  // 一片在原位的瓦能吃多少风（0 = 风钻不进去）
  let wHead = false; // 上一次 tileOpen 那片的上端还压着没有
  function tileOpen(i) {
    const kd = TI.kind[i], px = TI.pos[i * 3], pz = TI.pos[i * 3 + 2], sd = TI.slope[i];
    const os = TI.overStart, ol = TI.overList, us = TI.underStart, ul = TI.underList;
    let head = false, cL = false, cR = false;
    for (let k = os[i]; k < os[i + 1]; k++) {
      const u = ol[k];
      if (!inPlace(u)) continue;
      if (kd === 0 && TI.kind[u] === 1) { if (TI.pos[u * 3] < px) cL = true; else cR = true; }
      else head = true;
    }
    wHead = false;
    if (kd === 0 && cL && cR) return 0; // 仰瓦两边都压着合瓦
    const dn = wDn[i], butt = dn < 0 || !inPlace(dn);
    let op = 0;
    if (kd === 2) {
      // 脊瓦：下端朝右山（+x），上端朝左山，两侧朝两坡
      if (butt) op += edgeW(1, 0);
      if (!head) op += edgeW(-1, 0);
      let fF = false, fB = false;
      for (let k = us[i]; k < us[i + 1]; k++) { const u = ul[k]; if (TI.kind[u] !== 2 && inPlace(u)) { if (TI.pos[u * 3 + 2] > pz) fF = true; else fB = true; } }
      op += (fF ? WL_FLANK : 1) * edgeW(0, 1) + (fB ? WL_FLANK : 1) * edgeW(0, -1);
    } else {
      if (butt) op += edgeW(0, sd);
      if (!head) op += edgeW(0, -sd);
      let sL = cL, sR = cR;
      if (kd === 1) for (let k = us[i]; k < us[i + 1]; k++) { const u = ul[k]; if (TI.kind[u] === 0 && inPlace(u)) { if (TI.pos[u * 3] < px) sL = true; else sR = true; } }
      if (!sL) op += edgeW(-1, 0);
      if (!sR) op += edgeW(1, 0);
    }
    if (op <= 0) return 0;
    wHead = head;
    return Math.min(op, 1.6) * (head ? WL_PIN : 1) * (kd === 0 && (cL || cR) ? WL_SIDE : 1) * wFace[i];
  }
  // 阵风：0.12–1.1，随时间起伏，顺着风往下风走（约 17 格/秒），横着也不一样
  function gust(x, z) {
    const s = x * WIND[0] + z * WIND[1], c = z * WIND[0] - x * WIND[1];
    const g = 0.62 + 0.24 * Math.sin(1.7 * windT - 0.1 * s + 0.7) + 0.16 * Math.sin(3.9 * windT - 0.21 * s + 0.06 * c + 2.1) + 0.1 * Math.sin(0.7 * windT + 0.05 * c + 4.0);
    return g < 0.12 ? 0.12 : g;
  }
  const seedH = (i, k) => { const s = TI.seed[i] >>> 0; return A.ihash(s & 0xffff, (s >>> 16) + k, 4711); };
  // 风影（上风有没有东西挡着），每片隔一会儿才重算一次，每步最多算 WL_SHB 片
  const WL_SHB = 24;
  let shBudget = 0;
  function shadeOf(i, x, y, z) {
    if (shS[i] > 0 && windN - shS[i] < 40) return shV[i];
    if (shBudget <= 0 && shS[i] > 0) return shV[i];
    shBudget--;
    shS[i] = windN; shV[i] = windShade(x, y + 1, z);
    return shV[i];
  }
  // 掀起一片：往上（屋面法向）、没压着的往下风，迎风那条边先起来（绕 风向 × 上 转）
  // 掀起来的那一下不是一个冲量就完：风钻到瓦底下以后托着它的那股劲要持续一会儿（WL_LIFT_S 秒，比重力大），
  // 不然上端压着上一片的瓦（檐口那一行、洞口上沿）一抬头就被上面那片顶回去。
  // 上端压着的：上面压着它的同一垄那一两片（脊瓦：后铺的那一两片）一起被撬起来（风是从这一叠底下钻进去的），
  // 托它们的劲小一点（WL_PRY，刚够把它们抬开），它们多半落回原处附近，也可能被带歪、掀走
  let WL_LIFT_S = 0.5, WL_LIFT_A = 4, WL_LIFT_A0 = 1.5, WL_PRY = 0.6, WL_LIFT_H = 4, WL_LIFT_V = 30, WL_FLY = 1.5;
  T.windSet = (o) => { if (o) ({ WL_LIFT_S = WL_LIFT_S, WL_LIFT_A = WL_LIFT_A, WL_LIFT_A0 = WL_LIFT_A0, WL_PRY = WL_PRY, WL_LIFT_H = WL_LIFT_H, WL_LIFT_V = WL_LIFT_V, WL_DRAG = WL_DRAG, WL_AIR = WL_AIR, WL_T = WL_T, WL_DECAY = WL_DECAY } = o); return { WL_LIFT_S, WL_LIFT_A, WL_LIFT_A0, WL_PRY, WL_LIFT_H, WL_LIFT_V, WL_DRAG, WL_AIR, WL_T, WL_DECAY }; }; // 调参用
  const wLiftT = new Float32Array(TIM), wLiftA = new Float32Array(TIM), wLiftK = new Uint8Array(TIM); // wLiftK：1 掀起来的那片（往下风推），0 被撬起来的
  const liftOn = [];
  function addLift(i, a, s, k) { if (!(wLiftT[i] > 0)) liftOn.push(i); wLiftT[i] = s; wLiftA[i] = a; wLiftK[i] = k; }
  function liftTile(i, ug, pin) {
    const R = W.roof, kd = TI.kind[i], n = kd === 2 ? [0, 1, 0] : R.normal(TI.pos[i * 3], TI.pos[i * 3 + 2]);
    const sd = TI.slope[i], vn = 8 + 6 * wrnd(), sp = 3 + 4 * wrnd(), vh = pin ? 0 : (8 + 10 * wrnd()) * Math.min(1.2, ug);
    // 迎风那条边先起来：绕 (风向 × 上) 转；上端压着的绕自己的上端转（下端抬起来）
    let wx = WIND[1] * sp, wz = -WIND[0] * sp;
    if (pin) { if (kd === 2) { wx = 0; wz = -sp; } else { wx = -sd * sp; wz = 0; } }
    const v = [WIND[0] * vh + n[0] * vn + (wrnd() - 0.5) * 3, n[1] * vn + 2 * wrnd(), WIND[1] * vh + n[2] * vn + (wrnd() - 0.5) * 3, wx + (wrnd() - 0.5) * 2, (wrnd() - 0.5) * 3, wz + (wrnd() - 0.5) * 2];
    if (!TI.wake(i, 'wind', v)) return false;
    addLift(i, (pin ? WL_LIFT_A : WL_LIFT_A0) * (0.85 + 0.3 * wrnd()), WL_FLY - WL_LIFT_S * (pin ? 0 : 0.4), 1);
    if (pin) {
      const os = TI.overStart, ol = TI.overList;
      for (let k = os[i]; k < os[i + 1]; k++) {
        const u = ol[k];
        if (!inPlace(u) || TI.kind[u] !== kd || (kd !== 2 && TI.row[u] !== TI.row[i])) continue;
        const sp2 = 0.5 * sp;
        if (TI.wake(u, 'pry', [n[0] * 0.6 * vn, n[1] * 0.6 * vn, n[2] * 0.6 * vn, kd === 2 ? 0 : -sd * sp2, 0, kd === 2 ? -sp2 : 0])) addLift(u, WL_PRY * (0.9 + 0.2 * wrnd()), WL_LIFT_S, 0);
      }
    }
    T.windTiles.lifted++;
    if (T.windTiles.log.length < 400) T.windTiles.log.push([i, +windT.toFixed(2)]);
    return true;
  }
  T.windLift = (i) => { windTopo(); tileOpen(i); return liftTile(i, 1, wHead); }; // 测试用：直接掀这一片（托它的劲要开着风才有）
  // 托着掀起来的瓦、被撬起来的瓦的那股劲（只在开着风时）
  function liftStep(dt) {
    const V = TI.phy.V, R = W.roof;
    let w = 0;
    for (let k = 0; k < liftOn.length; k++) {
      const i = liftOn[k];
      if (TI.state[i] !== 1 || !(wLiftT[i] > 0)) { wLiftT[i] = 0; continue; }
      // 方向：顺着它原来所在那一坡的法向（脊瓦朝上）往上托 WL_LIFT_S 秒（往上的速度到 WL_LIFT_V 就不再加）：
      // 上端压着的那片这样才能从那一叠里斜着退出来（迎风坡上是先往檐口外退一点）。
      // 掀起来的那片离开了那一叠（不挨着东西）以后，风在 WL_FLY 秒里一直把它往下风推（拖曳快得多，WL_LIFT_H）；
      // 贴着东西时往下风推只会把它顶进上面那片底下，不推
      const o = i * 3;
      if (wLiftT[i] > WL_FLY - WL_LIFT_S || !wLiftK[i]) {
        const n = TI.kind[i] === 2 || !TI.slope[i] ? [0, 1, 0] : R.normal(TI.opos[i * 3], TI.opos[i * 3 + 2]), a = wLiftA[i] * G * dt;
        if (V[o + 1] < WL_LIFT_V) { V[o] += n[0] * a; V[o + 1] += n[1] * a; V[o + 2] += n[2] * a; }
      }
      if (wLiftK[i] && !TI.touching(i)) {
        const kh = Math.min(1, WL_LIFT_H * dt);
        V[o] += kh * (WIND[0] * WL_AIR - V[o]); V[o + 2] += kh * (WIND[1] * WL_AIR - V[o + 2]);
      }
      wLiftT[i] -= dt;
      if (wLiftT[i] > 0) liftOn[w++] = i;
    }
    liftOn.length = w;
  }
  // 散着睡着的那片上面还搁着别的（压着的不吹）：dep 表里只是"搁过"，要看那片睡着的搁置点里现在还有没有它
  function pinned(i) {
    const L = TI.dep(i), RC = TI.RCS, XC = TI.phy.XC;
    for (let k = 0; k < L.length; k++) {
      const d = L[k], s = TI.state[d];
      if (d === i || TI.hidden[d]) continue;
      if (s === 0) return true;
      if ((s === 2 || s === 5) && XC[d * 3 + 1] > XC[i * 3 + 1] + 0.15) for (let m = 0; m < TI.rcN[d]; m++) if (TI.rcT[d * RC + m] === i) return true; // 挨着、比它高的才算压着
    }
    return false;
  }
  function windRoof(R, dt) {
    const tw0 = performance.now();
    windTopo();
    windT += dt; windN++; shBudget = WL_SHB;
    const b = brush, R2 = R * R, Ub = A.clamp(WL_UB / R, 0.45, 1.2) * T.power, XC = TI.phy.XC;
    const tk = Math.floor(windT * 5);
    let lifts = 0;
    for (let i = 0; i < TI.n; i++) {
      const s = TI.state[i];
      if ((s !== 0 && s !== 2) || TI.hidden[i]) continue;
      const x = XC[i * 3], y = XC[i * 3 + 1], z = XC[i * 3 + 2];
      const dx = x - b.x, dy = y - b.y, dz = z - b.z, q = (dx * dx + dy * dy + dz * dz) / R2;
      if (q >= 1) continue;
      // 离开笔刷那会儿攒的劲照样泄掉
      if (wAcc[i] > 0 && windT - wLast[i] > dt * 1.5) wAcc[i] = Math.max(0, wAcc[i] - WL_DECAY * (windT - wLast[i]));
      wLast[i] = windT;
      const g = gust(x, z), U = Ub * (1 - q) * g, tb = 0.8 + 0.4 * A.ihash(TI.seed[i] & 0xffff, tk, 77);
      const place = s === 0 || (TI.near[i] && !TI.gen[i]);
      let D, thr, pinH = false;
      if (place) {
        if (TI.gen[i]) continue;
        const f = tileOpen(i);
        if (f <= 0) { wAcc[i] = 0; continue; }
        pinH = wHead;
        D = f * U * U * tb;
        thr = WL_T * (0.5 + seedH(i, 1)) * (TI.kind[i] === 2 ? 1.6 : TI.kind[i] === 0 ? 1.2 : 1);
      } else {
        // 散着睡着的：屋面上、墙头上被推着走，地上的碎块只蹭一点，整片的不动
        const ground = y < GY + 3, roof = TI.physDbg.nearRoof(i);
        const cap = ground ? 1 : 3;
        if (wPush[i] >= cap || (ground && !TI.gen[i]) || pinned(i)) continue;
        const sh = shadeOf(i, x, y, z);
        if (sh > 0.999) continue;
        const kr = roof ? (TI.gen[i] ? 0.8 : 0.55) : ground ? 0.3 : TI.gen[i] ? 0.65 : 0.4;
        D = kr * (1 - sh) * U * U * tb;
        thr = WL_T * (0.5 + seedH(i, 2));
      }
      const a = Math.max(0, wAcc[i] + (D - WL_DECAY) * dt);
      if (a < thr || lifts >= WL_MAXN) { wAcc[i] = Math.min(a, 2 * thr); continue; }
      wAcc[i] = 0;
      if (place) { if (liftTile(i, U, pinH)) lifts++; continue; }
      const ground = y < GY + 3;
      const vh = ground ? 8 + 8 * wrnd() : 10 + 14 * wrnd(), vy = ground ? 1 + 2 * wrnd() : 4 + 8 * wrnd();
      if (TI.wake(i, 'wind', [WIND[0] * vh + (wrnd() - 0.5) * 3, vy, WIND[1] * vh + (wrnd() - 0.5) * 3, (wrnd() - 0.5) * 4, (wrnd() - 0.5) * 4, (wrnd() - 0.5) * 4])) {
        wPush[i]++; T.windTiles.pushed++; lifts++;
      }
    }
    if (liftOn.length) liftStep(dt);
    // 醒着的被风拖着走：气流速度 = 风向 × WL_AIR × 风速。笔刷往下风拉长 2.5 倍（风吹过笔刷还要走一段）
    const aw = TI.phy.awake, V = TI.phy.V;
    for (let k = 0; k < aw.length; k++) {
      const i = aw[k], x = XC[i * 3], y = XC[i * 3 + 1], z = XC[i * 3 + 2];
      const dx = x - b.x, dy = y - b.y, dz = z - b.z;
      let al = dx * WIND[0] + dz * WIND[1];
      const cr = dz * WIND[0] - dx * WIND[1];
      if (al > 0) al /= 2.5;
      const q = (al * al + cr * cr + dy * dy) / R2;
      if (q >= 1) continue;
      const sh = shadeOf(i, x, y, z);
      if (sh > 0.999) continue;
      const U = Ub * (1 - q) * gust(x, z) * (1 - sh), o = i * 3;
      const rx = WIND[0] * WL_AIR * U - V[o], rz = WIND[1] * WL_AIR * U - V[o + 2];
      const tc = TI.touching(i), kk = (tc ? WL_DRAG_C : WL_DRAG) * (TI.gen[i] ? 1.4 : 1) * dt;
      V[o] += kk * rx; V[o + 2] += kk * rz;
      if (!tc) V[o + 1] += 0.3 * kk * Math.hypot(rx, rz); // 在空中：一点升力
    }
    T.windTiles.ms += performance.now() - tw0;
  }

  // ------------------------------------------------------------ 风
  let windAcc = 0;
  const tSeen = new Map();
  const EXN = 1 / 0.85; // 平整迎风面的露风程度记作 1
  function applyWind(dt) {
    const b = brush, r = b.r * 1.5;
    // 风向：场景的主风向（水平），瞄哪里只决定风沙集中打在哪
    const wx = WIND[0], wz = WIND[1];
    const I = A.clamp(36 / (r * r), 0.05, 2.5) * T.power, tw = T.timberWind;
    // 迎风锥最远探 6 格，四周留足边
    const x0 = Math.max(7, Math.floor(b.x - r)), x1 = Math.min(NX - 8, Math.ceil(b.x + r));
    const y0 = Math.max(GY, Math.floor(b.y - r)), y1 = Math.min(NY - 8, Math.ceil(b.y + r));
    const z0 = Math.max(7, Math.floor(b.z - r)), z1 = Math.min(NZ - 8, Math.ceil(b.z + r));
    const ir2 = 1 / (r * r);
    shX0 = x0; shY0 = y0; shZ0 = z0;
    shOn = x1 - x0 < 2 * SHB && y1 - y0 < 2 * SHB && z1 - z0 < 2 * SHB;
    if (shOn) shCache.fill(-1);
    let dustBudget = 10;
    for (let z = z0; z <= z1; z++) {
      const dz = z + 0.5 - b.z;
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - b.y;
        const hb = 1 + 1.6 * Math.exp(-(y - GY) / 9); // 贴地的跃移沙粒最狠
        const wy = windY[y]; // 只对完好的夯土生效：抵掉硬度里按层的那部分
        let i = x0 + NX * (y + NY * z);
        for (let x = x0; x <= x1; x++, i++) {
          const d = den[i];
          if (d < 0.02) continue;
          const dx = x + 0.5 - b.x, q = (dx * dx + dy * dy + dz * dz) * ir2;
          if (q >= 1) continue;
          if (mat[i] === TILE) {
            // 瓦不磨，按块记下来（离笔刷中心最近的那一格），下面统一算掀不掀
            const key = W.unitKey(i), o = tSeen.get(key);
            if (!o) tSeen.set(key, [i, q]); else if (q < o[1]) { o[0] = i; o[1] = q; }
            continue;
          }
          // 露在风里的程度：只磨迎风面，凹处少、凸处多
          // （地面不算遮挡：沙本来就是贴着地跳过来的）
          let ex = 0;
          for (let k = 0; k < 9; k++) {
            if (y + coneNy[k] < GY || den[i + coneN[k]] < 0.3) ex += y + coneFy[k] < GY || den[i + coneF[k]] < 0.3 ? coneW[k] : coneW[k] * 0.4;
          }
          if (ex <= 0) continue;
          let far = 0;
          for (let k = 0; k < 4; k++) if (y + ringY[k] < GY || den[i + ringO[k]] < 0.3) far++;
          ex = (ex / coneSum + 0.05) * EXN * (0.2 + 0.2 * far);
          // 再看上风远处有没有东西挡着（全挡住的就不磨，也不吹干）
          const sh = shadeCached(x, y, z);
          if (sh > 0.999) continue;
          if (sh > 0) ex *= 1 - sh;
          // 风化（只管显示）：露在风里多少就加多少，和下面磨掉多少无关
          if (timber[i]) ageAdd(i, x, y, z, AGE_WIND * I * (1 - q) * ex * dt, AGE_WIND_MAX);
          let s = timber[i] ? tw : loose[i] > 127 ? 7 : mat[i] ? MWIND[mat[i]] * wy : windSoft[hard[i]] * wy;
          s *= ex * Math.sqrt(ex);
          s *= 1 - 0.9 * wet[i];
          const bk = (burn[i] - 0.4) * 2.2;
          if (bk > 0) s *= 1 - 0.6 * (bk > 1 ? 1 : bk);
          const amt = KW * I * (1 - q) * s * hb * dt;
          const got = erode(i, x, y, z, amt);
          if (wet[i] > 0) wet[i] = Math.max(0, wet[i] - 0.5 * I * (1 - q) * dt);
          if (temp[i] > 0) temp[i] *= 1 - Math.min(1, 0.8 * dt);
          if (dustBudget > 0 && Math.random() < got * 6) {
            dustBudget--;
            // 扬起的土被风顺着墙面带走：去掉往墙里钻的那部分速度，起点挪到墙面外面（不穿墙进屋）
            let vx = wx * (60 + Math.random() * 60) + rnd() * 20, vy = 6 + Math.random() * 16, vz = wz * (60 + Math.random() * 60) + rnd() * 20;
            const lt = 1.2 + Math.random() * 1.6;
            W.sampleGrad(x + 0.5, y + 0.5, z + 0.5, g3);
            let gl = Math.hypot(g3[0], g3[1], g3[2]), nx = 0, ny = 0, nz = 0;
            if (gl > 1e-4) { nx = -g3[0] / gl; ny = -g3[1] / gl; nz = -g3[2] / gl; }
            const vn = vx * nx + vy * ny + vz * nz;
            if (vn < 0) { vx -= nx * vn; vy -= ny * vn; vz -= nz * vn; }
            P.spawn(K.DUST, x + 0.5 + nx * 1.5, y + 0.5 + ny * 1.5, z + 0.5 + nz * 1.5, vx + nx * 8, vy, vz + nz * 8, lt, 1.6 + Math.random() * 1.6, 3.5);
          }
        }
      }
    }
    W.growBox(wetBox, x0, y0, z0, x1, y1, z1);
    if (tSeen.size) { windTiles(tSeen, I, dt); tSeen.clear(); }
    if (TI.n) windRoof(r, dt);
    // 可见的风沙：顺着主风向，从上风处飘过来。起点落在土里、或者被上风的墙挡着（屋里）的不画
    // （寿命给 0，当拍就丢掉；随机数照样取，免得打乱别处的次序）
    windAcc += 220 * dt;
    while (windAcc >= 1) {
      windAcc -= 1;
      const back = 25 + Math.random() * 45, sp = 150 + Math.random() * 90;
      const sx = b.x + rnd() * r * 2.4 - wx * back, sy = Math.max(GY + 0.5, b.y + rnd() * r * 2.2), sz = b.z + rnd() * r * 2.4 - wz * back;
      const vy = rnd() * 10, life = 0.35 + Math.random() * 0.35;
      const vis = sy >= NY - 1 || (W.sample(sx, sy, sz) < 0.3 && !windBlocked(sx, sy, sz, -wx, -wz, 1));
      P.spawn(K.WIND, sx, sy, sz, wx * sp, vy, wz * sp, vis ? life : 0, 0.13 + Math.random() * 0.12, 0);
    }
  }

  // ------------------------------------------------------------ 火
  let flameAcc = 0, smokeAcc = 0, hq = 0, hshrink = 0;

  // 受热 / 急冷剥落：从表面崩掉一片透镜状的土
  function spallAt(x, y, z, scale) {
    W.sampleGrad(x + 0.5, y + 0.5, z + 0.5, g3);
    const gl = Math.hypot(g3[0], g3[1], g3[2]);
    if (gl < 1e-3) return;
    const nx = -g3[0] / gl, ny = -g3[1] / gl, nz = -g3[2] / gl;
    const R = (2.2 + Math.random() * 2.4) * (scale || 1), depth = 0.7 + Math.random() * 0.9;
    const cx = x + 0.5 + nx * (R - depth), cy = y + 0.5 + ny * (R - depth), cz = z + 0.5 + nz * (R - depth);
    const x0 = Math.max(2, Math.floor(cx - R)), x1 = Math.min(NX - 3, Math.ceil(cx + R));
    const y0 = Math.max(GY, Math.floor(cy - R)), y1 = Math.min(NY - 2, Math.ceil(cy + R));
    const z0 = Math.max(2, Math.floor(cz - R)), z1 = Math.min(NZ - 3, Math.ceil(cz + R));
    let removed = 0, bsum = 0;
    for (let zz = z0; zz <= z1; zz++)
      for (let yy = y0; yy <= y1; yy++)
        for (let xx = x0; xx <= x1; xx++) {
          const i = xx + NX * (yy + NY * zz);
          if (den[i] <= 0 || timber[i] || (mat[i] && !W.matBurns[mat[i]])) continue; // 砖烤不裂
          const dist = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy, zz + 0.5 - cz);
          if (dist >= R) continue;
          const got = erode(i, xx, yy, zz, den[i] * Math.min(1, R - dist));
          removed += got; bsum += got * burn[i];
        }
    if (removed <= 0) return;
    P.chips(x + 0.5 + nx, y + 0.5 + ny, z + 0.5 + nz, 3 + Math.min(10, removed * 0.5) | 0, nx * 45, ny * 45 + 12, nz * 45, 50);
    for (let k = 0; k < 4; k++) P.spawn(K.EMBER, x + 0.5 + nx, y + 0.5 + ny, z + 0.5 + nz, nx * 50 + rnd() * 60, 30 + rnd() * 60, nz * 50 + rnd() * 60, 0.3 + Math.random() * 0.5, 0.3, 0);
    P.dust(x + 0.5 + nx * 2, y + 0.5, z + 0.5 + nz * 2, 2, 2, 12, 2.5);
    W.deposit(x + 0.5 + nx * 3, y, z + 0.5 + nz * 3, removed * 0.85, 0, bsum / removed, 0);
    if (T.onSpall) T.onSpall(removed);
  }

  // 烟熏：烧着的木头冒出来的火舌和浓烟往上走，挨着的墙面（柱子旁边、过梁和椽子头的上方）和顶到的东西
  // （屋面泥的底面、洞口顶）都会被熏黑。热场只管固体里的导热，隔着空气熏不到，所以另外做：从烧着的那一格
  // 旁边的空气里往上放一缕烟，越往上越散（够得着的范围越宽）、越淡；够到的土面记一笔"烟"
  // （W.soot：只管显示，不动"灼"—— 那个量是算进墙体强度的）。
  // 每个地方有个上限（离火近的、正上方的最黑），朝着上限慢慢加：烧得久只是熏得匀，不会把整面墙涂黑。
  // 用自己的随机数：不打乱别处 Math.random 的次序
  const soot = W.soot, SOOT_H = 26, SOOT_F = new Float32Array(12);
  for (let d = 1; d < 12; d++) SOOT_F[d] = 1 / (1 + 0.22 * (d - 1)); // 隔着 d 格空气还剩几成
  const SOOT_D = [1, -1, SZ, -SZ], SOOT_DX = [1, -1, 0, 0], SOOT_DZ = [0, 0, 1, -1];
  let sootSeed = 12345;
  const srnd = () => ((sootSeed = (Math.imul(sootSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216 - 0.5; // -0.5..0.5
  function stain(i, x, y, z, tgt) {
    if (timber[i] || loose[i] > 127) return;
    const s0 = soot[i];
    if (tgt <= s0) return;
    const s1 = s0 + 1 + (tgt - s0) * 0.07;
    soot[i] = s1 > tgt ? tgt : s1;
    W.markT(x, y, z, x, y, z);
  }
  // 火舌燎着砖面（砖烧不焦）：表面那一格熏黑，离火点越近熏得越黑、越快。不到一个刻度的零头按格子号和步数的哈希进位
  // （不用 Math.random：不打乱别处的随机数次序）
  let bsTick = 0;
  function brickSoot(i, x, y, z, hI, dt) {
    const s0 = soot[i], tgt = 255 * Math.min(1, 1.8 * hI);
    if (tgt <= s0) return;
    let inc = (tgt - s0) * 0.5 * hI * dt;
    if (inc < 1) inc = A.ihash(i, bsTick, 913) < inc ? 1 : 0;
    if (!inc) return;
    soot[i] = Math.min(tgt, s0 + inc) | 0;
    W.markT(x, y, z, x, y, z);
  }
  function sootFrom(i, x, y, z) {
    let px = x + 0.5, pz = z + 0.5, s = 1;
    if (den[i + SY] >= 0.3) {
      // 上面挡着：烟从侧面出来。只有底下是空的（梁底、过梁底）就不管了
      const r = ((srnd() + 0.5) * 4) | 0;
      let k = 0;
      for (; k < 4; k++) { const d = (r + k) & 3; if (den[i + SOOT_D[d]] < 0.3) { px += SOOT_DX[d]; pz += SOOT_DZ[d]; break; } }
      if (k === 4) return;
      s = 0;
    }
    const dx = srnd() * 0.5, dz = srnd() * 0.5;
    const Rf = TI.n ? W.roof : null;
    for (; s <= SOOT_H; s++, px += dx, pz += dz) {
      const yy = y + s;
      if (yy >= NY - 2) break;
      const xi = Math.floor(px), zi = Math.floor(pz);
      if (xi < 12 || xi >= NX - 12 || zi < 12 || zi >= NZ - 12) break;
      const c = xi + NX * (yy + NY * zi), k = 255 * (1 - s / (SOOT_H + 4));
      // 瓦不是体素，烟往上走碰不着它：走到瓦底那一层（椽子顶面）时，头顶盖着瓦就熏这一处的瓦底、到此为止；
      // 没盖着（洞口、缺瓦的地方）烟就从这里冒出去，熏洞口一圈的瓦面（tilemarks.js）
      if (Rf && Rf.inside(px, pz) && yy + 1 >= Rf.under(pz)) {
        if (TI.covAt(px, pz)) TI.plumeUnder(px, yy + 1, pz, k / 255);
        else TI.plumeVent(px, yy + 1, pz, k / 255);
        break;
      }
      if (den[c] >= 0.3) {
        // 顶到东西了：烟在它底下铺开一小片
        stain(c, xi, yy, zi, k);
        if (den[c + SY] >= 0.3) stain(c + SY, xi, yy + 1, zi, k);
        for (let q = 0; q < 4; q++)
          for (let d = 1; d <= 3; d++) {
            const j = c + d * SOOT_D[q];
            if (den[j] < 0.3) break;
            const t = k * SOOT_F[d + 1], jx = xi + d * SOOT_DX[q], jz = zi + d * SOOT_DZ[q];
            stain(j, jx, yy, jz, t);
            if (den[j + SY] >= 0.3) stain(j + SY, jx, yy + 1, jz, t);
          }
        break;
      }
      // 旁边的墙面：表面那一格和它后面一格（着色时是在表面往里一点的地方取值）
      const reach = 2 + (s >> 2);
      for (let q = 0; q < 4; q++) {
        const st = SOOT_D[q];
        for (let d = 1; d <= reach; d++) {
          const j = c + d * st;
          if (den[j] < 0.3) continue;
          const t = k * SOOT_F[d], jx = xi + d * SOOT_DX[q], jz = zi + d * SOOT_DZ[q];
          stain(j, jx, yy, jz, t);
          if (den[j + st] >= 0.3) stain(j + st, jx + SOOT_DX[q], yy, jz + SOOT_DZ[q], t);
          break;
        }
      }
    }
  }

  function applyFire(dt) {
    const b = brush, r = b.r * 1.15, UP = 1.9;
    bsTick++;
    const I = A.clamp(40 / (r * r), 0.12, 1.6) * T.power;
    const x0 = Math.max(2, Math.floor(b.x - r)), x1 = Math.min(NX - 3, Math.ceil(b.x + r));
    const y0 = Math.max(GY, Math.floor(b.y - r)), y1 = Math.min(NY - 2, Math.ceil(b.y + r * UP));
    const z0 = Math.max(2, Math.floor(b.z - r)), z1 = Math.min(NZ - 3, Math.ceil(b.z + r));
    const ir2 = 1 / (r * r);
    for (let z = z0; z <= z1; z++) {
      const dz = z + 0.5 - b.z;
      for (let y = y0; y <= y1; y++) {
        let dy = y + 0.5 - b.y;
        if (dy > 0) dy /= UP; // 火舌往上舔
        let i = x0 + NX * (y + NY * z);
        for (let x = x0; x <= x1; x++, i++) {
          if (den[i] < 0.05) continue;
          const dx = x + 0.5 - b.x, q = (dx * dx + dy * dy + dz * dz) * ir2;
          if (q >= 1) continue;
          if (den[i + 1] < 0.3 || den[i - 1] < 0.3 || den[i + SY] < 0.3 || den[i - SY] < 0.3 || den[i + SZ] < 0.3 || den[i - SZ] < 0.3) {
            // 隔着铺着的瓦烤不着（火点在瓦面上，底下的椽子、墙顶不受热；从屋里烧照旧）
            if (TI.n && TI.segCover(b.x + b.nx * 0.5, b.y + b.ny * 0.5, b.z + b.nz * 0.5, x + 0.5, y + 0.5, z + 0.5)) continue;
            temp[i] = Math.min(1, temp[i] + 1.3 * I * (1 - q) * dt);
            if (mat[i] && !W.matBurns[mat[i]]) brickSoot(i, x, y, z, I * (1 - q), dt); // 砖烤不焦，火舌燎过只熏黑
          }
        }
      }
    }
    W.growBox(hotBox, x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
    // 瓦上的痕迹（tilemarks.js）、掉下来的砖团朝着火的那几面（bricks.js）：都按火点、半径、火力自己算一片不规则的火场
    if (TI.burnFire) TI.burnFire(b.x, b.y, b.z, r, I, dt);
    if (A.bricks && A.bricks.burnFire) A.bricks.burnFire(b.x, b.y, b.z, r, I, dt);
    // 火焰粒子：贴着表面往上窜
    const sc = Math.sqrt(r / 7);
    flameAcc += 300 * dt;
    while (flameAcc >= 1) {
      flameAcc -= 1;
      const ox = rnd() * 2 * r, oy = (Math.random() * 1.6 - 0.5) * r, oz = rnd() * 2 * r;
      const sx = b.x + ox - b.dx * 14, sy = b.y + oy - b.dy * 14, sz = b.z + oz - b.dz * 14;
      if (!W.raycast(sx, sy, sz, b.dx, b.dy, b.dz, 34, hit)) continue;
      const life = 0.25 + Math.random() * 0.45, s = (0.9 + Math.random() * 1.5) * sc;
      P.spawn(K.FLAME, hit.x + hit.nx * 1.0, hit.y + hit.ny * 1.0, hit.z + hit.nz * 1.0, hit.nx * 7 + rnd() * 12, 16 + Math.random() * 30, hit.nz * 7 + rnd() * 12, life, s, (-s / life) * 0.75);
      if (Math.random() < 0.05) P.spawn(K.EMBER, hit.x + hit.nx, hit.y + hit.ny, hit.z + hit.nz, hit.nx * 30 + rnd() * 50, 50 + Math.random() * 70, hit.nz * 30 + rnd() * 50, 0.6 + Math.random() * 0.9, 0.26, 0);
    }
    smokeAcc += 16 * dt;
    while (smokeAcc >= 1) {
      smokeAcc -= 1;
      P.spawn(K.SMOKE, b.x + b.nx * 3 + rnd() * r * 1.4, b.y + r * (0.8 + Math.random()), b.z + b.nz * 3 + rnd() * r * 1.4, rnd() * 8, 24, rnd() * 8, 2 + Math.random() * 2, 3.5 * sc, 4.5);
    }
    T.fireA[0] = b.x + b.nx * 5; T.fireA[1] = b.y + b.ny * 5 + 2; T.fireA[2] = b.z + b.nz * 5;
    T.fireTarget = 0.85 + Math.random() * 0.4;
  }

  // 热场：导热、散热、烧木头、烘干、烧结、剥落。每帧处理包围盒的一半
  function stepHeat(dt) {
    const b = hotBox;
    if (b.x1 < b.x0) { T.fireB[3] *= 0.9; return; }
    const x0 = Math.max(1, b.x0), x1 = Math.min(NX - 2, b.x1);
    const y0 = Math.max(GY, b.y0), y1 = Math.min(NY - 2, b.y1);
    const z0 = Math.max(1, b.z0), z1 = Math.min(NZ - 2, b.z1);
    hq ^= 1;
    const nz = z1 - z0 + 1, za = z0 + ((nz * hq) >> 1), zb = z0 + ((nz * (hq + 1)) >> 1) - 1;
    const h = dt * 2, KAPPA = 1.5;
    let fx = 0, fy = 0, fz = 0, fn = 0, grow = false;
    for (let z = za; z <= zb; z++)
      for (let y = y0; y <= y1; y++) {
        let i = x0 + NX * (y + NY * z);
        for (let x = x0; x <= x1; x++, i++) {
          const d = den[i], t = temp[i];
          if (d < 0.05) { if (t > 0) temp[i] = 0; continue; }
          let s = 0, n = 0, air = 0, j;
          j = i + 1; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          j = i - 1; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          j = i + SY; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          j = i - SY; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          j = i + SZ; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          j = i - SZ; if (den[j] >= 0.05) { s += temp[j]; n++; } else air++;
          if (t < 0.004 && s < 0.004) continue;
          let nt = t;
          if (n) nt += KAPPA * h * (s / n - t);
          nt -= (air ? 0.34 : 0.03) * t * h;
          if (timber[i]) {
            if (t > 0.3) {
              // 木头着了：自己放热，一直烧到没有
              const ndn = d - (air ? 0.3 : 0.085) * h * (0.5 + t);
              nt += (air ? 1.3 : 0.55) * h;
              if (nt > 0.9) nt = 0.9;
              burn[i] = Math.min(1, burn[i] + 0.6 * h);
              fx += x; fy += y; fz += z; fn++;
              // 火沿着木头蔓延：烧着的一格把相邻的木头直接燎着
              j = i + 1; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              j = i - 1; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              j = i + SY; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              j = i - SY; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              j = i + SZ; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              j = i - SZ; if (timber[j] && temp[j] < 0.4) temp[j] += 0.8 * h;
              if (ndn < 0.06) {
                W.clearVox(i); temp[i] = 0;
                W.touch(x, y, z); W.wakeAround(x, y, z);
                P.spawn(K.SMOKE, x + 0.5, y + 0.5, z + 0.5, rnd() * 6, 12, rnd() * 6, 1.5, 1.8, 3);
                continue;
              }
              den[i] = ndn;
              W.touch(x, y, z);
              if (air && srnd() + 0.5 < 1.6 * h) sootFrom(i, x, y, z);
              if (air && Math.random() < 1.1 * h) {
                const life = 0.25 + Math.random() * 0.45, sz = 0.9 + Math.random() * 1.3;
                P.spawn(K.FLAME, x + 0.5 + rnd(), y + 0.8, z + 0.5 + rnd(), rnd() * 8, 14 + Math.random() * 24, rnd() * 8, life, sz, (-sz / life) * 0.75);
                if (Math.random() < 0.05) P.spawn(K.SMOKE, x + 0.5, y + 4, z + 0.5, rnd() * 6, 22, rnd() * 6, 2 + Math.random() * 1.5, 2.4, 4);
                if (Math.random() < 0.04) P.spawn(K.EMBER, x + 0.5, y + 1, z + 0.5, rnd() * 40, 40 + Math.random() * 50, rnd() * 40, 0.7 + Math.random(), 0.24, 0);
              }
              if (x <= x0 + 1 || x >= x1 - 1 || y >= y1 - 1 || z <= z0 + 1 || z >= z1 - 1) grow = true;
            } else if (t > 0.16) {
              const nb = Math.min(1, burn[i] + 0.3 * h * t);
              if (nb !== burn[i]) { burn[i] = nb; W.touch(x, y, z); }
            }
          } else {
            const bk = mat[i] && !W.matBurns[mat[i]]; // 砖：烧不焦、不烧结、不爆裂，只会被烟熏黑
            if (t > 0.14 && !bk) {
              const nb = Math.min(1, burn[i] + (t - 0.14) * 0.2 * h);
              if (nb - burn[i] > 0.0005) { burn[i] = nb; W.touch(x, y, z); }
            }
            if (wet[i] > 0.004 && t > 0.1) {
              wet[i] = Math.max(0, wet[i] - 2 * t * h);
              W.touch(x, y, z);
              if (air && Math.random() < 0.25 * h) P.spawn(K.STEAM, x + 0.5, y + 0.5, z + 0.5, rnd() * 8, 12, rnd() * 8, 0.8 + Math.random(), 1.8, 4.5);
            }
            if (air && t > 0.42 && loose[i] < 128 && !bk) {
              const p = SPALL * h * t * t * (1 + 4 * wet[i]) * (1 - 0.65 * burn[i]);
              if (Math.random() < p) spallAt(x, y, z, 1);
            }
          }
          temp[i] = nt < 0.003 ? 0 : nt;
        }
      }
    W.markT(x0, y0, za, x1, y1, zb);
    if (grow) W.growBox(b, b.x0 - 2, b.y0 - 2, b.z0 - 2, b.x1 + 2, b.y1 + 2, b.z1 + 2);
    if (fn > 0) {
      const k = 0.2;
      T.fireB[0] += (fx / fn + 0.5 - T.fireB[0]) * (T.fireB[3] < 0.05 ? 1 : k);
      T.fireB[1] += (fy / fn + 3 - T.fireB[1]) * (T.fireB[3] < 0.05 ? 1 : k);
      T.fireB[2] += (fz / fn + 0.5 - T.fireB[2]) * (T.fireB[3] < 0.05 ? 1 : k);
      T.fireB[3] += (Math.min(1.1, 0.25 + fn / 160) * (0.8 + Math.random() * 0.4) - T.fireB[3]) * 0.3;
      T.burning = fn;
    } else if (hq === 0) { T.fireB[3] *= 0.85; T.burning = 0; }
    if (++hshrink >= 80) {
      hshrink = 0;
      W.resetBox(b);
      for (let z = z0; z <= z1; z++)
        for (let y = y0; y <= y1; y++) {
          let i = x0 + NX * (y + NY * z);
          for (let x = x0; x <= x1; x++, i++) if (temp[i] > 0.004) W.growBox(b, x - 1, y - 1, z - 1, x + 1, y + 1, z + 1);
        }
      if (b.x1 < b.x0) W.markT(x0, y0, z0, x1, y1, z1);
    }
  }

  // ------------------------------------------------------------ 调度
  T.fireTarget = 0;
  T.burning = 0;
  T.step = function (dt) {
    T.fireTarget = 0;
    const on = T.active && brush.hit;
    if (liftOn.length && !(on && T.mode === 'wind')) { for (const i of liftOn) wLiftT[i] = 0; liftOn.length = 0; } // 风停了：托着的劲也没了
    if (on) {
      if (T.mode === 'water') applyWater(dt);
      else if (T.mode === 'wind') applyWind(dt);
      else if (T.mode === 'fire') applyFire(dt);
    }
    T.fireA[3] += (T.fireTarget - T.fireA[3]) * Math.min(1, dt * 14);
    stepDroplets(dt);
    stepWet(dt);
    stepHeat(dt);
    if (TI.marksHeat) TI.marksHeat(dt, hotBox); // 烧着的木头烤瓦（tilemarks.js）
    checkPops();
    checkTiles();
    flushAge(dt);
    T.busy = on || nd > 0 || hotBox.x1 >= hotBox.x0 ? 1 : 0;
  };

  T.reset = function () {
    nd = 0; wacc = 0; sedPool = 0; sootSeed = 12345; bsTick = 0;
    popCand.clear(); jointSeed = 777; popTick = 0; T.popStats.checked = 0; T.popStats.popped = 0;
    tileLift.clear(); tileTick = 0; tileSeed = 4242; T.tileStats.stripped = 0; T.tileStats.hung = 0;
    wLiftT.fill(0); liftOn.length = 0;
    wAcc.fill(0); wLast.fill(0); wPush.fill(0); shS.fill(0); wTopo = -1; windT = 0; windN = 0; wSeed = 9091;
    T.windTiles.lifted = 0; T.windTiles.pushed = 0; T.windTiles.log.length = 0; T.windTiles.ms = 0;
    W.resetBox(wetBox); W.resetBox(hotBox);
    ageSeed = 2468; ageAcc = 0; W.resetBox(ageBox);
    T.fireA[3] = 0; T.fireB[3] = 0; T.burning = 0;
    // 分片轮着算的游标、攒着没用完的零头也要清：渗水每帧只算包围盒的四分之一（wq）、受热每帧算一半（hq），
    // 不清的话重置以后从上一局停下的那一片接着轮，同样的雨、同样的火每次结果都不一样
    wq = 0; wshrink = 0; hq = 0; hshrink = 0; windAcc = 0; flameAcc = 0; smokeAcc = 0; shBudget = 0;
  };
})(window.A);
