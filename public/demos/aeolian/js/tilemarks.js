// 瓦上的火烧痕迹（只管显示：不进受力、不进荷载，重置清零）。
// 每片瓦两面（外弧、内弧）各一张 9 × 9 的节点网（横向 a = -1..1，顺长 b = 0..1，瓦边上也有节点）记"熏烤了多少"（0..1）：
//   0.06–0.3 一层发灰发黄的烟痕，0.3–0.7 熏黑，再往上是烧透了：烟灰烧掉，露出过了火的瓦胎（发红的暗灰）。
// 痕迹按世界里一处连续的"火场"往节点上记：铺在原位的瓦，相邻两片在交界上取的是同一处的值，整片屋面上连成一片；
// 记下以后就跟着这片瓦走（碎块用的是原来那片的 (a, b)，碎的时候把整张网抄一份给新的那一格）。
// 被上一片压着的那部分瓦面、压在下一片上（或搁在椽子上）的那部分瓦底挡着，记不上；新断口的面不画（着色器里管）。
// 来源：火（笔刷，tools.js 的 applyFire）；底下烧着的木头冒上来的烟火顶到瓦底（tools.js 的 sootFrom）；
// 烟从洞口、缺瓦的地方冒出去，熏洞口一圈的瓦面。
// 显卡那边：一张 rg8 的贴图，每片瓦占 9 × 9 一块（r 外弧，g 内弧），按片号排（一行 PER 片）；改了哪几片只重传那几行（renderer.js）。
(function (A) {
  'use strict';
  const T = A.tiles, W = A.world;
  const NA = 9, NB = 9, NN = NA * NB, PER = 112, MAX = T.MAX;
  const TW = PER * NA, TH = Math.ceil(MAX / PER) * NB;
  const F = new Float32Array(MAX * 2 * NN); // [片][面][节点]
  const img = new Uint8Array(TW * TH * 2);
  const heat = new Float32Array(MAX); // 正对着火烤了多久（按火力折算的秒数），烤裂用
  const P = {
    HEAT_CRACK: true, // 瓦在火里烤得太久就地裂成 2–3 块（走 tilephys.js 的碎瓦队列）。不要这一条就改成 false
    CRACK_S: 4.5, // 正对着火（满火力）烤多少秒裂；每片按种子 ×0.75..1.25
    FIRE_K: 0.32, // 笔刷：火正中每秒记多少（火力 I = 1 时）
    TONGUE: 2.6, // 火舌往坡上、顺风的方向拉长几倍（按噪声 ×0.35..1.65）
    SMOKE_CAP: 0.24, // 火场外面那一圈烟（到 1.7 倍半径）最多熏到多少：只是一层烟痕
    WARP: 9, // 量距离前把位置按噪声扭多少（体素）：火场的边忽进忽出
    PLUME_K: 0.02, // 底下烧着的木头冒上来的一缕烟火顶到瓦底：正中记多少
    PLUME_R: 2.4, // 　　　　　　　　　　　　　　　　　　　　　在瓦底铺开多宽（半径，体素）
    VENT_K: 0.012, // 从洞口冒出去的一缕烟：熏洞口一圈的瓦面，正中记多少
    VENT_R: 4.5, // 　　　　　　　　　　　　　　　　　　　铺开多宽
    VENT_CAP: 0.55, // 　　　　　　　　　　　　　　　　　　　最多熏到多黑（烟只熏不烤）
  };
  const MK = (T.marks = { P, NA, NB, NN, PER, TW, TH, img, F, heat, lo: 0, hi: -1, full: true, cracked: 0, calls: 0 });
  const AK = new Float32Array(NN), BK = new Float32Array(NN);
  for (let ib = 0; ib < NB; ib++) for (let ia = 0; ia < NA; ia++) { AK[ia + NA * ib] = -1 + (2 * ia) / (NA - 1); BK[ia + NA * ib] = ib / (NB - 1); }
  const KC = (NN - 1) >> 1; // 正中那个节点

  function touch(i) {
    if (MK.hi < MK.lo) { MK.lo = MK.hi = i; return; }
    if (i < MK.lo) MK.lo = i;
    if (i > MK.hi) MK.hi = i;
  }
  function put(i, f, k, v) {
    F[(i * 2 + f) * NN + k] = v;
    const x = (i % PER) * NA + (k % NA), y = ((i / PER) | 0) * NB + ((k / NA) | 0);
    img[(y * TW + x) * 2 + f] = (v * 255 + 0.5) | 0;
  }
  // 往上加，最多到 cap（已经过了 cap 的不动：熏得再久，边上也不会变得和正中一样）
  function add(i, f, k, amt, cap) {
    const o = (i * 2 + f) * NN + k, v = F[o];
    if (v >= cap || amt <= 0) return false;
    put(i, f, k, Math.min(cap, v + amt));
    return true;
  }

  // ---- 每片瓦的节点：中面上的位置、外弧朝外的法向、火舌拉长的方向、噪声；铺在原位的另记"谁压着它 / 它压着谁"。
  //      铺着的瓦不动，算一次留着（第一次挨火时算）；挪过的每次现算
  const cache = new Array(MAX);
  const up = [0, 1, 0];
  // 算"铺着"的：在原位的，和醒过又睡回原位附近的（T.near：旁边的瓦裂了、被碰了一下，挪了一点又搁住了）
  const lay = (i) => !T.hidden[i] && (T.state[i] === 0 || (T.state[i] === 2 && T.near[i] === 1));
  function geo(i) {
    const laid = lay(i);
    let g = cache[i];
    // 不在原位的瓦也存一份，只要它没挪过（地上躺着的碎瓦成千上万，火一烧每步都要用）
    if (g && (laid ? g.laid : !g.laid && g.ps[0] === T.pos[i * 3] && g.ps[1] === T.pos[i * 3 + 1] && g.ps[2] === T.pos[i * 3 + 2] && g.ps[3] === T.quat[i * 4] && g.ps[4] === T.quat[i * 4 + 3])) return g;
    g = { p: new Float32Array(NN * 3), w: new Float32Array(NN * 3), rn: new Float32Array(NN * 3), n: new Float32Array(NN * 3), s: new Float32Array(NN * 3), n1: new Float32Array(NN), n2: new Float32Array(NN), n3: new Float32Array(NN), cvT: null, cvB: null };
    const wd = W.scene.wind || [0, 0];
    for (let k = 0; k < NN; k++) {
      const a = AK[k], b = BK[k], p0 = T.point(i, a, b, 0), po = T.point(i, a, b, 1), pi = T.point(i, a, b, -1);
      let nx = po[0] - pi[0], ny = po[1] - pi[1], nz = po[2] - pi[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const o = k * 3;
      g.p[o] = p0[0]; g.p[o + 1] = p0[1]; g.p[o + 2] = p0[2];
      g.n[o] = nx; g.n[o + 1] = ny; g.n[o + 2] = nz;
      // 火舌顺着这一面往高处、往下风走：竖直向上和风向投到这一面上。铺着的瓦按屋面的法向投（不按瓦自己弯的弧：
      // 合瓦边上、仰瓦边上的法向歪向两边，相邻两片在交界上的火舌方向就对不上了）
      let mx = nx, my = ny, mz = nz;
      if (laid && W.roof) { const rn = W.roof.normal(p0[0], p0[2]); mx = rn[0]; my = rn[1]; mz = rn[2]; g.rn[o] = mx; g.rn[o + 1] = my; g.rn[o + 2] = mz; }
      const du = up[0] * mx + up[1] * my + up[2] * mz, dw = wd[0] * mx + wd[1] * mz;
      let sx = up[0] - mx * du + 0.55 * (wd[0] - mx * dw), sy = up[1] - my * du + 0.55 * (0 - my * dw), sz = up[2] - mz * du + 0.55 * (wd[1] - mz * dw);
      const sl = Math.hypot(sx, sy, sz);
      if (sl > 0.1) { sx /= sl; sy /= sl; sz /= sl; } else { sx = sy = sz = 0; }
      g.s[o] = sx; g.s[o + 1] = sy; g.s[o + 2] = sz;
      // 噪声都按世界里的位置取（铺着的瓦之间连续）：n1 大块的深浅、n2 顺着火舌的一绺一绺、n3 细碎的毛边。
      // 铺着的瓦按它在屋面（挡东西的那张面）上的位置取：合瓦、仰瓦高低不一样，交界两边取的是同一处
      const pm = laid && W.roof ? [p0[0], W.roof.mid(p0[0], p0[2]), p0[2]] : p0;
      const n1 = A.fbm(pm[0] * 0.12 + 3.1, pm[1] * 0.12, pm[2] * 0.12 + 7.7, 2);
      g.n1[k] = A.clamp((n1 - 0.5) * 2.2 + 0.5, 0, 1);
      // 横着火舌的方向（法向 × 火舌）上的坐标密、顺着火舌的坐标疏：拉成一条条
      const cx = my * sz - mz * sy, cy = mz * sx - mx * sz, cz = mx * sy - my * sx;
      g.n2[k] = A.vnoise((pm[0] * cx + pm[1] * cy + pm[2] * cz) * 0.8 + 41.3, (pm[0] * sx + pm[1] * sy + pm[2] * sz) * 0.06, 5.5);
      g.n3[k] = A.vnoise(pm[0] * 0.65 + 0.3, pm[1] * 0.65 + 9.1, pm[2] * 0.65 + 2.2);
      // 位置再扭一扭（量距离用）：边界不是一圈等距的线，而是忽进忽出的
      for (let a = 0; a < 3; a++) g.w[o + a] = p0[a] + (A.fbm(pm[0] * 0.16 + 17.3 * (a + 1), pm[1] * 0.16 + 5.1 * a, pm[2] * 0.16 + 3.7 * a, 2) - 0.5) * P.WARP;
    }
    if (laid) {
      // 每个节点上挡着它的瓦（最多 4 片）：瓦面那一面看压在它上面的（over），瓦底那一面看它压着的（under）
      const tf = topF(i), cvT = new Int32Array(NN * 4).fill(-1), cvB = new Int32Array(NN * 4).fill(-1);
      const ov = T.over(i), un = T.under(i);
      for (let k = 0; k < NN; k++) {
        // 瓦边上的节点再往里挪一点也查一次：叠着的两片同样宽，边上那一点在平面上正好落在上面那片的边线上，差一丝就算成露着
        const pt = T.point(i, AK[k], BK[k], tf ? -1 : 1), pb = T.point(i, AK[k], BK[k], tf ? 1 : -1);
        const qt = T.point(i, AK[k] * 0.85, BK[k], tf ? -1 : 1), qb = T.point(i, AK[k] * 0.85, BK[k], tf ? 1 : -1);
        let m = 0;
        for (const u of ov) if (m < 4 && (T.inQuad(u, pt[0], pt[2]) || T.inQuad(u, qt[0], qt[2]))) cvT[k * 4 + m++] = u;
        m = 0;
        for (const u of un) if (m < 4 && (T.inQuad(u, pb[0], pb[2]) || T.inQuad(u, qb[0], qb[2]))) cvB[k * 4 + m++] = u;
      }
      g.cvT = cvT; g.cvB = cvB;
    }
    g.laid = laid;
    g.ps = [T.pos[i * 3], T.pos[i * 3 + 1], T.pos[i * 3 + 2], T.quat[i * 4], T.quat[i * 4 + 3]];
    cache[i] = g;
    return g;
  }
  // 铺着的瓦朝上的是哪一面：仰瓦（凹面朝上）是内弧，合瓦、脊瓦是外弧
  const topF = (i) => (T.kind[i] === 0 ? 1 : 0);
  const up0 = (u) => lay(u);
  // 铺着的瓦：这个节点上那一面露没露出来（压着它的瓦都不在原位了就算露出来）
  function open(L, k) {
    for (let m = 0; m < 4; m++) { const u = L[k * 4 + m]; if (u < 0) return true; if (up0(u)) return false; }
    return true;
  }
  // 瓦底搁在椽子（实的体素）上的那一点也挡着
  function onSolid(g, k, f) {
    const o = k * 3, sg = f ? -1 : 1, th = 0.35; // 往这一面外边让开 th + 0.6
    return T.solidAt(g.p[o] + g.n[o] * sg * (th + 0.6), g.p[o + 1] + g.n[o + 1] * sg * (th + 0.6), g.p[o + 2] + g.n[o + 2] * sg * (th + 0.6)) > 0.5;
  }
  const ex = new Uint8Array(NN), ex2 = new Uint8Array(NN);
  // 第 i 片第 f 面哪些节点露着（ex），再往压着的那一边多算一圈（ex2）：
  // 节点之间按双线性插值画，不多算这一圈的话，露出来的那条边上会从有到无淡下去一截，每一行瓦口都是一道浅色的带子
  function exposure(i, g, f) {
    if (!lay(i) || !g.cvT) { ex.fill(1); ex2.fill(1); return; }
    const top = f === topF(i), L = top ? g.cvT : g.cvB;
    for (let k = 0; k < NN; k++) ex[k] = open(L, k) && (top || !onSolid(g, k, f)) ? 1 : 0;
    // 两圈（仰瓦露在两垄合瓦之间的只有一格来宽的一条，一圈不够把这一条的四个角都盖住）
    dil(ex, ex3);
    dil(ex3, ex2);
  }
  const ex3 = new Uint8Array(NN);
  function dil(s, d) {
    for (let k = 0; k < NN; k++) {
      if (s[k]) { d[k] = 1; continue; }
      const ia = k % NA, ib = (k / NA) | 0;
      d[k] = (ib > 0 && s[k - NA]) || (ib < NB - 1 && s[k + NA]) || (ia > 0 && s[k - 1]) || (ia < NA - 1 && s[k + 1]) ? 1 : 0;
    }
  }

  // ---- 笔刷的火：火点 (cx, cy, cz)、半径 r、火力 I。一片瓦挑朝着火的那一面（看火焰在这片瓦的哪一边），
  //      按"火场"记：离火点的距离沿火舌方向打折扣，半径按噪声忽大忽小（不是笔刷的圆）
  function field(g, k, cx, cy, cz, r) {
    const o = k * 3;
    let rx = g.w[o] - cx, ry = g.w[o + 1] - cy, rz = g.w[o + 2] - cz;
    // 铺着的瓦：只量顺着屋面的距离（合瓦拱顶比仰瓦槽底高一格多，按空间距离量，交界两边就差一截）
    const rn = rx * g.rn[o] + ry * g.rn[o + 1] + rz * g.rn[o + 2];
    rx -= rn * g.rn[o]; ry -= rn * g.rn[o + 1]; rz -= rn * g.rn[o + 2];
    const al = rx * g.s[o] + ry * g.s[o + 1] + rz * g.s[o + 2];
    const qx = rx - al * g.s[o], qy = ry - al * g.s[o + 1], qz = rz - al * g.s[o + 2];
    const t2 = g.n2[k] * g.n2[k];
    const tg = al > 0 ? P.TONGUE * (0.25 + 2.4 * t2) : 1; // 火舌：有的地方窜得远，有的地方不怎么窜
    const a2 = al > 0 ? al / tg : al * 1.25;
    const d = Math.sqrt(qx * qx + qy * qy + qz * qz + a2 * a2);
    const rr = r * (0.3 + 1.1 * g.n1[k]) + (g.n3[k] - 0.5) * 2.6;
    return rr > 0.5 ? 1 - d / rr : -1;
  }
  // 火刷每步都来，痕迹三步算一回（dt 攒起来一起算，结果一样，省得每步把火场里几千片碎瓦挨个过一遍）
  let fAcc = 0, fN = 0;
  T.burnFire = function (cx, cy, cz, r, I, dt0) {
    if (!T.n) return;
    MK.calls++;
    fAcc += dt0;
    if (++fN < 3) return;
    const dt = fAcc;
    fAcc = 0; fN = 0;
    const fx = cx, fy = cy + 1.5, fz = cz; // 火焰：火点往上一点（看它在瓦的哪一边）
    const reach = r * 2.6 + 4, rate = P.FIRE_K * I * dt, full = Math.min(1, I / 0.35);
    // 铺着的瓦：火在屋面外边（火焰高过挡东西的那张面）烧瓦面，在屋里烧瓦底；火点不在屋面范围里的按每片瓦自己看
    const Rf = W.roof, outside = Rf && Rf.inside(cx, cz) ? (fy > Rf.mid(cx, cz) ? 1 : -1) : 0;
    for (let i = 0; i < T.n; i++) {
      const st = T.state[i];
      if (T.hidden[i] || (st !== 0 && st !== 1 && st !== 2)) continue;
      const dx = T.pos[i * 3] - cx, dy = T.pos[i * 3 + 1] - cy, dz = T.pos[i * 3 + 2] - cz;
      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
      const g = geo(i), o = KC * 3;
      let f;
      if (lay(i) && outside !== 0) f = outside > 0 ? topF(i) : 1 - topF(i);
      else {
        const sg = g.n[o] * (fx - g.p[o]) + g.n[o + 1] * (fy - g.p[o + 1]) + g.n[o + 2] * (fz - g.p[o + 2]);
        f = sg > 0 ? 0 : 1;
      }
      exposure(i, g, f);
      let hm = 0, any = false;
      for (let k = 0; k < NN; k++) {
        if (!ex2[k]) continue;
        const h = field(g, k, cx, cy, cz, r);
        // 火场外面还有一圈烟：只熏出一层薄烟痕（h 按 1.7 倍的半径折算，最多 SMOKE_CAP）
        if (h <= 0) { if (h > -0.7 && add(i, f, k, rate * 0.45 * (0.7 + h), P.SMOKE_CAP * (0.7 + h) / 0.7)) any = true; continue; }
        if (add(i, f, k, rate * h, 0.25 + 0.85 * h)) any = true;
        if (ex[k] && h > hm) hm = h;
      }
      if (any) touch(i);
      // 烤裂：正对着火、火力足，烤够了就地裂开（只裂整片的、不动的瓦）
      if (P.HEAT_CRACK && hm > 0.35 && !T.gen[i] && (st === 0 || st === 2) && T.heatCrack) {
        heat[i] += dt * hm * hm * full;
        const sd = T.seed[i] >>> 0;
        if (heat[i] > P.CRACK_S * (0.75 + 0.5 * A.ihash(sd & 0xffff, sd >>> 16, 4231)) && T.heatCrack(i)) MK.cracked++;
      }
    }
  };

  // ---- 底下的烟火：按平面位置找铺着的瓦（6 × 6 一格分桶，铺着的瓦不动；挪走了的用的时候跳过）
  const BS = 6;
  let bins = null;
  function binsBuild() {
    bins = new Map();
    for (let i = 0; i < T.n; i++) {
      if (T.state[i] !== 0) continue;
      const k = Math.floor(T.pos[i * 3] / BS) * 4096 + Math.floor(T.pos[i * 3 + 2] / BS);
      let a = bins.get(k);
      if (!a) bins.set(k, (a = []));
      a.push(i);
    }
  }
  function near(x, z, R, fn) {
    if (!bins) binsBuild();
    const b0 = Math.floor((x - R - 4) / BS), b1 = Math.floor((x + R + 4) / BS), c0 = Math.floor((z - R - 4) / BS), c1 = Math.floor((z + R + 4) / BS);
    for (let bx = b0; bx <= b1; bx++)
      for (let bz = c0; bz <= c1; bz++) {
        const l = bins.get(bx * 4096 + bz);
        if (l) for (const i of l) if (T.state[i] === 0 && !T.hidden[i]) fn(i);
      }
  }
  // 一缕烟火顶到 (x, z) 处的瓦底：k 是烟的浓淡（0..1，离火越近越浓）
  // 烟一缕一缕来得很密：四缕只算一缕、浓度按四倍（平均下来一样）
  let pN = 0, vN = 0;
  T.plumeUnder = function (x, y, z, k0) {
    if (!T.n || (++pN & 3)) return;
    const R = P.PLUME_R, k = k0 * 4;
    near(x, z, R, (i) => {
      const g = geo(i), f = 1 - topF(i);
      let any = false, done = false;
      for (let q = 0; q < NN; q++) {
        const o = q * 3, d = Math.hypot(g.p[o] - x, g.p[o + 2] - z);
        if (d >= R) continue;
        if (!done) { exposure(i, g, f); done = true; }
        if (!ex2[q]) continue;
        if (add(i, f, q, P.PLUME_K * k * (1 - d / R) * (0.5 + g.n1[q]), 0.3 + 0.62 * k0)) any = true;
      }
      if (any) touch(i);
    });
  };
  // 一缕烟从 (x, z) 的洞口冒出去：洞口一圈露着的瓦面熏一点，往坡上、往下风多熏一截
  T.plumeVent = function (x, y, z, k0) {
    if (!T.n || (++vN & 3)) return;
    const k = k0 * 4;
    const R = P.VENT_R, wd = W.scene.wind || [0, 0], Rf = W.roof;
    const sd = Rf ? Rf.side(z) : 0;
    // 往坡上（朝屋脊）和顺风方向
    let sx = 0.55 * wd[0], sz = -sd * 1 + 0.55 * wd[1];
    const sl = Math.hypot(sx, sz) || 1;
    sx /= sl; sz /= sl;
    near(x, z, R * P.TONGUE * 0.7, (i) => {
      const g = geo(i), f = topF(i);
      let any = false, done = false;
      for (let q = 0; q < NN; q++) {
        const o = q * 3, rx = g.p[o] - x, rz = g.p[o + 2] - z, al = rx * sx + rz * sz, px = rx - al * sx, pz = rz - al * sz;
        const a2 = al > 0 ? al / (P.TONGUE * 0.7) : al * 1.3, d = Math.sqrt(px * px + pz * pz + a2 * a2), rr = R * (0.55 + 0.8 * g.n1[q]);
        if (d >= rr) continue;
        if (!done) { exposure(i, g, f); done = true; }
        if (!ex2[q]) continue;
        if (add(i, f, q, P.VENT_K * k * (1 - d / rr) * (0.6 + 0.8 * g.n2[q]), P.VENT_CAP)) any = true;
      }
      if (any) touch(i);
    });
  };

  // ---- 烧着的木头烤瓦：屋架上的椽子、檩条烧着时把它上面那片瓦的瓦底熏黑烤焦（贴着木头的最重，往两根椽子中间淡下去），
  //      烟从搭接的缝里钻出去，熏这片瓦露着的瓦面（下端那道瓦口线最黑，往坡上淡）；
  //      落在地上的瓦、碎块躺在烧着的木头里、上面、旁边的，朝着火的那一面熏黑，在火堆里烤得久的烧透（过了火的瓦胎色）。
  //      只看体素里烧着的木头（W.timber 且温度过了着火点）：每片瓦轮着看（约 0.7 秒一回），按两回之间过了多久记。
  //      每面只在 5 × 3 个点上量火（量的时候顺着这一面往外看几格、往下看几格：火往上窜），节点上按双线性插值，再乘一点噪声
  const HP = Object.assign(P, {
    HEAT_K: 0.45, // 正对着火（量出来的火 = 1）每秒记多少
    HEAT_CAP0: 0.2, // 记到多少为止：HEAT_CAP0 + HEAT_CAP1 × 火（火小的地方只熏、不会烤透）
    HEAT_CAP1: 1.0,
    LAP_K: 0.09, // 搭接缝里冒出来的烟熏瓦面：瓦底下端那一排的火 = 1 时每秒记多少
    LAP_CAP: 0.5, // 　　　　　　　　　　　　　　　　　　最多熏到多黑（只是烟）
    LAP_L: 3.2, // 　　　　　　　　　　　　　　　　　　从瓦口往坡上淡下去的长度（体素，按噪声 ×0.5..1.5）
    PILE_S0: 40, // 烟：附近（摊开以后）有这么多格木头在烧算最浓
    PILE_K: 0.12, // 　　最浓的烟每秒熏多少
    PILE_CAP: 0.5, // 　　最多熏到多黑（只是烟灰，烤不透）
    HEAT_VISIT: 40, // 多少步轮完一遍
  });
  const NX = W.NX, NY = W.NY, NZ = W.NZ, SY = NX, SZ = NX * NY;
  const den = W.den, tmb = W.timber, tmp = W.temp;
  // 粗格（4 × 4 × 4）：附近 8 格以内有烧着的木头的才去细看
  const BX = (NX >> 2) + 1, BY = (NY >> 2) + 1, BZ = (NZ >> 2) + 1;
  const blk = new Uint8Array(BX * BY * BZ), blk2 = new Uint8Array(BX * BY * BZ);
  let blkOn = false, hN = 0, hCur = 0, tSim = 0;
  const lastV = new Float32Array(MAX).fill(-1);
  // 烟：每个粗格里有几格木头在烧，往四周摊开（往上摊得远：烟往上走），落在堆着的碎瓦上熏一层烟灰
  const smk = new Float32Array(BX * BY * BZ), smk2 = new Float32Array(BX * BY * BZ);
  function blur(s, d, st, n, cf, lo, hi) {
    d.fill(0);
    for (let c = 0; c < s.length; c++) {
      const v = s[c];
      if (!v) continue;
      const k = cf(c);
      for (let e = lo; e <= hi; e++) if (k + e >= 0 && k + e < n) d[c + e * st] += v * (1 - Math.abs(e) / (Math.max(-lo, hi) + 1));
    }
  }
  function blkBuild(b) {
    blk.fill(0); smk.fill(0);
    let any = false;
    for (let z = Math.max(1, b.z0); z <= Math.min(NZ - 2, b.z1); z++)
      for (let y = Math.max(1, b.y0); y <= Math.min(NY - 2, b.y1); y++) {
        let i = Math.max(1, b.x0) + NX * (y + NY * z);
        for (let x = Math.max(1, b.x0); x <= Math.min(NX - 2, b.x1); x++, i++)
          if (tmb[i] && tmp[i] > 0.15 && den[i] > 0.05) { const c = (x >> 2) + BX * ((y >> 2) + BY * (z >> 2)); blk[c] = 1; any = true; if (tmp[i] > 0.3) smk[c]++; }
      }
    if (!any) return false;
    blur(smk, smk2, 1, BX, (c) => c % BX, -2, 2);
    blur(smk2, smk, BX * BY, BZ, (c) => (c / (BX * BY)) | 0, -2, 2);
    blur(smk, smk2, BX, BY, (c) => ((c / BX) | 0) % BY, -1, 3); // 下面的烟熏到上面三格（12 体素），上面的只往下一格
    smk.set(smk2);
    // 往外扩两格（8 体素）：x、y、z 各扩一遍
    const dil = (s, d, st, n, cf) => {
      d.fill(0);
      for (let c = 0; c < s.length; c++) if (s[c]) { d[c] = 1; const k = cf(c); for (let e = 1; e <= 2; e++) { if (k - e >= 0) d[c - e * st] = 1; if (k + e < n) d[c + e * st] = 1; } }
    };
    dil(blk, blk2, 1, BX, (c) => c % BX);
    dil(blk2, blk, BX, BY, (c) => ((c / BX) | 0) % BY);
    dil(blk, blk2, BX * BY, BZ, (c) => (c / (BX * BY)) | 0);
    blk.set(blk2);
    return true;
  }
  const hotB = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < NX && y < NY && z < NZ && blk[(x >> 2) + BX * ((y >> 2) + BY * (z >> 2))] === 1;
  // 这一格的火：烧着的木头 1，快着了的按温度给一点
  function fl(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    if (xi < 1 || yi < 1 || zi < 1 || xi >= NX - 1 || yi >= NY - 1 || zi >= NZ - 1) return 0;
    const c = xi + NX * (yi + NY * zi);
    if (!tmb[c] || den[c] < 0.05) return 0;
    const t = tmp[c];
    return t > 0.3 ? 1 : t > 0.24 ? (t - 0.24) / 0.06 : 0;
  }
  const LAT = [0, 0, 2, 0, -2, 0, 0, 2, 0, -2];
  // 中面上的点 (px, py, pz)、这一面朝外的法向 n（单位）：这一面挨着多大的火（0..1）
  function heatAt(px, py, pz, nx, ny, nz, upK, kmax) {
    if (!hotB(px | 0, py | 0, pz | 0)) return 0;
    let h = 0;
    // 顺着这一面往外：贴着的、隔一两格的
    for (let k = 1; k <= 4; k++) { const v = fl(px + nx * (k - 0.4), py + ny * (k - 0.4), pz + nz * (k - 0.4)) * (1.12 - 0.17 * k); if (v > h) h = v; }
    // 往下：火往上窜，舔到它底下（朝下的面全吃，朝上的面隔着瓦身只吃一点 upK）
    const fw = upK + (1 - upK) * Math.max(0, -ny);
    // 堆在火上的一层层碎瓦：火从缝里窜上来，隔着几层还烤得着（远的隔一格看一次）
    if (fw > 0.05) for (let k = 1; k <= kmax && h < fw; k += k < 4 ? 1 : 2) {
      const wk = fw * (1 - k / (kmax + 3));
      if (wk <= h) break;
      for (let l = 0; l < 10; l += 2) { const v = fl(px + LAT[l], py - k, pz + LAT[l + 1]) * (l ? 0.62 : 1) * wk; if (v > h) h = v; }
    }
    return h;
  }
  // 烟有多浓（0..1）：粗格的值三线性插值
  function smokeAt(x, y, z) {
    const fx = x / 4 - 0.5, fy = y / 4 - 0.5, fz = z / 4 - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
    if (x0 < 0 || y0 < 0 || z0 < 0 || x0 >= BX - 1 || y0 >= BY - 1 || z0 >= BZ - 1) return 0;
    const ax = fx - x0, ay = fy - y0, az = fz - z0, c = x0 + BX * (y0 + BY * z0), sy = BX, sz = BX * BY;
    const l = (o) => smk[c + o];
    const v = ((l(0) * (1 - ax) + l(1) * ax) * (1 - ay) + (l(sy) * (1 - ax) + l(sy + 1) * ax) * ay) * (1 - az) + ((l(sz) * (1 - ax) + l(sz + 1) * ax) * (1 - ay) + (l(sz + sy) * (1 - ax) + l(sz + sy + 1) * ax) * ay) * az;
    return Math.min(1, v / HP.PILE_S0);
  }
  const SAI = [0, 2, 4, 6, 8], SBI = [0, 4, 8]; // 量火的点：横向第几个节点、顺长第几个节点
  const HS = new Float32Array(15 * 3), HN = new Float32Array(NN), HN2 = new Float32Array(NN), SM = new Float32Array(15);
  // 5 × 3 个点的值（HS 里第 f 组）插到 81 个节点上
  function upsample(f, out) {
    const D = out || HN;
    for (let ib = 0; ib < NB; ib++) {
      const vb = (ib / (NB - 1)) * 2, b0 = Math.min(1, Math.floor(vb)), fb = vb - b0;
      for (let ia = 0; ia < NA; ia++) {
        const va = (ia / (NA - 1)) * 4, a0 = Math.min(3, Math.floor(va)), fa = va - a0;
        const s = (ja, jb) => HS[f * 15 + jb * 5 + ja];
        D[ia + NA * ib] = (s(a0, b0) * (1 - fa) + s(a0 + 1, b0) * fa) * (1 - fb) + (s(a0, b0 + 1) * (1 - fa) + s(a0 + 1, b0 + 1) * fa) * fb;
      }
    }
  }
  function heatTile(i, dt) {
    const g = geo(i), laid = lay(i);
    let any = false, hot = false;
    // 铺着的瓦只量瓦底（瓦面朝天，底下的火隔着瓦身烤不着；瓦面上的烟另算）
    const fu = 1 - topF(i); // 铺着时朝下的那一面
    for (let f = 0; f < 2; f++) {
      if (laid && f !== fu) { HS.fill(0, f * 15, f * 15 + 15); continue; }
      const sg = f ? -1 : 1;
      for (let jb = 0; jb < 3; jb++)
        for (let ja = 0; ja < 5; ja++) {
          const k = SAI[ja] + NA * SBI[jb], o = k * 3;
          const v = heatAt(g.p[o], g.p[o + 1], g.p[o + 2], g.n[o] * sg, g.n[o + 1] * sg, g.n[o + 2] * sg, 0.62, laid ? 4 : 10);
          HS[f * 15 + jb * 5 + ja] = v;
          if (v > 0.02) hot = true;
          // 烟（不在原位的才记：堆在地上、搁在墙头上的）
          if (!laid && f === 0) { const s = smokeAt(g.p[o], g.p[o + 1], g.p[o + 2]); SM[jb * 5 + ja] = s; if (s > 0.05) hot = true; }
        }
    }
    if (!hot) return;
    for (let f = 0; f < 2; f++) {
      if (laid && f !== fu) continue;
      upsample(f);
      if (!laid) { HS.set(SM, 2 * 15); upsample(2, HN2); }
      exposure(i, g, f);
      const sg = f ? -1 : 1;
      for (let k = 0; k < NN; k++) {
        if (!ex2[k]) continue;
        const h = Math.min(1, HN[k] * (0.7 + 0.6 * g.n1[k]) * (0.85 + 0.3 * g.n3[k]));
        if (h >= 0.1 && add(i, f, k, HP.HEAT_K * h * dt, HP.HEAT_CAP0 + HP.HEAT_CAP1 * h)) any = true;
        if (laid) continue;
        // 烟灰落在朝上的面上多、朝下的面上少；一片一片不匀（噪声）
        const ny = g.n[k * 3 + 1] * sg, s = HN2[k] * (0.62 + 0.38 * ny) * (0.4 + 1.2 * g.n2[k] * g.n1[k]);
        if (s >= 0.06 && add(i, f, k, HP.PILE_K * s * dt, HP.PILE_CAP * Math.min(1, 0.3 + s))) any = true;
      }
    }
    // 铺着的：烟从这片瓦的下端（瓦口）钻出来，顺着瓦面往坡上熏
    if (laid) {
      const ft = topF(i), len = T.shape[i * 5];
      const lowB = g.p[1 + 3 * (4 + NA * 0)] < g.p[1 + 3 * (4 + NA * (NB - 1))] ? 0 : 1; // 哪一头低
      exposure(i, g, ft);
      for (let k = 0; k < NN; k++) {
        if (!ex[k]) continue;
        // 烟的浓淡按这一点正下方瓦底的火（HN：上面刚插好的瓦底那一面），相邻两片在交界上取的是同一处的火，接得上
        const u = HN[k];
        if (u < 0.15) continue;
        const d = (lowB ? 1 - BK[k] : BK[k]) * len, L = HP.LAP_L * (0.5 + g.n2[k]);
        const s = u * Math.exp(-d / L) * (0.6 + 0.8 * g.n1[k]);
        if (s < 0.02) continue;
        if (add(i, ft, k, HP.LAP_K * s * dt, HP.LAP_CAP * Math.min(1, s))) any = true; // 上限跟着浓淡走：熏得再久也是瓦口黑、往上淡
      }
    }
    if (any) touch(i);
  }
  // tools.js 的 T.step 每步调（热场算完以后）。没有热的地方就什么都不做
  T.marksHeat = function (dt, box) {
    tSim += dt;
    if (!T.n || !box || box.x1 < box.x0) { blkOn = false; return; }
    const t0 = performance.now();
    if (hN++ % HP.HEAT_VISIT === 0) blkOn = blkBuild(box);
    if (blkOn) {
      const n = T.n, K = Math.ceil(n / HP.HEAT_VISIT);
      for (let q = 0; q < K; q++) {
        const i = hCur;
        hCur = hCur + 1 >= n ? 0 : hCur + 1;
        const st = T.state[i];
        if (T.hidden[i] || (st !== 0 && st !== 2)) { lastV[i] = tSim; continue; }
        const x = T.pos[i * 3], y = T.pos[i * 3 + 1], z = T.pos[i * 3 + 2];
        const dt1 = lastV[i] < 0 ? dt * HP.HEAT_VISIT : Math.min(1.5, tSim - lastV[i]);
        lastV[i] = tSim;
        if (!hotB(x | 0, y | 0, z | 0)) continue;
        heatTile(i, dt1);
      }
    }
    MK.hms += performance.now() - t0;
  };
  MK.hms = 0;

  // ---- 碎了：新的一格抄原来那片的整张网（碎块用的还是原来那片的 (a, b)）
  T.marksClone = function (i, j) {
    for (let f = 0; f < 2; f++) for (let k = 0; k < NN; k++) put(j, f, k, F[(i * 2 + f) * NN + k]);
    heat[j] = heat[i];
    cache[j] = undefined;
    touch(j);
  };
  // 调试：第 i 片第 f 面每个节点露没露着（0 / 1 = 露着 / 2 = 多算的那一圈）
  MK.exposure = function (i, f) { const g = geo(i); exposure(i, g, f); return Array.from(ex2, (v, k) => (ex[k] ? 1 : v ? 2 : 0)); };
  // 第 i 片第 f 面 (a, b) 处的值（双线性，和着色器一样）
  T.markAt = function (i, f, a, b) {
    const u = A.clamp((a + 1) * 0.5 * (NA - 1), 0, NA - 1), v = A.clamp(b * (NB - 1), 0, NB - 1);
    const u0 = Math.min(NA - 2, Math.floor(u)), v0 = Math.min(NB - 2, Math.floor(v)), fu = u - u0, fv = v - v0, o = (i * 2 + f) * NN;
    const g = (ia, ib) => F[o + ia + NA * ib];
    return (g(u0, v0) * (1 - fu) + g(u0 + 1, v0) * fu) * (1 - fv) + (g(u0, v0 + 1) * (1 - fu) + g(u0 + 1, v0 + 1) * fu) * fv;
  };
  T.marksReset = function () {
    F.fill(0); img.fill(0); heat.fill(0); cache.fill(undefined); bins = null;
    MK.full = true; MK.lo = 0; MK.hi = -1; MK.cracked = 0; MK.calls = 0;
    fAcc = 0; fN = 0; pN = 0; vN = 0;
    lastV.fill(-1); hN = 0; hCur = 0; tSim = 0; blkOn = false; blk.fill(0); MK.hms = 0;
  };
  // 铺瓦（开局、重置）时清零
  const build0 = T.build;
  T.build = function () { T.marksReset(); return build0.apply(this, arguments); };
})(window.A);
