// 掉下来的砖：不再一块块摆回网格，而是成团的刚体。
//   · 从墙上脱开时按砖缝分团（group）：缝好的连成一大片，缝被风雨掏过的先开，散成两三块一团、单块；
//     分团只沿砖与砖的接缝走，所以团的边是顺着砌法一皮一皮错开的台阶。
//   · 每一团跟着它所在的坠落块走，自己那一部分碰着东西才放出来（fromClump），带着坠落块在那一点的速度、角速度。
//   · 一团是一个刚体：一份自己的小体积（格式和木头刚体一样，debris.js 的 bodySample 直接能查）、
//     碰撞点取砖盒子露在表面上的角（长边再加中点）。和地面、墙、散土堆、木头刚体、别的砖团相碰；
//     瓦那边把砖团当木头刚体看（tilephys.js 的 bodies）。停稳了不写回网格，就按停下来的姿态留着。
//   · 落地摔得够狠的再按缝分一次（坏缝先开，越狠分得越碎），一团最多再分两回。
//   · 一块砖挨的一下太狠就断（brk*）：一个子步里撞上来的接触给这块砖的冲量加起来，除以一块砖的质量，过了它自己的门槛
//     就沿长边在某一格的分界上断成两截（狠过门槛两倍断成三截）；挨打那一头的一截自己成一个刚体，剩下的留在团里。
//   · 停着的轮流查一遍：托着它的东西没了就醒；四周的土埋过了一小半算埋住（不动），土少了再看。
//   · 画：每块砖一个盒子（实例），砖色、砖缝和墙上那一套一样（shaders.js 的 brickPass）。
// 一团的数据：pos / q / rest（质心的世界坐标、姿态、静止坐标 = 原来在墙上的位置），
// 每块砖 bbx（静止坐标里的盒子）、blo（排布里的砖盒子，定色差）、bfl（哪几面挨着同团的砖 / 哪几面是断开的缝）、bwt / bbn（湿、灼）
(function (A) {
  'use strict';
  const W = A.world, D = A.debris, P = A.particles;
  const GY = W.GY, NX = W.NX, NY = W.NY, NZ = W.NZ;
  const SY = NX, SZ = NX * NY;
  const B = (A.bricks = {});
  // 画的时候每块砖一个实例，传给显卡 28 个数。房子一共 1551 块砖，每块最多断成三截，8192 个实例怎么也装得下
  const MAXI = 8192, ISTR = 28;
  B.MAXI = MAXI; B.ISTR = ISTR;
  B.list = [];
  B.inst = new Float32Array(MAXI * ISTR);
  B.nInst = 0; B.dirty = true; B.peakInst = 0; B.cutInst = 0;
  // broke：断了几块砖，pieces：断出来几截，brkReq：过了门槛的次数（含没断成的）
  B.stats = { made: 0, splits: 0, wakes: 0, buried: 0, unburied: 0, singles0: 0, hits: 0, broke: 0, pieces: 0, brkReq: 0 };
  B.on = true;
  B.breakOn = true; // 砖摔断（只为对比留着的开关）

  // ---------------- 常量 ----------------
  const THR0 = 0.3;          // 分团：一条缝的强度过了它才连着
  const CMAX_T = 60;         // 整片翻倒的墙：一团最多多少块（按低频噪声分大小片，噪声低的地方是小团、单块）
  const CMAX_F = 36;         // 塌下来、垮下来的
  const CMAX_P = 3;          // 风雨掏松了一两块砖、从墙上敲下来的
  const NZ_S = 1 / 18;       // 分团用的噪声的频率（沿墙长、墙厚；竖向按皮加倍）
  const SPLIT_V = 70;        // 落地摔碎（按缝再分）的速度（体素/秒，约 2.8 m/s），缝坏了的按比例低
  const KMAX = 40;           // 一团最多几个碰撞点
  const MU = 0.6, REST = 0.1, BETA = 0.2, SLOP = 0.06;
  const SLEEP_V = 3, SLEEP_W = 0.5, SLEEP_T = 0.3;
  const STAY_D = 0.2, STAY_A = 0.1, STAY_Q = Math.cos(STAY_A / 2), STAY_T = 0.5;
  const BURY_IN = 0.45, BURY_OUT = 0.25; // 碰撞点有这么多比例埋在土里算埋住 / 少过这个比例算露出来
  // 摔断：撞上来的速度过了 BRK_VA 的接触才算一下"打"（压着的重量、慢慢挤的不算）；
  // 一块砖一个子步挨的冲量 ÷ 一块砖的质量（= 它单独挨这一下得到的速度变化，体素/秒）过了 BRK_BASE ×（BRK_LO..BRK_HI）就断。
  // 这个系数、断在哪一格都按砖在排布里的位置取哈希（不用 Math.random，也不动 seed：开关前后分团、瓦碎都不变）
  const BRK = { VA: 28, BASE: 135, LO: 0.7, HI: 1.5 }, BRK_SALT = 4517;
  B.brkSet = (o) => Object.assign(BRK, o); // 调参用：不用重载页面
  const BRK_K = 3;           // 一团一步最多断几块
  const BRK_STEP = 24;       // 全场一步最多断几块
  const BRK_MIN = 4;         // 长边短过这么多格的砖不断（断出来每截至少 2 格）

  let seed = 7, uid = 0;
  const hash = (x, y, z, s) => {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177) ^ Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  // 三维值噪声（0..1）
  function vnoise(x, y, z, s) {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z), tx = x - x0, ty = y - y0, tz = z - z0;
    const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty), uz = tz * tz * (3 - 2 * tz);
    const l = (a, b, t) => a + (b - a) * t;
    const c = (i, j, k) => hash(x0 + i, y0 + j, z0 + k, s);
    return l(l(l(c(0, 0, 0), c(1, 0, 0), ux), l(c(0, 1, 0), c(1, 1, 0), ux), uy), l(l(c(0, 0, 1), c(1, 0, 1), ux), l(c(0, 1, 1), c(1, 1, 1), ux), uy), uz);
  }

  // ---------------- 分团 ----------------
  // 一批砖（nu 块）按缝连起来：edges 每 4 个数一条缝 [a, b, 接触面的格数, 缝掉了多少 0..1]，cap[u] 每块砖所在的团最多多大。
  // 按缝的强度从强到弱连（Kruskal）；两团连起来的大小不超过两边上限里小的那个。返回每块砖的团号（0..）
  function kruskal(nu, edges, cap, thr, s) {
    const ne = edges.length >> 2, w = new Float32Array(ne), ord = new Int32Array(ne);
    for (let e = 0; e < ne; e++) {
      const a = edges[e * 4], b = edges[e * 4 + 1], ar = edges[e * 4 + 2], m = edges[e * 4 + 3];
      w[e] = (1 - m) * (1 - m) * Math.min(1, ar / 4) * (0.45 + 0.55 * hash(a, b, 17, s));
      ord[e] = e;
    }
    ord.sort((p, q) => w[q] - w[p]);
    const par = new Int32Array(nu), sz = new Int32Array(nu).fill(1), cp = Float32Array.from(cap);
    for (let u = 0; u < nu; u++) par[u] = u;
    const find = (u) => { while (par[u] !== u) { par[u] = par[par[u]]; u = par[u]; } return u; };
    for (let t = 0; t < ne; t++) {
      const e = ord[t];
      if (w[e] < thr) break;
      const a = find(edges[e * 4]), b = find(edges[e * 4 + 1]);
      if (a === b) continue;
      const c = Math.min(cp[a], cp[b]);
      if (sz[a] + sz[b] > c) continue;
      par[b] = a; sz[a] += sz[b]; cp[a] = c;
    }
    const g = new Int32Array(nu), id = new Map();
    for (let u = 0; u < nu; u++) {
      const r = find(u);
      let k = id.get(r);
      if (k === undefined) { k = id.size; id.set(r, k); }
      g[u] = k;
    }
    return g;
  }

  // 坠落块里的砖分团。keyOf(ex, k) 给第 k 格是哪一块砖。返回 { gid（每格的团号，不是砖的 -1）, nb（每格六个方向原来挨着什么：
  // 位 d = 那边原来是实的（墙、别的砖、一起掉的土），见 OFF 的顺序）, mo（每格的灰缝掉了多少） }
  const OFF = [1, -1, SY, -SY, SZ, -SZ];
  B.group = function (ex, keyOf) {
    const n = ex.n, mt = ex.mt, pos = ex.pos;
    if (!mt) return null;
    const all = new Map(), ukey = new Map(), uk = new Int32Array(n).fill(-1), units = [];
    for (let k = 0; k < n; k++) {
      const i = (pos[k * 3] | 0) + NX * ((pos[k * 3 + 1] | 0) + NY * (pos[k * 3 + 2] | 0));
      all.set(i, k);
      if (mt[k] !== 1) continue;
      const key = keyOf(ex, k);
      let u = ukey.get(key);
      if (u === undefined) { u = units.length; ukey.set(key, u); units.push({ x: 0, y: 0, z: 0, c: 0, mo: 0 }); }
      uk[k] = u;
      const U = units[u];
      U.x += pos[k * 3]; U.y += pos[k * 3 + 1]; U.z += pos[k * 3 + 2]; U.c++;
    }
    const nu = units.length;
    if (!nu) return null;
    const den = W.den, loose = W.loose, mw = W.mortWas;
    const nb = new Uint8Array(n), mo = new Uint8Array(n);
    const em = new Map(), edges = [];
    for (let k = 0; k < n; k++) {
      const u = uk[k];
      if (u < 0) continue;
      const i = (pos[k * 3] | 0) + NX * ((pos[k * 3 + 1] | 0) + NY * (pos[k * 3 + 2] | 0));
      mo[k] = mw[i];
      if (mw[i] > units[u].mo) units[u].mo = mw[i];
      let m = 0;
      for (let d = 0; d < 6; d++) {
        const j = i + OFF[d], k2 = all.get(j);
        if (k2 !== undefined) {
          const u2 = uk[k2];
          if (u2 === u) continue;
          m |= 1 << d;
          if (u2 < 0 || u2 < u) continue;
          const key = u * nu + u2;
          let e = em.get(key);
          if (e === undefined) { e = edges.length; em.set(key, e); edges.push(u, u2, 0, 0); }
          edges[e + 2]++;
          edges[e + 3] += Math.max(mw[i], mw[j]);
        } else if (den[j] * (255 - loose[j]) > 127) m |= 1 << d;
      }
      nb[k] = m;
    }
    for (let e = 0; e < edges.length; e += 4) edges[e + 3] = Math.min(1, edges[e + 3] / edges[e + 2] / 240);
    seed++;
    const cmax = ex.why === 'brick' ? CMAX_P : ex.mode === 'hinge' ? CMAX_T : CMAX_F;
    const cap = new Float32Array(nu);
    for (let u = 0; u < nu; u++) {
      const U = units[u], m = Math.min(1, U.mo / 240);
      const v = vnoise((U.x / U.c) * NZ_S, (U.y / U.c) * NZ_S * 2, (U.z / U.c) * NZ_S, seed);
      cap[u] = Math.max(1, Math.floor((1 + (cmax - 1) * v * v) * (1 - m) * (1 - m)));
    }
    const g = kruskal(nu, edges, cap, THR0, seed);
    const gid = new Int32Array(n).fill(-1);
    for (let k = 0; k < n; k++) if (uk[k] >= 0) gid[k] = g[uk[k]];
    return { gid, nb, mo };
  };

  // ---------------- 一团 ----------------
  const _o = [0, 0, 0, 0, 0, 0];
  // c：格子 { n, x, y, z（静止坐标的整数格）, dd 密度, wt 湿, bn 灼（0..255）, nb, mo }；按砖分好块，算体积、惯量、碰撞点
  function mkChunk(c, pos, q, v, w, gen) {
    const n = c.n;
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9, M = 0, mx = 0, my = 0, mz = 0;
    for (let k = 0; k < n; k++) {
      const x = c.x[k], y = c.y[k], z = c.z[k], a = c.dd[k];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
      M += a; mx += a * (x + 0.5); my += a * (y + 0.5); mz += a * (z + 0.5);
    }
    if (!(M > 0.05)) return null;
    mx /= M; my /= M; mz /= M;
    // 体积：四周各留一格（bodySample 要算梯度）
    const bx = x0 - 1, by = y0 - 1, bz = z0 - 1, vw = x1 - x0 + 3, vh = y1 - y0 + 3, vd = z1 - z0 + 3;
    const vol = new Uint8Array(vw * vh * vd * 4), ci = new Int32Array(vw * vh * vd);
    // 每格属于哪一块砖（排布里的盒子；不在排布里的按格自己算一块）
    const bmap = new Map(), bi = new Int32Array(n), blo = [];
    let ixx = 0, iyy = 0, izz = 0, ixy = 0, ixz = 0, iyz = 0;
    for (let k = 0; k < n; k++) {
      const x = c.x[k], y = c.y[k], z = c.z[k], a = c.dd[k];
      const vp = x - bx + vw * (y - by + vh * (z - bz));
      vol[vp * 4] = Math.min(255, Math.round(a * 255)); vol[vp * 4 + 1] = c.wt[k]; vol[vp * 4 + 2] = c.bn[k];
      ci[vp] = k + 1;
      let id = W.MAT[1] ? W.MAT[1].box(x, y, z, _o) : -1;
      if (id < 0) { id = -1 - (x + NX * (y + NY * z)); _o[0] = x; _o[1] = y; _o[2] = z; }
      let b = bmap.get(id);
      if (b === undefined) { b = blo.length / 3; bmap.set(id, b); blo.push(_o[0], _o[1], _o[2]); }
      bi[k] = b;
      const dx = x + 0.5 - mx, dy = y + 0.5 - my, dz = z + 0.5 - mz;
      ixx += a * (dy * dy + dz * dz + 0.17); iyy += a * (dx * dx + dz * dz + 0.17); izz += a * (dx * dx + dy * dy + 0.17);
      ixy -= a * dx * dy; ixz -= a * dx * dz; iyz -= a * dy * dz;
    }
    const nB = blo.length / 3;
    const Ib = new Float64Array(9);
    {
      const c00 = iyy * izz - iyz * iyz, c01 = ixz * iyz - ixy * izz, c02 = ixy * iyz - ixz * iyy;
      const id = 1 / (ixx * c00 + ixy * c01 + ixz * c02);
      Ib[0] = c00 * id; Ib[1] = Ib[3] = c01 * id; Ib[2] = Ib[6] = c02 * id;
      Ib[4] = (ixx * izz - ixz * ixz) * id; Ib[5] = Ib[7] = (ixy * ixz - ixx * iyz) * id; Ib[8] = (ixx * iyy - ixy * ixy) * id;
    }
    // 每块砖：格子的包围盒、哪几面挨着同团的砖（画缝）、哪几面原来挨着东西现在断开了（灰浆粘着）、湿、灼、缝掉了多少
    // 断面（c.fx：每格六个方向，位 d 同 OFF 的顺序 = 这一面是摔断的新茬）：bfr 每块砖哪几面是断面（着色器的面位），bms 每块砖的质量
    const fx = c.fx, bfr = new Uint8Array(nB), bms = new Float32Array(nB);
    const bbx = new Int16Array(nB * 6), bfl = new Uint16Array(nB), bwt = new Uint8Array(nB), bbn = new Uint8Array(nB), bmo = new Uint8Array(nB), bcn = new Int32Array(nB);
    const sw = new Float32Array(nB), sb = new Float32Array(nB), sm = new Float32Array(nB);
    for (let b = 0; b < nB; b++) { bbx[b * 6] = bbx[b * 6 + 1] = bbx[b * 6 + 2] = 32767; bbx[b * 6 + 3] = bbx[b * 6 + 4] = bbx[b * 6 + 5] = -32768; }
    const occ = (x, y, z) => { const ix = x - bx, iy = y - by, iz = z - bz; return ix < 0 || iy < 0 || iz < 0 || ix >= vw || iy >= vh || iz >= vd ? 0 : ci[ix + vw * (iy + vh * iz)]; };
    const DX = [1, -1, 0, 0, 0, 0], DY = [0, 0, 1, -1, 0, 0], DZ = [0, 0, 0, 0, 1, -1];
    const FB = [2, 1, 8, 4, 32, 16]; // OFF 的方向 → 着色器里的面位（-x 1, +x 2, -y 4, +y 8, -z 16, +z 32）
    const FI = [1, 0, 3, 2, 5, 4]; // 同上，面的序号（-x 0, +x 1, -y 2, +y 3, -z 4, +z 5）
    for (let k = 0; k < n; k++) {
      const b = bi[k], x = c.x[k], y = c.y[k], z = c.z[k], o = b * 6;
      if (x < bbx[o]) bbx[o] = x; if (y < bbx[o + 1]) bbx[o + 1] = y; if (z < bbx[o + 2]) bbx[o + 2] = z;
      if (x + 1 > bbx[o + 3]) bbx[o + 3] = x + 1; if (y + 1 > bbx[o + 4]) bbx[o + 4] = y + 1; if (z + 1 > bbx[o + 5]) bbx[o + 5] = z + 1;
      sw[b] += c.wt[k]; sb[b] += c.bn[k]; sm[b] += c.mo[k]; bcn[b]++; bms[b] += c.dd[k];
      const f = fx ? fx[k] : 0;
      for (let d = 0; d < 6; d++) {
        const o2 = occ(x + DX[d], y + DY[d], z + DZ[d]);
        if (o2) { if (bi[o2 - 1] !== b) bfl[b] |= FB[d]; }
        else if (f & (1 << d)) bfr[b] |= FB[d]; // 断面：没有灰浆
        else if (c.nb[k] & (1 << d)) bfl[b] |= FB[d] << 6;
      }
    }
    for (let b = 0; b < nB; b++) { bwt[b] = sw[b] / bcn[b]; bbn[b] = sb[b] / bcn[b]; bmo[b] = sm[b] / bcn[b]; }
    // 烟熏、火燎按面记（c.sf：每格六个面，着色器的面序 -x +x -y +y -z +z）：从墙上掉下来的这一刻，
    // 只有原来露在外面的那几面（不挨着同团的砖、原来也不挨着东西）带着墙上的烟熏；原来在墙里的面、断开的缝是干净的。
    // 掉下来以后再挨火，露着的那几面另外往上加（见 B.burnFire）。每块砖每面取它那几格里最黑的
    // 砖的一面里有几格是断开的（被掏过一半的砖），着色器把整面画成断面，这一面就不带烟熏
    if (!c.sf) {
      c.sf = new Uint8Array(n * 6);
      for (let k = 0; k < n; k++)
        for (let d = 0; d < 6; d++)
          if (!occ(c.x[k] + DX[d], c.y[k] + DY[d], c.z[k] + DZ[d]) && !(c.nb[k] & (1 << d)) && !(fx && fx[k] & (1 << d)) && !(bfl[bi[k]] & (FB[d] | (FB[d] << 6)))) c.sf[k * 6 + FI[d]] = c.bn[k];
    }
    const bsk = new Uint8Array(nB * 6);
    for (let k = 0; k < n; k++) for (let f = 0; f < 6; f++) { const o = bi[k] * 6 + f; if (c.sf[k * 6 + f] > bsk[o]) bsk[o] = c.sf[k * 6 + f]; }
    // 碰撞点：砖盒子的角（八个格子里至少有一个空的，才是露在表面上的），长过 4 格的边再加中点；去重，多了按最远点留 KMAX 个
    const seen = new Set(), cand = [];
    const surf = (X, Y, Z) => { for (let a = 0; a < 8; a++) if (!occ(X - 1 + (a & 1), Y - 1 + ((a >> 1) & 1), Z - 1 + ((a >> 2) & 1))) return true; return false; };
    const addP = (X, Y, Z) => { const key = X * 4 + 1e4 * (Y * 4) + 1e8 * (Z * 4); if (seen.has(key)) return; seen.add(key); cand.push(X, Y, Z); };
    for (let b = 0; b < nB; b++) {
      const o = b * 6, ax = bbx[o], ay = bbx[o + 1], az = bbx[o + 2], cx = bbx[o + 3], cy = bbx[o + 4], cz = bbx[o + 5];
      for (let a = 0; a < 8; a++) {
        const X = a & 1 ? cx : ax, Y = a & 2 ? cy : ay, Z = a & 4 ? cz : az;
        if (Number.isInteger(X) && surf(X, Y, Z)) addP(X, Y, Z);
      }
      // 长边的中点（砖长 6 格：躺在一条棱上时中间不会陷进去）
      const hx = (ax + cx) / 2, hz = (az + cz) / 2;
      if (cx - ax >= 4) for (const Y of [ay, cy]) for (const Z of [az, cz]) if (surf(Math.round(hx), Y, Z)) addP(hx, Y, Z);
      if (cz - az >= 4) for (const Y of [ay, cy]) for (const X of [ax, cx]) if (surf(X, Y, Math.round(hz))) addP(X, Y, hz);
      // 摔断出来的一截（短，2、3 格长）、一两块砖的小团：只有角上的点时，两团棱对着棱、角对着角能互相穿过去
      // （角正落在另一团的角上，那一点的密度到不了 0.5）—— 每条棱的中点、每个面的中心都加上（小团跟着 breakOn 走）
      if (bfr[b] || (B.breakOn && nB <= 2)) {
        const hy = (ay + cy) / 2, M = [hx, hy, hz], LO = [ax, ay, az], HI = [cx, cy, cz];
        for (let a = 0; a < 3; a++) {
          const a1 = (a + 1) % 3, a2 = (a + 2) % 3, p = [0, 0, 0], r = [0, 0, 0];
          for (const u of [LO[a1], HI[a1]]) for (const w of [LO[a2], HI[a2]]) {
            p[a] = M[a]; p[a1] = u; p[a2] = w; r[a] = Math.round(M[a]); r[a1] = u; r[a2] = w;
            if (surf(r[0], r[1], r[2])) addP(p[0], p[1], p[2]);
          }
          for (const s of [LO[a], HI[a]]) {
            p[a] = s; p[a1] = M[a1]; p[a2] = M[a2]; r[a] = s; r[a1] = Math.round(M[a1]); r[a2] = Math.round(M[a2]);
            if (surf(r[0], r[1], r[2])) addP(p[0], p[1], p[2]);
          }
        }
      }
    }
    let np = cand.length / 3;
    let pts;
    if (np <= KMAX) {
      pts = new Float32Array(np * 3);
      for (let j = 0; j < np; j++) { pts[j * 3] = cand[j * 3] - mx; pts[j * 3 + 1] = cand[j * 3 + 1] - my; pts[j * 3 + 2] = cand[j * 3 + 2] - mz; }
    } else {
      const dmin = new Float32Array(np).fill(1e30);
      let cur = 0, far = -1;
      for (let j = 0; j < np; j++) { const d = (cand[j * 3] - mx) ** 2 + (cand[j * 3 + 1] - my) ** 2 + (cand[j * 3 + 2] - mz) ** 2; if (d > far) { far = d; cur = j; } }
      pts = new Float32Array(KMAX * 3);
      for (let t = 0; t < KMAX; t++) {
        const px = cand[cur * 3], py = cand[cur * 3 + 1], pz = cand[cur * 3 + 2];
        pts[t * 3] = px - mx; pts[t * 3 + 1] = py - my; pts[t * 3 + 2] = pz - mz;
        let best = -1, bj = cur;
        for (let j = 0; j < np; j++) {
          const d = (cand[j * 3] - px) ** 2 + (cand[j * 3 + 1] - py) ** 2 + (cand[j * 3 + 2] - pz) ** 2;
          if (d < dmin[j]) dmin[j] = d;
          if (dmin[j] > best) { best = dmin[j]; bj = j; }
        }
        cur = bj;
      }
      np = KMAX;
    }
    const id = ++uid;
    const K = {
      chunk: true, id, slot: 1000 + id, c, bi, ci, nB, blo: Int32Array.from(blo), bbx, bfl, bwt, bbn, bmo, bsk, bfr, bms,
      vol, vw, vh, vd, bmin: [bx, by, bz], cargo: 0, tcargo: 0,
      mass: M, im: 1 / M, Ib, Ib0: Ib.slice(), Iw: new Float64Array(9), R: new Float64Array(9),
      pos: pos.slice(), q: q.slice(), rest: [mx, my, mz], v: v.slice(), w: w.slice(),
      pts, np, wp: new Float32Array(np * 3), bb: new Float32Array(6),
      st: 1, life: 0, sleepT: 0, stayT: 0, sp: null, gen: gen || 0, imp: 0, cw: 0, cb: 0, cs: 0, ct: 0, sup: [], wakes: 0, cool: 0, sv: 0,
    };
    D.prepBody(K);
    return K;
  }
  // 团的格子（格心）有几格落在站着的实心里（实土、砖、木头，不算浮土；地面以下不算，地面那一套自己会顶出来）；dy：整团往上挪这么多再数
  function cellsIn(K, dy) {
    const c = K.c, R = K.R, p = K.pos, r = K.rest, den = W.den, lo = W.loose;
    let m = 0;
    for (let k = 0; k < c.n; k++) {
      const lx = c.x[k] + 0.5 - r[0], ly = c.y[k] + 0.5 - r[1], lz = c.z[k] + 0.5 - r[2];
      const x = p[0] + R[0] * lx + R[1] * ly + R[2] * lz, y = p[1] + dy + R[3] * lx + R[4] * ly + R[5] * lz, z = p[2] + R[6] * lx + R[7] * ly + R[8] * lz;
      if (y < GY || x < 0 || y >= NY || z < 0 || x >= NX || z >= NZ) continue;
      const i = (x | 0) + NX * ((y | 0) + NY * (z | 0));
      if (den[i] * (255 - lo[i]) > 127) m++;
    }
    return m;
  }
  // 刚放出来的团已经有一截在站着的实心里（坠落块落地时自己先陷进了墙头 / 土里，砖团照它那一刻的姿态放出来）：
  // 往上挪到不再扎着（最多 8 格），再让它自己落下去。挪不干净的取扎得最少的那一档
  B.unstuck = 0;
  function unstick(K) {
    const lim = Math.max(1, Math.floor(0.05 * K.c.n));
    let m0 = cellsIn(K, 0);
    if (m0 <= lim) return;
    let best = 0;
    for (let dy = 0.5; dy <= 8; dy += 0.5) {
      const m = cellsIn(K, dy);
      if (m < m0) { m0 = m; best = dy; }
      if (m <= lim) break;
    }
    if (!best) return;
    K.pos[1] += best;
    K.lift = best; // 调试：往上挪了多少（dev/regress.js 的 T.ovTrace 看）
    D.prepBody(K);
    B.unstuck++;
  }
  B.nBr = 0; // 所有团里一共几块砖（= 要画的实例数），peakInst 最多的时候
  function add(K) {
    B.list.push(K);
    B.nBr += K.nB; if (B.nBr > B.peakInst) B.peakInst = B.nBr;
    B.stats.made++;
    B.dirty = true;
    D.abDirty = true;
  }
  function remove(K) {
    const i = B.list.indexOf(K);
    if (i >= 0) { B.list.splice(i, 1); B.nBr -= K.nB; }
    K.dead = true;
    B.dirty = true;
    D.abDirty = true;
  }

  // 坠落块 f 里的第 c 团（砖）碰着了：照它此刻的姿态放成一个刚体
  const KV = [0, 0, 0], KW = [0, 0, 0];
  B.fromClump = function (f, c, R) {
    const s = f.start[c], e = f.end[c], n = e - s;
    if (n <= 0) return null;
    const cs = { n: 0, x: new Int16Array(n), y: new Int16Array(n), z: new Int16Array(n), dd: new Float32Array(n), wt: new Uint8Array(n), bn: new Uint8Array(n), nb: new Uint8Array(n), mo: new Uint8Array(n) };
    for (let k = s; k < e; k++) {
      if (!(f.la[k] > 0.01)) continue;
      const m = cs.n++;
      cs.x[m] = f.lrc[k * 3]; cs.y[m] = f.lrc[k * 3 + 1]; cs.z[m] = f.lrc[k * 3 + 2];
      cs.dd[m] = f.la[k]; cs.wt[m] = f.lat[k * 2]; cs.bn[m] = f.lat[k * 2 + 1];
      cs.nb[m] = f.lnb ? f.lnb[k] : 63; cs.mo[m] = f.lmo ? f.lmo[k] : 0;
    }
    if (!cs.n) return null;
    trim(cs);
    D.kin(f, KV, KW);
    // 先按原位算出质心，再换到坠落块此刻的姿态下
    let M = 0, mx = 0, my = 0, mz = 0;
    for (let k = 0; k < cs.n; k++) { const a = cs.dd[k]; M += a; mx += a * (cs.x[k] + 0.5); my += a * (cs.y[k] + 0.5); mz += a * (cs.z[k] + 0.5); }
    mx /= M; my /= M; mz /= M;
    const lx = mx - f.rest[0], ly = my - f.rest[1], lz = mz - f.rest[2];
    const rx = R[0] * lx + R[1] * ly + R[2] * lz, ry = R[3] * lx + R[4] * ly + R[5] * lz, rz = R[6] * lx + R[7] * ly + R[8] * lz;
    const pos = [f.pos[0] + rx, f.pos[1] + ry, f.pos[2] + rz];
    const v = [KV[0] + KW[1] * rz - KW[2] * ry, KV[1] + KW[2] * rx - KW[0] * rz, KV[2] + KW[0] * ry - KW[1] * rx];
    const K = mkChunk(cs, pos, f.q, v, KW, 0);
    if (K) { unstick(K); add(K); if (K.nB === 1) B.stats.singles0++; }
    return K;
  };
  function trim(cs) {
    for (const k of ['x', 'y', 'z', 'dd', 'wt', 'bn', 'nb', 'mo']) cs[k] = cs[k].slice(0, cs.n);
  }

  // 没有坠落块的空位（debris.js 的 dumpLoose）：就在原处按缝分好团，从原位开始掉
  B.direct = function (ex, ks, gid) {
    const groups = new Map();
    for (const k of ks) { const g = gid ? gid[k] : 0; let a = groups.get(g); if (!a) groups.set(g, (a = [])); a.push(k); }
    for (const a of groups.values()) {
      const n = a.length;
      const cs = { n, x: new Int16Array(n), y: new Int16Array(n), z: new Int16Array(n), dd: new Float32Array(n), wt: new Uint8Array(n), bn: new Uint8Array(n), nb: new Uint8Array(n).fill(63), mo: new Uint8Array(n) };
      for (let q = 0; q < n; q++) {
        const k = a[q];
        cs.x[q] = Math.floor(ex.pos[k * 3]); cs.y[q] = Math.floor(ex.pos[k * 3 + 1]); cs.z[q] = Math.floor(ex.pos[k * 3 + 2]);
        cs.dd[q] = ex.dd[k]; cs.wt[q] = ex.at[k * 4]; cs.bn[q] = ex.at[k * 4 + 1];
        if (ex.bnb) cs.nb[q] = ex.bnb[k];
        if (ex.bmo) cs.mo[q] = ex.bmo[k];
      }
      let M = 0, mx = 0, my = 0, mz = 0;
      for (let k = 0; k < n; k++) { const d = cs.dd[k]; M += d; mx += d * (cs.x[k] + 0.5); my += d * (cs.y[k] + 0.5); mz += d * (cs.z[k] + 0.5); }
      if (!(M > 0.05)) continue;
      const K = mkChunk(cs, [mx / M, my / M, mz / M], [0, 0, 0, 1], ex.v0 || [0, 0, 0], [0, 0, 0], 0);
      if (K) { unstick(K); add(K); }
    }
  };

  // ---------------- 查询 ----------------
  const g3 = [0, 0, 0];
  // 世界里一点在不在哪一团砖里：返回最大的密度（0..1）
  B.sample = function (x, y, z) {
    const L = B.list;
    let s = 0;
    for (let q = 0; q < L.length; q++) {
      const K = L[q], bb = K.bb;
      if (x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5]) continue;
      const v = D.bodySample(K, x, y, z, g3);
      if (v > s) s = v;
    }
    return s;
  };

  // ---------------- 解接触 ----------------
  const CT = [];
  let nct = 0;
  function contact(a, b, px, py, pz, nx, ny, nz, d) {
    let c = CT[nct];
    if (!c) c = CT[nct] = { a: null, b: null, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, d: 0, jn: 0, jt: 0, kn: 0, kt: 0, tg: 0, va: 0, bx: 0 };
    nct++;
    c.a = a; c.b = b; c.px = px; c.py = py; c.pz = pz; c.nx = nx; c.ny = ny; c.nz = nz; c.d = d; c.jn = 0; c.jt = 0; c.kn = 0; c.kt = 0; c.va = 0; c.bx = 0;
    if (a.chunk) { if (!b) { a.cw++; a.cs++; } else { a.cb++; if (!b.chunk) a.ct++; else if (b.st !== 1) a.cs++; } }
    if (b && b.chunk) b.cb++;
  }
  // 反过来查：站着的实心体素（实土、砖、木头，不算浮土）的角扎进了团里。
  // 团的碰撞点只在砖盒子的角和长边中点上，墙的一条棱顶在团的一面中间时，点都碰不着它，
  // 团就绕着这条棱转进墙里（卡在墙洞里的团、斜靠在山墙砖基里皮上的团）。
  // 只看露在外面的体素（六面里至少一面挨着不实的格），每个取 8 个角往格里缩 0.1 的点；
  // 扎进团的面里超过 WI_D 的才算接触（贴着放的、刚碰上的不算，免得改了平常的落地）
  const WI_D = 0.2, WC = [0.1, 0.9], WI_MAX = 24, WI_CAP = 1024;
  const WP = new Float32Array(WI_CAP * 7), WO = [];
  let nwp = 0;
  const solidI = (i) => W.den[i] * (255 - W.loose[i]) > 127;
  function worldInto(K) {
    const bb = K.bb, den = W.den;
    const x0 = Math.max(1, Math.floor(bb[0])), x1 = Math.min(NX - 2, Math.floor(bb[3]));
    const y0 = Math.max(GY, Math.floor(bb[1])), y1 = Math.min(NY - 2, Math.floor(bb[4]));
    const z0 = Math.max(1, Math.floor(bb[2])), z1 = Math.min(NZ - 2, Math.floor(bb[5]));
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const i = x + NX * (y + NY * z);
          if (den[i] < 0.5 || !solidI(i) || nwp >= WI_CAP) continue;
          if (solidI(i + 1) && solidI(i - 1) && solidI(i + SY) && solidI(i - SY) && solidI(i + SZ) && solidI(i - SZ)) continue;
          // 格心离团的格子都在一格以外（密度是 0）：角也扎不进团的面里 WI_D 那么深，跳过
          if (!(D.bodySample(K, x + 0.5, y + 0.5, z + 0.5, g3) > 0)) continue;
          for (let a = 0; a < 8 && nwp < WI_CAP; a++) {
            const px = x + WC[a & 1], py = y + WC[(a >> 1) & 1], pz = z + WC[a >> 2];
            const s = D.bodySample(K, px, py, pz, g3);
            if (s <= 0.5) continue;
            const gl = Math.hypot(g3[0], g3[1], g3[2]);
            // 角已经在团的格子中间（密度满了、没有梯度）的不管：在那之前它的面上的点已经接住了
            if (gl <= 0.05) continue;
            const d = (s - 0.5) / gl;
            if (d > WI_D) { const o = nwp++ * 7; WP[o] = px; WP[o + 1] = py; WP[o + 2] = pz; WP[o + 3] = g3[0] / gl; WP[o + 4] = g3[1] / gl; WP[o + 5] = g3[2] / gl; WP[o + 6] = Math.min(d, 1.5); }
          }
        }
    // 多了只留最深的 WI_MAX 个（一团贴着墙面滑的时候一面墙的棱角能有几十上百个，解接触跟着慢）
    let n = nwp;
    if (n > WI_MAX) {
      WO.length = n;
      for (let k = 0; k < n; k++) WO[k] = k;
      WO.sort((p, q) => WP[q * 7 + 6] - WP[p * 7 + 6]);
      n = WI_MAX;
    } else { WO.length = n; for (let k = 0; k < n; k++) WO[k] = k; }
    for (let k = 0; k < n; k++) { const o = WO[k] * 7; contact(K, null, WP[o], WP[o + 1], WP[o + 2], WP[o + 3], WP[o + 4], WP[o + 5], WP[o + 6]); }
    B.wiN += n;
    nwp = 0;
  }
  const ov = (a, b) => !(a[0] > b[3] || a[3] < b[0] || a[1] > b[4] || a[4] < b[1] || a[2] > b[5] || a[5] < b[2]);
  // 一个刚体（砖团或木头）的采样点去查另一个的体积
  function pointsInto(a, o) {
    const wp = a.wp, cb = o.bb;
    for (let j = 0, p = 0; j < a.np; j++, p += 3) {
      const x = wp[p], y = wp[p + 1], z = wp[p + 2];
      if (x < cb[0] || x > cb[3] || y < cb[1] || y > cb[4] || z < cb[2] || z > cb[5]) continue;
      const s = D.bodySample(o, x, y, z, g3);
      if (s <= 0.5) continue;
      const gl = Math.hypot(g3[0], g3[1], g3[2]);
      if (gl > 0.05) contact(a, o, x, y, z, -g3[0] / gl, -g3[1] / gl, -g3[2] / gl, Math.min((s - 0.5) / gl, 1.5));
    }
  }
  // ---------------- 砖团碰砖团：按一块块砖的盒子求交 ----------------
  // 采样点查对方的密度：点扎进去超过半格，密度满了、没有梯度，这一点就不算接触了，两团慢慢挤着挤着整块滑进去。
  // 这里每块砖当一个有向盒子（静止坐标里的 bbx，同一团的砖共用一个姿态），两块砖按分离轴求交：
  // 面对面的把扎进来那一面的四个角裁到被扎那一面的范围里，留最多 4 个点；棱对棱的取两条棱最近的一点。
  // 深度、法向扎到多深都有（直到两块砖的中心错过去），面的法向是准的，按网格对齐的砖也有一整面的接触。
  // 挨着同团另一块砖的那一面（整面都挨着）不往外推：从那一面推出去等于推进同团的那块砖里，换别的轴。
  B.boxOn = true; // 测试开关：关掉 = 砖团之间照旧用采样点（解接触收尾的那一遍 settle、没挪窝就睡也跟着关，和以前一模一样，对比用）
  B.bxN = 0;      // 调试：盒子求交生成的接触数
  const PAIR_MAX = 8;           // 一对团最多留几个接触（整面墙那么大的一团压在另一团上，不让它把解接触撑爆）
  const DEEP = 0.5;             // 一对团扎得比这深就只认一个方向（见 boxPair）
  const FACE_K = 0.95, FACE_E = 0.02; // 棱对棱的深度要比面对面的小这么多才用棱（按网格对齐时棱的轴是退化的）
  // 每块砖六个面里哪几面整面都挨着同团的别的砖（位 d 同 OFF 的顺序：+x -x +y -y +z -z）
  function boxCover(K) {
    const c = K.c, n = c.n, bm = K.bmin, vw = K.vw, vh = K.vh, vd = K.vd, bi = K.bi, nB = K.nB, bbx = K.bbx;
    const at = (x, y, z) => { const ix = x - bm[0], iy = y - bm[1], iz = z - bm[2]; return ix < 0 || iy < 0 || iz < 0 || ix >= vw || iy >= vh || iz >= vd ? 0 : K.ci[ix + vw * (iy + vh * iz)]; };
    const tot = new Int32Array(nB * 6), cov = new Int32Array(nB * 6), DX = [1, -1, 0, 0, 0, 0], DY = [0, 0, 1, -1, 0, 0], DZ = [0, 0, 0, 0, 1, -1];
    for (let k = 0; k < n; k++) {
      const b = bi[k], o = b * 6, crd = [c.x[k], c.y[k], c.z[k]];
      for (let d = 0; d < 6; d++) {
        const a = d >> 1;
        // 这一格在这块砖这一面的最外一层上
        if (d & 1 ? crd[a] !== bbx[o + a] : crd[a] !== bbx[o + 3 + a] - 1) continue;
        tot[o + d]++;
        const j = at(c.x[k] + DX[d], c.y[k] + DY[d], c.z[k] + DZ[d]);
        if (j && bi[j - 1] !== b) cov[o + d]++;
      }
    }
    const cv = new Uint8Array(nB);
    for (let b = 0; b < nB; b++) for (let d = 0; d < 6; d++) if (tot[b * 6 + d] && cov[b * 6 + d] === tot[b * 6 + d]) cv[b] |= 1 << d;
    return cv;
  }
  // 每块砖的世界坐标：中心、半边长（静止坐标的轴上）、世界里的包围盒；整团的包围盒。停着的团姿态不变就不重算
  function boxPrep(K) {
    const p = K.pos, q = K.q, nB = K.nB, R = K.R, r = K.rest, bbx = K.bbx;
    let k = K.bxk;
    if (k && k[0] === p[0] && k[1] === p[1] && k[2] === p[2] && k[3] === q[0] && k[4] === q[1] && k[5] === q[2] && k[6] === q[3]) return;
    if (!k) {
      k = K.bxk = new Float64Array(7);
      K.bxc = new Float64Array(nB * 3); K.bxa = new Float64Array(nB * 6); K.bxb = new Float64Array(6); K.bxe = new Float64Array(nB * 3);
      for (let b = 0; b < nB; b++) for (let a = 0; a < 3; a++) K.bxe[b * 3 + a] = (bbx[b * 6 + 3 + a] - bbx[b * 6 + a]) / 2;
      K.bxv = boxCover(K);
    }
    k[0] = p[0]; k[1] = p[1]; k[2] = p[2]; k[3] = q[0]; k[4] = q[1]; k[5] = q[2]; k[6] = q[3];
    const C = K.bxc, AB = K.bxa, E = K.bxe, bb = K.bxb;
    bb[0] = bb[1] = bb[2] = 1e9; bb[3] = bb[4] = bb[5] = -1e9;
    for (let b = 0; b < nB; b++) {
      const o = b * 6, e0 = E[b * 3], e1 = E[b * 3 + 1], e2 = E[b * 3 + 2];
      const lx = (bbx[o] + bbx[o + 3]) / 2 - r[0], ly = (bbx[o + 1] + bbx[o + 4]) / 2 - r[1], lz = (bbx[o + 2] + bbx[o + 5]) / 2 - r[2];
      const cx = p[0] + R[0] * lx + R[1] * ly + R[2] * lz, cy = p[1] + R[3] * lx + R[4] * ly + R[5] * lz, cz = p[2] + R[6] * lx + R[7] * ly + R[8] * lz;
      C[b * 3] = cx; C[b * 3 + 1] = cy; C[b * 3 + 2] = cz;
      const hx = Math.abs(R[0]) * e0 + Math.abs(R[1]) * e1 + Math.abs(R[2]) * e2;
      const hy = Math.abs(R[3]) * e0 + Math.abs(R[4]) * e1 + Math.abs(R[5]) * e2;
      const hz = Math.abs(R[6]) * e0 + Math.abs(R[7]) * e1 + Math.abs(R[8]) * e2;
      AB[o] = cx - hx; AB[o + 1] = cy - hy; AB[o + 2] = cz - hz; AB[o + 3] = cx + hx; AB[o + 4] = cy + hy; AB[o + 5] = cz + hz;
      if (AB[o] < bb[0]) bb[0] = AB[o]; if (AB[o + 1] < bb[1]) bb[1] = AB[o + 1]; if (AB[o + 2] < bb[2]) bb[2] = AB[o + 2];
      if (AB[o + 3] > bb[3]) bb[3] = AB[o + 3]; if (AB[o + 4] > bb[4]) bb[4] = AB[o + 4]; if (AB[o + 5] > bb[5]) bb[5] = AB[o + 5];
    }
  }
  // 两块砖求交用的临时量：AX 两团的轴（世界系，A 的 0..8、B 的 9..17，每根轴 3 个数），EA / EB 半边长
  const AX = new Float64Array(18), EA = new Float64Array(3), EB = new Float64Array(3);
  // 一对团的候选接触：每个 7 个数（点 xyz、法向 xyz、深度）
  const CB_MAX = 512, CB = new Float64Array(CB_MAX * 7);
  let ncb = 0;
  // 裁剪用的多边形（最多 8 个点，两份来回倒）
  const PG0 = new Float64Array(8 * 3), PG1 = new Float64Array(8 * 3);
  function addCB(px, py, pz, nx, ny, nz, d) {
    if (ncb >= CB_MAX) return;
    const o = ncb++ * 7;
    CB[o] = px; CB[o + 1] = py; CB[o + 2] = pz; CB[o + 3] = nx; CB[o + 4] = ny; CB[o + 5] = nz; CB[o + 6] = d;
  }
  // 盒子的轴 k（偏移 o）与方向 n 几乎平行时，n 朝外的那一面整面挨着同团的砖（cv 的位）
  function coveredDir(cv, o, nx, ny, nz) {
    if (!cv) return false;
    for (let k = 0; k < 3; k++) {
      const d = AX[o + k * 3] * nx + AX[o + k * 3 + 1] * ny + AX[o + k * 3 + 2] * nz;
      if (d > 0.98) return !!(cv & (1 << (k * 2)));
      if (d < -0.98) return !!(cv & (1 << (k * 2 + 1)));
    }
    return false;
  }
  // 多边形 src（m 个点）按平面 (p - c)·u ≤ e 裁，结果放进 dst，返回点数
  function clipPl(src, m, dst, cx, cy, cz, ux, uy, uz, e) {
    let n = 0;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m, o = i * 3, o2 = j * 3;
      const di = (src[o] - cx) * ux + (src[o + 1] - cy) * uy + (src[o + 2] - cz) * uz - e;
      const dj = (src[o2] - cx) * ux + (src[o2 + 1] - cy) * uy + (src[o2 + 2] - cz) * uz - e;
      if (di <= 0 && n < 8) { dst[n * 3] = src[o]; dst[n * 3 + 1] = src[o + 1]; dst[n * 3 + 2] = src[o + 2]; n++; }
      if ((di < 0 && dj > 0) || (di > 0 && dj < 0)) {
        if (n >= 8) continue;
        const t = di / (di - dj);
        dst[n * 3] = src[o] + (src[o2] - src[o]) * t; dst[n * 3 + 1] = src[o + 1] + (src[o2 + 1] - src[o + 1]) * t; dst[n * 3 + 2] = src[o + 2] + (src[o2 + 2] - src[o + 2]) * t;
        n++;
      }
    }
    return n;
  }
  // 面对面：参考盒子（中心 r*、轴偏移 ro、半边长 ER、参考轴 ra、外法向 n* 指向另一块）对着另一块（中心 i*、轴偏移 io、半边长 EI）。
  // 接触的法向（推 A 的方向）是 (ox, oy, oz)
  function faceClip(rx, ry, rz, ro, ER, ra, nx, ny, nz, ix, iy, iz, io, EI, ox, oy, oz) {
    const rcx = rx + nx * ER[ra], rcy = ry + ny * ER[ra], rcz = rz + nz * ER[ra];
    const ua = (ra + 1) % 3, va = (ra + 2) % 3;
    const ux = AX[ro + ua * 3], uy = AX[ro + ua * 3 + 1], uz = AX[ro + ua * 3 + 2], eu = ER[ua];
    const vx = AX[ro + va * 3], vy = AX[ro + va * 3 + 1], vz = AX[ro + va * 3 + 2], ev = ER[va];
    // 扎进来的那一面：另一块的轴里和 n 最反着的那根
    let kb = 0, kd = 0;
    for (let k = 0; k < 3; k++) { const d = AX[io + k * 3] * nx + AX[io + k * 3 + 1] * ny + AX[io + k * 3 + 2] * nz; if (Math.abs(d) > Math.abs(kd)) { kd = d; kb = k; } }
    const s = kd > 0 ? -1 : 1, k1 = (kb + 1) % 3, k2 = (kb + 2) % 3;
    const fcx = ix + s * EI[kb] * AX[io + kb * 3], fcy = iy + s * EI[kb] * AX[io + kb * 3 + 1], fcz = iz + s * EI[kb] * AX[io + kb * 3 + 2];
    const ax = AX[io + k1 * 3] * EI[k1], ay = AX[io + k1 * 3 + 1] * EI[k1], az = AX[io + k1 * 3 + 2] * EI[k1];
    const bx = AX[io + k2 * 3] * EI[k2], by = AX[io + k2 * 3 + 1] * EI[k2], bz = AX[io + k2 * 3 + 2] * EI[k2];
    PG0[0] = fcx + ax + bx; PG0[1] = fcy + ay + by; PG0[2] = fcz + az + bz;
    PG0[3] = fcx - ax + bx; PG0[4] = fcy - ay + by; PG0[5] = fcz - az + bz;
    PG0[6] = fcx - ax - bx; PG0[7] = fcy - ay - by; PG0[8] = fcz - az - bz;
    PG0[9] = fcx + ax - bx; PG0[10] = fcy + ay - by; PG0[11] = fcz + az - bz;
    let m = 4;
    m = clipPl(PG0, m, PG1, rcx, rcy, rcz, ux, uy, uz, eu); if (!m) return;
    m = clipPl(PG1, m, PG0, rcx, rcy, rcz, -ux, -uy, -uz, eu); if (!m) return;
    m = clipPl(PG0, m, PG1, rcx, rcy, rcz, vx, vy, vz, ev); if (!m) return;
    m = clipPl(PG1, m, PG0, rcx, rcy, rcz, -vx, -vy, -vz, ev); if (!m) return;
    // 留在参考面以下的点；多过 4 个的留沿 u、v 最靠两头的 4 个
    let pick = 0xff;
    if (m > 4) {
      let a0 = 0, a1 = 0, b0 = 0, b1 = 0, pa0 = 1e9, pa1 = -1e9, pb0 = 1e9, pb1 = -1e9;
      for (let i = 0; i < m; i++) {
        const pu = (PG0[i * 3] - rcx) * ux + (PG0[i * 3 + 1] - rcy) * uy + (PG0[i * 3 + 2] - rcz) * uz;
        const pv = (PG0[i * 3] - rcx) * vx + (PG0[i * 3 + 1] - rcy) * vy + (PG0[i * 3 + 2] - rcz) * vz;
        if (pu < pa0) { pa0 = pu; a0 = i; } if (pu > pa1) { pa1 = pu; a1 = i; }
        if (pv < pb0) { pb0 = pv; b0 = i; } if (pv > pb1) { pb1 = pv; b1 = i; }
      }
      pick = (1 << a0) | (1 << a1) | (1 << b0) | (1 << b1);
    }
    for (let i = 0; i < m; i++) {
      if (!(pick & (1 << i))) continue;
      const px = PG0[i * 3], py = PG0[i * 3 + 1], pz = PG0[i * 3 + 2];
      const d = -((px - rcx) * nx + (py - rcy) * ny + (pz - rcz) * nz);
      if (d <= 0) continue;
      addCB(px + nx * d * 0.5, py + ny * d * 0.5, pz + nz * d * 0.5, ox, oy, oz, d);
    }
  }
  // 两块砖：A（中心 a*、半边长 EA、轴 AX[0..8]、整面挨着同团砖的面 cvA）、B（同上，轴 AX[9..17]）。接触推 A 的方向朝 +n
  function boxBox(ax, ay, az, cvA, bx, by, bz, cvB) {
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    let fp = 1e9, ft = -1, fnx = 0, fny = 0, fnz = 0;
    for (let t = 0; t < 6; t++) {
      const o = t * 3, lx = AX[o], ly = AX[o + 1], lz = AX[o + 2];
      let ra = 0, rb = 0;
      for (let k = 0; k < 3; k++) {
        ra += EA[k] * Math.abs(AX[k * 3] * lx + AX[k * 3 + 1] * ly + AX[k * 3 + 2] * lz);
        rb += EB[k] * Math.abs(AX[9 + k * 3] * lx + AX[9 + k * 3 + 1] * ly + AX[9 + k * 3 + 2] * lz);
      }
      const dist = dx * lx + dy * ly + dz * lz, pen = ra + rb - Math.abs(dist);
      if (pen < 0) return;
      if (pen >= fp) continue;
      const s = dist >= 0 ? 1 : -1, nx = lx * s, ny = ly * s, nz = lz * s;
      // A 从朝着 B 的那一面（外法向 -n）推出去、B 从朝着 A 的那一面（外法向 +n）推出去：那一面整面挨着同团的砖就不用这根轴
      if (coveredDir(cvA, 0, -nx, -ny, -nz) || coveredDir(cvB, 9, nx, ny, nz)) continue;
      fp = pen; ft = t; fnx = nx; fny = ny; fnz = nz;
    }
    let ep = 1e9, ei = -1, ej = -1, enx = 0, eny = 0, enz = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const a0 = AX[i * 3], a1 = AX[i * 3 + 1], a2 = AX[i * 3 + 2], b0 = AX[9 + j * 3], b1 = AX[9 + j * 3 + 1], b2 = AX[9 + j * 3 + 2];
      let lx = a1 * b2 - a2 * b1, ly = a2 * b0 - a0 * b2, lz = a0 * b1 - a1 * b0;
      const ll = Math.hypot(lx, ly, lz);
      if (ll < 1e-3) continue;
      lx /= ll; ly /= ll; lz /= ll;
      let ra = 0, rb = 0;
      for (let k = 0; k < 3; k++) {
        ra += EA[k] * Math.abs(AX[k * 3] * lx + AX[k * 3 + 1] * ly + AX[k * 3 + 2] * lz);
        rb += EB[k] * Math.abs(AX[9 + k * 3] * lx + AX[9 + k * 3 + 1] * ly + AX[9 + k * 3 + 2] * lz);
      }
      const dist = dx * lx + dy * ly + dz * lz, pen = ra + rb - Math.abs(dist);
      if (pen < 0) return;
      if (pen < ep) { const s = dist >= 0 ? 1 : -1; ep = pen; ei = i; ej = j; enx = lx * s; eny = ly * s; enz = lz * s; }
    }
    if (ei >= 0 && (ft < 0 || ep < FACE_K * fp - FACE_E)) {
      // 棱对棱：A 朝着 B 的那条棱（沿轴 ei）、B 朝着 A 的那条棱（沿轴 ej），两条线段上最近的两点，取中点
      let pax = ax, pay = ay, paz = az, pbx = bx, pby = by, pbz = bz;
      for (let k = 0; k < 3; k++) {
        if (k !== ei) { const o = k * 3, s = AX[o] * enx + AX[o + 1] * eny + AX[o + 2] * enz > 0 ? -EA[k] : EA[k]; pax += AX[o] * s; pay += AX[o + 1] * s; paz += AX[o + 2] * s; }
        if (k !== ej) { const o = 9 + k * 3, s = AX[o] * enx + AX[o + 1] * eny + AX[o + 2] * enz > 0 ? EB[k] : -EB[k]; pbx += AX[o] * s; pby += AX[o + 1] * s; pbz += AX[o + 2] * s; }
      }
      const ux = AX[ei * 3], uy = AX[ei * 3 + 1], uz = AX[ei * 3 + 2], vx = AX[9 + ej * 3], vy = AX[9 + ej * 3 + 1], vz = AX[9 + ej * 3 + 2];
      const wx = pax - pbx, wy = pay - pby, wz = paz - pbz;
      const b = ux * vx + uy * vy + uz * vz, d1 = ux * wx + uy * wy + uz * wz, e1 = vx * wx + vy * wy + vz * wz, den = 1 - b * b;
      let s = den > 1e-6 ? (b * e1 - d1) / den : 0;
      s = Math.max(-EA[ei], Math.min(EA[ei], s));
      let t = Math.max(-EB[ej], Math.min(EB[ej], e1 + b * s));
      s = Math.max(-EA[ei], Math.min(EA[ei], b * t - d1));
      const qax = pax + ux * s, qay = pay + uy * s, qaz = paz + uz * s, qbx = pbx + vx * t, qby = pby + vy * t, qbz = pbz + vz * t;
      addCB((qax + qbx) / 2, (qay + qby) / 2, (qaz + qbz) / 2, enx, eny, enz, ep);
      return;
    }
    if (ft < 0) return;
    // 面对面：轴是 B 的就以 B 那一面为参考（外法向 +n），是 A 的就以 A 那一面为参考（外法向 -n）
    if (ft >= 3) faceClip(bx, by, bz, 9, EB, ft - 3, fnx, fny, fnz, ax, ay, az, 0, EA, fnx, fny, fnz);
    else faceClip(ax, ay, az, 0, EA, ft, -fnx, -fny, -fnz, bx, by, bz, 9, EB, fnx, fny, fnz);
  }
  // 一对团（K 醒着；O 醒着或停着）：每一对包围盒相交的砖求交，候选接触多了按"先最深、再离已选的最远"留 PAIR_MAX 个。
  // 这一对里最深的一个另记进 PR（posFix 按对挪，不跟着这一团别的接触一起平均）
  const PR = [];
  let npr = 0;
  const SEL = new Uint8Array(CB_MAX), DMIN = new Float64Array(CB_MAX);
  let OL = new Int32Array(64);
  // 两团的砖盒子两两求交，候选接触放进 CB（ncb 个）
  function boxCands(K, O) {
    ncb = 0;
    boxPrep(K); boxPrep(O);
    const kb = K.bxb, ob = O.bxb;
    if (kb[0] > ob[3] || kb[3] < ob[0] || kb[1] > ob[4] || kb[4] < ob[1] || kb[2] > ob[5] || kb[5] < ob[2]) return;
    const Ra = K.R, Rb = O.R;
    for (let i = 0; i < 3; i++) {
      AX[i * 3] = Ra[i]; AX[i * 3 + 1] = Ra[3 + i]; AX[i * 3 + 2] = Ra[6 + i];
      AX[9 + i * 3] = Rb[i]; AX[9 + i * 3 + 1] = Rb[3 + i]; AX[9 + i * 3 + 2] = Rb[6 + i];
    }
    const KA = K.bxa, OA = O.bxa, KC = K.bxc, OC = O.bxc, KE = K.bxe, OE = O.bxe, KV2 = K.bxv, OV = O.bxv;
    // O 里只有碰得着 K 整团包围盒的砖才可能碰着 K 的哪一块砖：先挑出来
    if (OL.length < O.nB) OL = new Int32Array(O.nB * 2);
    let nol = 0;
    for (let b = 0; b < O.nB; b++) {
      const p = b * 6;
      if (!(OA[p] > kb[3] || OA[p + 3] < kb[0] || OA[p + 1] > kb[4] || OA[p + 4] < kb[1] || OA[p + 2] > kb[5] || OA[p + 5] < kb[2])) OL[nol++] = b;
    }
    for (let a = 0; a < K.nB; a++) {
      const o = a * 6;
      if (KA[o] > ob[3] || KA[o + 3] < ob[0] || KA[o + 1] > ob[4] || KA[o + 4] < ob[1] || KA[o + 2] > ob[5] || KA[o + 5] < ob[2]) continue;
      EA[0] = KE[a * 3]; EA[1] = KE[a * 3 + 1]; EA[2] = KE[a * 3 + 2];
      for (let t = 0; t < nol; t++) {
        const b = OL[t], p = b * 6;
        if (KA[o] > OA[p + 3] || KA[o + 3] < OA[p] || KA[o + 1] > OA[p + 4] || KA[o + 4] < OA[p + 1] || KA[o + 2] > OA[p + 5] || KA[o + 5] < OA[p + 2]) continue;
        EB[0] = OE[b * 3]; EB[1] = OE[b * 3 + 1]; EB[2] = OE[b * 3 + 2];
        boxBox(KC[a * 3], KC[a * 3 + 1], KC[a * 3 + 2], KV2[a], OC[b * 3], OC[b * 3 + 1], OC[b * 3 + 2], OV[b]);
      }
    }
  }
  function boxPair(K, O) {
    boxCands(K, O);
    if (!ncb) return;
    let first = 0;
    for (let i = 1; i < ncb; i++) if (CB[i * 7 + 6] > CB[first * 7 + 6]) first = i;
    SEL.fill(0, 0, ncb); DMIN.fill(1e30, 0, ncb);
    let left = ncb;
    // 扎得深（一小截整个陷在一大片里）：各对砖的法向会互相顶着（这块砖往上推、那块砖往下推），小的那一团被大的带着走、出不来。
    // 这时整对只认一个方向：候选里最顺着"从 O 的质心指向 K 的质心"的那个法向，和它反着的候选不要
    if (CB[first * 7 + 6] > DEEP) {
      let cx = K.pos[0] - O.pos[0], cy = K.pos[1] - O.pos[1], cz = K.pos[2] - O.pos[2];
      const cl = Math.hypot(cx, cy, cz) || 1;
      cx /= cl; cy /= cl; cz /= cl;
      let bi = first, bd = -2;
      for (let i = 0; i < ncb; i++) { const o = i * 7, d = CB[o + 3] * cx + CB[o + 4] * cy + CB[o + 5] * cz; if (d > bd) { bd = d; bi = i; } }
      const o0 = bi * 7, nx = CB[o0 + 3], ny = CB[o0 + 4], nz = CB[o0 + 5];
      first = -1;
      for (let i = 0; i < ncb; i++) {
        const o = i * 7;
        if (CB[o + 3] * nx + CB[o + 4] * ny + CB[o + 5] * nz < 0) { SEL[i] = 2; left--; }
        else if (first < 0 || CB[o + 6] > CB[first * 7 + 6]) first = i;
      }
    }
    const n = Math.min(left, PAIR_MAX);
    let cur = first;
    for (let t = 0; t < n; t++) {
      SEL[cur] = 1;
      const o = cur * 7;
      contact(K, O, CB[o], CB[o + 1], CB[o + 2], CB[o + 3], CB[o + 4], CB[o + 5], Math.min(CB[o + 6], 3));
      CT[nct - 1].bx = 1;
      if (t + 1 >= n) break;
      let best = -1, bj = -1;
      for (let j = 0; j < ncb; j++) {
        if (SEL[j]) continue;
        const d = (CB[j * 7] - CB[o]) ** 2 + (CB[j * 7 + 1] - CB[o + 1]) ** 2 + (CB[j * 7 + 2] - CB[o + 2]) ** 2;
        if (d < DMIN[j]) DMIN[j] = d;
        if (DMIN[j] > best) { best = DMIN[j]; bj = j; }
      }
      if (bj < 0) break;
      cur = bj;
    }
    B.bxN += n;
    const o = first * 7;
    let r = PR[npr];
    if (!r) r = PR[npr] = { a: null, b: null, nx: 0, ny: 0, nz: 0, d: 0 };
    npr++;
    r.a = K; r.b = O; r.nx = CB[o + 3]; r.ny = CB[o + 4]; r.nz = CB[o + 5]; r.d = CB[o + 6];
  }

  function findContacts(aw, L, TB) {
    nct = 0; npr = 0;
    for (const K of aw) { K.cw = 0; K.cb = 0; K.cs = 0; K.ct = 0; }
    for (const K of aw) {
      const wp = K.wp;
      for (let j = 0, p = 0; j < K.np; j++, p += 3) {
        const x = wp[p], y = wp[p + 1], z = wp[p + 2];
        if (x < 3) contact(K, null, x, y, z, 1, 0, 0, 3 - x);
        else if (x > NX - 3) contact(K, null, x, y, z, -1, 0, 0, x - (NX - 3));
        if (z < 3) contact(K, null, x, y, z, 0, 0, 1, 3 - z);
        else if (z > NZ - 3) contact(K, null, x, y, z, 0, 0, -1, z - (NZ - 3));
        if (y < GY) contact(K, null, x, y, z, 0, 1, 0, Math.min(GY - y, 1.5));
        else if (y < NY - 1.5 && x > 1 && x < NX - 1 && z > 1 && z < NZ - 1) {
          const s = W.sampleGrad(x, y, z, g3);
          if (s > 0.5) {
            const gl = Math.hypot(g3[0], g3[1], g3[2]);
            if (gl > 0.05) contact(K, null, x, y, z, -g3[0] / gl, -g3[1] / gl, -g3[2] / gl, Math.min((s - 0.5) / gl, 1.5));
            else contact(K, null, x, y, z, 0, 1, 0, 0.5);
          }
        }
      }
      worldInto(K);
      // 砖团碰砖团：按砖盒子（两边都醒着的一对只算一次）；关掉时照旧用采样点
      if (B.boxOn) { for (const O of L) if (O !== K && (O.st !== 1 || K.id < O.id) && ov(K.bb, O.bb)) boxPair(K, O); }
      else for (const O of L) if (O !== K && ov(K.bb, O.bb)) pointsInto(K, O);
      for (const T of TB) if (ov(K.bb, T.bb)) pointsInto(K, T);
    }
    // 停着的团的点也查醒着的团：只查醒着的团的点时，大团落下来正压在一小团（断出来的一截、半块砖）上，大团的点都在小团外头，
    // 整个把小团吞进去。跟着 breakOn 走（关掉时和以前一样，对比用）；按砖盒子求交时用不着
    if (B.breakOn && !B.boxOn) for (const K of aw) for (const O of L) if (O.st !== 1 && ov(O.bb, K.bb)) pointsInto(O, K);
    // 木头碰砖团（木头自己那一套只查体素和别的木头）
    for (const T of TB) for (const O of L) if (ov(T.bb, O.bb)) pointsInto(T, O);
  }
  function kT(b, rx, ry, rz, nx, ny, nz) { return b.im ? D.kTerm(b, rx, ry, rz, nx, ny, nz) : 0; }
  function imp(b, rx, ry, rz, jx, jy, jz) { if (b.im) D.bodyImpulse(b, rx, ry, rz, jx, jy, jz); }
  function solve(h) {
    for (let it = 0; it < 6; it++) {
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
          c.va = vn < 0 ? -vn : 0; // 这一子步开始时撞上来的速度（摔断用；木头的接触一样算）
          c.kn = kT(a, rax, ray, raz, nx, ny, nz) + (b ? kT(b, rbx, rby, rbz, nx, ny, nz) : 0);
          // 扎进去的不靠速度往外顶（会把一堆砖顶得一直抖），解完以后直接挪出来（posFix）
          c.tg = vn < -30 ? -REST * vn : 0;
          if (!a.chunk || (b && !b.chunk)) c.tg = Math.max(c.tg, Math.min((0.18 * Math.max(c.d - 0.12, 0)) / h, 24)); // 木头和砖团之间：照木头那一套往外顶
          // 撞击速度：落地分团、砸醒停着的砖团用
          if (vn < 0) {
            if (a.chunk && -vn > a.imp) a.imp = -vn;
            if (b && b.chunk) {
              if (-vn > b.imp) b.imp = -vn;
              if (b.st !== 1 && -vn > 25 && a.mass > 0.3 * b.mass) b.wakeReq = 1;
            }
          }
        }
        if (!(c.kn > 0)) continue;
        let dj = (c.tg - vn) / c.kn;
        const j0 = c.jn;
        c.jn = Math.max(j0 + dj, 0);
        dj = c.jn - j0;
        if (dj !== 0) {
          imp(a, rax, ray, raz, dj * nx, dj * ny, dj * nz);
          if (b) imp(b, rbx, rby, rbz, -dj * nx, -dj * ny, -dj * nz);
          vx = a.v[0] + a.w[1] * raz - a.w[2] * ray; vy = a.v[1] + a.w[2] * rax - a.w[0] * raz; vz = a.v[2] + a.w[0] * ray - a.w[1] * rax;
          if (b) { vx -= b.v[0] + b.w[1] * rbz - b.w[2] * rby; vy -= b.v[1] + b.w[2] * rbx - b.w[0] * rbz; vz -= b.v[2] + b.w[0] * rby - b.w[1] * rbx; }
          vn = vx * nx + vy * ny + vz * nz;
        }
        let tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
        const tl = Math.hypot(tx, ty, tz), room = MU * c.jn - c.jt;
        if (tl > 1e-3 && room > 0) {
          tx /= tl; ty /= tl; tz /= tl;
          // 切向的有效质量：第一轮按那时的切向算一次，后面几轮切向变化不大，照用
          if (!c.kt) c.kt = kT(a, rax, ray, raz, tx, ty, tz) + (b ? kT(b, rbx, rby, rbz, tx, ty, tz) : 0);
          const kt = c.kt;
          if (!(kt > 0)) continue;
          let jt = tl / kt;
          if (jt > room) jt = room;
          c.jt += jt;
          imp(a, rax, ray, raz, -jt * tx, -jt * ty, -jt * tz);
          if (b) imp(b, rbx, rby, rbz, jt * tx, jt * ty, jt * tz);
        }
      }
    }
    if (B.boxOn) settle();
  }
  // 一摞醒着的团互相压着：上面那几轮是一个接触一个接触地来回分摊，没有热启动，地面托住的力一轮只往上传一层，
  // 压在上面的团每一子步都剩着往下的速度，靠 posFix 一点点挪回来——挪是不带摩擦的，一堆砖就慢慢往四下里淌，好几秒睡不下；
  // 压在底下的团最后挨的一下常常是上面那一团往下压的，带着往地里、往墙里去的速度出这一步。
  // 收尾从低到高再走一遍，只动上面的那一团：顶着体素、顶着睡下的团的接触（它们本来就不动）让这一团在这一点上停住；
  // 两团都醒着、竖着顶的接触把下面那一团当成不动的，上面那一团跟着它的速度停住
  // （低处的先算完，高处的跟着走；压下去的分量前面几轮已经给过下面那一团）。不动 c.jn：摔断、声响照前面几轮的算
  const SH = [];
  function settle() {
    let n = 0;
    for (let ci = 0; ci < nct; ci++) {
      const c = CT[ci], a = c.a, b = c.b;
      if (!a.chunk || a.st !== 1) continue;
      if (!b || (b.chunk && (b.st !== 1 || c.ny > 0.5 || c.ny < -0.5))) SH[n++] = c;
    }
    SH.length = n;
    if (!n) return;
    SH.sort((p, q) => p.py - q.py);
    for (let i = 0; i < n; i++) {
      const c = SH[i], fixed = !c.b || c.b.st !== 1, s = fixed || c.ny > 0 ? 1 : -1, up = s > 0 ? c.a : c.b;
      const nx = c.nx * s, ny = c.ny * s, nz = c.nz * s;
      const rx = c.px - up.pos[0], ry = c.py - up.pos[1], rz = c.pz - up.pos[2];
      let vx = up.v[0] + up.w[1] * rz - up.w[2] * ry, vy = up.v[1] + up.w[2] * rx - up.w[0] * rz, vz = up.v[2] + up.w[0] * ry - up.w[1] * rx;
      if (!fixed) {
        const lo = s > 0 ? c.b : c.a, lx = c.px - lo.pos[0], ly = c.py - lo.pos[1], lz = c.pz - lo.pos[2];
        vx -= lo.v[0] + lo.w[1] * lz - lo.w[2] * ly; vy -= lo.v[1] + lo.w[2] * lx - lo.w[0] * lz; vz -= lo.v[2] + lo.w[0] * ly - lo.w[1] * lx;
      }
      const vn = vx * nx + vy * ny + vz * nz;
      if (!(vn < 0)) continue;
      const k = D.kTerm(up, rx, ry, rz, nx, ny, nz);
      if (!(k > 0)) continue;
      const j = -vn / k;
      D.bodyImpulse(up, rx, ry, rz, j * nx, j * ny, j * nz);
    }
  }
  // 扎进去的挪出来：每个接触按深度的一部分沿法向挪（两团之间按质量分），只平移、不带速度
  const PX = new Map();
  function posFix() {
    PX.clear();
    const pair = B.boxOn;
    if (pair) WN.clear();
    for (let ci = 0; ci < nct; ci++) {
      const c = CT[ci], a = c.a, b = c.b;
      if (pair) {
        if (c.bx) continue;
        // 顶着体素的方向（地面、墙、土堆）：砖团之间挪的时候不往这些方向里挪
        if (!b && a.st === 1) {
          let l = WN.get(a);
          if (!l) WN.set(a, (l = []));
          let dup = false;
          for (let k = 0; k < l.length && !dup; k += 3) dup = l[k] * c.nx + l[k + 1] * c.ny + l[k + 2] * c.nz > 0.95;
          if (!dup && l.length < 24) l.push(c.nx, c.ny, c.nz);
        }
      }
      const d = c.d - SLOP;
      if (d <= 0) continue;
      const ia = a.chunk && a.st === 1 ? a.im : 0, ib = b && b.chunk && b.st === 1 ? b.im : 0;
      const s = ia + ib;
      if (!(s > 0)) continue;
      const m = Math.min(d * BETA, 0.25);
      if (ia) { let e = PX.get(a); if (!e) PX.set(a, (e = [0, 0, 0, 0])); const k = (m * ia) / s; e[0] += c.nx * k; e[1] += c.ny * k; e[2] += c.nz * k; e[3]++; }
      if (ib) { let e = PX.get(b); if (!e) PX.set(b, (e = [0, 0, 0, 0])); const k = (m * ib) / s; e[0] -= c.nx * k; e[1] -= c.ny * k; e[2] -= c.nz * k; e[3]++; }
    }
    // 同一团的几个点各自要挪：取平均再放大一点（几个点一起扎进去时挪得够）
    if (!pair) { for (const [K, e] of PX) { const k = Math.min(1, 2 / e[3]) ; K.pos[0] += e[0] * k; K.pos[1] += e[1] * k; K.pos[2] += e[2] * k; } return; }
    // 砖团之间（盒子求交）：一对团按它最深的那一点挪，不和这一团别的接触一起平均（三个砖对砖的接触夹在十个落地的接触里，
    // 平均下来只挪五分之一，挤着的两团越陷越深）。一团几样要挪的按每根轴取正向最大、反向最大相加：
    // 同一个方向的几样不叠加（不会挪过头），两边夹着的互相抵掉。
    // 一团顶着地面、墙往哪边挪不动，这一对就全挪另一团（不然大团压着小块，小块被一点点挪进墙头、地里）；
    // 挪完的量再把顶进体素里的那一部分去掉
    PQ.clear();
    const put = (K, x, y, z) => {
      let e = PQ.get(K);
      if (!e) PQ.set(K, (e = [0, 0, 0, 0, 0, 0]));
      if (x > e[0]) e[0] = x; else if (x < e[3]) e[3] = x;
      if (y > e[1]) e[1] = y; else if (y < e[4]) e[4] = y;
      if (z > e[2]) e[2] = z; else if (z < e[5]) e[5] = z;
    };
    const blk = (K, nx, ny, nz) => {
      const l = WN.get(K);
      if (l) for (let k = 0; k < l.length; k += 3) if (l[k] * nx + l[k + 1] * ny + l[k + 2] * nz < -0.5) return true;
      return false;
    };
    for (let i = 0; i < npr; i++) {
      const r = PR[i], a = r.a, b = r.b, d = r.d - SLOP;
      if (d <= 0) continue;
      let ia = a.st === 1 ? a.im : 0, ib = b.st === 1 ? b.im : 0;
      if (ia && ib) {
        const ba = blk(a, r.nx, r.ny, r.nz), bb = blk(b, -r.nx, -r.ny, -r.nz);
        if (ba && !bb) ia = 0; else if (bb && !ba) ib = 0;
      }
      const s = ia + ib;
      if (!(s > 0)) continue;
      const m = Math.min(d * BETA, 0.25);
      if (ia) { const k = (m * ia) / s; put(a, r.nx * k, r.ny * k, r.nz * k); }
      if (ib) { const k = (m * ib) / s; put(b, -r.nx * k, -r.ny * k, -r.nz * k); }
    }
    for (const [K, e] of PQ) {
      let x = e[0] + e[3], y = e[1] + e[4], z = e[2] + e[5];
      const l = WN.get(K);
      if (l) for (let k = 0; k < l.length; k += 3) { const t = x * l[k] + y * l[k + 1] + z * l[k + 2]; if (t < 0) { x -= t * l[k]; y -= t * l[k + 1]; z -= t * l[k + 2]; } }
      e[0] = e[1] = e[2] = e[3] = e[4] = e[5] = 0;
      put(K, x, y, z);
    }
    for (const [K, e] of PX) { const k = Math.min(1, 2 / e[3]); put(K, e[0] * k, e[1] * k, e[2] * k); }
    for (const [K, e] of PQ) { K.pos[0] += e[0] + e[3]; K.pos[1] += e[1] + e[4]; K.pos[2] += e[2] + e[5]; }
  }
  const PQ = new Map(), WN = new Map();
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

  // ---------------- 睡、醒 ----------------
  const onTimber = (K) => K.ct > 0 && K.cs === 0 && K.cb === K.ct;
  function sleep(K) {
    K.st = 2; K.sleepT = 0; K.stayT = 0;
    K.v[0] = K.v[1] = K.v[2] = 0; K.w[0] = K.w[1] = K.w[2] = 0;
    K.im = 0; K.Ib.fill(0);
    D.prepBody(K);
    // 托着它的：这一步里把它往上顶的接触（体素、别的砖团、木头刚体）
    // 每条 SUPN 个数：种类（0 体素 1 砖团 2 木头刚体）, 世界坐标 xyz, 那样东西, 那一点在它自己坐标里的位置 xyz（砖团看它挪没挪）
    const sup = (K.sup = []);
    K.supC = false;
    const put = (t, x, y, z, O) => {
      let lx = 0, ly = 0, lz = 0;
      if (O) { const R = O.R, dx = x - O.pos[0], dy = y - O.pos[1], dz = z - O.pos[2]; lx = R[0] * dx + R[3] * dy + R[6] * dz; ly = R[1] * dx + R[4] * dy + R[7] * dz; lz = R[2] * dx + R[5] * dy + R[8] * dz; }
      if (t === 1) K.supC = true;
      sup.push(t, x, y, z, O, lx, ly, lz);
    };
    for (let ci = 0; ci < nct; ci++) {
      const c = CT[ci];
      if (c.a === K && c.ny > 0.3) {
        if (!c.b) { if (c.py >= GY + 0.05) put(0, c.px, c.py, c.pz, null); }
        else put(c.b.chunk ? 1 : 2, c.px, c.py, c.pz, c.b);
      } else if (c.b === K && c.ny < -0.3) put(c.a.chunk ? 1 : 2, c.px, c.py, c.pz, c.a);
      if (sup.length >= SUPN * 12) break;
    }
    B.dirty = true;
  }
  const SUPN = 8, MOVE_T = 0.2;
  // 托着它的那一团在那一点上挪开了 MOVE_T 以上
  function movedAt(O, s, k) {
    const R = O.R, lx = s[k + 5], ly = s[k + 6], lz = s[k + 7];
    const x = O.pos[0] + R[0] * lx + R[1] * ly + R[2] * lz, y = O.pos[1] + R[3] * lx + R[4] * ly + R[5] * lz, z = O.pos[2] + R[6] * lx + R[7] * ly + R[8] * lz;
    return (x - s[k + 1]) ** 2 + (y - s[k + 2]) ** 2 + (z - s[k + 3]) ** 2 > MOVE_T * MOVE_T;
  }
  B.lost = [0, 0, 0, 0];
  function wake(K, why) {
    if (K.st === 1 || K.dead) return;
    K.st = 1; K.sleepT = 0; K.stayT = 0; K.life = Math.min(K.life, 4);
    if (K.sp) K.sp[0] = 1e9;
    K.im = 1 / K.mass; K.Ib.set(K.Ib0);
    D.prepBody(K);
    K.wakes++; B.stats.wakes++;
    if (B.onWake) B.onWake(K, why);
  }
  // 搁在醒着的砖团上的：每一步看托着它的那一点挪开了没有（挪开了才醒，那一团醒了又原地睡下的不算）
  function underCheck() {
    for (const O of B.list) {
      if (O.st !== 2 || !O.supC) continue;
      const s = O.sup;
      for (let k = 0; k < s.length; k += SUPN) {
        if (s[k] !== 1) continue;
        const S2 = s[k + 4];
        if (S2.dead || (S2.st === 1 && movedAt(S2, s, k))) { wake(O, 'under'); break; }
      }
    }
  }
  B.wake = wake;
  // 托着它的还在不在
  function supLost(K) {
    const s = K.sup;
    if (!s.length) {
      // 没记下托着的东西：只有贴着地面的才不算悬着
      for (let j = 0; j < K.np; j++) if (K.wp[j * 3 + 1] < GY + 0.1) return false;
      return true;
    }
    for (let k = 0; k < s.length; k += SUPN) {
      const t = s[k], x = s[k + 1], y = s[k + 2], z = s[k + 3], O = s[k + 4];
      // 体素：插值读数低、而且那一点所在的格子也空了才算没了（worldInto 记下的点在露着的体素的角上往里 0.1，
      // 插值掺进了旁边的空格，读数常在 0.25 以下，格子其实还在：这样的团睡下就被叫醒，一直醒醒睡睡；砖摔断以后碰上得多）。
      // 跟着 breakOn 走：关掉时和以前一模一样（对比用）
      if (t === 0) {
        const inG = B.breakOn && x >= 0 && y >= 0 && z >= 0 && x < NX && y < NY && z < NZ;
        if (W.sample(x, y, z) < 0.25 && !(inG && W.den[(x | 0) + NX * ((y | 0) + NY * (z | 0))] >= 0.5)) { B.lost[0]++; return true; }
      }
      else if (t === 1) { if (O.dead || movedAt(O, s, k)) { B.lost[1]++; return true; } }
      else if (D.bodies.indexOf(O) >= 0) { if (D.bodySample(O, x, y, z, g3) < 0.15 && W.sample(x, y, z) < 0.25) { B.lost[2]++; return true; } }
      else if (W.sample(x, y, z) < 0.2) { B.lost[3]++; return true; } // 那根木头落定写回了网格：按体素看
    }
    return false;
  }
  // 碰撞点有多少埋在土里（含浮土）
  function buriedFrac(K) {
    let n = 0;
    for (let j = 0; j < K.np; j++) if (W.sample(K.wp[j * 3], K.wp[j * 3 + 1], K.wp[j * 3 + 2]) > 0.6) n++;
    return n / K.np;
  }
  let rr = 0;
  function restCheck() {
    const L = B.list, n = L.length;
    if (!n) return;
    const K0 = Math.max(6, Math.ceil(n / 15));
    for (let q = 0; q < K0 && q < n; q++) {
      rr = rr + 1 >= n ? 0 : rr + 1;
      const K = L[rr];
      if (K.st === 2) {
        if (buriedFrac(K) >= BURY_IN) { K.st = 3; B.stats.buried++; continue; }
        if (supLost(K)) wake(K, 'support');
      } else if (K.st === 3) {
        if (buriedFrac(K) < BURY_OUT) { K.st = 2; B.stats.unburied++; if (supLost(K)) wake(K, 'unburied'); }
      }
    }
  }

  // ---------------- 落地摔开：按缝再分 ----------------
  function split(K, v) {
    const c = K.c, n = c.n, nB = K.nB;
    // 砖与砖之间的缝
    const em = new Map(), edges = [];
    const bx = K.bmin[0], by = K.bmin[1], bz = K.bmin[2], vw = K.vw, vh = K.vh;
    for (let k = 0; k < n; k++) {
      const b = K.bi[k];
      const base = c.x[k] - bx + vw * (c.y[k] - by + vh * (c.z[k] - bz));
      for (const o of [1, vw, vw * vh]) {
        const o2 = K.ci[base + o];
        if (!o2) continue;
        const b2 = K.bi[o2 - 1];
        if (b2 === b) continue;
        const lo = Math.min(b, b2), hi = Math.max(b, b2), key = lo * nB + hi;
        let e = em.get(key);
        if (e === undefined) { e = edges.length; em.set(key, e); edges.push(lo, hi, 0, 0); }
        edges[e + 2]++;
        edges[e + 3] += Math.max(c.mo[k], c.mo[o2 - 1]);
      }
    }
    for (let e = 0; e < edges.length; e += 4) edges[e + 3] = Math.min(1, edges[e + 3] / edges[e + 2] / 240);
    seed++;
    const f = (SPLIT_V / v) * (SPLIT_V / v), cap = new Float32Array(nB);
    for (let b = 0; b < nB; b++) cap[b] = Math.max(1, Math.floor(nB * f * (0.3 + 1.4 * hash(K.blo[b * 3], K.blo[b * 3 + 1], K.blo[b * 3 + 2], seed))));
    const g = kruskal(nB, edges, cap, THR0 + 0.3 * Math.min(1, v / SPLIT_V - 1), seed);
    let ng = 0;
    for (let b = 0; b < nB; b++) if (g[b] + 1 > ng) ng = g[b] + 1;
    if (ng < 2) return false;
    // 每一片：格子挑出来，质心换到此刻的姿态下，速度 = 原来那一点的速度 + 往外散开一点
    const R = K.R, cnt = new Int32Array(ng);
    for (let k = 0; k < n; k++) cnt[g[K.bi[k]]]++;
    const pieces = [];
    for (let p = 0; p < ng; p++) {
      const m = cnt[p];
      pieces.push({ n: 0, x: new Int16Array(m), y: new Int16Array(m), z: new Int16Array(m), dd: new Float32Array(m), wt: new Uint8Array(m), bn: new Uint8Array(m), nb: new Uint8Array(m), mo: new Uint8Array(m), sf: new Uint8Array(m * 6), fx: c.fx ? new Uint8Array(m) : undefined });
    }
    const bm0 = K.bmin, kci = (x, y, z) => { const ix = x - bm0[0], iy = y - bm0[1], iz = z - bm0[2]; return ix < 0 || iy < 0 || iz < 0 || ix >= K.vw || iy >= K.vh || iz >= K.vd ? 0 : K.ci[ix + K.vw * (iy + K.vh * iz)]; };
    for (let k = 0; k < n; k++) {
      const P2 = pieces[g[K.bi[k]]], m = P2.n++;
      P2.x[m] = c.x[k]; P2.y[m] = c.y[k]; P2.z[m] = c.z[k]; P2.dd[m] = c.dd[k]; P2.wt[m] = c.wt[k]; P2.bn[m] = c.bn[k];
      // 新断开的那几面也算"原来挨着东西"：同团的砖分开了，缝上粘着灰浆。只有原来挨着同团另一格的面才算 ——
      // 原来露在外面的面还是露在外面的面（以前一律 | 63，分过一次的团每一面都成了断面）
      let nb = c.nb[k];
      for (let d = 0; d < 6; d++) if (kci(c.x[k] + (d === 0 ? 1 : d === 1 ? -1 : 0), c.y[k] + (d === 2 ? 1 : d === 3 ? -1 : 0), c.z[k] + (d === 4 ? 1 : d === 5 ? -1 : 0))) nb |= 1 << d;
      if (c.fx) { P2.fx[m] = c.fx[k]; nb &= ~c.fx[k]; } // 断面上没有灰浆
      P2.nb[m] = nb; P2.mo[m] = c.mo[k];
      if (c.sf) for (let f = 0; f < 6; f++) P2.sf[m * 6 + f] = c.sf[k * 6 + f];
    }
    const spread = Math.min(12, 0.08 * v);
    remove(K);
    const kids = (K.kids = []);
    for (const cs of pieces) {
      let M = 0, mx = 0, my = 0, mz = 0;
      for (let k = 0; k < cs.n; k++) { const a = cs.dd[k]; M += a; mx += a * (cs.x[k] + 0.5); my += a * (cs.y[k] + 0.5); mz += a * (cs.z[k] + 0.5); }
      if (!(M > 0.05)) continue;
      mx /= M; my /= M; mz /= M;
      const lx = mx - K.rest[0], ly = my - K.rest[1], lz = mz - K.rest[2];
      const rx = R[0] * lx + R[1] * ly + R[2] * lz, ry = R[3] * lx + R[4] * ly + R[5] * lz, rz = R[6] * lx + R[7] * ly + R[8] * lz;
      const hl = Math.hypot(rx, rz) || 1, j = spread * (0.4 + 0.6 * hash(cs.x[0], cs.y[0], cs.z[0], seed + 5));
      const vv = [K.v[0] + K.w[1] * rz - K.w[2] * ry + (rx / hl) * j, K.v[1] + K.w[2] * rx - K.w[0] * rz, K.v[2] + K.w[0] * ry - K.w[1] * rx + (rz / hl) * j];
      const N = mkChunk(cs, [K.pos[0] + rx, K.pos[1] + ry, K.pos[2] + rz], K.q, vv, K.w, K.gen + 1);
      if (N) { N.life = K.life; N.wakes = K.wakes; add(N); kids.push(N); }
    }
    B.stats.splits++;
    return true;
  }

  // ---------------- 一块砖摔断 ----------------
  // 这块砖自己的门槛系数（0.7..1.5）、断在哪、留哪一截：都按它在排布里的位置取哈希
  const brkH = (K, b, s) => hash(K.blo[b * 3], K.blo[b * 3 + 1], K.blo[b * 3 + 2], BRK_SALT + s);
  const bkey = (K, b) => K.blo[b * 3] + NX * (K.blo[b * 3 + 1] + NY * K.blo[b * 3 + 2]);
  function keyIdx(K, key) { for (let b = 0; b < K.nB; b++) if (bkey(K, b) === key) return b; return -1; }
  // 砖的长边：哪根轴、多长
  function longAx(K, b) {
    const o = b * 6, ex = K.bbx[o + 3] - K.bbx[o], ey = K.bbx[o + 4] - K.bbx[o + 1], ez = K.bbx[o + 5] - K.bbx[o + 2];
    return ex >= ey && ex >= ez ? 0 : ez >= ey ? 2 : 1;
  }
  const brkLen = (K, b) => { const a = longAx(K, b); return K.bbx[b * 6 + 3 + a] - K.bbx[b * 6 + a]; };
  // 世界里一点 → 团的静止坐标
  function toRest(K, px, py, pz, o) {
    const R = K.R, x = px - K.pos[0], y = py - K.pos[1], z = pz - K.pos[2];
    o[0] = R[0] * x + R[3] * y + R[6] * z + K.rest[0]; o[1] = R[1] * x + R[4] * y + R[7] * z + K.rest[1]; o[2] = R[2] * x + R[5] * y + R[8] * z + K.rest[2];
  }
  // 静止坐标里离这一点最近的砖盒子（接触点多半在盒子的角上、面上）
  function brickNear(K, lx, ly, lz) {
    let best = -1, bd = 1e9;
    const bx = K.bbx;
    for (let b = 0; b < K.nB; b++) {
      const o = b * 6;
      const dx = Math.max(bx[o] - lx, 0, lx - bx[o + 3]), dy = Math.max(bx[o + 1] - ly, 0, ly - bx[o + 4]), dz = Math.max(bx[o + 2] - lz, 0, lz - bx[o + 5]);
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = b; if (d === 0) break; }
    }
    return best;
  }
  const BA = [];          // 这一子步挨了打的团
  const BQ = new Map();   // 这一步要断的：团 → [{ key, r（过门槛几倍）, v（冲量 ÷ 砖的质量）, l（挨打那一点，静止坐标） }]
  const _l = [0, 0, 0];
  function addBlow(K, px, py, pz, J) {
    toRest(K, px, py, pz, _l);
    const b = brickNear(K, _l[0], _l[1], _l[2]);
    if (b < 0) return;
    if (!K.bj || K.bj.length < K.nB) { K.bj = new Float32Array(K.nB); K.bjl = new Float32Array(K.nB * 3); }
    if (!K.bjOn) { K.bjOn = 1; BA.push(K); }
    K.bj[b] += J; K.bjl[b * 3] += J * _l[0]; K.bjl[b * 3 + 1] += J * _l[1]; K.bjl[b * 3 + 2] += J * _l[2];
  }
  // 解完一个子步的接触：撞上来够快的接触把冲量记到接触点所在的那块砖上（两边是砖团就两边都记，停着的被砸的也记）；
  // 打在浮土上的算一半（接触点后面那一格是浮土）。加完看哪块砖过了门槛，记进 BQ（这一步末尾再断）
  function blows() {
    const lo = W.loose, den = W.den;
    for (let ci = 0; ci < nct; ci++) {
      const c = CT[ci];
      if (!(c.va > BRK.VA) || !(c.jn > 0)) continue;
      const a = c.a, b = c.b;
      if (!(a.chunk || (b && b.chunk))) continue;
      let J = c.jn;
      if (!b && c.py >= GY) {
        const qx = (c.px - c.nx * 0.6) | 0, qy = (c.py - c.ny * 0.6) | 0, qz = (c.pz - c.nz * 0.6) | 0;
        const i = qx + NX * (qy + NY * qz), i0 = (c.px | 0) + NX * ((c.py | 0) + NY * (c.pz | 0));
        if (qx >= 0 && qx < NX && qy >= 0 && qy < NY && qz >= 0 && qz < NZ && ((lo[i] > 127 && den[i] > 0.3) || (lo[i0] > 127 && den[i0] > 0.3))) J *= 0.5;
      }
      if (a.chunk) addBlow(a, c.px, c.py, c.pz, J);
      if (b && b.chunk) addBlow(b, c.px, c.py, c.pz, J);
    }
    for (const K of BA) {
      K.bjOn = 0;
      const bj = K.bj, bl = K.bjl;
      for (let b = 0; b < K.nB; b++) {
        const J = bj[b];
        if (!(J > 0)) continue;
        const v = J / Math.max(K.bms[b], 18), th = BRK.BASE * (BRK.LO + (BRK.HI - BRK.LO) * brkH(K, b, 0));        // 断过的（一截）不再断；短砖不断
        if (v > th && !K.bfr[b] && brkLen(K, b) >= BRK_MIN) {
          let q = BQ.get(K);
          if (!q) BQ.set(K, (q = []));
          const key = bkey(K, b);
          let e = null;
          for (const x of q) if (x.key === key) { e = x; break; }
          if (!e) { q.push((e = { key, r: 0, v: 0, l: [0, 0, 0] })); B.stats.brkReq++; }
          if (v / th > e.r) { e.r = v / th; e.v = v; e.l[0] = bl[b * 3] / J; e.l[1] = bl[b * 3 + 1] / J; e.l[2] = bl[b * 3 + 2] / J; }
        }
        bj[b] = 0; bl[b * 3] = bl[b * 3 + 1] = bl[b * 3 + 2] = 0;
      }
    }
    BA.length = 0;
  }
  // 记下要断的那一团这一步里已经按缝分开了（split）：顺着 kids 找到现在装着这块砖的那一团
  function liveOf(K, key) {
    for (let g = 0; g < 8 && K; g++) {
      if (!K.dead) return keyIdx(K, key) >= 0 ? K : null;
      if (!K.kids) return null;
      let nx = null;
      for (const N of K.kids) if (keyIdx(N, key) >= 0) { nx = N; break; }
      K = nx;
    }
    return null;
  }
  // 扬尘、碎屑只是看的：用自己的随机数，不动 Math.random（模拟里用着它，开关前后要能逐项对比）
  let prng = 1;
  const rnd32 = () => {
    prng = (prng + 0x6d2b79f5) | 0;
    let t = Math.imul(prng ^ (prng >>> 15), 1 | prng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // (x, y, z) 挨打那一点：扬尘在那儿；(cx, cy, cz) 断口正中：碎屑从断口往上、往四周崩
  // （放在挨打那一点的话，平着落地的砖那一点在砖底下，碎屑全压在砖下面看不见）
  function puff(x, y, z, v, vx, vy, vz, cx, cy, cz) {
    const mr = Math.random;
    Math.random = rnd32;
    try {
      const e = Math.min(1, v / 300);
      P.dust(x, y + 0.3, z, 2 + ((e * 3) | 0), 1.6, 10 + 10 * e, 2 + 2.5 * e);
      if (P.bchips) P.bchips(cx, cy, cz, 4 + ((e * 5) | 0), vx, vy + 14 + 12 * e, vz, 14 + 20 * e);
    } finally { Math.random = mr; }
  }
  // 团 K 里 q 这几块砖断开：每块砖沿长边断在一格的分界上（偏一头的多），两截（狠过门槛两倍且够长的三截，每截至少 2 格）。
  // 挨打那一头的一截自己成一个刚体，剩下那一截留在团里、照旧和挨着的砖连着；剩下的格子再按面连通分一次
  // （断的这块砖原来把两边连起来的话，团就散成两团；一块砖的团断了就是两三截各走各的）。
  // 断面（c.fx）上没有灰浆、没有烟熏；原来那几面的烟熏、灰浆照旧。返回断了几块
  const DXA = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  function breakUp(K, q) {
    const c = K.c, n = c.n, bbx = K.bbx, R = K.R;
    const grp = new Int32Array(n); // 0 = 留在团里，≥ 1 = 断下来自己走的那一截
    const fx = c.fx ? c.fx.slice() : new Uint8Array(n), nb = c.nb.slice();
    const pushes = []; // 断下来的每一截：{ g, a（轴）, s（往哪边推 ±1 × 隔了几截）, v, stay（同一块砖留下的那一格） }
    const crd = [c.x, c.y, c.z];
    let ng = 1, nbrk = 0;
    for (const e of q) {
      const b = keyIdx(K, e.key);
      if (b < 0 || K.bfr[b]) continue;
      const a = longAx(K, b), o = b * 6, a0 = bbx[o + a], L = bbx[o + 3 + a] - a0;
      if (L < BRK_MIN) continue;
      const h1 = brkH(K, b, 1);
      let c1 = 2, c2 = 1e9;
      if (e.r > 2 && L >= 6) {
        // 三截：所有分法里按哈希挑一种
        const opts = [];
        for (let i = 2; i <= L - 4; i++) for (let j = i + 2; j <= L - 2; j++) opts.push(i, j);
        const s = Math.min(opts.length / 2 - 1, Math.floor((h1 * opts.length) / 2));
        c1 = opts[s * 2]; c2 = opts[s * 2 + 1];
      } else {
        // 两截：断在离正中远的地方的多（6 格长的砖 2+4、4+2 各约四成，3+3 约两成）
        const m = L / 2, wt = (i) => 1 + (1.5 * Math.abs(i - m)) / Math.max(1, m - 2);
        let tot = 0;
        for (let i = 2; i <= L - 2; i++) tot += wt(i);
        let t = h1 * tot;
        c1 = L - 2;
        for (let i = 2; i <= L - 2; i++) { t -= wt(i); if (t < 0) { c1 = i; break; } }
      }
      const np = c2 < 1e8 ? 3 : 2;
      const part = (t) => (t >= c1 ? 1 : 0) + (t >= c2 ? 1 : 0);
      // 挨打的那一截走；两截时另一截留下，三截时离挨打那一点远的那一头留下
      const lt = Math.min(L - 0.5, Math.max(0.5, e.l[a] - a0)), pb = part(Math.floor(lt));
      const ps = np === 2 ? 1 - pb : pb === 0 ? 2 : pb === 2 ? 0 : lt - c1 < c2 - lt ? 2 : 0;
      const gOf = [0, 0, 0];
      for (let p = 0; p < np; p++) if (p !== ps) { gOf[p] = ng++; pushes.push({ g: gOf[p], a, s: p - ps, v: e.v, stay: -1 }); }
      let stay = -1;
      const bpa = 1 << (a * 2), bma = 1 << (a * 2 + 1); // 这根轴上 + / - 方向的面位（OFF 的顺序）
      for (let k = 0; k < n; k++) {
        if (K.bi[k] !== b) continue;
        const t = crd[a][k] - a0, p = part(t);
        grp[k] = gOf[p];
        if (p === ps && stay < 0) stay = k;
        let f = 0;
        if (t === c1 - 1 || t === c2 - 1) f |= bpa;
        if (t === c1 || t === c2) f |= bma;
        if (f) { fx[k] |= f; nb[k] &= ~f; }
      }
      for (const P2 of pushes) if (P2.stay < 0) P2.stay = stay;
      nbrk++; B.stats.broke++; B.stats.pieces += np;
      // 扬尘、碎屑：挨打那一点
      const lx = e.l[0] - K.rest[0], ly = e.l[1] - K.rest[1], lz = e.l[2] - K.rest[2];
      const rx = R[0] * lx + R[1] * ly + R[2] * lz, ry = R[3] * lx + R[4] * ly + R[5] * lz, rz = R[6] * lx + R[7] * ly + R[8] * lz;
      // 断口正中（砖盒子的中心挪到第一道断口上），世界坐标
      const cl = [(bbx[o] + bbx[o + 3]) / 2 - K.rest[0], (bbx[o + 1] + bbx[o + 4]) / 2 - K.rest[1], (bbx[o + 2] + bbx[o + 5]) / 2 - K.rest[2]];
      cl[a] = a0 + c1 - K.rest[a];
      const qx = K.pos[0] + R[0] * cl[0] + R[1] * cl[1] + R[2] * cl[2], qy = K.pos[1] + R[3] * cl[0] + R[4] * cl[1] + R[5] * cl[2], qz = K.pos[2] + R[6] * cl[0] + R[7] * cl[1] + R[8] * cl[2];
      puff(K.pos[0] + rx, K.pos[1] + ry, K.pos[2] + rz, e.v, K.v[0] * 0.3, Math.max(0, K.v[1]) * 0.3, K.v[2] * 0.3, qx, qy + 1.1, qz);
    }
    if (!nbrk) return 0;
    // 留下的格子按面连通分开
    const comp = new Int32Array(n).fill(-1), stk = [];
    const bm = K.bmin, vw = K.vw, vh = K.vh, vd = K.vd;
    const cAt = (x, y, z) => { const ix = x - bm[0], iy = y - bm[1], iz = z - bm[2]; return ix < 0 || iy < 0 || iz < 0 || ix >= vw || iy >= vh || iz >= vd ? 0 : K.ci[ix + vw * (iy + vh * iz)]; };
    let nc = 0;
    for (let k0 = 0; k0 < n; k0++) {
      if (grp[k0] || comp[k0] >= 0) continue;
      comp[k0] = nc; stk.push(k0);
      while (stk.length) {
        const k = stk.pop();
        for (let d = 0; d < 6; d++) {
          const j = cAt(c.x[k] + (d === 0 ? 1 : d === 1 ? -1 : 0), c.y[k] + (d === 2 ? 1 : d === 3 ? -1 : 0), c.z[k] + (d === 4 ? 1 : d === 5 ? -1 : 0)) - 1;
          if (j < 0 || grp[j] || comp[j] >= 0) continue;
          comp[j] = nc; stk.push(j);
        }
      }
      nc++;
    }
    // 最终每格的组号：留下的按连通块 0..nc-1，断下来的 nc..
    const G = nc + ng - 1, gid = new Int32Array(n), cnt = new Int32Array(G);
    for (let k = 0; k < n; k++) { gid[k] = grp[k] ? nc + grp[k] - 1 : comp[k]; cnt[gid[k]]++; }
    const cs = [];
    for (let g = 0; g < G; g++) {
      const m = cnt[g];
      cs.push({ n: 0, x: new Int16Array(m), y: new Int16Array(m), z: new Int16Array(m), dd: new Float32Array(m), wt: new Uint8Array(m), bn: new Uint8Array(m), nb: new Uint8Array(m), mo: new Uint8Array(m), sf: new Uint8Array(m * 6), fx: new Uint8Array(m), M: 0, mx: 0, my: 0, mz: 0 });
    }
    for (let k = 0; k < n; k++) {
      const S = cs[gid[k]], m = S.n++;
      S.x[m] = c.x[k]; S.y[m] = c.y[k]; S.z[m] = c.z[k]; S.dd[m] = c.dd[k]; S.wt[m] = c.wt[k]; S.bn[m] = c.bn[k];
      S.nb[m] = nb[k]; S.mo[m] = c.mo[k]; S.fx[m] = fx[k];
      for (let f = 0; f < 6; f++) S.sf[m * 6 + f] = c.sf[k * 6 + f];
      const a = c.dd[k];
      S.M += a; S.mx += a * (c.x[k] + 0.5); S.my += a * (c.y[k] + 0.5); S.mz += a * (c.z[k] + 0.5);
    }
    // 推开：断下来的那一截沿砖的长边往外，留下那一截所在的一团往回（按质量分，动量不变）
    const dv = new Float32Array(G * 3);
    for (const p of pushes) {
      const g = nc + p.g - 1, gs = p.stay >= 0 ? gid[p.stay] : -1;
      const mp = cs[g].M, mr = gs >= 0 ? cs[gs].M : 1e9;
      const s = Math.min(6, Math.max(1.5, 0.03 * p.v)) * Math.sign(p.s) * Math.sqrt(Math.abs(p.s));
      const ax = DXA[p.a], wx = R[0] * ax[0] + R[1] * ax[1] + R[2] * ax[2], wy = R[3] * ax[0] + R[4] * ax[1] + R[5] * ax[2], wz = R[6] * ax[0] + R[7] * ax[1] + R[8] * ax[2];
      const kp = (s * mr) / (mp + mr), kr = (s * mp) / (mp + mr);
      dv[g * 3] += wx * kp; dv[g * 3 + 1] += wy * kp; dv[g * 3 + 2] += wz * kp;
      if (gs >= 0) { dv[gs * 3] -= wx * kr; dv[gs * 3 + 1] -= wy * kr; dv[gs * 3 + 2] -= wz * kr; }
    }
    remove(K);
    const kids = (K.kids = []);
    for (let g = 0; g < G; g++) {
      const S = cs[g];
      if (!(S.M > 0.05)) continue;
      const mx = S.mx / S.M, my = S.my / S.M, mz = S.mz / S.M;
      const lx = mx - K.rest[0], ly = my - K.rest[1], lz = mz - K.rest[2];
      const rx = R[0] * lx + R[1] * ly + R[2] * lz, ry = R[3] * lx + R[4] * ly + R[5] * lz, rz = R[6] * lx + R[7] * ly + R[8] * lz;
      const w = K.w;
      const vv = [K.v[0] + w[1] * rz - w[2] * ry + dv[g * 3], K.v[1] + w[2] * rx - w[0] * rz + dv[g * 3 + 1], K.v[2] + w[0] * ry - w[1] * rx + dv[g * 3 + 2]];
      delete S.M; delete S.mx; delete S.my; delete S.mz;
      const N = mkChunk(S, [K.pos[0] + rx, K.pos[1] + ry, K.pos[2] + rz], K.q, vv, w, K.gen);
      if (N) { N.life = K.life; N.wakes = K.wakes; add(N); kids.push(N); }
    }
    return nbrk;
  }
  // 这一步末尾：把记下的都断了（按缝分团之后再断：找到现在装着那块砖的团）。一团最多 BRK_K 块，全场最多 BRK_STEP 块
  function doBreaks() {
    let budget = BRK_STEP, inst = 0;
    for (const K of B.list) inst += K.nB;
    const byK = new Map();
    for (const [K0, q] of BQ) for (const e of q) {
      const K = liveOf(K0, e.key);
      if (!K) continue;
      let a = byK.get(K);
      if (!a) byK.set(K, (a = []));
      a.push(e);
    }
    BQ.clear();
    for (const [K, q] of byK) {
      if (budget <= 0) break;
      q.sort((x, y) => y.r - x.r);
      if (q.length > Math.min(BRK_K, budget)) q.length = Math.min(BRK_K, budget);
      if (inst + 2 * q.length > MAXI) break; // 画不下了就不再断（不会到这一步：8192 远多于 1551 × 3）
      const m = breakUp(K, q);
      budget -= m; inst += 2 * m;
    }
  }
  // 测试用：排布里 (rx, ry, rz) 那一格所在的那块砖（整块，36 格），放成一个刚体，质心放在 (px, py, pz)，姿态 q，速度 v
  B.testBrick = function (rx, ry, rz, px, py, pz, q, v) {
    const o = [0, 0, 0, 0, 0, 0];
    if (!W.MAT[1] || W.MAT[1].box(rx, ry, rz, o) < 0) return null;
    const m = (o[3] - o[0]) * (o[4] - o[1]) * (o[5] - o[2]);
    const cs = { n: 0, x: new Int16Array(m), y: new Int16Array(m), z: new Int16Array(m), dd: new Float32Array(m).fill(1), wt: new Uint8Array(m), bn: new Uint8Array(m), nb: new Uint8Array(m), mo: new Uint8Array(m) };
    for (let z = o[2]; z < o[5]; z++) for (let y = o[1]; y < o[4]; y++) for (let x = o[0]; x < o[3]; x++) { const k = cs.n++; cs.x[k] = x; cs.y[k] = y; cs.z[k] = z; }
    const K = mkChunk(cs, [px, py, pz], q || [0, 0, 0, 1], v || [0, 0, 0], [0, 0, 0], 0);
    if (K) add(K);
    return K;
  };

  // ---------------- 一步 ----------------
  const aw = [];
  B.ms = 0; B.msMax = 0;
  B.prof = [0, 0, 0, 0]; // 调试：找接触、解接触的毫秒，接触数，醒着的团·步
  B.wiN = 0; // 调试：站着的体素的角扎进团里生成的接触数（worldInto）
  B.step = function (dt) {
    const L = B.list;
    if (!L.length) return;
    const t0 = performance.now();
    for (const K of L) if (K.wakeReq) { K.wakeReq = 0; wake(K, 'hit'); }
    aw.length = 0;
    for (const K of L) if (K.st === 1) aw.push(K);
    if (aw.length) {
      B.prof[3] += aw.length;
      const TB = D.bodies, NSUB = 2, h = dt / NSUB, Gv = A.cfg.G;
      for (const K of aw) K.imp = 0;
      for (let sub = 0; sub < NSUB; sub++) {
        for (const K of aw) { K.v[1] -= Gv * h; D.prepBody(K); }
        for (const T of TB) D.prepBody(T);
        const ta = performance.now();
        findContacts(aw, L, TB);
        const tb = performance.now();
        solve(h);
        if (B.breakOn) blows();
        posFix();
        B.prof[0] += tb - ta; B.prof[1] += performance.now() - tb; B.prof[2] += nct;
        for (const K of aw) {
          const v = K.v, w = K.w, p = K.pos;
          if (K.cw + K.cb > 0) {
            const kv = 1 - 0.9 * h, kw = 1 - 3.2 * h;
            v[0] *= kv; v[1] *= kv; v[2] *= kv; w[0] *= kw; w[1] *= kw; w[2] *= kw;
          }
          const wl = Math.hypot(w[0], w[1], w[2]);
          if (wl > 25) { const k = 25 / wl; w[0] *= k; w[1] *= k; w[2] *= k; }
          p[0] += v[0] * h; p[1] += v[1] * h; p[2] += v[2] * h;
          spin(K.q, w, h);
        }
      }
      for (const K of aw) D.prepBody(K);
      // 磕碰的声响、扬尘
      for (let ci = 0; ci < nct; ci++) {
        const c = CT[ci], a = c.a;
        if (!a.chunk || a.cool > 0) continue;
        const sp = c.jn * a.im;
        if (sp < 25) continue;
        a.cool = 0.15;
        const e2 = Math.min(1, sp / 150);
        P.dust(c.px, c.py + 0.5, c.pz, 1 + ((e2 * 2) | 0), 2.5, 8 + sp * 0.2, 2.5 + e2 * 4);
        D.shake += c.jn * 3e-6;
        if (D.onImpact) D.onImpact(c.jn);
      }
      for (const K of aw) {
        if (K.dead) continue;
        K.life += dt; K.cool -= dt;
        // 摔得够狠：按缝再分
        const mo = K.bmo.reduce((s, x) => s + x, 0) / K.nB / 240;
        if (K.nB > 1 && K.gen < 2 && K.imp > SPLIT_V * (1 - 0.6 * mo) && K.life > 0.03) { B.stats.hits++; if (split(K, K.imp / (1 - 0.6 * mo))) continue; }
        const v = K.v, w = K.w;
        const slow = v[0] * v[0] + v[1] * v[1] + v[2] * v[2] < SLEEP_V * SLEEP_V && w[0] * w[0] + w[1] * w[1] + w[2] * w[2] < SLEEP_W * SLEEP_W;
        K.sleepT = slow && K.cw + K.cb > 0 ? K.sleepT + dt : 0;
        // 没挪窝的也算停住了（跟着 boxOn 走）：一摞醒着的团互相压着，解接触那几轮收不齐，上面的团每一步都剩一点往下的速度、
        // 又被挪回原处，人没动、速度却一直在睡的线以上，要等底下的一层层先睡下才轮到它；搁在墙棱上的半块砖接触一步有一步没有，
        // 也是原地哆嗦着不睡。位置、姿态在 STAY_T 这么久里没离开记下的那一处（STAY_D 格、STAY_A 弧度以内）就睡
        if (B.boxOn) {
          const p = K.pos, q = K.q, sp = K.sp || (K.sp = new Float64Array(7).fill(1e9));
          const dq = Math.abs(q[0] * sp[3] + q[1] * sp[4] + q[2] * sp[5] + q[3] * sp[6]);
          if ((p[0] - sp[0]) ** 2 + (p[1] - sp[1]) ** 2 + (p[2] - sp[2]) ** 2 > STAY_D * STAY_D || !(dq > STAY_Q)) {
            sp[0] = p[0]; sp[1] = p[1]; sp[2] = p[2]; sp[3] = q[0]; sp[4] = q[1]; sp[5] = q[2]; sp[6] = q[3];
            K.stayT = 0;
          } else K.stayT += dt;
        }
        // 搁在还醒着的砖团上的也睡（那一团再挪动时 underCheck 会叫醒它）；只搁在走着的木头上的等木头落定
        if (((K.sleepT > SLEEP_T || K.stayT > STAY_T) && (K.cs > 0 || K.cb > 0) && !onTimber(K)) || K.life > 20) sleep(K);
        else if (!(K.pos[1] > -60 && K.pos[1] < 400)) remove(K);
      }
      // 摔断：按缝分完以后再断（刚从坠落块放出来的团也算：它头一下碰着的就是落地那一下，靠撞上来的速度把别的挡在外面）
      if (BQ.size) doBreaks();
      B.dirty = true;
      underCheck();
    }
    restCheck();
    const ms = performance.now() - t0;
    B.ms = ms; if (ms > B.msMax) B.msMax = ms;
  };

  // ---------------- 掉下来以后挨火（tools.js 的 applyFire）：露着、朝着火的那几面熏黑（和墙上的砖一样只熏不烧） ----------------
  const FI6 = [1, 0, 3, 2, 5, 4], DX6 = [1, -1, 0, 0, 0, 0], DY6 = [0, 0, 1, -1, 0, 0], DZ6 = [0, 0, 0, 0, 1, -1];
  let bfTick = 0;
  B.burnFire = function (cx, cy, cz, r, I, dt) {
    const L = B.list;
    if (!L.length) return;
    bfTick++;
    const fy = cy + 1.5, r2 = r * r;
    for (const K of L) {
      const bb = K.bb;
      if (bb[0] > cx + r || bb[3] < cx - r || bb[1] > cy + r * 1.9 || bb[4] < cy - r || bb[2] > cz + r || bb[5] < cz - r) continue;
      const c = K.c, R = K.R, n = c.n, bm = K.bmin;
      const cin = (x, y, z) => { const ix = x - bm[0], iy = y - bm[1], iz = z - bm[2]; return ix >= 0 && iy >= 0 && iz >= 0 && ix < K.vw && iy < K.vh && iz < K.vd && K.ci[ix + K.vw * (iy + K.vh * iz)] > 0; };
      let ch = false;
      for (let k = 0; k < n; k++) {
        const lx = c.x[k] + 0.5 - K.rest[0], ly = c.y[k] + 0.5 - K.rest[1], lz = c.z[k] + 0.5 - K.rest[2];
        const wx = K.pos[0] + R[0] * lx + R[1] * ly + R[2] * lz, wy = K.pos[1] + R[3] * lx + R[4] * ly + R[5] * lz, wz = K.pos[2] + R[6] * lx + R[7] * ly + R[8] * lz;
        let dy = wy - cy;
        if (dy > 0) dy /= 1.9;
        const q = ((wx - cx) * (wx - cx) + dy * dy + (wz - cz) * (wz - cz)) / r2;
        if (q >= 1) continue;
        const hI = I * (1 - q), tgt = 76 * Math.min(1, 1.8 * hI); // 76 = 熏透的砖（W.burnByte 里烟熏折成灼是 ×0.3）
        for (let d = 0; d < 6; d++) {
          if (cin(c.x[k] + DX6[d], c.y[k] + DY6[d], c.z[k] + DZ6[d])) continue; // 挨着同团的砖：看不见
          const a = d >> 1, sg = d & 1 ? -1 : 1, nx = R[a] * sg, ny = R[3 + a] * sg, nz = R[6 + a] * sg;
          if (nx * (cx - wx) + ny * (fy - wy) + nz * (cz - wz) <= 0) continue; // 背着火
          const o = k * 6 + FI6[d], s0 = c.sf[o];
          if (tgt <= s0) continue;
          let inc = (tgt - s0) * 0.5 * hI * dt;
          if (inc < 1) inc = hash(k, bfTick, K.id, 77) < inc ? 1 : 0;
          if (inc) { c.sf[o] = Math.min(tgt, s0 + inc) | 0; ch = true; }
        }
      }
      if (ch) {
        K.bsk.fill(0);
        for (let k = 0; k < n; k++) for (let f = 0; f < 6; f++) { const o = K.bi[k] * 6 + f; if (c.sf[k * 6 + f] > K.bsk[o]) K.bsk[o] = c.sf[k * 6 + f]; }
        B.dirty = true;
      }
    }
  };

  // ---------------- 画：每块砖一个实例 ----------------
  B.pack = function () {
    const o = B.inst;
    let m = 0;
    for (const K of B.list) {
      const p = K.pos, q = K.q, r = K.rest;
      for (let b = 0; b < K.nB && m < MAXI; b++, m++) {
        const j = m * ISTR, x = b * 6;
        o[j] = p[0]; o[j + 1] = p[1]; o[j + 2] = p[2]; o[j + 3] = K.bfl[b];
        o[j + 4] = q[0]; o[j + 5] = q[1]; o[j + 6] = q[2]; o[j + 7] = q[3];
        o[j + 8] = r[0]; o[j + 9] = r[1]; o[j + 10] = r[2]; o[j + 11] = K.bwt[b] / 255;
        o[j + 12] = K.bbx[x]; o[j + 13] = K.bbx[x + 1]; o[j + 14] = K.bbx[x + 2]; o[j + 15] = K.bbn[b] / 255;
        o[j + 16] = K.bbx[x + 3]; o[j + 17] = K.bbx[x + 4]; o[j + 18] = K.bbx[x + 5]; o[j + 19] = 0;
        o[j + 20] = K.blo[b * 3]; o[j + 21] = K.blo[b * 3 + 1]; o[j + 22] = K.blo[b * 3 + 2]; o[j + 23] = K.bmo[b] / 255;
        // 每面的烟熏（字节）：三面拼一个数（24 位以内，float 存得下）
        const s = K.bsk, x6 = b * 6;
        o[j + 24] = s[x6] + 256 * s[x6 + 1] + 65536 * s[x6 + 2]; o[j + 25] = s[x6 + 3] + 256 * s[x6 + 4] + 65536 * s[x6 + 5];
        o[j + 26] = K.bfr[b]; o[j + 27] = 0; // 26：哪几面是摔断的断面（面位同 3 的低 6 位）
      }
    }
    if (B.nBr > m) B.cutInst = Math.max(B.cutInst, B.nBr - m); // 画不下的块数（应当一直是 0）
    B.nInst = m;
    B.dirty = false;
  };

  // ---------------- 射线求交带上砖团（鼠标、雨、火的落点） ----------------
  const rayPrev = W.raycast;
  W.raycast = function (ox, oy, oz, dx, dy, dz, tmax, out) {
    out.chunk = 0;
    const hit = rayPrev(ox, oy, oz, dx, dy, dz, tmax, out);
    const L = B.list;
    if (!L.length) return hit;
    let best = hit ? out.t : tmax, bk = null, bn = -1;
    for (const K of L) {
      const bb = K.bb;
      // 包围盒先筛
      let t0 = 0, t1 = best;
      for (let a = 0; a < 3 && t0 <= t1; a++) {
        const o = a ? (a === 1 ? oy : oz) : ox, d = a ? (a === 1 ? dy : dz) : dx;
        if (Math.abs(d) < 1e-9) { if (o < bb[a] || o > bb[a + 3]) t0 = 1e9; continue; }
        let ta = (bb[a] - o) / d, tb = (bb[a + 3] - o) / d;
        if (ta > tb) { const s = ta; ta = tb; tb = s; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
      }
      if (t0 > t1) continue;
      // 射线换到这一团的静止坐标里，挨块砖求交
      const R = K.R, px = ox - K.pos[0], py = oy - K.pos[1], pz = oz - K.pos[2];
      const lo = [R[0] * px + R[3] * py + R[6] * pz + K.rest[0], R[1] * px + R[4] * py + R[7] * pz + K.rest[1], R[2] * px + R[5] * py + R[8] * pz + K.rest[2]];
      const ld = [R[0] * dx + R[3] * dy + R[6] * dz, R[1] * dx + R[4] * dy + R[7] * dz, R[2] * dx + R[5] * dy + R[8] * dz];
      for (let b = 0; b < K.nB; b++) {
        let s0 = 0, s1 = best, ax = -1;
        for (let a = 0; a < 3 && s0 <= s1; a++) {
          const mn = K.bbx[b * 6 + a], mx = K.bbx[b * 6 + 3 + a];
          if (Math.abs(ld[a]) < 1e-9) { if (lo[a] < mn || lo[a] > mx) s0 = 1e9; continue; }
          let ta = (mn - lo[a]) / ld[a], tb = (mx - lo[a]) / ld[a];
          if (ta > tb) { const s = ta; ta = tb; tb = s; }
          if (ta > s0) { s0 = ta; ax = a; }
          if (tb < s1) s1 = tb;
        }
        if (s0 <= s1 && s0 < best && ax >= 0) { best = s0; bk = K; bn = ax * 2 + (ld[ax] > 0 ? 0 : 1); }
      }
    }
    if (!bk) return hit;
    const R = bk.R, ax = bn >> 1, sg = bn & 1 ? 1 : -1;
    out.t = best; out.x = ox + dx * best; out.y = oy + dy * best; out.z = oz + dz * best;
    out.nx = R[ax] * sg; out.ny = R[3 + ax] * sg; out.nz = R[6 + ax] * sg;
    out.ground = false; out.tile = -1; out.onTile = false; out.chunk = bk.id;
    return true;
  };

  B.reset = function () {
    for (const K of B.list) K.dead = true;
    B.list.length = 0;
    B.nInst = 0; B.dirty = true;
    seed = 7; uid = 0; rr = 0; bfTick = 0; prng = 1;
    BQ.clear(); BA.length = 0; B.peakInst = 0; B.cutInst = 0; B.nBr = 0;
    for (const k in B.stats) B.stats[k] = 0;
    B.lost.fill(0);
    B.ms = 0; B.msMax = 0; B.wiN = 0; B.unstuck = 0; B.bxN = 0;
    B.prof.fill(0);
    D.abDirty = true;
  };
  // 统计：砖团个数、各档大小、砖格子数
  B.count = function () {
    let cells = 0, vol = 0, bricks = 0, pieces = 0, lone = 0;
    const st = [0, 0, 0, 0];
    for (const K of B.list) {
      st[K.st]++; bricks += K.nB;
      for (let k = 0; k < K.c.n; k++) { vol += K.c.dd[k]; if (K.c.dd[k] >= 0.5) cells++; }
      // 断出来的一截（带断面的砖）、单独一截成一团的
      for (let b = 0; b < K.nB; b++) if (K.bfr[b]) pieces++;
      if (K.nB === 1 && K.bfr[0]) lone++;
    }
    return { n: B.list.length, bricks, cells, vol: +vol.toFixed(2), awake: st[1], rest: st[2], buried: st[3], pieces, lone };
  };
})(window.A);
