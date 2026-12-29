// 脱落的东西。两类：
//   · 土块：先作为刚体整体翻倒 / 下落，碰到东西的部分就地碎成松散土。
//   · 木构件（梁、柱、椽子、过梁）：木头摔不碎。各自作为带转动惯量的刚体下落，和地面、残墙、散土堆以及彼此
//     碰撞、摩擦，滚到停稳以后再"写回"体素网格 —— 成为躺在地上的木头（还能烧；底下被掏空了还会再掉）。
// 每块带一份自己的小体积（密度 / 湿 / 灼 / 木），渲染时和墙体走同一套等值面步进，
// 所以"从墙上脱开"的那一刻外观不变。
(function (A) {
  'use strict';
  const C = A.cfg, W = A.world, P = A.particles;
  const GY = W.GY, NX = W.NX, NY = W.NY, NZ = W.NZ, G = C.G;
  const SY = NX, SZ = NX * NY;
  const MAXF = 96, XFS = 20, PAD = 2;
  // 木构件的体积比木头自己大一圈：压在它上面的那层土就记在这一圈里，跟着它一起掉（见 stickSoil）。上面留 BPAD 格，两侧留 SPAD 格，底下照旧
  const BPAD = 10, SPAD = 4;
  const TMIN = W.FALLEN - 2; // 木材字节的下限
  const MINB = 20; // 不到这么多体素的木渣不单独成刚体，跟着土一起碎
  const D = (A.debris = { MAXF, XFS });

  D.xf = new Float32Array(MAXF * XFS); // 每块：pos | quat | rest | bmin | bsize
  D.frags = []; // 全部（渲染器照这个画）
  D.bodies = []; // 其中的木构件刚体
  D.wait = []; // 没抢到空位的木构件，等有空位再放出来
  D.trash = []; // 等渲染器销毁的 GPU 贴图
  D.instCount = 0; // 仅用于调试显示：在空中的体素数
  D.shake = 0; // 给镜头的震动量
  D.onImpact = null;
  const slotUsed = new Uint8Array(MAXF);
  function takeSlot() {
    for (let s = 0; s < MAXF; s++) if (!slotUsed[s]) { slotUsed[s] = 1; return s; }
    return -1;
  }

  function retire(f) {
    if (f.gpu) { D.trash.push(f.gpu); f.gpu = null; }
    slotUsed[f.slot] = 0;
    D.instCount -= f.n;
  }

  D.baked = { n: 0, vox: 0, src: 0, empty: 0, soil: 0, crust: 0 };
  D.reset = function () {
    D.baked.n = D.baked.vox = D.baked.src = D.baked.empty = D.baked.soil = D.baked.crust = 0;
    brkSeed = 9091; D.shards = 0; D.whole = 0;
    for (const f of D.frags) retire(f);
    D.frags.length = 0;
    D.bodies.length = 0;
    D.wait.length = 0;
    D.instCount = 0;
    slotUsed.fill(0);
    D.shake = 0;
    D.abDirty = true;
    if (A.bricks) A.bricks.reset();
  };

  // 没有空位时，直接原地化成松散土（砖不碎：一块块原样落到底下）
  function dumpLoose(ex) {
    for (let k = 0; k < ex.n; k++) {
      if (ex.mt && ex.mt[k] && !W.matCrumbles[ex.mt[k]]) continue;
      W.deposit(ex.pos[k * 3], ex.pos[k * 3 + 1], ex.pos[k * 3 + 2], ex.dd[k], ex.at[k * 4] / 255, ex.at[k * 4 + 1] / 255, 0);
    }
    if (!ex.mt) return;
    // 砖：就地按缝分团，成刚体往下掉（见 bricks.js）
    const BK = A.bricks && A.bricks.on ? A.bricks : null;
    if (BK) {
      const gr = BK.group(ex, unitKeyEx), ks = [];
      if (gr) { ex.bnb = gr.nb; ex.bmo = gr.mo; for (let k = 0; k < ex.n; k++) if (ex.mt[k] === 1) ks.push(k); }
      if (ks.length) BK.direct(ex, ks, gr.gid);
    }
    const groups = new Map();
    for (let k = 0; k < ex.n; k++) {
      const m = ex.mt[k];
      if (!m || W.matCrumbles[m] || (BK && m === 1)) continue;
      const key = unitKeyEx(ex, k);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(k);
    }
    for (const g of groups.values()) {
      const n = g.length, px = new Int32Array(n), py = new Int32Array(n), pz = new Int32Array(n), dd = new Float32Array(n), wt = new Uint8Array(n), bn = new Uint8Array(n);
      for (let q = 0; q < n; q++) {
        const k = g[q];
        px[q] = Math.floor(ex.pos[k * 3]); py[q] = Math.floor(ex.pos[k * 3 + 1]); pz[q] = Math.floor(ex.pos[k * 3 + 2]);
        dd[q] = ex.dd[k]; wt[q] = ex.at[k * 4]; bn[q] = ex.at[k * 4 + 1];
      }
      W.placeUnit(px, py, pz, dd, wt, bn, n, ex.mt[g[0]]);
    }
  }

  // ---------------------------------------------------------------- 砖：一块一块的
  // 脱落的一团里，砖格子按"哪一块砖"分组（原位的按排布，落地的散砖按 tid —— 抠出来时记在 at 的第三格）
  const _kb = [0, 0, 0, 0, 0, 0];
  function unitKeyEx(ex, k) {
    const t = ex.at[k * 4 + 2];
    if (t) return -t;
    const M = W.MAT[ex.mt[k]];
    return M ? M.box(Math.floor(ex.pos[k * 3]), Math.floor(ex.pos[k * 3 + 1]), Math.floor(ex.pos[k * 3 + 2]), _kb) : -1e6 - k;
  }

  // 结构分析里"本该散成浮土"的砖、风雨掏空了灰缝的砖：按块从墙上取下来，作为一个小碎块掉下去（落地还是砖）。
  // 往砖露在外面的那一侧推一下，免得它原地落回自己的窝里
  const ubuf = new Int32Array(512);
  D.popBricks = function () {
    if (W.popQ.length) popUnits(W.popQ, 1, null);
  };
  // 被风掀起来的瓦：W.stripQ 里每 4 个数一块 [格子, vx, vy, vz]，各自成一个碎块，按给的速度往下风飞
  D.stripTiles = function () {
    const q = W.stripQ;
    if (!q.length) return;
    const one = [0];
    for (let a = 0; a < q.length; a += 4) { one[0] = q[a]; popUnits(one, 1, [q[a + 1], q[a + 2], q[a + 3]]); }
    q.length = 0;
  };
  // q 里每 step 个数的第一个是一块里的某一格；v0：给定的初速度（没有就往露在外面的一侧推一下）
  function popUnits(q, step, v0) {
    const seen = new Set(), units = [];
    let tot = 0;
    for (let a = 0; a < q.length; a += step) {
      const i = q[a];
      if (!W.mat[i]) continue;
      const key = W.unitKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      const n = W.unitVox(i, ubuf);
      if (!n) continue;
      units.push(Array.from(ubuf.subarray(0, n)));
      tot += n;
    }
    if (!v0) q.length = 0;
    if (!tot) return;
    const den = W.den, loose = W.loose, mat = W.mat, tid = W.tid, NXY = NX * NY;
    const pos = new Float32Array(tot * 3), dd = new Float32Array(tot), at = new Uint8Array(tot * 4), cl = new Int32Array(tot), mt = new Uint8Array(tot);
    let m = 0, x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1, y1 = -1, z1 = -1, ox = 0, oz = 0;
    for (let u = 0; u < units.length; u++) {
      const list = units[u];
      for (const i of list) {
        const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / NXY) | 0;
        pos[m * 3] = x + 0.5; pos[m * 3 + 1] = y + 0.5; pos[m * 3 + 2] = z + 0.5;
        dd[m] = (den[i] * (255 - loose[i])) / 255;
        at[m * 4] = Math.min(255, W.wet[i] * 255); at[m * 4 + 1] = W.burnByte(i); at[m * 4 + 2] = tid[i]; at[m * 4 + 3] = 0;
        cl[m] = u; mt[m] = mat[i];
        m++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      // 往哪边推：四个水平方向里，砖的这一侧挨着空气最多的那个
      const fr = [0, 0, 0, 0];
      for (const i of list) {
        if (den[i + 1] < 0.5) fr[0]++; if (den[i - 1] < 0.5) fr[1]++;
        if (den[i + SZ] < 0.5) fr[2]++; if (den[i - SZ] < 0.5) fr[3]++;
      }
      let b = 0;
      for (let d = 1; d < 4; d++) if (fr[d] > fr[b]) b = d;
      if (fr[b] > 0) { ox += b === 0 ? 1 : b === 1 ? -1 : 0; oz += b === 2 ? 1 : b === 3 ? -1 : 0; }
    }
    for (let u = 0; u < units.length; u++)
      for (const i of units[u]) {
        const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / NXY) | 0;
        W.clearVox(i);
        W.touch(x, y, z);
        W.wakeAround(x, y, z);
      }
    W.mark(x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
    W.growBox(W.dirtyT, x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
    const ol = Math.hypot(ox, oz) || 1;
    const ex = { n: tot, pos, dd, at, cl, mt, nc: units.length, mode: 'free', why: v0 ? 'tile' : 'brick', v0: v0 || [(ox / ol) * 16, 7, (oz / ol) * 16] };
    D.spawn(ex);
    D.popped += units.length;
  }
  D.popped = 0;

  // ---------------------------------------------------------------- 木构件：从一堆体素里认出一根根木头
  // 同一种木材字节、同一个编号、面相邻的木头体素算一根。返回 { id[k] = 第几根 / -1, list: [{ idx, tb, tid }] }
  const vkey = (x, y, z) => x + 1024 * (y + 1024 * z);
  function splitTimber(ex) {
    const n = ex.n, at = ex.at, pos = ex.pos;
    let nt = 0;
    for (let k = 0; k < n; k++) if (at[k * 4 + 3] >= TMIN) nt++;
    if (nt < MINB) return null;
    const map = new Map();
    for (let k = 0; k < n; k++) if (at[k * 4 + 3] >= TMIN) map.set(vkey(pos[k * 3] | 0, pos[k * 3 + 1] | 0, pos[k * 3 + 2] | 0), k);
    const id = new Int32Array(n).fill(-1), list = [], stack = [];
    const OFF = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
    for (let k0 = 0; k0 < n; k0++) {
      if (at[k0 * 4 + 3] < TMIN || id[k0] !== -1) continue;
      const tb = at[k0 * 4 + 3], td = at[k0 * 4 + 2], idx = [k0];
      id[k0] = -2;
      stack.push(k0);
      while (stack.length) {
        const a = stack.pop(), x = pos[a * 3] | 0, y = pos[a * 3 + 1] | 0, z = pos[a * 3 + 2] | 0;
        for (let q = 0; q < 18; q += 3) {
          const b = map.get(vkey(x + OFF[q], y + OFF[q + 1], z + OFF[q + 2]));
          if (b === undefined || id[b] !== -1 || at[b * 4 + 3] !== tb || at[b * 4 + 2] !== td) continue;
          id[b] = -2;
          idx.push(b);
          stack.push(b);
        }
      }
      if (idx.length < MINB) continue; // 木渣：留给土块
      for (let q = 0; q < idx.length; q++) id[idx[q]] = list.length;
      list.push({ idx, tb, tid: td, released: false });
    }
    if (!list.length) return null;
    for (let k = 0; k < n; k++) if (id[k] === -2) id[k] = -1;
    return { id, list };
  }

  // 去掉已经另立门户的木构件，剩下的土
  function withoutMembers(ex, id) {
    let n = 0;
    for (let k = 0; k < ex.n; k++) if (id[k] < 0) n++;
    if (!n) return null;
    const pos = new Float32Array(n * 3), dd = new Float32Array(n), at = new Uint8Array(n * 4), cl = new Int32Array(n), mt = ex.mt ? new Uint8Array(n) : null;
    const ag = ex.ag ? new Uint8Array(n) : null;
    for (let k = 0, m = 0; k < ex.n; k++) {
      if (id[k] >= 0) continue;
      pos[m * 3] = ex.pos[k * 3]; pos[m * 3 + 1] = ex.pos[k * 3 + 1]; pos[m * 3 + 2] = ex.pos[k * 3 + 2];
      dd[m] = ex.dd[k];
      at[m * 4] = ex.at[k * 4]; at[m * 4 + 1] = ex.at[k * 4 + 1]; at[m * 4 + 2] = ex.at[k * 4 + 2]; at[m * 4 + 3] = ex.at[k * 4 + 3];
      if (mt) mt[m] = ex.mt[k];
      if (ag) ag[m] = ex.ag[k];
      cl[m++] = ex.cl[k];
    }
    return Object.assign({}, ex, { n, pos, dd, at, cl, mt, ag });
  }

  // 木头的风化（只管显示）跟着走：坠落块、刚体的第二张体积里木头那几格的 a 通道（砖、瓦才用 a 记灰缝 / 散砖，木头上空着）。
  // 折断的断口是新木头：挨着（或隔一格挨着）还留在网格里的木头（另一半）的那几格不带风化
  const BE = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
  function brokenEnd(x, y, z) {
    const den = W.den, timber = W.timber;
    for (let q = 0; q < 18; q += 3) {
      for (let s = 1; s <= 2; s++) {
        const xx = x + BE[q] * s, yy = y + BE[q + 1] * s, zz = z + BE[q + 2] * s;
        if (xx < 0 || xx >= NX || yy < 0 || yy >= NY || zz < 0 || zz >= NZ) break;
        const j = xx + NX * (yy + NY * zz);
        if (den[j] >= 0.5) { if (timber[j]) return true; break; }
      }
    }
    return false;
  }
  function ageOf(ex, k) {
    if (!ex.ag || !ex.ag[k]) return 0;
    return brokenEnd(Math.floor(ex.pos[k * 3]), Math.floor(ex.pos[k * 3 + 1]), Math.floor(ex.pos[k * 3 + 2])) ? 0 : ex.ag[k];
  }

  function bodyFromEx(ex, m) {
    const idx = m.idx, n = idx.length, temp = W.temp;
    const rp = new Float32Array(n * 3), a = new Float32Array(n), wt = new Uint8Array(n), bn = new Uint8Array(n), tp = new Uint8Array(n), ag = new Uint8Array(n);
    for (let q = 0; q < n; q++) {
      const k = idx[q], x = ex.pos[k * 3], y = ex.pos[k * 3 + 1], z = ex.pos[k * 3 + 2];
      rp[q * 3] = x; rp[q * 3 + 1] = y; rp[q * 3 + 2] = z;
      a[q] = ex.dd[k]; wt[q] = ex.at[k * 4]; bn[q] = ex.at[k * 4 + 1]; ag[q] = ageOf(ex, k);
      // 抠出来的那一下温度场还没清，顺手带上：烧着的梁落了地接着烧
      tp[q] = Math.min(255, temp[(x | 0) + NX * ((y | 0) + NY * (z | 0))] * 255);
    }
    return mkBody({ n, rp, a, wt, bn, tp, ag, tb: m.tb, q: [0, 0, 0, 1], org: null, v: [0, 0, 0], w: [0, 0, 0] });
  }

  // 原本就压在横木上面的那层土（椽子、梁上的屋面泥，过梁上头的那一截墙）：粘着底下的木头一起掉。
  // 草泥是铺在椽子上的一整层（底下还垫着席箔），塌下来也是盖在木头上面 —— 土块自己只和网格相碰，不管的话它会穿过椽子先落地，
  // 木头反倒浮在土堆顶上。做法：把木头正上方（两侧各宽出 SIDE，往上 BPAD - 2 格）的土记进木头自己的体积里（留的那圈空），
  // 落定时一部分照原样写成结块的泥壳、其余散成土盖在上面（见 bake）。
  // 土有两个来处：同一次脱落里的（ex，id[k] 改成非负，剩下的土块里就没有它了），
  // 和上一回落定时盖在这根木头上的泥壳（W.CRUST，还在网格里 —— 屋架单元只切走了木头，泥壳它是不管的）。
  // 立着的柱子不管：柱顶上压的是梁
  const SIDE = SPAD - 2;
  function stickSoil(ex, id, bodies) {
    const list = bodies.filter((b) => b.ax !== 1);
    if (!list.length) return;
    const UP = BPAD - 2;
    for (const b of list) {
      // 每一列上这根木头最高到哪一格（体积里的坐标）；它旁边 SIDE 格以内没有木头的列，按邻居里最高的算
      const vw = b.vw, vh = b.vh, vd = b.vd, vol = b.vol, raw = new Int16Array(vw * vd).fill(-1), top = (b.top = new Int16Array(vw * vd));
      for (let iz = 0; iz < vd; iz++)
        for (let ix = 0; ix < vw; ix++)
          for (let iy = vh - 1; iy >= 0; iy--) if (vol[(ix + vw * (iy + vh * iz)) * 4 + 3]) { raw[ix + vw * iz] = iy; break; }
      for (let iz = 0; iz < vd; iz++)
        for (let ix = 0; ix < vw; ix++) {
          let t = raw[ix + vw * iz];
          if (t < 0)
            for (let dz = -SIDE; dz <= SIDE; dz++) {
              const z = iz + dz;
              if (z < 0 || z >= vd) continue;
              for (let dx = -SIDE; dx <= SIDE; dx++) { const x = ix + dx; if (x >= 0 && x < vw && raw[x + vw * z] > t) t = raw[x + vw * z]; }
            }
          top[ix + vw * iz] = t;
        }
    }
    const pos = ex.pos, dd = ex.dd, at = ex.at;
    for (let k = 0; k < ex.n; k++) {
      // 砖不当作驮着的土；瓦（rides）是铺在泥上的，跟着一起走，落定时整块放回去（见 bake）
      const mk = ex.mt ? ex.mt[k] : 0;
      if (id[k] >= 0 || !(dd[k] > 0.02) || (mk && !W.matRides[mk])) continue;
      const x = Math.floor(pos[k * 3]), y = Math.floor(pos[k * 3 + 1]), z = Math.floor(pos[k * 3 + 2]);
      // 几根木头叠着（椽子压在檩上）：土归离它最近的、在它正下方的那根（顶面最高的），不然椽子上的泥会记到底下的檩上，
      // 落地时檩把泥垫在下面、椽子反倒躺在最上面。一样高的取先找到的那根
      let bq = -1, bi = 0, bt = -1e9;
      for (let q = 0; q < list.length; q++) {
        const b = list[q], ix = x - b.bmin[0], iy = y - b.bmin[1], iz = z - b.bmin[2];
        if (ix < 1 || iy < 1 || iz < 1 || ix >= b.vw - 1 || iy >= b.vh - 1 || iz >= b.vd - 1) continue;
        const t = b.top[ix + b.vw * iz];
        if (t < 0 || iy < t || iy > t + UP) continue;
        const i = (ix + b.vw * (iy + b.vh * iz)) * 4;
        if (b.vol[i + 3] || b.vol[i]) continue;
        if (t + b.bmin[1] > bt) { bt = t + b.bmin[1]; bq = q; bi = i; }
      }
      if (bq >= 0) {
        const b = list[bq], i = bi;
        const a = Math.min(255, Math.round(dd[k] * 255));
        b.vol[i] = a; b.vol[i + 1] = at[k * 4]; b.vol[i + 2] = at[k * 4 + 1];
        b.cargo += a;
        if (mk) {
          // 驮着的瓦：记下它是哪一块（原位的按排布，落地的按 tid），第二张体积里标成瓦（画出来是瓦）
          if (!b.tcar) b.tcar = new Map();
          b.tcar.set(i, [unitKeyEx(ex, k), mk]);
          b.vol2[i + 2] = 255;
          b.tcargo += a;
        }
        b.volDirty = true;
        id[k] = 1e6;
      }
    }
    if (!W.crustAny) return;
    const den = W.den, loose = W.loose, wet = W.wet, burn = W.burn, timber = W.timber, tid = W.tid, CR = W.CRUST;
    for (const b of list) {
      const vw = b.vw, vh = b.vh, vd = b.vd, vol = b.vol, top = b.top, bx = b.bmin[0], by = b.bmin[1], bz = b.bmin[2];
      for (let iz = 1; iz < vd - 1; iz++) {
        const z = iz + bz;
        if (z < 1 || z >= NZ - 1) continue;
        for (let ix = 1; ix < vw - 1; ix++) {
          const x = ix + bx, t = top[ix + vw * iz];
          if (t < 0 || x < 1 || x >= NX - 1) continue;
          for (let iy = Math.max(1, t); iy <= t + UP && iy < vh - 1; iy++) {
            const y = iy + by;
            if (y < GY || y >= NY) continue;
            const wi = x + NX * (y + NY * z);
            if (tid[wi] !== CR || timber[wi]) continue;
            const d = den[wi], ls = (d * loose[wi]) / 255, a = d - ls, i = (ix + vw * (iy + vh * iz)) * 4;
            if (a < 0.02 || vol[i + 3] || vol[i]) continue;
            const q = Math.min(255, Math.round(a * 255));
            vol[i] = q; vol[i + 1] = Math.min(255, wet[wi] * 255); vol[i + 2] = W.burnByte(wi);
            b.cargo += q;
            b.volDirty = true;
            tid[wi] = 0;
            if (ls < 0.004) W.clearVox(wi);
            else { den[wi] = ls; loose[wi] = 255; W.activate(wi); }
            W.touch(x, y, z);
            W.wakeAround(x, y, z);
          }
        }
      }
    }
  }

  // 屋面泥摔下来以后哪里还结着块：按原位的水平坐标取一张平滑的噪声（相邻几根椽子上的泥在同一处断开，碎块是连成片的）。
  // 返回 0..1：这一处还结成块的厚度占原厚度的比例
  function hash2(i, j) {
    let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function crustKeep(x, z) {
    const fx = x / 7, fz = z / 7, ix = Math.floor(fx), iz = Math.floor(fz);
    let tx = fx - ix, tz = fz - iz;
    tx = tx * tx * (3 - 2 * tx); tz = tz * tz * (3 - 2 * tz);
    const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
    const n = a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
    return Math.min(1, Math.max(0, (n - 0.34) / 0.26));
  }

  D.spawn = function (ex) {
    const hinge = ex.mode === 'hinge';
    let sp = splitTimber(ex), first = null;
    if (sp && !hinge) {
      // 直接往下掉的：木头立刻各自成刚体
      const made = [];
      for (const m of sp.list) { const b = bodyFromEx(ex, m); if (b) { made.push(b); if (!first) first = b; } }
      if (made.length) stickSoil(ex, sp.id, made);
      ex = withoutMembers(ex, sp.id);
      sp = null;
      if (!ex) return first;
    }
    const slot = takeSlot();
    if (slot < 0) {
      if (sp) { for (const m of sp.list) bodyFromEx(ex, m); ex = withoutMembers(ex, sp.id); }
      if (ex) dumpLoose(ex);
      return first;
    }
    return spawnEarth(ex, slot, sp) || first;
  };

  // sp：整片翻倒的墙块里带着的木构件 —— 先跟着墙块一起转，等它所在的那一处着了地（或墙块脱了铰）再放出来
  function spawnEarth(ex, slot, sp) {
    const n = ex.n, pos = ex.pos;
    // 砖（和别的不碎的材料）：每一块自己是一个"土块"，落地时整块写回去，不散成土
    let nc = ex.nc, ecl = ex.cl, cmat = null, bgr = null;
    if (ex.mt) {
      let any = false;
      for (let k = 0; k < n; k++) if (ex.mt[k] && !W.matCrumbles[ex.mt[k]]) { any = true; break; }
      if (any) {
        const map = new Map(), mats = [];
        // 砖不再一块一团：先按砖缝把相邻的砖并成大小不一的团（bricks.js 的 group），一团落地时整团成刚体
        if (A.bricks && A.bricks.on) bgr = A.bricks.group(ex, unitKeyEx);
        ecl = new Int32Array(n);
        for (let k = 0; k < n; k++) {
          const m = ex.mt[k];
          if (!m || W.matCrumbles[m]) { ecl[k] = ex.cl[k]; continue; }
          const key = bgr && bgr.gid[k] >= 0 ? 2e9 + bgr.gid[k] : unitKeyEx(ex, k);
          let c = map.get(key);
          if (c === undefined) { c = ex.nc + mats.length; map.set(key, c); mats.push(m); }
          ecl[k] = c;
        }
        nc = ex.nc + mats.length;
        cmat = new Uint8Array(nc);
        for (let q = 0; q < mats.length; q++) cmat[ex.nc + q] = mats[q];
      }
    }
    // 质心与包围盒
    let M = 0, cx = 0, cy = 0, cz = 0;
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (let k = 0; k < n; k++) {
      const a = ex.dd[k], x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
      M += a; cx += a * x; cy += a * y; cz += a * z;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    cx /= M; cy /= M; cz /= M;
    const bx = Math.floor(x0) - PAD, by = Math.floor(y0) - PAD, bz = Math.floor(z0) - PAD;
    const vw = Math.floor(x1) - bx + 1 + PAD, vh = Math.floor(y1) - by + 1 + PAD, vd = Math.floor(z1) - bz + 1 + PAD;
    const vol = new Uint8Array(vw * vh * vd * 4), vol2 = new Uint8Array(vw * vh * vd * 4);

    // 按单元（土块）做计数排序
    const cnt = new Int32Array(nc + 1);
    for (let k = 0; k < n; k++) cnt[ecl[k] + 1]++;
    for (let c = 0; c < nc; c++) cnt[c + 1] += cnt[c];
    const start = cnt.slice(0, nc), fill = cnt.slice(0, nc);
    const lp = new Float32Array(n * 3), la = new Float32Array(n), lat = new Uint8Array(n * 2), vidx = new Int32Array(n);
    const ccx = new Float32Array(nc), ccy = new Float32Array(nc), ccz = new Float32Array(nc), cm = new Float32Array(nc);
    const tm = sp ? new Int32Array(n).fill(-1) : null, cid = sp ? new Int32Array(n) : null, ltp = sp ? new Uint8Array(n) : null;
    const lrc = cmat ? new Int16Array(n * 3) : null; // 砖格子原来在哪一格（落地时按它摆回去）
    // 砖格子原来六个方向挨着什么、灰缝掉了多少（成刚体时画断开的缝用，见 bricks.js）
    const lnb = bgr ? new Uint8Array(n) : null, lmo = bgr ? new Uint8Array(n) : null;
    const den = W.den, loose = W.loose;
    for (let k = 0; k < n; k++) {
      const c = ecl[k], d = fill[c]++, a = ex.dd[k];
      const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
      const lx = x - cx, ly = y - cy, lz = z - cz;
      lp[d * 3] = lx; lp[d * 3 + 1] = ly; lp[d * 3 + 2] = lz;
      la[d] = a;
      lat[d * 2] = ex.at[k * 4]; lat[d * 2 + 1] = ex.at[k * 4 + 1];
      ccx[c] += a * lx; ccy[c] += a * ly; ccz[c] += a * lz; cm[c] += a;
      const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
      const vp = (xi - bx) + vw * ((yi - by) + vh * (zi - bz)), vi = vp * 4;
      vidx[d] = vi;
      vol[vi] = Math.min(255, Math.round(a * 255));
      vol[vi + 1] = ex.at[k * 4]; vol[vi + 2] = ex.at[k * 4 + 1]; vol[vi + 3] = ex.at[k * 4 + 3];
      const mk = ex.mt ? ex.mt[k] : 0;
      if (mk) {
        // 砖：第二张体积记材料（落地的散砖灰缝记满，不画缝）
        vol2[vi + 1] = mk === 1 ? 255 : 0; vol2[vi + 2] = mk === 2 ? 255 : 0; vol2[vi + 3] = ex.at[k * 4 + 2] ? 255 : 0;
        if (lrc) { lrc[d * 3] = xi; lrc[d * 3 + 1] = yi; lrc[d * 3 + 2] = zi; }
        if (lnb) { lnb[d] = bgr.nb[k]; lmo[d] = bgr.mo[k]; }
      } else if (ex.at[k * 4 + 3] >= TMIN) {
        vol2[vi + 3] = ageOf(ex, k); // 木头：风化
      } else {
        // 新断面：这一格旁边还留着墙（刚从那儿掰开的）；原先就露在外面的面照旧带着它晾了多久
        const i = xi + NX * (yi + NY * zi);
        const cut = den[i + 1] * (255 - loose[i + 1]) > 127 || den[i - 1] * (255 - loose[i - 1]) > 127 ||
          den[i + SY] * (255 - loose[i + SY]) > 127 || den[i - SY] * (255 - loose[i - SY]) > 127 ||
          den[i + SZ] * (255 - loose[i + SZ]) > 127 || den[i - SZ] * (255 - loose[i - SZ]) > 127;
        vol2[vi] = cut ? 255 : ex.at[k * 4 + 2];
      }
      if (sp) {
        cid[d] = c;
        tm[d] = sp.id[k];
        ltp[d] = Math.min(255, W.temp[xi + NX * (yi + NY * zi)] * 255);
      }
    }
    // 新断面往里再染一层（着色时是在表面往里 0.8 格处取样的）
    for (let k = 0; k < n; k++) {
      const vp = vidx[k] >> 2;
      if (vol2[vp * 4] !== 255) continue;
      for (const o of [1, -1, vw, -vw, vw * vh, -vw * vh]) if (vol[(vp + o) * 4] && !vol2[(vp + o) * 4 + 1] && vol2[(vp + o) * 4] < 170) vol2[(vp + o) * 4] = 170;
    }
    for (let c = 0; c < nc; c++) {
      const m = cm[c] || 1;
      ccx[c] /= m; ccy[c] /= m; ccz[c] /= m;
    }
    // 成团的砖：每块砖盒子的八个角（往里收 0.35 格）都拿来查碰没碰着 —— 一大片只看质心的话，角早就扎进地里了
    let tp = null, tps = null;
    if (bgr) {
      tps = new Int32Array(nc + 1);
      const pl = [], ob = [0, 0, 0, 0, 0, 0];
      for (let c = 0; c < nc; c++) {
        tps[c] = pl.length / 3;
        if (cmat[c] !== 1) continue;
        const bx2 = new Map();
        for (let d = start[c]; d < fill[c]; d++) {
          const x = lrc[d * 3], y = lrc[d * 3 + 1], z = lrc[d * 3 + 2];
          const id = W.MAT[1].box(x, y, z, ob);
          let b = bx2.get(id);
          if (!b) bx2.set(id, (b = [x, y, z, x + 1, y + 1, z + 1]));
          if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
          if (x + 1 > b[3]) b[3] = x + 1; if (y + 1 > b[4]) b[4] = y + 1; if (z + 1 > b[5]) b[5] = z + 1;
        }
        for (const b of bx2.values())
          for (let a = 0; a < 8; a++) pl.push((a & 1 ? b[3] - 0.35 : b[0] + 0.35) - cx, (a & 2 ? b[4] - 0.35 : b[1] + 0.35) - cy, (a & 4 ? b[5] - 0.35 : b[2] + 0.35) - cz);
      }
      tps[nc] = pl.length / 3;
      tp = Float32Array.from(pl);
    }
    D.instCount += n;

    const f = {
      slot, n, nc, start, end: fill, lp, la, lat, vidx, ccx, ccy, ccz, cm,
      vol, vol2, vw, vh, vd, bmin: [bx, by, bz], volDirty: true, gpu: null,
      alive: new Uint8Array(nc).fill(1), nAlive: nc,
      mass: M, pos: [cx, cy, cz], rest: [cx, cy, cz], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      mode: ex.mode === 'hinge' ? 1 : 0, life: 0, why: ex.why, h: null,
      tm, cid, ltp, members: sp ? sp.list : null, cmat, lrc, lnb, lmo, tp, tps,
    };
    if (ex.v0) { f.v[0] = ex.v0[0]; f.v[1] = ex.v0[1]; f.v[2] = ex.v0[2]; }
    if (sp) {
      // 每根木头在排过序的数组里的下标
      for (const m of sp.list) m.idx = [];
      for (let d = 0; d < n; d++) if (tm[d] >= 0) sp.list[tm[d]].idx.push(d);
    }
    for (let c = 0; c < nc; c++) if (cm[c] <= 0) { f.alive[c] = 0; f.nAlive--; }
    if (f.mode === 1) {
      // 绕一条水平轴转动：axis 0 = 沿墙长的轴（墙向外倒），axis 1 = 垂直墙面的轴（沿墙长方向歪倒）
      const axis = ex.axis === 'z' ? 1 : 0;
      const pa = axis ? ex.px : ex.py, pb = axis ? ex.py : ex.pz;
      const ca = axis ? cx : cy, cb = axis ? cy : cz;
      let I = 0;
      for (let k = 0; k < n; k++) {
        const a = lp[k * 3 + (axis ? 0 : 1)] + ca - pa, b = lp[k * 3 + (axis ? 1 : 2)] + cb - pb;
        I += la[k] * (a * a + b * b + 0.17);
      }
      const sgn = axis ? -ex.dir : ex.dir; // 转角的正方向
      f.h = { axis, pa, pb, ra: ca - pa, rb: cb - pb, I, th: 0, om: sgn * 0.22, sgn };
    } else {
      // 压溃 / 掉落：带一点随机的歪斜
      f.w[0] = (Math.random() - 0.5) * (ex.why === 'crush' ? 0.9 : 0.25);
      f.w[2] = (Math.random() - 0.5) * 0.2;
    }
    writeXf(f);
    D.frags.push(f);
    // 断口扬尘
    const nd = Math.min(40, 6 + (n / 400) | 0);
    for (let k = 0; k < nd; k++) {
      const r = (Math.random() * n) | 0;
      P.dust(lp[r * 3] + cx, lp[r * 3 + 1] + cy, lp[r * 3 + 2] + cz, 1, 2, 10, 3.5);
    }
    return f;
  }

  function writeXf(f) {
    const o = f.slot * XFS, p = f.pos, q = f.q;
    D.xf[o] = p[0]; D.xf[o + 1] = p[1]; D.xf[o + 2] = p[2]; D.xf[o + 3] = 0;
    D.xf[o + 4] = q[0]; D.xf[o + 5] = q[1]; D.xf[o + 6] = q[2]; D.xf[o + 7] = q[3];
    D.xf[o + 8] = f.rest[0]; D.xf[o + 9] = f.rest[1]; D.xf[o + 10] = f.rest[2]; D.xf[o + 11] = 0;
    D.xf[o + 12] = f.bmin[0]; D.xf[o + 13] = f.bmin[1]; D.xf[o + 14] = f.bmin[2]; D.xf[o + 15] = 0;
    D.xf[o + 16] = f.vw; D.xf[o + 17] = f.vh; D.xf[o + 18] = f.vd; D.xf[o + 19] = 0;
  }

  function dropClump(f, c) {
    f.alive[c] = 0;
    f.nAlive--;
    const vol = f.vol, vidx = f.vidx;
    for (let k = f.start[c], e = f.end[c]; k < e; k++) vol[vidx[k]] = 0;
    f.volDirty = true;
  }

  // 墙块此刻的质心速度和角速度
  const KV = [0, 0, 0], KW = [0, 0, 0];
  D.kin = function (f, v, w) { kin(f); v[0] = KV[0]; v[1] = KV[1]; v[2] = KV[2]; w[0] = KW[0]; w[1] = KW[1]; w[2] = KW[2]; };
  function kin(f) {
    if (f.mode === 1) {
      const h = f.h;
      if (h.axis) { KW[0] = 0; KW[1] = 0; KW[2] = h.om; KV[0] = -h.om * (f.pos[1] - h.pb); KV[1] = h.om * (f.pos[0] - h.pa); KV[2] = 0; }
      else { KW[0] = h.om; KW[1] = 0; KW[2] = 0; KV[0] = 0; KV[1] = -h.om * (f.pos[2] - h.pb); KV[2] = h.om * (f.pos[1] - h.pa); }
    } else {
      KV[0] = f.v[0]; KV[1] = f.v[1]; KV[2] = f.v[2];
      KW[0] = f.w[0]; KW[1] = f.w[1]; KW[2] = f.w[2];
    }
  }

  // 把墙块里的一根木头放出来，带着墙块当时的姿态和速度变成刚体
  function releaseMember(f, mi) {
    const m = f.members[mi];
    if (m.released) return;
    m.released = true;
    const idx = m.idx, n = idx.length;
    const rp = new Float32Array(n * 3), a = new Float32Array(n), wt = new Uint8Array(n), bn = new Uint8Array(n), tp = new Uint8Array(n), ag = new Uint8Array(n);
    for (let q = 0; q < n; q++) {
      const d = idx[q];
      rp[q * 3] = f.rest[0] + f.lp[d * 3]; rp[q * 3 + 1] = f.rest[1] + f.lp[d * 3 + 1]; rp[q * 3 + 2] = f.rest[2] + f.lp[d * 3 + 2];
      a[q] = f.la[d]; wt[q] = f.lat[d * 2]; bn[q] = f.lat[d * 2 + 1]; tp[q] = f.ltp[d];
      // 从墙块里抹掉（风化在第二张体积的 a 通道里，一起带走）
      const vi = f.vidx[d], c = f.cid[d];
      ag[q] = f.vol2[vi + 3]; f.vol2[vi + 3] = 0;
      f.vol[vi] = 0; f.vol[vi + 3] = 0;
      f.cm[c] -= f.la[d];
      f.la[d] = 0;
      f.tm[d] = -1;
    }
    f.volDirty = true;
    kin(f);
    mkBody({ n, rp, a, wt, bn, tp, ag, tb: m.tb, q: f.q.slice(), org: { pos: f.pos.slice(), rest: f.rest }, v: KV.slice(), w: KW.slice() });
    for (let c = 0; c < f.nc; c++) if (f.alive[c] && f.cm[c] <= 1e-3) dropClump(f, c);
  }
  function releaseAll(f) {
    if (!f.members) return;
    for (let mi = 0; mi < f.members.length; mi++) releaseMember(f, mi);
  }

  // 一块砖落地：不散，按落地时的姿态摆正（最薄的那一边朝上下，另外两边看它转到了哪个方向，取靠近的那根水平轴），
  // 整块写回网格，记成一块落地的散砖
  let pbx = new Int32Array(64), pby = new Int32Array(64), pbz = new Int32Array(64), pbd = new Float32Array(64), pbw = new Uint8Array(64), pbb = new Uint8Array(64);
  // 一块要落地的东西先抄到这几个数组里：原来在哪一格（整数）、密度、湿、灼
  let ulr = new Int32Array(192), ula = new Float32Array(64), ulw = new Uint8Array(64), ulb = new Uint8Array(64), ugr = new Int8Array(64);
  function ulGrow(n) {
    if (ula.length >= n) return;
    ulr = new Int32Array(n * 3); ula = new Float32Array(n); ulw = new Uint8Array(n); ulb = new Uint8Array(n); ugr = new Int8Array(n);
  }
  // 摔碎：落地速度过了 BREAK_V 的脆块（瓦）碎成 2 ~ 4 片；碎片各自按就近的"碎心"分，往外散开一两格
  const BREAK_V = 60; // 体素/秒（约 2.4m/s：从 30cm 以上掉下来就会碎）
  let brkSeed = 9091;
  const brnd = () => ((brkSeed = (Math.imul(brkSeed, 1664525) + 1013904223) | 0) >>> 8) / 16777216; // 0..1，自己的随机数
  D.shards = 0; D.whole = 0;
  // ulr / ula / ulw / ulb 里的 n 格（一整块）落地。(cx, cy, cz) 是它此刻的重心，R 此刻的姿态，sp 落地速度
  function layUnit(n, cx, cy, cz, R, m, sp) {
    let ns = 1;
    if (W.matBrittle[m] && sp > BREAK_V && n >= 6) {
      ns = 2 + (sp > 1.8 * BREAK_V ? 1 : 0) + (sp > 2.6 * BREAK_V && brnd() < 0.5 ? 1 : 0);
      ns = Math.min(ns, (n / 3) | 0);
    }
    if (ns <= 1) { D.whole++; layPart(n, -1, cx, cy, cz, R, m); return; }
    // 碎心：随机挑几格；每格归最近的那个
    const seeds = [];
    for (let t = 0; t < 20 && seeds.length < ns; t++) { const k = (brnd() * n) | 0; if (seeds.indexOf(k) < 0) seeds.push(k); }
    ns = seeds.length;
    let mx = 0, my = 0, mz = 0, mm = 0;
    for (let k = 0; k < n; k++) {
      let best = 1e9, g = 0;
      for (let s = 0; s < ns; s++) {
        const q = seeds[s], dx = ulr[k * 3] - ulr[q * 3], dy = ulr[k * 3 + 1] - ulr[q * 3 + 1], dz = ulr[k * 3 + 2] - ulr[q * 3 + 2];
        const d = dx * dx + dy * dy + dz * dz + 0.6 * brnd();
        if (d < best) { best = d; g = s; }
      }
      ugr[k] = g;
      mx += ulr[k * 3] * ula[k]; my += ulr[k * 3 + 1] * ula[k]; mz += ulr[k * 3 + 2] * ula[k]; mm += ula[k];
    }
    mm = mm || 1; mx /= mm; my /= mm; mz /= mm;
    for (let s = 0; s < ns; s++) {
      // 这一片的重心相对整块重心的偏移，转到此刻的姿态下；再往外多散开一点
      let sx = 0, sy = 0, sz = 0, sm = 0;
      for (let k = 0; k < n; k++) if (ugr[k] === s) { sx += ulr[k * 3] * ula[k]; sy += ulr[k * 3 + 1] * ula[k]; sz += ulr[k * 3 + 2] * ula[k]; sm += ula[k]; }
      if (!(sm > 0)) continue;
      const lx = sx / sm - mx, ly = sy / sm - my, lz = sz / sm - mz;
      const wx = R[0] * lx + R[1] * ly + R[2] * lz, wy = R[3] * lx + R[4] * ly + R[5] * lz, wz = R[6] * lx + R[7] * ly + R[8] * lz;
      const hl = Math.hypot(wx, wz) || 1, spread = 1 + 2.5 * brnd() * Math.min(1, sp / (3 * BREAK_V));
      D.shards++;
      layPart(n, s, cx + wx + (wx / hl) * spread, cy + wy, cz + wz + (wz / hl) * spread, R, m);
    }
  }
  // 其中 ugr = g 的那些格（g < 0：全部）按重心 (cx, cy, cz) 摆正：最薄的那一边朝上下，另外两边看它转到了哪个方向，取靠近的那根水平轴
  function layPart(n, g, cx, cy, cz, R, m) {
    const l = ulr;
    if (pbx.length < n) { pbx = new Int32Array(n); pby = new Int32Array(n); pbz = new Int32Array(n); pbd = new Float32Array(n); pbw = new Uint8Array(n); pbb = new Uint8Array(n); }
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let k = 0; k < n; k++) {
      if (g >= 0 && ugr[k] !== g) continue;
      for (let a = 0; a < 3; a++) { const v = l[k * 3 + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
    }
    if (mx[0] < mn[0]) return;
    const dim = [mx[0] - mn[0] + 1, mx[1] - mn[1] + 1, mx[2] - mn[2] + 1];
    // 最薄的一边 → 世界 y；剩下两边里，转过以后更贴近 x 轴的那边 → 世界 x
    let th = 0;
    for (let a = 1; a < 3; a++) if (dim[a] < dim[th]) th = a;
    const o1 = (th + 1) % 3, o2 = (th + 2) % 3;
    const ax = Math.abs(R[o1]) >= Math.abs(R[o2]) ? o1 : o2, az = ax === o1 ? o2 : o1;
    const bx = Math.round(cx - dim[ax] / 2), by = Math.round(cy - dim[th] / 2), bz = Math.round(cz - dim[az] / 2);
    let c = 0;
    for (let k = 0; k < n; k++) {
      if ((g >= 0 && ugr[k] !== g) || !(ula[k] > 0.01)) continue;
      pbx[c] = bx + l[k * 3 + ax] - mn[ax]; pby[c] = by + l[k * 3 + th] - mn[th]; pbz[c] = bz + l[k * 3 + az] - mn[az];
      pbd[c] = ula[k]; pbw[c] = ulw[k]; pbb[c] = ulb[k];
      c++;
    }
    const put = W.placeUnit(pbx, pby, pbz, pbd, pbw, pbb, c, m);
    if (!put) for (let q = 0; q < c; q++) W.deposit(pbx[q] + 0.5, pby[q] + 0.5, pbz[q] + 0.5, pbd[q], pbw[q] / 255, pbb[q] / 255, 0); // 实在摆不下（场地顶满了）
    D.bricksLanded = (D.bricksLanded || 0) + 1;
  }
  function placeClump(f, c, R, sp) {
    const s = f.start[c], e = f.end[c], n = e - s, l = f.lrc;
    if (n <= 0) return;
    ulGrow(n);
    for (let k = s, q = 0; k < e; k++, q++) {
      ulr[q * 3] = l[k * 3]; ulr[q * 3 + 1] = l[k * 3 + 1]; ulr[q * 3 + 2] = l[k * 3 + 2];
      ula[q] = f.la[k]; ulw[q] = f.lat[k * 2]; ulb[q] = f.lat[k * 2 + 1];
    }
    const cx = f.pos[0] + R[0] * f.ccx[c] + R[1] * f.ccy[c] + R[2] * f.ccz[c];
    const cy = f.pos[1] + R[3] * f.ccx[c] + R[4] * f.ccy[c] + R[5] * f.ccz[c];
    const cz = f.pos[2] + R[6] * f.ccx[c] + R[7] * f.ccy[c] + R[8] * f.ccz[c];
    layUnit(n, cx, cy, cz, R, f.cmat[c], sp);
  }

  // 一个土块落地：体素按当前姿态撒成松散土
  function depositClump(f, c, R, vx, vy, vz) {
    const s = f.start[c], e = f.end[c];
    if (f.tm) for (let k = s; k < e; k++) if (f.tm[k] >= 0) releaseMember(f, f.tm[k]);
    if (!f.alive[c]) return; // 里面全是木头，放出去就空了
    const px = f.pos[0], py = f.pos[1], pz = f.pos[2];
    const sp = Math.hypot(vx, vy, vz);
    const sc = Math.min(sp, 260) * 0.035; // 速度越大，溅得越开
    const hx = sp > 1 ? vx / sp : 0, hz = sp > 1 ? vz / sp : 0;
    if (f.tp && f.cmat[c] === 1) A.bricks.fromClump(f, c, R); // 成团的砖：放成刚体（bricks.js）
    else if (f.cmat && f.cmat[c]) placeClump(f, c, R, sp);
    else for (let k = s; k < e; k++) {
      const lx = f.lp[k * 3], ly = f.lp[k * 3 + 1], lz = f.lp[k * 3 + 2];
      let wx = px + R[0] * lx + R[1] * ly + R[2] * lz;
      const wy = py + R[3] * lx + R[4] * ly + R[5] * lz;
      let wz = pz + R[6] * lx + R[7] * ly + R[8] * lz;
      const j = Math.random();
      wx += hx * sc * j * 1.6 + (Math.random() - 0.5) * (0.6 + sc * 0.5);
      wz += hz * sc * j * 1.6 + (Math.random() - 0.5) * (0.6 + sc * 0.5);
      W.deposit(wx, wy, wz, f.la[k], f.lat[k * 2] / 255, f.lat[k * 2 + 1] / 255, 0);
    }
    dropClump(f, c);
    const cx = px + R[0] * f.ccx[c] + R[1] * f.ccy[c] + R[2] * f.ccz[c];
    const cy = py + R[3] * f.ccx[c] + R[4] * f.ccy[c] + R[5] * f.ccz[c];
    const cz = pz + R[6] * f.ccx[c] + R[7] * f.ccy[c] + R[8] * f.ccz[c];
    const e2 = Math.min(1, sp / 150);
    if (Math.random() < 0.25 + 0.6 * e2) P.dust(cx, cy + 1, cz, 1 + ((e2 * 2.5) | 0), 3, 8 + sp * 0.22, 3 + e2 * 5);
    if (Math.random() < 0.5 * e2) P.chips(cx, cy + 1, cz, 2, vx * 0.25, Math.abs(vy) * 0.3 + 20, vz * 0.25, 30 + sp * 0.3);
    const imp = f.cm[c] * sp;
    D.shake += imp * 6e-6;
    if (D.onImpact) D.onImpact(imp);
  }

  const R = new Float32Array(9), RT = new Float32Array(9);
  function quatToMat(q, R) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
    R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
    R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
  }
  function spin(q, w, dt) {
    const hx = 0.5 * dt * w[0], hy = 0.5 * dt * w[1], hz = 0.5 * dt * w[2];
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    q[0] = qx + hx * qw + hy * qz - hz * qy;
    q[1] = qy - hx * qz + hy * qw + hz * qx;
    q[2] = qz + hx * qy - hy * qx + hz * qw;
    q[3] = qw - hx * qx - hy * qy - hz * qz;
    const l = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
    q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l;
  }

  function stepEarth(dt) {
    const frags = D.frags;
    for (let fi = 0; fi < frags.length; fi++) {
      const f = frags[fi];
      if (f.body) continue;
      f.life += dt;
      const p = f.pos, q = f.q, v = f.v, w = f.w, h = f.h;
      const hinge = f.mode === 1;
      if (hinge) {
        // 倒立摆：重力对铰的力矩让它越转越快
        const c = Math.cos(h.th), s = Math.sin(h.th);
        const lever = h.axis ? -(h.ra * c - h.rb * s) : h.ra * s + h.rb * c;
        h.om += ((f.mass * G * lever) / h.I) * dt;
        if (h.om * h.sgn < 0.06) h.om = h.sgn * 0.06; // 残墙挡着，不会往回转
        h.th += h.om * dt;
        const c2 = Math.cos(h.th), s2 = Math.sin(h.th);
        const a = h.ra * c2 - h.rb * s2, b = h.ra * s2 + h.rb * c2;
        const sh = Math.sin(h.th / 2);
        if (h.axis) { p[0] = h.pa + a; p[1] = h.pb + b; q[0] = 0; q[2] = sh; }
        else { p[1] = h.pa + a; p[2] = h.pb + b; q[0] = sh; q[2] = 0; }
        q[1] = 0; q[3] = Math.cos(h.th / 2);
      } else {
        v[1] -= G * dt;
        p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
        spin(q, w, dt);
      }
      quatToMat(q, R);
      for (let c = 0; c < f.nc; c++) {
        if (!f.alive[c]) continue;
        const lx = f.ccx[c], ly = f.ccy[c], lz = f.ccz[c];
        const rx = R[0] * lx + R[1] * ly + R[2] * lz;
        const ry = R[3] * lx + R[4] * ly + R[5] * lz;
        const rz = R[6] * lx + R[7] * ly + R[8] * lz;
        const wx = p[0] + rx, wy = p[1] + ry, wz = p[2] + rz;
        if (f.tp && f.cmat[c] === 1) {
          // 成团的砖：哪一块砖的哪个角碰着了地面、墙、散土堆或者先落下来的砖团，整团放成刚体
          if (wx < 1 || wx > NX - 1 || wz < 1 || wz > NZ - 1 || wy < -40) { depositClump(f, c, R, 0, 0, 0); continue; }
          if (!hinge && (f.why === 'brick' || f.why === 'tile') && f.life < 0.15) continue;
          const tp = f.tp, BK = A.bricks;
          let hitc = false;
          for (let j = f.tps[c]; j < f.tps[c + 1] && !hitc; j++) {
            const ax = tp[j * 3], ay = tp[j * 3 + 1], az = tp[j * 3 + 2];
            const x = p[0] + R[0] * ax + R[1] * ay + R[2] * az, y = p[1] + R[3] * ax + R[4] * ay + R[5] * az, z = p[2] + R[6] * ax + R[7] * ay + R[8] * az;
            if (hinge) {
              const da = (h.axis ? x : y) - h.pa, db = (h.axis ? y : z) - h.pb;
              if (da * da + db * db < 64) continue;
            }
            if (y < GY + 0.2 || W.sample(x, y, z) > 0.42 || (BK.list.length && BK.sample(x, y, z) > 0.42)) hitc = true;
          }
          if (hitc) { kin(f); depositClump(f, c, R, KV[0] + KW[1] * rz - KW[2] * ry, KV[1] + KW[2] * rx - KW[0] * rz, KV[2] + KW[0] * ry - KW[1] * rx); }
          continue;
        }
        if (hinge) {
          const da = (h.axis ? wx : wy) - h.pa, db = (h.axis ? wy : wz) - h.pb;
          if (da * da + db * db < 64) continue; // 铰附近本来就贴着残墙
          // 转动途中碰到残墙 / 地面的部分就地碎掉，其余的继续倒，不会一碰就整块原地化掉
          if (wy < GY + 1.6 || W.sample(wx, wy, wz) > 0.42) {
            if (h.axis) depositClump(f, c, R, -h.om * db, h.om * da, 0);
            else depositClump(f, c, R, 0, -h.om * db, h.om * da);
          }
        } else {
          if (wx < 1 || wx > NX - 1 || wz < 1 || wz > NZ - 1 || wy < -40) { if (f.cmat && f.cmat[c]) depositClump(f, c, R, 0, 0, 0); else dropClump(f, c); continue; }
          if ((f.why === 'brick' || f.why === 'tile') && f.life < 0.15) continue; // 刚从窝里推出来，先别和墙碰
          if (wy < GY + 1.6 || W.sample(wx, wy, wz) > 0.42) {
            depositClump(f, c, R, v[0] + w[1] * rz - w[2] * ry, v[1] + w[2] * rx - w[0] * rz, v[2] + w[0] * ry - w[1] * rx);
          }
        }
      }
      if (hinge && Math.abs(h.th) > 1.5) {
        // 脱铰：带着当时的线速度和角速度变成自由刚体（里面的木头这时候各走各的）
        releaseAll(f);
        const c2 = Math.cos(h.th), s2 = Math.sin(h.th);
        const a = h.ra * c2 - h.rb * s2, b = h.ra * s2 + h.rb * c2;
        if (h.axis) { v[0] = -h.om * b; v[1] = h.om * a; v[2] = 0; w[0] = 0; w[2] = h.om; }
        else { v[0] = 0; v[1] = -h.om * b; v[2] = h.om * a; w[0] = h.om; w[2] = 0; }
        w[1] = 0;
        f.mode = 0;
      }
      if (f.life > 14) {
        for (let c = 0; c < f.nc; c++) if (f.alive[c]) depositClump(f, c, R, 0, 0, 0);
      }
      writeXf(f);
      if (f.nAlive <= 0) {
        retire(f);
        frags.splice(fi, 1);
        fi--;
      }
    }
  }

  // ---------------------------------------------------------------- 木构件刚体
  const TH = 0.35; // 采样点处的密度过了这个数就算碰上了
  const MU = 0.55, REST = 0.12, BETA = 0.18, SLOP = 0.12;

  // s = { n, rp 静止坐标下的体素中心, a 密度, wt 湿, bn 灼, tp 温度, tb 木材字节, q 姿态,
  //       org: 原先所在墙块的 { pos, rest }（没有就是还在原位）, v / w: org 质心的线速度、角速度 }
  function mkBody(s) {
    const slot = takeSlot();
    if (slot < 0) { D.wait.push(s); return null; }
    const n = s.n, rp = s.rp, a = s.a;
    let M = 0, cx = 0, cy = 0, cz = 0;
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (let k = 0; k < n; k++) {
      const m = a[k], x = rp[k * 3], y = rp[k * 3 + 1], z = rp[k * 3 + 2];
      M += m; cx += m * x; cy += m * y; cz += m * z;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    cx /= M; cy /= M; cz /= M;
    const bx = Math.floor(x0) - SPAD, by = Math.floor(y0) - PAD, bz = Math.floor(z0) - SPAD;
    const vw = Math.floor(x1) - bx + 1 + SPAD, vh = Math.floor(y1) - by + 1 + BPAD, vd = Math.floor(z1) - bz + 1 + SPAD;
    const vol = new Uint8Array(vw * vh * vd * 4), tvol = new Uint8Array(vw * vh * vd), vol2 = new Uint8Array(vw * vh * vd * 4);
    // 转动惯量（绕质心，静止坐标轴），取逆
    let ixx = 0, iyy = 0, izz = 0, ixy = 0, ixz = 0, iyz = 0, far = 0, r2max = -1;
    for (let k = 0; k < n; k++) {
      const m = a[k], x = rp[k * 3] - cx, y = rp[k * 3 + 1] - cy, z = rp[k * 3 + 2] - cz;
      ixx += m * (y * y + z * z + 0.17); iyy += m * (x * x + z * z + 0.17); izz += m * (x * x + y * y + 0.17);
      ixy -= m * x * y; ixz -= m * x * z; iyz -= m * y * z;
      const r2 = x * x + y * y + z * z;
      if (r2 > r2max) { r2max = r2; far = k; }
      const vp = (Math.floor(rp[k * 3]) - bx) + vw * ((Math.floor(rp[k * 3 + 1]) - by) + vh * (Math.floor(rp[k * 3 + 2]) - bz));
      vol[vp * 4] = Math.min(255, Math.round(m * 255));
      vol[vp * 4 + 1] = s.wt[k]; vol[vp * 4 + 2] = s.bn[k]; vol[vp * 4 + 3] = s.tb;
      if (s.ag) vol2[vp * 4 + 3] = s.ag[k]; // 风化
      tvol[vp] = s.tp[k];
    }
    const Ib = new Float64Array(9);
    {
      const c00 = iyy * izz - iyz * iyz, c01 = ixz * iyz - ixy * izz, c02 = ixy * iyz - ixz * iyy;
      const id = 1 / (ixx * c00 + ixy * c01 + ixz * c02);
      Ib[0] = c00 * id; Ib[1] = Ib[3] = c01 * id; Ib[2] = Ib[6] = c02 * id;
      Ib[4] = (ixx * izz - ixz * ixz) * id; Ib[5] = Ib[7] = (ixy * ixz - ixx * iyz) * id; Ib[8] = (ixx * iyy - ixy * ixy) * id;
    }
    // 碰撞采样点：最远点采样，自然落在两头和表面上
    const K = Math.max(12, Math.min(80, Math.round(n / 14)));
    const pts = new Float32Array(K * 3), dmin = new Float32Array(n).fill(1e30);
    for (let j = 0, cur = far; j < K; j++) {
      const px = rp[cur * 3] - cx, py = rp[cur * 3 + 1] - cy, pz = rp[cur * 3 + 2] - cz;
      pts[j * 3] = px; pts[j * 3 + 1] = py; pts[j * 3 + 2] = pz;
      let best = -1, bi = cur;
      for (let k = 0; k < n; k++) {
        const dx = rp[k * 3] - cx - px, dy = rp[k * 3 + 1] - cy - py, dz = rp[k * 3 + 2] - cz - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < dmin[k]) dmin[k] = d2;
        if (dmin[k] > best) { best = dmin[k]; bi = k; }
      }
      cur = bi;
    }
    const q = s.q.slice(), pos = [cx, cy, cz], v = s.v.slice(), w = s.w.slice();
    if (s.org) {
      // 跟着墙块转到了别处：质心的位置和速度从墙块的换算过来
      const R = RT;
      quatToMat(q, R);
      const lx = cx - s.org.rest[0], ly = cy - s.org.rest[1], lz = cz - s.org.rest[2];
      const rx = R[0] * lx + R[1] * ly + R[2] * lz, ry = R[3] * lx + R[4] * ly + R[5] * lz, rz = R[6] * lx + R[7] * ly + R[8] * lz;
      pos[0] = s.org.pos[0] + rx; pos[1] = s.org.pos[1] + ry; pos[2] = s.org.pos[2] + rz;
      v[0] += w[1] * rz - w[2] * ry; v[1] += w[2] * rx - w[0] * rz; v[2] += w[0] * ry - w[1] * rx;
    }
    const f = {
      body: true, slot, n, vol, vol2, tvol, vw, vh, vd, bmin: [bx, by, bz], volDirty: true, gpu: null,
      mass: M, im: 1 / M, pos, rest: [cx, cy, cz], q, v, w, Ib, Iw: new Float64Array(9), R: new Float64Array(9),
      pts, np: K, wp: new Float32Array(K * 3), bb: new Float32Array(6),
      tb: s.tb, ax: (255 - s.tb) % 4, life: 0, sleepT: 0, cw: 0, cb: 0, cool: 0, nAlive: 1, why: 'timber',
      // cargo：粘在它身上一起掉的土（体素密度之和）；top：每一列上木头最高到哪（见 stickSoil）；ck：落定时哪些土还结成块（见 bake）
      cargo: 0, top: null, ck: null,
      // tcar：驮着的瓦（体积下标 → [哪一块, 材料]），tcargo 是其中瓦的那部分（也算在 cargo 里）
      tcar: null, tcargo: 0,
    };
    D.instCount += n;
    writeXf(f);
    D.frags.push(f);
    D.bodies.push(f);
    D.abDirty = true;
    return f;
  }

  // 姿态相关的量：旋转矩阵、世界系下的惯量逆、采样点的世界坐标、包围盒
  function prep(b) {
    const R = b.R, I = b.Ib, J = b.Iw, p = b.pos;
    quatToMat(b.q, R);
    for (let i = 0; i < 3; i++) {
      const t0 = R[i * 3] * I[0] + R[i * 3 + 1] * I[3] + R[i * 3 + 2] * I[6];
      const t1 = R[i * 3] * I[1] + R[i * 3 + 1] * I[4] + R[i * 3 + 2] * I[7];
      const t2 = R[i * 3] * I[2] + R[i * 3 + 1] * I[5] + R[i * 3 + 2] * I[8];
      for (let j = 0; j < 3; j++) J[i * 3 + j] = t0 * R[j * 3] + t1 * R[j * 3 + 1] + t2 * R[j * 3 + 2];
    }
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    const pts = b.pts, wp = b.wp;
    for (let j = 0, o = 0; j < b.np; j++, o += 3) {
      const lx = pts[o], ly = pts[o + 1], lz = pts[o + 2];
      const x = p[0] + R[0] * lx + R[1] * ly + R[2] * lz, y = p[1] + R[3] * lx + R[4] * ly + R[5] * lz, z = p[2] + R[6] * lx + R[7] * ly + R[8] * lz;
      wp[o] = x; wp[o + 1] = y; wp[o + 2] = z;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const bb = b.bb;
    bb[0] = x0 - 1; bb[1] = y0 - 1; bb[2] = z0 - 1; bb[3] = x1 + 1; bb[4] = y1 + 1; bb[5] = z1 + 1;
  }

  // 世界里一点落在刚体 B 的体积里有多深：返回密度，梯度（世界系）写进 g
  function bodySample(B, x, y, z, g) {
    const R = B.R, dx = x - B.pos[0], dy = y - B.pos[1], dz = z - B.pos[2];
    const fx = R[0] * dx + R[3] * dy + R[6] * dz + B.rest[0] - B.bmin[0] - 0.5;
    const fy = R[1] * dx + R[4] * dy + R[7] * dz + B.rest[1] - B.bmin[1] - 0.5;
    const fz = R[2] * dx + R[5] * dy + R[8] * dz + B.rest[2] - B.bmin[2] - 0.5;
    const vw = B.vw, vh = B.vh;
    if (fx < 0 || fy < 0 || fz < 0 || fx >= vw - 1 || fy >= vh - 1 || fz >= B.vd - 1) return 0;
    const ix = fx | 0, iy = fy | 0, iz = fz | 0, tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const vol = B.vol, sy = vw * 4, sz = vw * vh * 4, i = (ix + vw * (iy + vh * iz)) * 4;
    let v000 = vol[i], v100 = vol[i + 4], v010 = vol[i + sy], v110 = vol[i + sy + 4];
    let v001 = vol[i + sz], v101 = vol[i + sz + 4], v011 = vol[i + sz + sy], v111 = vol[i + sz + sy + 4];
    if (B.cargo) {
      // 驮着的土不算它的形状：木头之间只按木头本身相碰
      if (!vol[i + 3]) v000 = 0; if (!vol[i + 7]) v100 = 0; if (!vol[i + sy + 3]) v010 = 0; if (!vol[i + sy + 7]) v110 = 0;
      if (!vol[i + sz + 3]) v001 = 0; if (!vol[i + sz + 7]) v101 = 0; if (!vol[i + sz + sy + 3]) v011 = 0; if (!vol[i + sz + sy + 7]) v111 = 0;
    }
    if (!(v000 | v100 | v010 | v110 | v001 | v101 | v011 | v111)) return 0;
    const a = v000 + (v100 - v000) * tx, b = v010 + (v110 - v010) * tx;
    const c = v001 + (v101 - v001) * tx, d = v011 + (v111 - v011) * tx;
    const ab = a + (b - a) * ty, cd = c + (d - c) * ty;
    const uy = 1 - ty, uz = 1 - tz, k = 1 / 255;
    const gx = ((v100 - v000) * uy * uz + (v110 - v010) * ty * uz + (v101 - v001) * uy * tz + (v111 - v011) * ty * tz) * k;
    const gy = ((b - a) * uz + (d - c) * tz) * k, gz = (cd - ab) * k;
    g[0] = R[0] * gx + R[1] * gy + R[2] * gz;
    g[1] = R[3] * gx + R[4] * gy + R[5] * gz;
    g[2] = R[6] * gx + R[7] * gy + R[8] * gz;
    return (ab + (cd - ab) * tz) * k;
  }

  // 接触：a 被往 n 的方向推；b = 另一根木头（没有就是地面 / 墙体 / 土堆）
  const CT = [];
  let nct = 0;
  function contact(a, b, px, py, pz, nx, ny, nz, depth) {
    let c = CT[nct];
    if (!c) c = CT[nct] = { a: null, b: null, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, d: 0, jn: 0, jt: 0, kn: 0, tg: 0 };
    nct++;
    c.a = a; c.b = b; c.px = px; c.py = py; c.pz = pz; c.nx = nx; c.ny = ny; c.nz = nz; c.d = depth; c.jn = 0; c.jt = 0; c.kn = 0;
    if (b) { a.cb++; b.cb++; } else a.cw++;
  }
  const g3 = [0, 0, 0];
  // 和 W.sampleGrad 一样，只是不算别的木头背上结块的泥（W.CRUST）：
  // 还在掉的木头之间，背上的泥是互相不挡的（bodySample 里不算）；先落定的那根把泥写进了网格，要是从那一刻起突然挡人，
  // 压在它旁边的木头就卡在泥壳里抖个不停。所以对木头来说泥壳一直是"砸得穿"的，落定时占了它位置的那部分算挤碎了（见 bake）
  function sampleNC(x, y, z, g) {
    const den = W.den, tid = W.tid, timber = W.timber, loose = W.loose, CR = W.CRUST;
    let fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
    if (fx < 0) fx = 0; else if (fx > NX - 1.001) fx = NX - 1.001;
    if (fy < 0) fy = 0; else if (fy > NY - 1.001) fy = NY - 1.001;
    if (fz < 0) fz = 0; else if (fz > NZ - 1.001) fz = NZ - 1.001;
    const x0 = fx | 0, y0 = fy | 0, z0 = fz | 0;
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const i = x0 + NX * (y0 + NY * z0);
    const at = (j) => (tid[j] === CR && !timber[j] && loose[j] < 128 ? 0 : den[j]);
    const v000 = at(i), v100 = at(i + 1), v010 = at(i + SY), v110 = at(i + SY + 1);
    const v001 = at(i + SZ), v101 = at(i + SZ + 1), v011 = at(i + SZ + SY), v111 = at(i + SZ + SY + 1);
    const a = v000 + (v100 - v000) * tx, b = v010 + (v110 - v010) * tx;
    const c = v001 + (v101 - v001) * tx, d = v011 + (v111 - v011) * tx;
    const ab = a + (b - a) * ty, cd = c + (d - c) * ty;
    const uy = 1 - ty, uz = 1 - tz;
    g[0] = (v100 - v000) * uy * uz + (v110 - v010) * ty * uz + (v101 - v001) * uy * tz + (v111 - v011) * ty * tz;
    g[1] = (b - a) * uz + (d - c) * tz;
    g[2] = cd - ab;
    return ab + (cd - ab) * tz;
  }

  function findContacts(bodies) {
    nct = 0;
    for (const b of bodies) { b.cw = 0; b.cb = 0; }
    for (let bi = 0; bi < bodies.length; bi++) {
      const b = bodies[bi], wp = b.wp, bb = b.bb;
      for (let j = 0, o = 0; j < b.np; j++, o += 3) {
        const x = wp[o], y = wp[o + 1], z = wp[o + 2];
        // 场地边上有一圈看不见的挡板：木头滚出网格就没法落定了
        if (x < 3) contact(b, null, x, y, z, 1, 0, 0, 3 - x);
        else if (x > NX - 3) contact(b, null, x, y, z, -1, 0, 0, x - (NX - 3));
        if (z < 3) contact(b, null, x, y, z, 0, 0, 1, 3 - z);
        else if (z > NZ - 3) contact(b, null, x, y, z, 0, 0, -1, z - (NZ - 3));
        if (y < GY + 0.5) contact(b, null, x, y, z, 0, 1, 0, GY + 0.5 - y);
        else if (y < NY - 1.5 && x > 1 && x < NX - 1 && z > 1 && z < NZ - 1) {
          const s = W.crustAny ? sampleNC(x, y, z, g3) : W.sampleGrad(x, y, z, g3);
          if (s > TH) {
            const gl = Math.hypot(g3[0], g3[1], g3[2]);
            if (gl > 0.05) contact(b, null, x, y, z, -g3[0] / gl, -g3[1] / gl, -g3[2] / gl, Math.min((s - TH) / gl, 1.5));
            else contact(b, null, x, y, z, 0, 1, 0, 1);
          }
        }
      }
      // 木头碰木头：拿自己的采样点去查别人的体积
      for (let bj = 0; bj < bodies.length; bj++) {
        if (bj === bi) continue;
        const o2 = bodies[bj], cb = o2.bb;
        if (bb[0] > cb[3] || bb[3] < cb[0] || bb[1] > cb[4] || bb[4] < cb[1] || bb[2] > cb[5] || bb[5] < cb[2]) continue;
        for (let j = 0, o = 0; j < b.np; j++, o += 3) {
          const x = wp[o], y = wp[o + 1], z = wp[o + 2];
          if (x < cb[0] || x > cb[3] || y < cb[1] || y > cb[4] || z < cb[2] || z > cb[5]) continue;
          const s = bodySample(o2, x, y, z, g3);
          if (s <= TH) continue;
          const gl = Math.hypot(g3[0], g3[1], g3[2]);
          if (gl > 0.05) contact(b, o2, x, y, z, -g3[0] / gl, -g3[1] / gl, -g3[2] / gl, Math.min((s - TH) / gl, 1.5));
        }
      }
    }
  }

  // 沿 n 方向单位冲量引起的接触点速度变化（1/m + 转动的那一份）
  function kTerm(b, rx, ry, rz, nx, ny, nz) {
    const tx = ry * nz - rz * ny, ty = rz * nx - rx * nz, tz = rx * ny - ry * nx, I = b.Iw;
    const ux = I[0] * tx + I[1] * ty + I[2] * tz, uy = I[3] * tx + I[4] * ty + I[5] * tz, uz = I[6] * tx + I[7] * ty + I[8] * tz;
    return b.im + (uy * rz - uz * ry) * nx + (uz * rx - ux * rz) * ny + (ux * ry - uy * rx) * nz;
  }
  function impulse(b, rx, ry, rz, jx, jy, jz) {
    const v = b.v, w = b.w, I = b.Iw, im = b.im;
    v[0] += jx * im; v[1] += jy * im; v[2] += jz * im;
    const tx = ry * jz - rz * jy, ty = rz * jx - rx * jz, tz = rx * jy - ry * jx;
    w[0] += I[0] * tx + I[1] * ty + I[2] * tz;
    w[1] += I[3] * tx + I[4] * ty + I[5] * tz;
    w[2] += I[6] * tx + I[7] * ty + I[8] * tz;
  }

  function solve(h) {
    for (let it = 0; it < 8; it++) {
      for (let ci = 0; ci < nct; ci++) {
        const c = CT[ci], a = c.a, b = c.b, nx = c.nx, ny = c.ny, nz = c.nz;
        const rax = c.px - a.pos[0], ray = c.py - a.pos[1], raz = c.pz - a.pos[2];
        let rbx = 0, rby = 0, rbz = 0;
        let vx = a.v[0] + a.w[1] * raz - a.w[2] * ray, vy = a.v[1] + a.w[2] * rax - a.w[0] * raz, vz = a.v[2] + a.w[0] * ray - a.w[1] * rax;
        if (b) {
          rbx = c.px - b.pos[0]; rby = c.py - b.pos[1]; rbz = c.pz - b.pos[2];
          vx -= b.v[0] + b.w[1] * rbz - b.w[2] * rby; vy -= b.v[1] + b.w[2] * rbx - b.w[0] * rbz; vz -= b.v[2] + b.w[0] * rby - b.w[1] * rbx;
        }
        let vn = vx * nx + vy * ny + vz * nz;
        if (it === 0) {
          c.kn = kTerm(a, rax, ray, raz, nx, ny, nz) + (b ? kTerm(b, rbx, rby, rbz, nx, ny, nz) : 0);
          // 目标分离速度：撞得猛的弹一点；陷进去的往外顶（顶得不快，免得弹飞）
          c.tg = Math.max(vn < -30 ? -REST * vn : 0, Math.min((BETA * Math.max(c.d - SLOP, 0)) / h, 24));
        }
        let dj = (c.tg - vn) / c.kn;
        const j0 = c.jn;
        c.jn = Math.max(j0 + dj, 0);
        dj = c.jn - j0;
        if (dj !== 0) {
          impulse(a, rax, ray, raz, dj * nx, dj * ny, dj * nz);
          if (b) impulse(b, rbx, rby, rbz, -dj * nx, -dj * ny, -dj * nz);
          vx = a.v[0] + a.w[1] * raz - a.w[2] * ray; vy = a.v[1] + a.w[2] * rax - a.w[0] * raz; vz = a.v[2] + a.w[0] * ray - a.w[1] * rax;
          if (b) { vx -= b.v[0] + b.w[1] * rbz - b.w[2] * rby; vy -= b.v[1] + b.w[2] * rbx - b.w[0] * rbz; vz -= b.v[2] + b.w[0] * rby - b.w[1] * rbx; }
          vn = vx * nx + vy * ny + vz * nz;
        }
        // 摩擦：把切向的相对速度消掉，总量不超过 μ × 正压力
        let tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
        const tl = Math.hypot(tx, ty, tz), room = MU * c.jn - c.jt;
        if (tl > 1e-3 && room > 0) {
          tx /= tl; ty /= tl; tz /= tl;
          const kt = kTerm(a, rax, ray, raz, tx, ty, tz) + (b ? kTerm(b, rbx, rby, rbz, tx, ty, tz) : 0);
          let jt = tl / kt;
          if (jt > room) jt = room;
          c.jt += jt;
          impulse(a, rax, ray, raz, -jt * tx, -jt * ty, -jt * tz);
          if (b) impulse(b, rbx, rby, rbz, jt * tx, jt * ty, jt * tz);
        }
      }
    }
  }

  // ---- 停稳了：按当前姿态写回体素网格
  const mk = new Uint8Array(W.N);
  let bI = new Int32Array(4096), bS = new Float32Array(4096), bV = new Int32Array(4096), bN = 0;
  // crust = false：木头本身；true：粘在它身上的那层土壳
  function raster(b, crust) {
    const R = b.R, p = b.pos, vw = b.vw, vh = b.vh, vd = b.vd, vol = b.vol, ck = b.ck;
    const pick = crust ? (j) => (ck[j >> 2] ? vol[j] : 0) : (j) => (vol[j + 3] ? vol[j] : 0);
    quatToMat(b.q, R);
    // 体积盒子的八个角转到世界里，取包围盒
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (let c = 0; c < 8; c++) {
      const lx = b.bmin[0] + (c & 1 ? vw : 0) - b.rest[0], ly = b.bmin[1] + (c & 2 ? vh : 0) - b.rest[1], lz = b.bmin[2] + (c & 4 ? vd : 0) - b.rest[2];
      const x = p[0] + R[0] * lx + R[1] * ly + R[2] * lz, y = p[1] + R[3] * lx + R[4] * ly + R[5] * lz, z = p[2] + R[6] * lx + R[7] * ly + R[8] * lz;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const ax0 = Math.max(1, Math.floor(x0)), ax1 = Math.min(NX - 2, Math.ceil(x1));
    const ay0 = Math.max(GY, Math.floor(y0)), ay1 = Math.min(NY - 2, Math.ceil(y1));
    const az0 = Math.max(1, Math.floor(z0)), az1 = Math.min(NZ - 2, Math.ceil(z1));
    const ox = b.rest[0] - b.bmin[0] - 0.5, oy = b.rest[1] - b.bmin[1] - 0.5, oz = b.rest[2] - b.bmin[2] - 0.5;
    const sy = vw * 4, sz = vw * vh * 4;
    bN = 0;
    for (let z = az0; z <= az1; z++)
      for (let y = ay0; y <= ay1; y++)
        for (let x = ax0; x <= ax1; x++) {
          const dx = x + 0.5 - p[0], dy = y + 0.5 - p[1], dz = z + 0.5 - p[2];
          const fx = R[0] * dx + R[3] * dy + R[6] * dz + ox, fy = R[1] * dx + R[4] * dy + R[7] * dz + oy, fz = R[2] * dx + R[5] * dy + R[8] * dz + oz;
          if (fx < 0 || fy < 0 || fz < 0 || fx >= vw - 1 || fy >= vh - 1 || fz >= vd - 1) continue;
          const ix = fx | 0, iy = fy | 0, iz = fz | 0, tx = fx - ix, ty = fy - iy, tz = fz - iz;
          const i = (ix + vw * (iy + vh * iz)) * 4;
          const j1 = i + sy, j2 = i + sz, j3 = i + sz + sy;
          const v0 = pick(i), v1 = pick(i + 4), v2 = pick(j1), v3 = pick(j1 + 4);
          const v4 = pick(j2), v5 = pick(j2 + 4), v6 = pick(j3), v7 = pick(j3 + 4);
          const a = v0 + (v1 - v0) * tx, c = v2 + (v3 - v2) * tx;
          const e = v4 + (v5 - v4) * tx, g = v6 + (v7 - v6) * tx;
          const ab = a + (c - a) * ty, eg = e + (g - e) * ty, s = (ab + (eg - ab) * tz) / 255;
          if (s < 0.45) continue;
          if (bN === bI.length) {
            const nI = new Int32Array(bN * 2), nS = new Float32Array(bN * 2), nV = new Int32Array(bN * 2);
            nI.set(bI); nS.set(bS); nV.set(bV);
            bI = nI; bS = nS; bV = nV;
          }
          bI[bN] = x + NX * (y + NY * z);
          bS[bN] = s;
          bV[bN] = ((tx < 0.5 ? ix : ix + 1) + vw * ((ty < 0.5 ? iy : iy + 1) + vh * (tz < 0.5 ? iz : iz + 1))) * 4; // 最近的那一格（取湿度 / 灼烧 / 温度）
          bN++;
        }
  }
  // 写下去以后，底下有没有东西直接托着（贴地、压着散土、或者压着实心的墙 / 别的木头）
  function supported() {
    const den = W.den, loose = W.loose;
    for (let k = 0; k < bN; k++) mk[bI[k]] = 1;
    let ok = false;
    for (let k = 0; k < bN && !ok; k++) {
      const i = bI[k], y = ((i / NX) | 0) % NY, j = i - SY;
      if (y <= GY) ok = true;
      else if (!mk[j] && (den[j] * loose[j] > 64 || den[j] * (255 - loose[j]) >= 127.5)) ok = true;
      else if (A.bricks && A.bricks.list.length && A.bricks.sample((i % NX) + 0.5, y - 0.5, ((i / SZ) | 0) + 0.5) > 0.5) ok = true; // 压在砖团上
    }
    for (let k = 0; k < bN; k++) mk[bI[k]] = 0;
    return ok;
  }
  const spill = [], tiles = [];
  // 驮着的瓦落定：按块分好，从多高掉下来的就按多快摔（摔得快的碎成几片），一块块放在泥壳、散土的上面
  const TS = 11; // tiles 里每格占几个数：哪一块, 材料, 原来的格子 x y z, 此刻的世界坐标 x y z, 密度, 湿, 灼（0..255）
  function layCargo(b) {
    const g = new Map();
    for (let k = 0; k < tiles.length; k += TS) {
      let a = g.get(tiles[k]);
      if (!a) g.set(tiles[k], (a = []));
      a.push(k);
    }
    const sp = Math.sqrt(2 * G * Math.max(0, b.rest[1] - b.pos[1]));
    for (const a of g.values()) {
      const n = a.length;
      ulGrow(n);
      let cx = 0, cy = 0, cz = 0, cm = 0;
      for (let q = 0; q < n; q++) {
        const k = a[q], d = tiles[k + 8] / 255;
        ulr[q * 3] = tiles[k + 2]; ulr[q * 3 + 1] = tiles[k + 3]; ulr[q * 3 + 2] = tiles[k + 4];
        ula[q] = d; ulw[q] = tiles[k + 9]; ulb[q] = tiles[k + 10];
        cx += tiles[k + 5] * d; cy += tiles[k + 6] * d; cz += tiles[k + 7] * d; cm += d;
      }
      if (!(cm > 0)) continue;
      layUnit(n, cx / cm, cy / cm, cz / cm, b.R, tiles[a[0] + 1], sp);
    }
    tiles.length = 0;
  }
  // 落定的一格取哪里的风化：最近的那一格和它挨着的木头里最旧的那个 —— 风化只在表面一两层，
  // 转了个姿态再按格子写回去，最外面那圈半透明的常常写不下来，不取一圈的话落地的木头看上去会新一截
  function bakeAge(b, v) {
    const vol = b.vol, a2 = b.vol2;
    const sy = b.vw * 4, sz = b.vw * b.vh * 4, L = vol.length;
    let m = vol[v + 3] ? a2[v + 3] : 0;
    for (const o of [4, -4, sy, -sy, sz, -sz]) { const j = v + o; if (j >= 0 && j < L && vol[j + 3] && a2[j + 3] > m) m = a2[j + 3]; }
    return m;
  }
  function bake(b) {
    const den = W.den, loose = W.loose, wet = W.wet, burn = W.burn, temp = W.temp, timber = W.timber, tid = W.tid, tc = b.tcar;
    tiles.length = 0;
    // 差一点没挨着的，往下挪到挨着为止（接触是按采样点算的，会留一条缝；留着缝的话连通检查会当它还悬着）
    raster(b);
    for (let tries = 0; tries < 5 && bN && !supported(); tries++) { b.pos[1] -= 1; raster(b); }
    // 木纹的朝向：原来的轴转到现在，取分量最大的那个方向
    const R = b.R, gx = Math.abs(R[b.ax]), gy = Math.abs(R[3 + b.ax]), gz = Math.abs(R[6 + b.ax]);
    const code = W.FALLEN - (gy > gx && gy >= gz ? 1 : gz > gx ? 2 : 0), id = W.newTid();
    // 砖团（bricks.js）占着的格子不写：木头、泥壳都让开（占不下的泥按散土补）
    const bks = [];
    if (A.bricks) for (const K of A.bricks.list) { const c = K.bb, e = b.bb; if (!(c[0] > e[3] + 2 || c[3] < e[0] - 2 || c[1] > e[4] + 12 || c[4] < e[1] - 2 || c[2] > e[5] + 2 || c[5] < e[2] - 2)) bks.push(K); }
    const byBrick = (i) => {
      if (!bks.length) return false;
      const x = (i % NX) + 0.5, y = (((i / NX) | 0) % NY) + 0.5, z = ((i / SZ) | 0) + 0.5;
      for (const K of bks) { const c = K.bb; if (x >= c[0] && x <= c[3] && y >= c[1] && y <= c[4] && z >= c[2] && z <= c[5] && D.bodySample(K, x, y, z, g3) > 0.5) return true; }
      return false;
    };
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1, y1 = -1, z1 = -1, hot = false, wrote = 0;
    spill.length = 0;
    for (let k = 0; k < bN; k++) {
      const i = bI[k], s = bS[k], v = bV[k];
      if (byBrick(i)) continue;
      const d0 = den[i];
      let lo = (d0 * loose[i]) / 255;
      if (d0 - lo >= 0.5) {
        if (timber[i] || tid[i] !== W.CRUST) continue; // 已经有实心的东西（墙、别的木头）：不盖它
        lo = d0; // 别的木头背上结块的泥：木头是砸穿它落下来的（见 sampleNC），挤出来的当散土
      }
      const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
      if (lo > 0.02) spill.push(x, y, z, lo, wet[i], burn[i]); // 被木头占了位置的散土，一会儿撒回它上面
      den[i] = s > 0.9 ? 1 : Math.max(s, 0.55);
      loose[i] = 0;
      timber[i] = code;
      tid[i] = id;
      W.mat[i] = 0; W.mort[i] = 0;
      wet[i] = b.vol[v + 1] / 255;
      burn[i] = b.vol[v + 2] / 255;
      W.soot[i] = 0; W.wetShow[i] = b.vol[v + 1];
      W.age[i] = bakeAge(b, v);
      const t = b.tvol[v >> 2] / 255;
      if (t > temp[i]) { temp[i] = t; if (t > 0.25) hot = true; }
      W.touch(x, y, z);
      wrote++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    // 核对用：落定了几根、写回去多少体素（控制台里看 A.debris.baked）
    D.baked.n++; D.baked.vox += wrote; D.baked.src += b.n; if (!wrote) D.baked.empty++;
    if (x1 >= x0) {
      W.growBox(W.dirtyT, x0, y0, z0, x1, y1, z1);
      if (hot && A.tools) W.growBox(A.tools.hotBox, x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
    }
    if (b.cargo) {
      // 背上的那层泥：摔得越狠碎得越多。还结着块的部分（贴着木头的那几层，厚薄按 crustKeep）照现在的姿态写成实心的泥壳，
      // 其余的散成土，从各自的位置撒下去 —— 木头和泥壳已经是实心的了，土就落在它们上面、漏进木头之间的空当里
      const vw = b.vw, vh = b.vh, vd = b.vd, vol = b.vol, p = b.pos;
      const ck = (b.ck = new Uint8Array(vw * vh * vd));
      const hard = Math.min(1, Math.max(0, (b.rest[1] - p[1]) / 24)), top = b.top;
      const cx = b.bmin[0] - b.rest[0] + 0.5, cy = b.bmin[1] - b.rest[1] + 0.5, cz = b.bmin[2] - b.rest[2] + 0.5;
      let H = 1; // 这层土原来有多厚
      for (let iz = 0, i = 0; iz < vd; iz++)
        for (let iy = 0; iy < vh; iy++)
          for (let ix = 0; ix < vw; ix++, i += 4) if (!vol[i + 3] && vol[i] && !(tc && tc.has(i))) H = Math.max(H, iy - top[ix + vw * iz] + 1);
      let want = 0, wv = 0, bv = 0;
      for (let iz = 0, i = 0; iz < vd; iz++)
        for (let iy = 0; iy < vh; iy++)
          for (let ix = 0; ix < vw; ix++, i += 4) {
            if (vol[i + 3] || !vol[i]) continue;
            if (tc && tc.has(i)) {
              // 瓦：先记下来，泥壳、散土都落定了再一块块放到最上面
              const lx = ix + cx, ly = iy + cy, lz = iz + cz, t = tc.get(i);
              tiles.push(t[0], t[1], ix + b.bmin[0], iy + b.bmin[1], iz + b.bmin[2],
                p[0] + R[0] * lx + R[1] * ly + R[2] * lz, p[1] + R[3] * lx + R[4] * ly + R[5] * lz, p[2] + R[6] * lx + R[7] * ly + R[8] * lz, vol[i], vol[i + 1], vol[i + 2]);
              continue;
            }
            if (iy - top[ix + vw * iz] < H * (1 - hard * (1 - crustKeep(ix + b.bmin[0], iz + b.bmin[2])))) { ck[i >> 2] = 1; want += vol[i] / 255; wv = vol[i + 1] / 255; bv = vol[i + 2] / 255; continue; }
            const lx = ix + cx, ly = iy + cy, lz = iz + cz;
            spill.push(p[0] + R[0] * lx + R[1] * ly + R[2] * lz - 0.5, p[1] + R[3] * lx + R[4] * ly + R[5] * lz - 1.5, p[2] + R[6] * lx + R[7] * ly + R[8] * lz - 0.5, vol[i] / 255, vol[i + 1] / 255, vol[i + 2] / 255);
          }
      raster(b, true);
      for (let k = 0; k < bN; k++) {
        const i = bI[k], s = bS[k], v = bV[k];
        const d0 = den[i], lo = (d0 * loose[i]) / 255;
        if (d0 - lo >= 0.5 || byBrick(i)) continue; // 这里已经有别的木头 / 别的泥块 / 砖团：这一格的泥挤碎了（下面按差额补成散土）
        const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
        if (lo > 0.02) spill.push(x, y, z, lo, wet[i], burn[i]);
        den[i] = s > 0.9 ? 1 : Math.max(s, 0.55);
        want -= den[i];
        loose[i] = 0; timber[i] = 0; tid[i] = W.CRUST; W.mat[i] = 0; W.mort[i] = 0; W.age[i] = 0;
        wet[i] = vol[v + 1] / 255; burn[i] = vol[v + 2] / 255;
        W.soot[i] = 0; W.wetShow[i] = vol[v + 1];
        W.touch(x, y, z);
        D.baked.crust++;
      }
      // 重新采样 / 被占位少写下去的那部分：补成散土撒在泥壳上，总量不变
      for (let k = 0; want > 0.02; k += 7, want -= 1) {
        if (bN) { const i = bI[k % bN]; spill.push(i % NX, ((i / NX) | 0) % NY, (i / SZ) | 0, Math.min(1, want), wv, bv); }
        else spill.push(p[0] - 0.5, p[1] - 1.5, p[2] - 0.5, Math.min(1, want), wv, bv);
      }
      W.crustAny = true;
      D.baked.soil += (b.cargo - b.tcargo) / 255;
    }
    for (let k = 0; k < spill.length; k += 6) W.deposit(spill[k] + 0.5, spill[k + 1] + 1.5, spill[k + 2] + 0.5, spill[k + 3], spill[k + 4], spill[k + 5], 0);
    if (tiles.length) layCargo(b);
    W.fallenAny = true;
    const S = A.structure;
    if (S && S.conn) S.conn.dirty = true; // 落定的木头是不是真的托住了，让连通检查过一遍
  }

  function stepBodies(dt) {
    const bodies = D.bodies;
    if (!bodies.length) return;
    const NSUB = 2, h = dt / NSUB;
    for (let sub = 0; sub < NSUB; sub++) {
      for (const b of bodies) { b.v[1] -= G * h; prep(b); }
      findContacts(bodies);
      solve(h);
      for (const b of bodies) {
        const v = b.v, w = b.w, p = b.pos;
        if (b.cw + b.cb > 0) {
          // 挨着东西的时候多耗一点能量：滚动阻力、木头和土的磕碰
          const kv = 1 - 0.9 * h, kw = 1 - 3.2 * h;
          v[0] *= kv; v[1] *= kv; v[2] *= kv; w[0] *= kw; w[1] *= kw; w[2] *= kw;
        }
        const wl = Math.hypot(w[0], w[1], w[2]);
        if (wl > 25) { const k = 25 / wl; w[0] *= k; w[1] *= k; w[2] *= k; }
        p[0] += v[0] * h; p[1] += v[1] * h; p[2] += v[2] * h;
        spin(b.q, w, h);
      }
    }
    // 磕碰的声响和扬尘
    for (let ci = 0; ci < nct; ci++) {
      const c = CT[ci], a = c.a, sp = c.jn * a.im;
      if (sp < 25 || a.cool > 0) continue;
      a.cool = 0.12;
      const e2 = Math.min(1, sp / 150);
      P.dust(c.px, c.py + 0.5, c.pz, 1 + ((e2 * 3) | 0), 2.5, 8 + sp * 0.2, 2.5 + e2 * 4);
      D.shake += c.jn * 4e-6;
      if (D.onImpact) D.onImpact(c.jn);
    }
    for (let bi = 0; bi < bodies.length; bi++) {
      const b = bodies[bi], v = b.v, w = b.w;
      b.life += dt;
      b.cool -= dt;
      const slow = v[0] * v[0] + v[1] * v[1] + v[2] * v[2] < 100 && w[0] * w[0] + w[1] * w[1] + w[2] * w[2] < 0.5;
      b.sleepT = slow && b.cw + b.cb > 0 ? b.sleepT + dt : 0;
      // 停稳了（并且是停在不会再动的东西上；光靠别的还在动的木头托着的，等它们先落定）
      const done = (b.sleepT > 0.4 && (b.cw > 0 || b.life > 9)) || b.life > 16;
      const lost = !(b.pos[1] > -60 && b.pos[1] < 400); // 数值出了岔子：不留着
      if (done || lost) {
        if (done && !lost) bake(b);
        retire(b);
        bodies.splice(bi--, 1);
        D.abDirty = true;
        D.frags.splice(D.frags.indexOf(b), 1);
        continue;
      }
      writeXf(b);
    }
  }

  // 给瓦（tilephys.js）用：瓦和木头刚体相碰时，按木头的体积查深浅、按它的质量和惯量回给它一个冲量
  D.bodySample = bodySample; D.prepBody = prep; D.kTerm = kTerm; D.bodyImpulse = impulse;
  // 瓦那边要碰的刚体：木头刚体 + 砖团（bricks.js）。两样有增减时 abDirty，用的时候再拼
  let abL = null;
  D.abDirty = true;
  D.allB = function () {
    const BL = A.bricks ? A.bricks.list : null;
    if (!BL || !BL.length) return D.bodies;
    if (D.abDirty || !abL) { abL = D.bodies.concat(BL); D.abDirty = false; }
    return abL;
  };

  D.step = function (dt) {
    D.shake *= Math.exp(-dt * 7);
    while (D.wait.length) {
      let free = false;
      for (let s = 0; s < MAXF; s++) if (!slotUsed[s]) { free = true; break; }
      if (!free) break;
      mkBody(D.wait.shift());
    }
    D.popBricks();
    D.stripTiles();
    stepEarth(dt);
    stepBodies(dt);
    if (A.bricks) A.bricks.step(dt);
  };
})(window.A);
