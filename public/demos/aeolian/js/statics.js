// 三维受力：把墙切成 16cm 的刚性小块，相邻两块之间最窄的那个截面当作一条"连接"，
// 求重力下每条连接传递的力和力矩（刚体—弹簧模型，预条件共轭梯度），再按截面的极限判断它断不断：
//   压弯 —— 合力落在截面以内（扣掉被压碎的宽度，再加一点抗拉）才撑得住
//   受拉 —— 拉力不超过抗拉强度
//   受剪 —— 黏聚力 + 摩擦
// 断掉的连接记下来（裂缝不会自己长好），与地面断开的那一团就整块脱落。
// 墙厚方向和墙长方向用的是同一套算法，所以挂在墙面上的土块、偏心的细颈都能算到。
// 每个结构单元（一面墙、屋顶）各有一份求解器，都在单元自己的坐标里算（见 structure.js）。
(function (A) {
  'use strict';
  const C = A.cfg, W = A.world, S = A.structure;
  const Wden = W.den, Wwet = W.wet, Wburn = W.burn, Wloose = W.loose, Wtimber = W.timber;
  const B = 4; // 小块边长（体素）
  const St = (A.statics = {});
  St.on = true; // 关掉就退回原来的分条判定
  St.twoLevel = true; // 粗网格校正（核对用的开关）
  St.breaking = true; // 关掉则只算受力、不让任何连接断（核对用）
  St.cant = true; // 屋面被撕过的泥按悬臂板限长（见 cant）；关掉就是原来那样，连成一串就一直拉得住（核对用）
  St.quiet = false; // 没有工具在作用（main.js 每拍告诉我们）
  St.busy = false; // 有哪个单元的求解还没稳下来
  St.iters = 32;
  St.units = [];
  St.u = {};
  const hash01 = (k) => {
    k = Math.imul(k ^ (k >>> 15), 0x2c1b3c6d);
    k = Math.imul(k ^ (k >>> 12), 0x297a2d39);
    return ((k ^ (k >>> 15)) >>> 0) / 4294967296;
  };

 A.mkStatics = function (I) {
  const st = { name: I.name };
  const den = I.den, wet = I.wet, burn = I.burn, loose = I.loose, timber = I.timber, mt = I.mt || W.mat;
  // 两格同种材料（砖压砖）之间的接触按材料表放大，见 W.MAT
  const MFC = W.matFC, MFT = W.matFT, MCO = W.matCO;
  const I0 = I.I0, SYi = I.SYi, SZi = I.SZi, sup = I.sup;
  const BW = I.BW, BH = I.BH, BD = I.BD, BWH = BW * BH, VN = BWH * BD;
  const NOX = I.NOX, NOY = I.NOY, NOZ = I.NOZ;
  const WETK = I.WETK, M_MIN = I.M_MIN, A_MIN = I.A_MIN;
  const GI = Math.ceil(BW / B), GK = Math.ceil(BH / B), GJ = Math.ceil(BD / B), NB = GI * GK * GJ;
  const STR = [1, GI, GI * GK];
  // 木头比土强多少（抗压 / 抗拉 / 抗剪）。墙里的过梁按原来的算；屋架是正经的梁柱，强得多
  // ks：木头比土硬多少倍（刚度）。屋架里木头硬得多，力才会走木头而不是走泥
  const TK = I.timberK || { fc: 4, ft: 25, co: 25 }, TFC = TK.fc, TFT = TK.ft, TCO = TK.co, TKS = TK.ks || 1;
  // 两根不同的木构件搭在一起的地方（椽压梁、梁压柱）不是长在一起的：压得住，但几乎不抗拉、不抗剪，也软得多
  const TKJ = TK.kj || 1;
  // 不同木构件搭接处的抗拉 / 抗剪倍数（相对夯土）：榫头、绑扎那一类的拉结，比木头本身弱得多，但不至于被梁的自重拉开
  const TFJ = TK.fj || 1, TCJ = TK.cj || 1;
  // 屋面的草泥是抹在椽子上的一层：只压在下面的东西上，自己不抗拉、不参与抗弯。
  // BED[x + BW·z] = 这一列草泥最下面那一格（单元坐标；不在屋面上的列很大），这格以上的泥和别的格之间没有侧向连接。
  // 坡屋面：每列各不相同（见 W.roof.floor）。BCOS = 坡面的 cos：泥厚、悬臂按坡面法向算（见 cant）。没有屋面的单元是 null
  const BED = I.bed || null, BCOS = I.bedCos || 1;
  const bedM = BED ? new Float32Array(NB) : null; // 每块里草泥的量（不含木头、砖瓦）
  const JOINTS = I.joints, SWAP = I.swap, X0 = I.X0, Y0 = I.Y0, Z0 = I.Z0, WNX = W.NX, WNY = W.NY;
  const AXN = SWAP ? 'z' : 'x'; // 沿墙长的那个世界坐标轴（写日志用）
  st.dims = { GI, GK, GJ, B };
  st.I = I;

  // ---- 每块的质量和重心 ----
  const sa = new Float32Array(VN); // 每个体素的"完整土"含量
  const bm = new Float32Array(NB), bcx = new Float32Array(NB), bcy = new Float32Array(NB), bcz = new Float32Array(NB);
  // ---- 每个体素层面上的接触：面积、形心、二阶矩、强度 ----
  const NA = 10; // a, Σu, Σv, Σu², Σv², 抗压, 抗拉, 抗剪, 法向刚度, 切向刚度
  const PW = BW + 1, PH = BH + 1, PD = BD + 1;
  const PX = new Float32Array(GK * GJ * PW * NA); // x = p 的竖直面，按 (k, j) 分格；面内坐标 (y, z)
  const PY = new Float32Array(GI * GJ * PH * NA); // y = p 的水平面，按 (i, j) 分格；面内坐标 (x, z)；p = 0 是地面
  const PZ = new Float32Array(GI * GK * PD * NA); // z = p 的竖直面，按 (i, k) 分格；面内坐标 (x, y)
  // ---- 节点 ----
  const nodeOf = new Int32Array(NB), nBlk = new Int32Array(NB);
  let nn = 0;
  // ---- 连接 ----
  const NG = GI * GJ, MB = 3 * NB + NG;
  const broken = new Uint8Array(MB); // 断掉的连接（跨帧保留）
  const dmg = new Float32Array(MB).fill(1); // 还没断、但已经被压软 / 拉松的连接：刚度剩下的比例（跨帧保留）
  const over = new Uint8Array(MB); // 连续几轮超限
  const bondAt = new Int32Array(MB);
  // 两块之间的接触（不管连接断没断）：有没有、面积、位置、宽度 —— 判断怎么倒、切断口时用
  const hasC = new Uint8Array(MB), cA = new Float32Array(MB), cP = new Float32Array(MB * 3), cW = new Float32Array(MB * 2);
  const bA1 = new Int32Array(MB), bA2 = new Int32Array(MB), bId = new Int32Array(MB), bAx = new Uint8Array(MB);
  const bR = new Float32Array(MB * 6), bP = new Float32Array(MB * 3);
  const bKt = new Float32Array(MB * 3), bKr = new Float32Array(MB * 3);
  const bSec = new Float32Array(MB * 6); // 面积, 宽 u, 宽 v, 抗压, 抗拉, 抗剪（后三个是整个截面的力）
  const bFM = new Float32Array(MB * 6); // 轴力（压为正）, 剪力 u, 剪力 v, 扭矩, 弯矩（绕 u）, 弯矩（绕 v）
  const bU = new Float32Array(MB);
  let nb = 0;
  // ---- 求解 ----
  const X = new Float64Array(NB * 6), R = new Float64Array(NB * 6), Z = new Float64Array(NB * 6);
  const P = new Float64Array(NB * 6), AP = new Float64Array(NB * 6), DG = new Float64Array(NB * 6), F = new Float64Array(NB * 6);
  const UB = new Float64Array(NB * 6); // 按块存的上一次的解，下一次接着用
  const had = new Uint8Array(NB);
  const reach = new Uint8Array(NB), queue = new Int32Array(NB);
  // 屋面泥（见 cutCluster 里的 tear）：torn = 这一块被旁边掉下去的泥撕掉过一部分；held = 它底下已经够不着椽子了，
  // 但还和旁边搁得住的泥连着，所以不算悬空（椽子顶上能压住泥的只有窄窄一条，撕掉一点就"悬空"的话会一圈一圈把整个屋面剥光）
  const torn = new Uint8Array(NB), held = new Uint8Array(NB), hq = new Int32Array(NB);
  let nHeld = 0;
  let cgLive = false, rz = 0, fn2 = 0, rr = 0, sig = -1, cold = true, nReach = 0, pend = 0, casc = false, holdT = -1;
  let phase = 0, stale = true, quietRun = 0, crkSig = 0;
  const ULIM = 1.02; // 利用率超过它才算超限
  const S_T = 0.25, S_C = 0.08; // 刚度退到这个比例以下就断：受拉的脆，受压 / 受剪的能多撑一会儿

  const info = (st.info = { nn: 0, nb: 0, it: 0, itAll: 0, res: 0, conv: false, umax: 0, broke: 0, cracks: 0, tBuild: 0, tSolve: 0 });
  st.busy = false;

  st.reset = function () {
    broken.fill(0); dmg.fill(1); over.fill(0); UB.fill(0); had.fill(0); torn.fill(0); held.fill(0); nHeld = 0;
    cgLive = false; sig = -1; cold = true; pend = 0; casc = false; holdT = -1;
    phase = 0; stale = true; quietRun = 0;
    info.cracks = 0; info.itAll = 0; st.busy = false;
    crackSig(); // 重置之后旧裂缝不能留在新墙上
  };

  // ---------- 从体素统计 ----------
  // e / es：法向、切向刚度的倍数。两根不同木构件搭在一起的地方（椽子压在梁上、梁压在柱顶）是"搁"着的：
  // 压得实（法向和木头一样硬），但能错动（切向很软）—— 梁受弯时上表面的伸缩不会顺着节点把椽子一根根扯开
  function addP(P_, o, w, u, v, fc, ft, fs, e, es) {
    P_[o] += w; P_[o + 1] += w * u; P_[o + 2] += w * v; P_[o + 3] += w * u * u; P_[o + 4] += w * v * v;
    P_[o + 5] += w * fc; P_[o + 6] += w * ft; P_[o + 7] += w * fs; P_[o + 8] += w * e; P_[o + 9] += w * es;
  }

  function scan() {
    bm.fill(0); bcx.fill(0); bcy.fill(0); bcz.fill(0);
    PX.fill(0); PY.fill(0); PZ.fill(0);
    if (bedM) bedM.fill(0);
    const K255 = 1 / 255;
    // 塌下来的东西不算这个单元的结构：落了地的木头（≤ W.FALLEN）和盖在它上面的泥壳（W.CRUST）只是一堆搁着的碎料，
    // 托不托得住归全屋连通检查管（当成梁柱来算的话，搁在残墙上的一堆木头会被判成"整片翻倒"）。
    // 直接读世界数组的单元（屋架）在这里跳过；墙单元在抄数据时就去掉了（structure.js 的 gather）
    const debris = den === W.den && (W.fallenAny || W.crustAny), tidW = W.tid, CR = W.CRUST, FALLEN = W.FALLEN;
    for (let z = 0; z < BD; z++)
      for (let y = 0; y < BH; y++) {
        let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
        const nrow = GI * ((y >> 2) + GK * (z >> 2));
        for (let x = 0; x < BW; x++, i++, b++) {
          const d = den[i];
          let a = 0;
          if (d >= 0.05) { a = d * (255 - loose[i]) * K255; if (a < 0.05 || (debris && (timber[i] ? timber[i] <= FALLEN : tidW[i] === CR || (tidW[i] !== 0 && mt[i] !== 0)))) a = 0; }
          sa[b] = a;
          if (a) {
            const n = (x >> 2) + nrow;
            bm[n] += a; bcx[n] += a * (x + 0.5); bcy[n] += a * (y + 0.5); bcz[n] += a * (z + 0.5);
            if (BED && y >= BED[x + BW * z] && !timber[i] && !mt[i]) bedM[n] += a;
          }
        }
      }
    // 瓦的重量（瓦不是体素，见 tiles.js 的 loads）：按"搁在哪一格上"加到那一格所在的块上（只加到本来就有东西的块）
    if (I.tileLoad && A.tiles && A.tiles.loads.length) {
      const L = A.tiles.loads;
      for (let k = 0; k < L.length; k += 4) {
        const x = L[k] - X0, y = L[k + 1] - Y0, z = L[k + 2] - Z0, m = L[k + 3];
        if (x < 0 || x >= BW || y < 0 || y >= BH || z < 0 || z >= BD) continue;
        const n = (x >> 2) + GI * ((y >> 2) + GK * (z >> 2));
        if (bm[n] <= 0) continue;
        bm[n] += m; bcx[n] += m * (x + 0.5); bcy[n] += m * (y + 0.5); bcz[n] += m * (z + 0.5);
      }
    }
    const FC = C.FC, FT = C.FT, CO = C.CO;
    const SYW = SYi, SZW = SZi;
    for (let z = 0; z < BD; z++)
      for (let y = 0; y < BH; y++) {
        let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
        const gk = y >> 2, gj = z >> 2, course = gk >> 1;
        const oX = (gk + GK * gj) * PW;
        for (let x = 0; x < BW; x++, i++, b++) {
          const a = sa[b];
          if (!a) continue;
          const wi = wet[i], bi = burn[i], ti = timber[i], gi = x >> 2, mi = mt[i];
          // 底面：墙单元的底面就是地面；屋顶单元只有下面有靠得住的支承（墙顶、柱顶）的地方才算
          if (y === 0 && (!sup || sup[x + BW * z])) {
            const tk = ti ? 1 : 0;
            addP(PY, (gi + GI * gj) * PH * NA, a, x + 0.5, z + 0.5,
              FC * (1 - WETK * wi) * (tk ? TFC : 1), FT * (1 - 0.6 * wi) * (1 - 0.5 * bi) * (tk ? TFT : 1), CO * (1 - WETK * wi) * (tk ? TCO : 1), tk ? TKS : 1, tk ? TKS : 1);
          }
          let a2;
          // 侧向连接：两格都在草泥以下才有（两格都是木头的照样有）
          const lat = !BED || y < BED[x + BW * z];
          if (x + 1 < BW && (a2 = sa[b + 1]) && ((lat && (!BED || y < BED[x + 1 + BW * z])) || (ti && timber[i + 1]))) {
            const w = a < a2 ? a : a2, i2 = i + 1;
            const ww = wi > wet[i2] ? wi : wet[i2], bb = bi > burn[i2] ? bi : burn[i2], tb = ti && timber[i2], ts = tb && timber[i2] === ti;
            // 版筑竖缝：每 12 块（约 1.9m）一道，上下层错缝，缝上抗剪只有三成、抗拉减半
            const p = x + 1;
            const jt = JOINTS && (p & 3) === 0 && ((p >> 2) + (course & 1 ? 6 : 0)) % 12 === 0;
            const mm = mi && mi === mt[i2] ? mi : 0;
            addP(PX, (oX + p) * NA, w, y + 0.5, z + 0.5,
              FC * (1 - WETK * ww) * (tb ? TFC : 1) * (mm ? MFC[mm] : 1), FT * (1 - 0.6 * ww) * (1 - 0.5 * bb) * (ts ? TFT : tb ? TFJ : 1) * (jt ? 0.5 : 1) * (mm ? MFT[mm] : 1), CO * (1 - WETK * ww) * (ts ? TCO : tb ? TCJ : 1) * (jt ? 0.3 : 1) * (mm ? MCO[mm] : 1), tb ? TKS : 1, ts ? TKS : tb ? TKJ : 1);
          }
          if (y + 1 < BH && (a2 = sa[b + BW])) {
            const w = a < a2 ? a : a2, i2 = i + SYW;
            const ww = wi > wet[i2] ? wi : wet[i2], bb = bi > burn[i2] ? bi : burn[i2], tb = ti && timber[i2], ts = tb && timber[i2] === ti;
            const mm = mi && mi === mt[i2] ? mi : 0;
            addP(PY, ((gi + GI * gj) * PH + y + 1) * NA, w, x + 0.5, z + 0.5,
              FC * (1 - WETK * ww) * (tb ? TFC : 1) * (mm ? MFC[mm] : 1), FT * (1 - 0.6 * ww) * (1 - 0.5 * bb) * (ts ? TFT : tb ? TFJ : 1) * (mm ? MFT[mm] : 1), CO * (1 - WETK * ww) * (ts ? TCO : tb ? TCJ : 1) * (mm ? MCO[mm] : 1), tb ? TKS : 1, ts ? TKS : tb ? TKJ : 1);
          }
          if (z + 1 < BD && (a2 = sa[b + BWH]) && ((lat && (!BED || y < BED[x + BW * (z + 1)])) || (ti && timber[i + SZW]))) {
            const w = a < a2 ? a : a2, i2 = i + SZW;
            const ww = wi > wet[i2] ? wi : wet[i2], bb = bi > burn[i2] ? bi : burn[i2], tb = ti && timber[i2], ts = tb && timber[i2] === ti;
            const mm = mi && mi === mt[i2] ? mi : 0;
            addP(PZ, ((gi + GI * gk) * PD + z + 1) * NA, w, x + 0.5, y + 0.5,
              FC * (1 - WETK * ww) * (tb ? TFC : 1) * (mm ? MFC[mm] : 1), FT * (1 - 0.6 * ww) * (1 - 0.5 * bb) * (ts ? TFT : tb ? TFJ : 1) * (mm ? MFT[mm] : 1), CO * (1 - WETK * ww) * (ts ? TCO : tb ? TCJ : 1) * (mm ? MCO[mm] : 1), tb ? TKS : 1, ts ? TKS : tb ? TKJ : 1);
          }
        }
      }
  }

  // 两块重心之间最窄的那个截面
  function narrow(P_, base, p0, p1) {
    let best = base + p0, ba = P_[best * NA];
    for (let p = p0 + 1; p <= p1; p++) {
      const o = base + p, a = P_[o * NA];
      if (a < ba) { ba = a; best = o; }
    }
    return best;
  }

  // 登记一条连接。ax：法线方向；o：所选截面在 P_ 里的位置；pp：截面沿法线的坐标
  function addBond(id, n1, n2, ax, P_, o, pp) {
    const q = o * NA, a = P_[q];
    if (a < A_MIN) { broken[id] = 0; dmg[id] = 1; over[id] = 0; return; } // 接触没了，裂缝也就不存在了
    const u = P_[q + 1] / a, v = P_[q + 2] / a;
    const iu = Math.max(P_[q + 3] / a - u * u, 0) + 1 / 12, iv = Math.max(P_[q + 4] / a - v * v, 0) + 1 / 12;
    let px, py, pz;
    if (ax === 0) { px = pp; py = u; pz = v; } else if (ax === 1) { px = u; py = pp; pz = v; } else { px = u; py = v; pz = pp; }
    hasC[id] = 1; cA[id] = a; cP[id * 3] = px; cP[id * 3 + 1] = py; cP[id * 3 + 2] = pz;
    cW[id * 2] = Math.sqrt(12 * iu); cW[id * 2 + 1] = Math.sqrt(12 * iv);
    if (broken[id]) return;
    const b = nb++;
    bondAt[id] = b;
    bA1[b] = n1; bA2[b] = n2; bId[b] = id; bAx[b] = ax;
    bP[b * 3] = px; bP[b * 3 + 1] = py; bP[b * 3 + 2] = pz;
    const m2 = nBlk[n2];
    bR[b * 6 + 3] = px - bcx[m2]; bR[b * 6 + 4] = py - bcy[m2]; bR[b * 6 + 5] = pz - bcz[m2];
    if (n1 >= 0) {
      const m1 = nBlk[n1];
      bR[b * 6] = px - bcx[m1]; bR[b * 6 + 1] = py - bcy[m1]; bR[b * 6 + 2] = pz - bcz[m1];
    } else { bR[b * 6] = 0; bR[b * 6 + 1] = 0; bR[b * 6 + 2] = 0; }
    // 刚度：法向 A/L，切向 0.4A/L；转动刚度来自截面的二阶矩
    // 搁置节点（见 addP）：法向按 kn 压实，错动和转动都按软的那一档 —— 相当于一个只顶不卡的铰
    const kn = (P_[q + 8] / B) * dmg[id], kb = (P_[q + 9] / B) * dmg[id], ks = 0.4 * kb, ua = ax === 0 ? 1 : 0, va = ax === 2 ? 1 : 2;
    bKt[b * 3] = ks; bKt[b * 3 + 1] = ks; bKt[b * 3 + 2] = ks; bKt[b * 3 + ax] = kn;
    bKr[b * 3 + ax] = ks * (iu + iv); // 扭转
    bKr[b * 3 + ua] = kb * iv; // 绕 u 轴弯：应力沿 v 变化
    bKr[b * 3 + va] = kb * iu;
    bSec[b * 6] = a; bSec[b * 6 + 1] = Math.sqrt(12 * iu); bSec[b * 6 + 2] = Math.sqrt(12 * iv);
    bSec[b * 6 + 3] = P_[q + 5]; bSec[b * 6 + 4] = P_[q + 6]; bSec[b * 6 + 5] = P_[q + 7];
  }

  function build() {
    scan();
    let tot = 0, sg = 0;
    nn = 0; nb = 0;
    hasC.fill(0); bondAt.fill(-1);
    for (let n = 0; n < NB; n++) {
      const m = bm[n];
      tot += m;
      if (m > M_MIN) {
        bcx[n] /= m; bcy[n] /= m; bcz[n] /= m;
        nodeOf[n] = nn; nBlk[nn++] = n;
        sg += m * ((n % 251) + 1);
      } else nodeOf[n] = -1;
    }
    I.unit.total = tot;
    for (let n = 0; n < NB; n++) {
      const a = nodeOf[n];
      if (a < 0) continue;
      const gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
      let c;
      if (gi + 1 < GI && (c = nodeOf[n + 1]) >= 0) {
        const p0 = Math.ceil(bcx[n]), p1 = Math.ceil(bcx[n + 1]) - 1, base = (gk + GK * gj) * PW;
        const o = narrow(PX, base, p0, p1);
        addBond(n, a, c, 0, PX, o, o - base);
      }
      if (gk + 1 < GK && (c = nodeOf[n + GI]) >= 0) {
        const p0 = Math.ceil(bcy[n]), p1 = Math.ceil(bcy[n + GI]) - 1, base = (gi + GI * gj) * PH;
        const o = narrow(PY, base, p0, p1);
        addBond(NB + n, a, c, 1, PY, o, o - base);
      }
      if (gj + 1 < GJ && (c = nodeOf[n + STR[2]]) >= 0) {
        const p0 = Math.ceil(bcz[n]), p1 = Math.ceil(bcz[n + STR[2]]) - 1, base = (gi + GI * gk) * PD;
        const o = narrow(PZ, base, p0, p1);
        addBond(2 * NB + n, a, c, 2, PZ, o, o - base);
      }
    }
    // 地面：最底下一排的块，从地面到重心之间最窄的截面
    for (let gj = 0; gj < GJ; gj++)
      for (let gi = 0; gi < GI; gi++) {
        const n = gi + STR[2] * gj, a = nodeOf[n], id = 3 * NB + gi + GI * gj;
        if (a < 0) continue;
        const base = (gi + GI * gj) * PH;
        const o = narrow(PY, base, 0, Math.max(0, Math.ceil(bcy[n]) - 1));
        addBond(id, -1, a, 1, PY, o, o - base);
      }
    for (let b = 0; b < nb; b++) sg += bSec[b * 6] * ((bId[b] % 509) + 1);
    info.nn = nn; info.nb = nb;
    return sg;
  }

  // 从地面出发，沿没断的连接能走到的块
  function flood() {
    reach.fill(0);
    let h = 0, t = 0;
    for (let g = 0; g < NG; g++) {
      if (bondAt[3 * NB + g] < 0) continue;
      const n = (g % GI) + STR[2] * ((g / GI) | 0);
      reach[n] = 1; queue[t++] = n;
    }
    while (h < t) {
      const n = queue[h++];
      const gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
      let m;
      if (gi > 0 && !reach[m = n - 1] && bondAt[m] >= 0) { reach[m] = 1; queue[t++] = m; }
      if (gi + 1 < GI && !reach[m = n + 1] && bondAt[n] >= 0) { reach[m] = 1; queue[t++] = m; }
      if (gk > 0 && !reach[m = n - GI] && bondAt[NB + m] >= 0) { reach[m] = 1; queue[t++] = m; }
      if (gk + 1 < GK && !reach[m = n + GI] && bondAt[NB + n] >= 0) { reach[m] = 1; queue[t++] = m; }
      if (gj > 0 && !reach[m = n - STR[2]] && bondAt[2 * NB + m] >= 0) { reach[m] = 1; queue[t++] = m; }
      if (gj + 1 < GJ && !reach[m = n + STR[2]] && bondAt[2 * NB + n] >= 0) { reach[m] = 1; queue[t++] = m; }
    }
    if (BED) { hold(); ride(); }
    return t;
  }

  // 坡屋面的泥顶上会切出很多很薄的块（不到 M_MIN，不是节点）：泥是斜的，最上面那层块只沾到一个角。
  // 它们压在下面的块上，跟着下面的块走：下面那块搁得住（reach 或 held），它也算搁得住（记在 held 里，不算进 nHeld）。
  // 不然一有东西掉，detach 合并时会顺着空气把整个屋面上的这些薄块全扫进去
  function ride() {
    for (let gj = 0; gj < GJ; gj++)
      for (let gi = 0; gi < GI; gi++)
        for (let gk = 1; gk < GK; gk++) {
          const n = gi + GI * (gk + GK * gj), m = n - GI;
          if (nodeOf[n] < 0 && bm[n] > 0 && !reach[n] && !held[n] && (reach[m] || held[m])) held[n] = 1;
        }
  }

  // 被撕过的泥块：从"旁边就有搁得住的泥"的那些出发，沿着同样被撕过的块往外找 —— 找得到的都算被拉住了。
  // 但拉住它的只是旁边那片泥自己的抗弯：它是一条从搁得住的地方伸出去的悬臂薄板，伸得太长根部就会断（见 cant）。
  // 伸出去超过这个长度的块不算被拉住，和别的悬空的泥一样掉下去（cutCluster 再从旁边撕一圈参差的断口）
  // 坡屋面上泥层是斜的，"旁边"的块可能高一层或低一层：前后左右四个方向上，同一层和上下各一层都算挨着（只看有草泥的块）。
  // 拉得住它的（锚）是旁边在 reach 里、自己有草泥的块 —— 压在椽子、墙顶上的泥
  const ok_ = BED ? new Uint8Array(NB) : null;
  const sideNb = (n, f) => {
    const gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
    for (let s = 0; s < 4; s++) {
      const a = gi + (s === 0 ? -1 : s === 1 ? 1 : 0), c = gj + (s === 2 ? -1 : s === 3 ? 1 : 0);
      if (a < 0 || a >= GI || c < 0 || c >= GJ) continue;
      for (let dk = -1; dk <= 1; dk++) {
        const k = gk + dk;
        if (k < 0 || k >= GK) continue;
        if (f(a + GI * (k + GK * c))) return true;
      }
    }
    return false;
  };
  function holdFill(ok) {
    let h = 0, t = 0;
    const anchor = (m) => reach[m] && bedM[m] > 0.05;
    for (let n = 0; n < NB; n++) {
      if (!torn[n] || reach[n] || !(bedM[n] > 0.05) || (ok && !ok[n])) continue;
      if (sideNb(n, anchor)) { held[n] = 1; hq[t++] = n; }
    }
    const grow = (m) => { if (!held[m] && torn[m] && !reach[m] && bedM[m] > 0.05 && (!ok || ok[m])) { held[m] = 1; hq[t++] = m; } return false; };
    while (h < t) sideNb(hq[h++], grow);
    return t;
  }
  function hold() {
    held.fill(0); nHeld = 0;
    let t = holdFill(null);
    if (t && St.cant && cant(t)) { held.fill(0); t = holdFill(ok_); }
    for (let q = 0; q < t; q++) if (nodeOf[hq[q]] >= 0) nHeld++;
  }

  // 悬臂的泥板能伸多远。按列（1 格宽的一条）算：每列从它往回找最近的搁得住的泥（在 reach 的块里、上面有泥的列），
  // 沿着有泥的列走（倒角距离 1 / √2），这样每列都有一个"往根部去的下一列"，连起来是一棵树。从最远的列往回累加：
  // 每个截面（这一列和它下一列之间）上，外面挂着的那些列的自重（泥 + 瓦）对这个截面的弯矩，要扛得住截面的受弯承载力 ——
  // 和连接一样用 mcap（N = 0，抗拉按 KB 折减，湿了、烧过的照样打折），截面厚度取两列里泥薄的那列（瓦是一块块搁着的，不抗拉）。
  // 强度单位是"自重体素高度"，弯矩就是"格数 × 格"。一条均匀的板 L² ≤ 2·mcap / w：干的 3 格泥 + 1 格瓦约 3.9 格（16cm），
  // 浸透了只剩 2.4 格；撕成斜茬、越往外越薄的边按根部的厚度算，比"处处都是尖上那么薄"结实得多。
  // 两头都搁着的一条（跨在两处之间）中间弯矩是 w·S²/8，正好是"离最近的支承不超过 L"，所以只量到最近的那片搁得住的泥。
  // 哪个截面扛不住，它外面的那些列都算断了；块里有断了的列，这块就不算被拉住
  const hD = ok_ ? new Float32Array(BW * BD) : null, hPar = ok_ ? new Int32Array(BW * BD) : null;
  const hW = ok_ ? new Float32Array(BW * BD) : null, hM = ok_ ? new Float32Array(BW * BD) : null;
  const hT = ok_ ? new Float32Array(BW * BD) : null, hS = ok_ ? new Float32Array(BW * BD) : null, hF = ok_ ? new Float32Array(BW * BD) : null;
  const hWc = ok_ ? new Float32Array(BW * BD) : null, hX = ok_ ? new Uint8Array(BW * BD) : null;
  let hL = new Int32Array(256);
  // 坡屋面：泥厚按坡面法向（竖直厚度 × cos）判断有没有泥；弯矩还是竖直荷载 × 水平力臂。截面的承载力：
  // 顺坡走的那一步（z 方向），截面是斜板的正截面，有效厚度是法向厚度，承载力 × cos²；横着走（x 方向）截面是竖直切开的，
  // 竖直厚度照算（斜板横向受弯，荷载、截面都差一个 cos，抵掉了），× 1；斜着走取中间，× cos
  function cant(t) {
    const INF = 1e9, KB = C.KB, GR = C.GRAV, C2 = BCOS * BCOS;
    let i0 = GI, i1 = -1, j0 = GJ, j1 = -1;
    for (let q = 0; q < t; q++) {
      const n = hq[q], gi = n % GI, gj = (n / STR[2]) | 0;
      if (gi < i0) i0 = gi; if (gi > i1) i1 = gi;
      if (gj < j0) j0 = gj; if (gj > j1) j1 = gj;
    }
    // 往外多看一块：搁得住的那片泥就在边上
    i0 = Math.max(0, i0 - 1); i1 = Math.min(GI - 1, i1 + 1); j0 = Math.max(0, j0 - 1); j1 = Math.min(GJ - 1, j1 + 1);
    const x0 = i0 * B, x1 = Math.min(BW, (i1 + 1) * B), z0 = j0 * B, z1 = Math.min(BD, (j1 + 1) * B);
    let nL = 0;
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const o = x + BW * z;
        // 这一列的泥板：总重 w（泥 + 瓦）、泥厚 tm、按湿和烧打过折的抗拉（受弯时的）、抗压
        let w = 0, tm = 0, wv = 0, bv = 0;
        const Y1 = BED[o];
        for (let y = Y1 < 0 ? 0 : Y1; y < BH; y++) {
          const a = sa[x + BW * (y + BH * z)];
          if (!a) continue;
          w += a;
          const i = I0 + x + SYi * y + SZi * z;
          if (mt[i] || timber[i]) continue;
          tm += a; wv += a * wet[i]; bv += a * burn[i];
        }
        if (tm > 0) { wv /= tm; bv /= tm; }
        hW[o] = w * GR; hT[o] = tm; hF[o] = KB * C.FT * (1 - 0.6 * wv) * (1 - 0.5 * bv); hS[o] = C.FC * (1 - WETK * wv);
        hPar[o] = -1; hM[o] = 0;
        // -1：没泥（不到半格），不通，也不查。只剩一层瓦、底下没泥的列不算：瓦是一整块，压在它别处底下的泥上（托不托得住归 checkTiles）
        let d = -1;
        if (tm * BCOS > 0.5) {
          const gi = x >> 2, gj = z >> 2;
          d = INF;
          for (let gk = 0; gk < GK; gk++) { const n = gi + GI * (gk + GK * gj); if (reach[n] && bedM[n] > 0.05) { d = 0; break; } }
          if (d) {
            let c = false;
            for (let gk = 0; gk < GK; gk++) if (held[gi + GI * (gk + GK * gj)]) { c = true; break; }
            if (!c) d = -1;
            else { if (nL === hL.length) { const g = new Int32Array(nL * 2); g.set(hL); hL = g; } hL[nL++] = o; }
          }
        }
        hD[o] = d;
      }
    const R2 = Math.SQRT2;
    const relax_ = (o, p, l) => { const e = hD[p]; if (e >= 0 && e + l < hD[o]) { hD[o] = e + l; hPar[o] = p; } };
    for (let pass = 0; pass < 3; pass++) {
      for (let z = z0; z < z1; z++)
        for (let x = x0; x < x1; x++) {
          const o = x + BW * z;
          if (hD[o] <= 0) continue;
          if (x > x0) relax_(o, o - 1, 1);
          if (z > z0) {
            relax_(o, o - BW, 1);
            if (x > x0) relax_(o, o - BW - 1, R2);
            if (x + 1 < x1) relax_(o, o - BW + 1, R2);
          }
        }
      for (let z = z1 - 1; z >= z0; z--)
        for (let x = x1 - 1; x >= x0; x--) {
          const o = x + BW * z;
          if (hD[o] <= 0) continue;
          if (x + 1 < x1) relax_(o, o + 1, 1);
          if (z + 1 < z1) {
            relax_(o, o + BW, 1);
            if (x + 1 < x1) relax_(o, o + BW + 1, R2);
            if (x > x0) relax_(o, o + BW - 1, R2);
          }
        }
    }
    // 从最远的列往回走：hM、hWc 是外面挂在这一列上的那些列（已经算过、没断的）对它前沿截面的弯矩和总重。
    // 这一列根部截面上的弯矩 = hM + hWc·l + 自重·l/2（l = 这一列沿着树的长度，1 或 √2）
    const list = hL.subarray(0, nL);
    list.sort((a, b) => hD[b] - hD[a]);
    for (let q = 0; q < nL; q++) hWc[list[q]] = 0;
    for (let q = 0; q < nL; q++) {
      const o = list[q], p = hPar[o];
      if (p < 0) { hX[o] = 1; continue; } // 沿着泥够不着搁得住的地方
      const l = hD[o] - hD[p], M = hM[o] + hWc[o] * l + 0.5 * hW[o] * l;
      const tm = hT[o] < hT[p] ? hT[o] : hT[p], ftb = hF[o] < hF[p] ? hF[o] : hF[p], s = (hS[o] < hS[p] ? hS[o] : hS[p]) + ftb, a = (ftb * tm) / s;
      const st_ = o - p < 0 ? p - o : o - p, fac = st_ === 1 ? 1 : st_ === BW ? C2 : BCOS;
      const cap = 0.5 * s * a * (tm - a) * fac; // mcap(0, tm, 1, …)，按走的方向折减（见上）
      hX[o] = M > cap ? 1 : 0;
      // 断了的那截不再挂在里面的列上
      if (!hX[o] && hD[p] > 0) { hM[p] += M; hWc[p] += hWc[o] + hW[o]; }
    }
    // 断口外面的列跟着一起断（离得近的先定，往外传）
    for (let q = nL - 1; q >= 0; q--) { const o = list[q], p = hPar[o]; if (p >= 0 && hD[p] > 0 && hX[p]) hX[o] = 1; }
    // 逐块看：块里有断了的列，这块就不算被拉住
    let cut = false;
    for (let q = 0; q < t; q++) {
      const n = hq[q], gi = n % GI, gj = (n / STR[2]) | 0;
      let ok = 1;
      for (let z = gj * B; z < gj * B + B && z < BD && ok; z++)
        for (let x = gi * B; x < gi * B + B && x < BW; x++) {
          const o = x + BW * z;
          if (hD[o] > 0 && hX[o]) { ok = 0; break; }
        }
      ok_[n] = ok;
      if (!ok) cut = true;
    }
    return cut;
  }

  // ---------- 求解 K x = f ----------
  function applyK(x, y) {
    y.fill(0, 0, nn * 6);
    for (let b = 0; b < nb; b++) {
      const n1 = bA1[b], o2 = bA2[b] * 6, r = b * 6, k = b * 3;
      const r2x = bR[r + 3], r2y = bR[r + 4], r2z = bR[r + 5];
      let ax = x[o2 + 3], ay = x[o2 + 4], az = x[o2 + 5];
      let dx = x[o2] + ay * r2z - az * r2y, dy = x[o2 + 1] + az * r2x - ax * r2z, dz = x[o2 + 2] + ax * r2y - ay * r2x;
      let o1 = 0, r1x = 0, r1y = 0, r1z = 0;
      if (n1 >= 0) {
        o1 = n1 * 6; r1x = bR[r]; r1y = bR[r + 1]; r1z = bR[r + 2];
        const tx = x[o1 + 3], ty = x[o1 + 4], tz = x[o1 + 5];
        dx -= x[o1] + ty * r1z - tz * r1y; dy -= x[o1 + 1] + tz * r1x - tx * r1z; dz -= x[o1 + 2] + tx * r1y - ty * r1x;
        ax -= tx; ay -= ty; az -= tz;
      }
      const Fx = bKt[k] * dx, Fy = bKt[k + 1] * dy, Fz = bKt[k + 2] * dz;
      const Mx = bKr[k] * ax, My = bKr[k + 1] * ay, Mz = bKr[k + 2] * az;
      y[o2] += Fx; y[o2 + 1] += Fy; y[o2 + 2] += Fz;
      y[o2 + 3] += r2y * Fz - r2z * Fy + Mx; y[o2 + 4] += r2z * Fx - r2x * Fz + My; y[o2 + 5] += r2x * Fy - r2y * Fx + Mz;
      if (n1 >= 0) {
        y[o1] -= Fx; y[o1 + 1] -= Fy; y[o1 + 2] -= Fz;
        y[o1 + 3] -= r1y * Fz - r1z * Fy + Mx; y[o1 + 4] -= r1z * Fx - r1x * Fz + My; y[o1 + 5] -= r1x * Fy - r1y * Fx + Mz;
      }
    }
  }

  // ---- 粗网格校正：把 3×3（×整个墙厚）的块看成一个刚体，先在这层上把"大块一起动"的那部分解掉。
  //      没有它的话，共轭梯度要几百步才能把这种大范围的变形传开；有了它只要几十步。
  //      （屋顶是一块平板：改成把整个板厚并在一起，沿进深方向分格）
  const AG = 3, LY = !!I.lumpY, NAI = Math.ceil(GI / AG), NAK = Math.ceil((LY ? GJ : GK) / AG), NAG = NAI * NAK, NC6 = NAG * 6;
  const HB = NAK * 6 + 5, LW = HB + 1; // 半带宽
  const KC = new Float64Array(NC6 * LW), RC = new Float64Array(NC6);
  const nAgg = new Int32Array(NB), nLv = new Float32Array(NB * 3);
  const gcx = (a) => (((a / NAK) | 0) + 0.5) * AG * B;
  const gcy = LY ? () => 0.5 * BH : (a) => ((a % NAK) + 0.5) * AG * B;
  const gcz = LY ? (a) => ((a % NAK) + 0.5) * AG * B : () => 0.5 * BD;
  const jv = new Float64Array(36), ji = new Int32Array(36), jn = new Int32Array(12); // 两个刚体各 6 行，每行最多 3 个非零
  function jrows(s, rx, ry, rz, sg) {
    // 平动三行：U_c + (Θ × r)_c；转动三行：Θ_c
    const o = s * 18, q = s * 6;
    ji[o] = 0; jv[o] = sg; ji[o + 1] = 4; jv[o + 1] = sg * rz; ji[o + 2] = 5; jv[o + 2] = -sg * ry; jn[q] = 3;
    ji[o + 3] = 1; jv[o + 3] = sg; ji[o + 4] = 3; jv[o + 4] = -sg * rz; ji[o + 5] = 5; jv[o + 5] = sg * rx; jn[q + 1] = 3;
    ji[o + 6] = 2; jv[o + 6] = sg; ji[o + 7] = 3; jv[o + 7] = sg * ry; ji[o + 8] = 4; jv[o + 8] = -sg * rx; jn[q + 2] = 3;
    for (let c = 0; c < 3; c++) { ji[o + 9 + c * 3] = 3 + c; jv[o + 9 + c * 3] = sg; jn[q + 3 + c] = 1; }
  }
  function coarse() {
    KC.fill(0);
    for (let a = 0; a < nn; a++) {
      const m = nBlk[a], g = ((LY ? (m / STR[2]) | 0 : ((m / GI) | 0) % GK) / AG | 0) + NAK * (((m % GI) / AG) | 0);
      nAgg[a] = g;
      nLv[a * 3] = bcx[m] - gcx(g); nLv[a * 3 + 1] = bcy[m] - gcy(g); nLv[a * 3 + 2] = bcz[m] - gcz(g);
    }
    for (let b = 0; b < nb; b++) {
      const n1 = bA1[b], n2 = bA2[b], g2 = nAgg[n2], g1 = n1 >= 0 ? nAgg[n1] : -1;
      if (g1 === g2) continue;
      const px = bP[b * 3], py = bP[b * 3 + 1], pz = bP[b * 3 + 2], k = b * 3;
      jrows(1, px - gcx(g2), py - gcy(g2), pz - gcz(g2), 1);
      if (g1 >= 0) jrows(0, px - gcx(g1), py - gcy(g1), pz - gcz(g1), -1);
      for (let e = 0; e < 6; e++) {
        const d = e < 3 ? bKt[k + e] : bKr[k + e - 3];
        if (d === 0) continue;
        for (let sa_ = g1 >= 0 ? 0 : 1; sa_ < 2; sa_++) {
          const ga = (sa_ ? g2 : g1) * 6, oa = sa_ * 18 + (e < 3 ? e * 3 : 9 + (e - 3) * 3), na = jn[sa_ * 6 + e];
          for (let sb = g1 >= 0 ? 0 : 1; sb < 2; sb++) {
            const gb = (sb ? g2 : g1) * 6, ob = sb * 18 + (e < 3 ? e * 3 : 9 + (e - 3) * 3), nb_ = jn[sb * 6 + e];
            for (let p_ = 0; p_ < na; p_++) {
              const I_ = ga + ji[oa + p_], va = d * jv[oa + p_];
              for (let q_ = 0; q_ < nb_; q_++) {
                const J_ = gb + ji[ob + q_];
                if (J_ <= I_) KC[I_ * LW + J_ - I_ + HB] += va * jv[ob + q_];
              }
            }
          }
        }
      }
    }
    // 带状 Cholesky 分解
    for (let i = 0; i < NC6; i++) {
      const j0 = i > HB ? i - HB : 0, ri = i * LW + HB - i;
      for (let j = j0; j <= i; j++) {
        const rj = j * LW + HB - j;
        let v = KC[ri + j];
        const k0 = j > HB ? j - HB : 0;
        for (let k = k0 > j0 ? k0 : j0; k < j; k++) v -= KC[ri + k] * KC[rj + k];
        if (j < i) KC[ri + j] = v / KC[rj + j];
        else KC[ri + i] = v > 1e-9 ? Math.sqrt(v * (1 + 1e-7)) : 1; // 空的（或完全悬空的）一格：随便给个 1
      }
    }
  }
  // z += P · KC⁻¹ · Pᵀ · r
  function coarseApply(r, z) {
    RC.fill(0);
    for (let a = 0; a < nn; a++) {
      const o = a * 6, g = nAgg[a] * 6, lx = nLv[a * 3], ly = nLv[a * 3 + 1], lz = nLv[a * 3 + 2];
      const fx = r[o], fy = r[o + 1], fz = r[o + 2];
      RC[g] += fx; RC[g + 1] += fy; RC[g + 2] += fz;
      RC[g + 3] += r[o + 3] + ly * fz - lz * fy; RC[g + 4] += r[o + 4] + lz * fx - lx * fz; RC[g + 5] += r[o + 5] + lx * fy - ly * fx;
    }
    for (let i = 0; i < NC6; i++) {
      const j0 = i > HB ? i - HB : 0, ri = i * LW + HB - i;
      let v = RC[i];
      for (let j = j0; j < i; j++) v -= KC[ri + j] * RC[j];
      RC[i] = v / KC[ri + i];
    }
    for (let i = NC6 - 1; i >= 0; i--) {
      const v = RC[i] / KC[i * LW + HB];
      RC[i] = v;
      const j0 = i > HB ? i - HB : 0, ri = i * LW + HB - i;
      for (let j = j0; j < i; j++) RC[j] -= KC[ri + j] * v;
    }
    for (let a = 0; a < nn; a++) {
      const o = a * 6, g = nAgg[a] * 6, lx = nLv[a * 3], ly = nLv[a * 3 + 1], lz = nLv[a * 3 + 2];
      const tx = RC[g + 3], ty = RC[g + 4], tz = RC[g + 5];
      z[o] += RC[g] + ty * lz - tz * ly; z[o + 1] += RC[g + 1] + tz * lx - tx * lz; z[o + 2] += RC[g + 2] + tx * ly - ty * lx;
      z[o + 3] += tx; z[o + 4] += ty; z[o + 5] += tz;
    }
  }

  function diag() {
    if (St.twoLevel) coarse();
    DG.fill(0, 0, nn * 6);
    for (let b = 0; b < nb; b++) {
      const n1 = bA1[b], o2 = bA2[b] * 6, r = b * 6, k = b * 3;
      const kx = bKt[k], ky = bKt[k + 1], kz = bKt[k + 2];
      for (let s = 0; s < 2; s++) {
        if (s === 0 && n1 < 0) continue;
        const o = s ? o2 : n1 * 6, q = r + s * 3;
        const rx = bR[q], ry = bR[q + 1], rz_ = bR[q + 2];
        DG[o] += kx; DG[o + 1] += ky; DG[o + 2] += kz;
        DG[o + 3] += bKr[k] + kz * ry * ry + ky * rz_ * rz_;
        DG[o + 4] += bKr[k + 1] + kx * rz_ * rz_ + kz * rx * rx;
        DG[o + 5] += bKr[k + 2] + kx * ry * ry + ky * rx * rx;
      }
    }
    cgLive = false;
  }

  function setup() {
    const G = C.GRAV;
    info.setups = (info.setups | 0) + 1;
    F.fill(0, 0, nn * 6);
    diag();
    fn2 = 0;
    for (let a = 0; a < nn; a++) {
      const m = nBlk[a], w = reach[m] ? bm[m] * G : 0, o = a * 6; // 已经悬空、等着掉的块不加载
      F[o + 1] = -w; fn2 += w * w;
      // 接着上一次的解算；新冒出来的块从 0 开始
      const q = m * 6;
      if (had[m] && reach[m]) for (let c = 0; c < 6; c++) X[o + c] = UB[q + c];
      else for (let c = 0; c < 6; c++) X[o + c] = 0;
    }
    cgLive = false;
  }

  const TOL = 5e-4;
  function solve(maxIt) {
    const n6 = nn * 6;
    let it = 0;
    if (!cgLive) {
      applyK(X, AP);
      rz = 0; rr = 0;
      for (let q = 0; q < n6; q++) {
        const r = F[q] - AP[q];
        R[q] = r; rr += r * r;
        Z[q] = DG[q] > 0 ? r / DG[q] : 0;
      }
      if (St.twoLevel) coarseApply(R, Z);
      for (let q = 0; q < n6; q++) { P[q] = Z[q]; rz += R[q] * Z[q]; }
      cgLive = true;
    }
    const lim = TOL * TOL * fn2;
    while (rr > lim && it < maxIt) {
      applyK(P, AP);
      let pap = 0;
      for (let q = 0; q < n6; q++) pap += P[q] * AP[q];
      if (!(pap > 0)) { cgLive = false; break; }
      const al = rz / pap;
      let r2 = 0, rz2 = 0;
      for (let q = 0; q < n6; q++) {
        X[q] += al * P[q];
        const r = R[q] - al * AP[q];
        R[q] = r; r2 += r * r;
        Z[q] = DG[q] > 0 ? r / DG[q] : 0;
      }
      if (St.twoLevel) coarseApply(R, Z);
      for (let q = 0; q < n6; q++) rz2 += R[q] * Z[q];
      const be = rz2 / rz;
      for (let q = 0; q < n6; q++) P[q] = Z[q] + be * P[q];
      rz = rz2; rr = r2;
      it++;
    }
    info.it = it; info.itAll += it;
    info.res = fn2 > 0 ? Math.sqrt(rr / fn2) : 0;
    return rr <= lim;
  }

  function store() {
    had.fill(0);
    for (let a = 0; a < nn; a++) {
      const m = nBlk[a], o = a * 6, q = m * 6;
      had[m] = 1;
      for (let c = 0; c < 6; c++) UB[q + c] = X[o + c];
    }
  }

  // ---------- 截面承载 ----------
  // 宽 b（应力变化的方向）、另一边长 d 的矩形截面，轴力 N（压为正）时能扛的弯矩。
  // 受压区按抗压强度满压，受拉区按折减后的抗拉强度算；轴力是拉力时线性折减到 0
  function mcap(N, b, d, fc, ftb, Ft) {
    const s = fc + ftb;
    if (N >= 0) {
      const a = (N / d + ftb * b) / s;
      return a >= b ? 0 : 0.5 * s * d * a * (b - a);
    }
    const a0 = (ftb * b) / s, k = 1 + N / Ft;
    return k > 0 ? 0.5 * s * d * a0 * (b - a0) * k : 0;
  }

  function evaluate() {
    const KB = C.KB, MU = C.MU;
    let umax = 0;
    for (let b = 0; b < nb; b++) {
      const n1 = bA1[b], o2 = bA2[b] * 6, r = b * 6, k = b * 3, ax_ = bAx[b];
      const r2x = bR[r + 3], r2y = bR[r + 4], r2z = bR[r + 5];
      let ax = X[o2 + 3], ay = X[o2 + 4], az = X[o2 + 5];
      let dx = X[o2] + ay * r2z - az * r2y, dy = X[o2 + 1] + az * r2x - ax * r2z, dz = X[o2 + 2] + ax * r2y - ay * r2x;
      if (n1 >= 0) {
        const o1 = n1 * 6, r1x = bR[r], r1y = bR[r + 1], r1z = bR[r + 2];
        const tx = X[o1 + 3], ty = X[o1 + 4], tz = X[o1 + 5];
        dx -= X[o1] + ty * r1z - tz * r1y; dy -= X[o1 + 1] + tz * r1x - tx * r1z; dz -= X[o1 + 2] + tx * r1y - ty * r1x;
        ax -= tx; ay -= ty; az -= tz;
      }
      const f0 = bKt[k] * dx, f1 = bKt[k + 1] * dy, f2 = bKt[k + 2] * dz;
      const m0 = bKr[k] * ax, m1 = bKr[k + 1] * ay, m2 = bKr[k + 2] * az;
      let N, Vu, Vv, T, Mu, Mv;
      if (ax_ === 0) { N = -f0; Vu = f1; Vv = f2; T = m0; Mu = m1; Mv = m2; }
      else if (ax_ === 1) { N = -f1; Vu = f0; Vv = f2; T = m1; Mu = m0; Mv = m2; }
      else { N = -f2; Vu = f0; Vv = f1; T = m2; Mu = m0; Mv = m1; }
      const q = b * 6;
      bFM[q] = N; bFM[q + 1] = Vu; bFM[q + 2] = Vv; bFM[q + 3] = T; bFM[q + 4] = Mu; bFM[q + 5] = Mv;
      const a = bSec[q], bu = bSec[q + 1], bv = bSec[q + 2], Fc = bSec[q + 3], Ft = bSec[q + 4], Fs = bSec[q + 5];
      const fc = Fc / a, ftb = (KB * Ft) / a;
      let U = N >= 0 ? N / Fc : -N / Ft;
      const cu = mcap(N, bu, a / bu, fc, ftb, Ft), cv = mcap(N, bv, a / bv, fc, ftb, Ft);
      // 轴力已经把截面用满时弯矩承载力趋于 0：给个下限，免得一点点弯矩就算出天文数字
      const fl = 0.01 * (fc + ftb) * a;
      const ub = Math.abs(Mv) / (cu > fl * bu ? cu : fl * bu) + Math.abs(Mu) / (cv > fl * bv ? cv : fl * bv);
      if (ub > U) U = ub;
      const vcap = Fs * (N < 0 ? Math.max(0, 1 + N / Ft) : 1) + MU * (N > 0 ? N : 0);
      const us = (Math.hypot(Vu, Vv) + Math.abs(T) / (0.4 * Math.hypot(bu, bv))) / Math.max(vcap, 1e-6);
      if (us > U) U = us;
      if (U > 50) U = 50;
      bU[b] = U;
      if (U > umax) umax = U;
    }
    info.umax = umax;
    return umax;
  }

  // ---------- 超限的连接：先变软（把力让给旁边），软到头就断 ----------
  // 这样墙角、窗角那种局部的应力集中只会让几条连接让一让，不会一路撕开；
  // 真的没有别的路可以传力（悬着的土块、偏心的细颈）时，它会一直超限，几轮之后断开。
  function relax() {
    let brk = 0, sb = -1, su = 0;
    for (let b = 0; b < nb; b++) {
      const U = bU[b], id = bId[b];
      if (U <= ULIM) { over[id] = 0; continue; }
      const ten = bFM[b * 6] < 0, c = over[id];
      over[id] = c + 1;
      // 头一回超限：按超出的比例让一让（墙角、窗角那种应力集中，让一下就过去了）；
      // 让了几轮还是超限，说明这份力没有别的路可走 → 断。已经有连接断开（连锁破坏进行中）时，超得多的直接断
      const u = U > 1.06 ? U : 1.06;
      let f = 1 / Math.pow(u, 1 + 0.6 * c);
      const s = dmg[id] * f;
      if (c + 1 >= (ten ? 3 : 4) || (U > (ten ? 1.6 : 2) && (casc || c >= 1)) || s < (ten ? S_T : S_C)) {
        broken[id] = 1; dmg[id] = 1; over[id] = 0; bondAt[id] = -1; f = 0; brk++;
        if (U > su) { su = U; sb = b; }
      } else dmg[id] = s;
      const k = b * 3;
      bKt[k] *= f; bKt[k + 1] *= f; bKt[k + 2] *= f; bKr[k] *= f; bKr[k + 1] *= f; bKr[k + 2] *= f;
    }
    if (brk) {
      // 一轮连锁断裂的头一处（超得最多的那条）：画裂缝时从这里起裂
      if (!casc && sb >= 0) St.seed(X0 + (SWAP ? bP[sb * 3 + 2] : bP[sb * 3]), Y0 + bP[sb * 3 + 1], Z0 + (SWAP ? bP[sb * 3] : bP[sb * 3 + 2]));
      casc = true;
    }
    return brk;
  }

  // 刚断开一些连接之后：新悬空的块不再往别处传力（它们等连锁断裂停下来之后一起掉）
  function unload(force) {
    const nr = flood();
    if (nr === nReach && !force) return;
    nReach = nr;
    for (let a = 0; a < nn; a++) {
      const o = a * 6;
      if (reach[nBlk[a]] || F[o + 1] === 0) continue;
      fn2 -= F[o + 1] * F[o + 1]; F[o + 1] = 0;
      for (let c = 0; c < 6; c++) X[o + c] = 0;
      cgLive = false; // 荷载和位移都动了，接着上一次的搜索方向走下去是错的
    }
    if (fn2 < 1) fn2 = 1;
  }

  // ---------- 脱落 ----------
  // 泥屋顶的块之间不传力（见 noLat），但挨着的一片同时失去支承时还是算一整片掉下来，不然会一小块一小块掉上半天
  const merge = !!BED;
  const inC = new Uint8Array(NB), band = new Uint8Array(NB), seen = new Uint8Array(NB);
  const gf = new Float32Array(VN), vlist = new Int32Array(VN), vfr = new Float32Array(VN);
  const blkOf = (x, y, z) => (x >> 2) + GI * ((y >> 2) + GK * (z >> 2));

  // 断口的起伏：三档噪声叠加，C.ROUGH 越大细碎的起伏越多（最细一档 4 格左右，再细体素表现不出来）
  function rough(x, y, z) {
    const vn = A.vnoise, g = C.ROUGH;
    let f = 0.06, a = 1, s = 0, n = 0;
    for (let o = 0; o < 3; o++) {
      s += a * (vn(x * f + 11.3 * o, y * f * 1.15 + 5.1, z * f + 3.7 * o) - 0.5);
      n += a; a *= g; f *= 2;
    }
    return s / n; // 约 ±0.5
  }

  // 屋面泥的断口。泥层的块之间没有连接（见 noLat），下面 cutCluster 里"沿着连接把标记抹开"那一套用不上，
  // 不另外处理的话它就严格沿着 4 格的块边界断开：椽子烧到哪儿，泥就一条一条整整齐齐地掉到哪儿，留下一级一级的直角台阶。
  // 实际上泥是连成一片的：掉下去的那片会从旁边还搁着的泥上撕下一圈来。撕进去多深（0.8 ~ 8 格）按原位的平面噪声定 ——
  // 噪声钉在世界坐标上，所以一条一条先后掉下去，和一次掉完留下的是同一条边，跟掉的先后没有关系。
  // 只往还搁着的那一侧撕：正在掉的块里要是留下残渣，下一拍它又悬空、被当成碎渣抹掉（见 detach 里的 crumble），边又变回直的了
  const foot = merge ? new Uint8Array(GI * GJ) : null, tearQ = merge ? new Float32Array(BW * BD) : null;
  function tearDepth(x, z) {
    const vn = A.vnoise, n = 0.62 * vn(x * 0.045, 3.3, z * 0.045) + 0.38 * vn(x * 0.15 + 20, 9.1, z * 0.15);
    const t = (n - 0.27) / 0.46;
    return 0.8 + 7 * (t < 0 ? 0 : t > 1 ? 1 : t);
  }
  // 每一列离"正在掉的泥"多远，减去这里撕得进去的深度：> 0 的列会被带走。返回有没有泥在掉
  // （这一团里大半是空气块 —— detach 合并时不看块里有没有东西 —— 只认真有泥的块）
  function tearField(blocks, cnt) {
    let i0 = GI, i1 = -1, j0 = GJ, j1 = -1;
    foot.fill(0);
    for (let q = 0; q < cnt; q++) {
      const n = blocks[q];
      if (!(bedM[n] > 1)) continue;
      const gi = n % GI, gj = (n / STR[2]) | 0;
      foot[gi + GI * gj] = 1;
      if (gi < i0) i0 = gi; if (gi > i1) i1 = gi;
      if (gj < j0) j0 = gj; if (gj > j1) j1 = gj;
    }
    if (i1 < 0) return false;
    tearQ.fill(-1e9);
    const x0 = Math.max(0, i0 - 2) * B, x1 = Math.min(BW, (i1 + 3) * B), z0 = Math.max(0, j0 - 2) * B, z1 = Math.min(BD, (j1 + 3) * B);
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        const gi = x >> 2, gj = z >> 2, px = x + 0.5, pz = z + 0.5;
        let d2 = 1e9;
        if (!foot[gi + GI * gj])
          for (let c = gj > 2 ? gj - 2 : 0; c <= gj + 2 && c < GJ; c++)
            for (let a = gi > 2 ? gi - 2 : 0; a <= gi + 2 && a < GI; a++) {
              if (!foot[a + GI * c]) continue;
              const ax = a * B, cz = c * B;
              // 顺坡方向的距离按坡面上量（水平距离 / cos）
              const dx = px < ax ? ax - px : px > ax + B ? px - ax - B : 0, dz = (pz < cz ? cz - pz : pz > cz + B ? pz - cz - B : 0) / BCOS;
              if (dx * dx + dz * dz < d2) d2 = dx * dx + dz * dz;
            }
        if (d2 > 1e8) continue;
        // 直接抹在墙顶上的泥和墙是长在一起的（底下几格是实打实的夯土），只崩掉边上一两格；架在椽子上的那片底下垫的是席箔，能撕进去很深。
        // YW：泥底往下 5 格（椽子窝以下、墙身里的那一层）
        let dep = tearDepth(x + NOX, z + NOZ);
        const YW = BED[x + BW * z] - 5;
        if (YW >= 0 && YW < BH && sa[x + BW * (YW + BH * z)] > 0.5) dep = 0.8 + 0.3 * dep;
        tearQ[x + BW * z] = dep - Math.sqrt(d2);
      }
    return true;
  }

  // 这团块怎么掉：底下还有东西垫着、重心又越出了支承的边 → 绕那条边翻倒；否则直接掉
  function classify(blocks, cnt, ex) {
    let M = 0, cx = 0, cy = 0, cz = 0;
    for (let q = 0; q < cnt; q++) { const n = blocks[q], m = bm[n]; M += m; cx += m * bcx[n]; cy += m * bcy[n]; cz += m * bcz[n]; }
    cx /= M; cy /= M; cz /= M;
    let sa_ = 0, sy = 0, x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let q = 0; q < cnt; q++) {
      const n = blocks[q], gk = ((n / GI) | 0) % GK;
      const id = gk === 0 ? 3 * NB + (n % GI) + GI * ((n / STR[2]) | 0) : NB + n - GI;
      if (!hasC[id] || (gk > 0 && inC[n - GI])) continue;
      const a = cA[id], px = cP[id * 3], pz = cP[id * 3 + 2], hw = 0.5 * cW[id * 2], hd = 0.5 * cW[id * 2 + 1];
      sa_ += a; sy += a * cP[id * 3 + 1];
      if (px - hw < x0) x0 = px - hw; if (px + hw > x1) x1 = px + hw;
      if (pz - hd < z0) z0 = pz - hd; if (pz + hd > z1) z1 = pz + hd;
    }
    ex.mode = 'free'; ex.why = 'span';
    if (sa_ >= 2) {
      const dz = cz > z1 ? cz - z1 : cz < z0 ? cz - z0 : 0, dx = cx > x1 ? cx - x1 : cx < x0 ? cx - x0 : 0;
      if (dz === 0 && dx === 0) ex.why = 'crush';
      else if (Math.abs(dz) >= Math.abs(dx)) {
        ex.why = 'topple';
        I.hinge(ex, false, (dz > 0 ? z1 : z0) + NOZ, sy / sa_ + NOY, dz > 0 ? 1 : -1);
      } else {
        ex.why = 'lean';
        I.hinge(ex, true, (dx > 0 ? x1 : x0) + NOX, sy / sa_ + NOY, dx > 0 ? 1 : -1);
      }
    }
    return M;
  }

  // 把一团与地面断开的块从墙上切下来。
  // 断口不沿着块的边界走：先把"属于这一团"的标记在实土里抹开（只在交界附近），
  // 再叠上噪声取等值面；等值面附近的体素按比例一分为二，墙和碎块两边正好对得上。
  function cutCluster(blocks, cnt) {
    inC.fill(0); band.fill(0);
    let i0 = GI, i1 = -1, k0 = GK, k1 = -1, j0 = GJ, j1 = -1, edge = false;
    for (let q = 0; q < cnt; q++) { inC[blocks[q]] = 1; torn[blocks[q]] = 0; }
    for (let q = 0; q < cnt; q++) {
      const n = blocks[q], gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
      if (gi < i0) i0 = gi; if (gi > i1) i1 = gi;
      if (gk < k0) k0 = gk; if (gk > k1) k1 = gk;
      if (gj < j0) j0 = gj; if (gj > j1) j1 = gj;
      let m;
      if (gi > 0 && !inC[m = n - 1] && hasC[m]) { band[n] = band[m] = 2; edge = true; }
      if (gi + 1 < GI && !inC[m = n + 1] && hasC[n]) { band[n] = band[m] = 2; edge = true; }
      if (gk > 0 && !inC[m = n - GI] && hasC[NB + m]) { band[n] = band[m] = 2; edge = true; }
      if (gk + 1 < GK && !inC[m = n + GI] && hasC[NB + n]) { band[n] = band[m] = 2; edge = true; }
      if (gj > 0 && !inC[m = n - STR[2]] && hasC[2 * NB + m]) { band[n] = band[m] = 2; edge = true; }
      if (gj + 1 < GJ && !inC[m = n + STR[2]] && hasC[2 * NB + n]) { band[n] = band[m] = 2; edge = true; }
    }
    i0 = Math.max(0, i0 - 2); i1 = Math.min(GI - 1, i1 + 2); k0 = Math.max(0, k0 - 2); k1 = Math.min(GK - 1, k1 + 2);
    j0 = Math.max(0, j0 - 2); j1 = Math.min(GJ - 1, j1 + 2);
    if (edge) {
      // 交界两侧的块再往外扩一圈
      for (let gj = j0; gj <= j1; gj++)
        for (let gk = k0; gk <= k1; gk++)
          for (let gi = i0; gi <= i1; gi++) {
            const n = gi + GI * (gk + GK * gj);
            if (band[n] !== 2) continue;
            for (let dj = -1; dj <= 1; dj++)
              for (let dk = -1; dk <= 1; dk++)
                for (let di = -1; di <= 1; di++) {
                  const a = gi + di, b_ = gk + dk, c = gj + dj;
                  if (a < 0 || b_ < 0 || c < 0 || a >= GI || b_ >= GK || c >= GJ) continue;
                  const m = a + GI * (b_ + GK * c);
                  if (!band[m]) band[m] = 1;
                }
          }
    }
    const x0 = i0 * B, x1 = Math.min(BW, (i1 + 1) * B), y0 = k0 * B, y1 = Math.min(BH, (k1 + 1) * B), z0 = j0 * B, z1 = Math.min(BD, (j1 + 1) * B);
    let nv = 0;
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++) {
        let b = x0 + BW * (y + BH * z);
        for (let x = x0; x < x1; x++, b++) {
          const n = blkOf(x, y, z);
          gf[b] = inC[n];
          if (band[n] && sa[b] > 0) vlist[nv++] = b;
        }
      }
    // 在实土里把标记抹开（空气不参与，所以隔着缝的两边互不影响）
    for (let sweep = 0; sweep < 12; sweep++) {
      const fwd = !(sweep & 1);
      for (let q = fwd ? 0 : nv - 1; fwd ? q < nv : q >= 0; q += fwd ? 1 : -1) {
        const b = vlist[q], x = b % BW, y = ((b / BW) | 0) % BH, z = (b / BWH) | 0;
        let s = gf[b], c = 1;
        if (x > x0 && sa[b - 1] > 0) { s += gf[b - 1]; c++; }
        if (x < x1 - 1 && sa[b + 1] > 0) { s += gf[b + 1]; c++; }
        if (y > y0 && sa[b - BW] > 0) { s += gf[b - BW]; c++; }
        if (y < y1 - 1 && sa[b + BW] > 0) { s += gf[b + BW]; c++; }
        if (z > z0 && sa[b - BWH] > 0) { s += gf[b - BWH]; c++; }
        if (z < z1 - 1 && sa[b + BWH] > 0) { s += gf[b + BWH]; c++; }
        gf[b] = s / c;
      }
    }
    // 取等值面
    const AMP = C.FRAC_AMP;
    const tear = merge && tearField(blocks, cnt);
    let n = 0;
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++) {
        let b = x0 + BW * (y + BH * z);
        for (let x = x0; x < x1; x++, b++) {
          if (!(sa[b] > 0)) continue;
          const blk = blkOf(x, y, z);
          let fr;
          if (band[blk]) {
            fr = (gf[b] - 0.5 - AMP * rough(x + NOX, y + NOY, z + NOZ)) / 0.16 + 0.5;
            fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
          } else fr = inC[blk];
          if (tear && y >= BED[x + BW * z] && fr < 1 && !inC[blk]) {
            // 旁边还搁着的泥：被掉下去的那片撕走一圈（断面略带斜度，不是一刀直上直下）
            const q = tearQ[x + BW * z];
            if (q > -2 && !Wtimber[X0 + (SWAP ? z : x) + WNX * (Y0 + y + WNY * (Z0 + (SWAP ? x : z)))]) {
              const v = q + 0.5 + (y - BED[x + BW * z] - 1.5) * 1.2 * (A.vnoise((x + NOX) * 0.21, 1.9, (z + NOZ) * 0.21) - 0.5);
              if (v > fr) { fr = v > 1 ? 1 : v; torn[blk] = 1; }
            }
          }
          if (fr * sa[b] < 0.02) continue;
          vlist[n] = b; vfr[n++] = fr;
        }
      }
    if (!n) return null;
    // 砖、瓦按整块取舍（见 W.snapUnits）。补进来的格子不会比名单里原有的多，留够 n 个空位
    const cap = Math.min(vlist.length, 2 * n + 64), wl = new Int32Array(cap), pt = new Int32Array(cap);
    for (let k = 0; k < n; k++) {
      const b = vlist[k], xl = b % BW, yl = ((b / BW) | 0) % BH, zl = (b / BWH) | 0;
      wl[k] = X0 + (SWAP ? zl : xl) + WNX * (Y0 + yl + WNY * (Z0 + (SWAP ? xl : zl)));
      pt[k] = -1;
    }
    n = W.snapUnits(vlist.length > cap ? vlist.subarray(0, cap) : vlist, wl, vfr.length > cap ? vfr.subarray(0, cap) : vfr, n, I.toL, pt);
    if (!n) return null;
    const pos = new Float32Array(n * 3), dd = new Float32Array(n), at = new Uint8Array(n * 4), cl = new Int32Array(n), mtx = new Uint8Array(n), ag = new Uint8Array(n);
    const cmap = new Map(), cellOf = I.cellOf;
    let bx_ = 1e9, by_ = 1e9, bz_ = 1e9, cx_ = -1, cy_ = -1, cz_ = -1, la = 1e9, lb = -1, anyM = false;
    for (let k = 0; k < n; k++) {
      const b = vlist[k], i = wl[k];
      const x = i % WNX, y = ((i / WNX) | 0) % WNY, z = (i / (WNX * WNY)) | 0;
      const xl = SWAP ? z - Z0 : x - X0, yl = y - Y0, zl = SWAP ? x - X0 : z - Z0;
      const cur = (Wden[i] * (255 - Wloose[i])) / 255, take = cur * vfr[k]; // 统计是上一拍的，切的时候按现在的土量
      pos[k * 3] = x + 0.5; pos[k * 3 + 1] = y + 0.5; pos[k * 3 + 2] = z + 0.5;
      dd[k] = take;
      at[k * 4] = Math.min(255, Wwet[i] * 255); at[k * 4 + 1] = W.burnByte(i); at[k * 4 + 3] = Wtimber[i];
      at[k * 4 + 2] = Wtimber[i] || W.mat[i] ? W.tid[i] : W.fresh[i];
      if (Wtimber[i]) ag[k] = W.age[i]; // 木头的风化跟着走（只管显示）
      if ((mtx[k] = W.mat[i])) anyM = true;
      const c = cellOf[b >= 0 ? b : pt[k]];
      let ci = cmap.get(c);
      if (ci === undefined) { ci = cmap.size; cmap.set(c, ci); }
      cl[k] = ci;
      // 墙上留下：原来的浮土 + 没被切走的那部分实土
      const ls = (Wden[i] * Wloose[i]) / 255, keep = cur - take, nd = ls + (keep > 0.004 ? keep : 0);
      if (nd < 0.004) W.clearVox(i);
      else {
        Wden[i] = nd;
        // 断口上零星的几小撮：留下的这点土不再粘在墙上，散成碎渣往下掉
        if (keep > 0.02 && !Wtimber[i] && A.vnoise((xl + NOX) * 0.33, (yl + NOY) * 0.31 + 4.2, (zl + NOZ) * 0.35) > 0.62) Wloose[i] = 255;
        else Wloose[i] = Math.round((255 * ls) / nd);
        if (Wloose[i] > 127) Wtimber[i] = 0;
        if (Wloose[i] > 0) W.activate(i);
      }
      if (b >= 0) I.resync(b, i);
      W.wakeAround(x, y, z);
      if (x < bx_) bx_ = x; if (x > cx_) cx_ = x;
      if (y < by_) by_ = y; if (y > cy_) cy_ = y;
      if (z < bz_) bz_ = z; if (z > cz_) cz_ = z;
      if (xl < la) la = xl; if (xl > lb) lb = xl;
    }
    W.mark(bx_ - 1, by_ - 1, bz_ - 1, cx_ + 1, cy_ + 1, cz_ + 1);
    return { n, pos, dd, at, cl, ag, nc: cmap.size, x0: la + NOX, x1: lb + NOX, mt: anyM ? mtx : null };
  }

  function crumble(blocks, cnt) {
    for (let q = 0; q < cnt; q++) {
      const n = blocks[q], x0 = (n % GI) * B, y0 = (((n / GI) | 0) % GK) * B, z0 = ((n / STR[2]) | 0) * B;
      for (let z = z0; z < z0 + B && z < BD; z++)
        for (let y = y0; y < y0 + B && y < BH; y++)
          for (let x = x0; x < x0 + B && x < BW; x++) {
            const b = x + BW * (y + BH * z);
            if (sa[b] > 0) I.loosenB(b);
          }
    }
  }

  // 找出与地面断开的块团，逐团切下来
  function detach(out) {
    flood();
    seen.fill(0);
    let made = 0;
    for (let a0 = 0; a0 < nn && made < (merge ? 12 : 4); a0++) {
      const s = nBlk[a0];
      if (reach[s] || seen[s] || held[s]) continue;
      let h = 0, t = 0;
      seen[s] = 1; queue[t++] = s;
      while (h < t) {
        const n = queue[h++], gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
        let m;
        // 同时掉下来、又互相挨着的块算作一整块（里面的裂缝落地时自然会碎开），免得一下子生出一堆小碎块
        if (gi > 0 && !seen[m = n - 1] && !reach[m] && !held[m] && (merge || hasC[m])) { seen[m] = 1; queue[t++] = m; }
        if (gi + 1 < GI && !seen[m = n + 1] && !reach[m] && !held[m] && (merge || hasC[n])) { seen[m] = 1; queue[t++] = m; }
        if (gk > 0 && !seen[m = n - GI] && !reach[m] && !held[m] && (merge || hasC[NB + m])) { seen[m] = 1; queue[t++] = m; }
        if (gk + 1 < GK && !seen[m = n + GI] && !reach[m] && !held[m] && (merge || hasC[NB + n])) { seen[m] = 1; queue[t++] = m; }
        if (gj > 0 && !seen[m = n - STR[2]] && !reach[m] && !held[m] && (merge || hasC[2 * NB + m])) { seen[m] = 1; queue[t++] = m; }
        if (gj + 1 < GJ && !seen[m = n + STR[2]] && !reach[m] && !held[m] && (merge || hasC[2 * NB + n])) { seen[m] = 1; queue[t++] = m; }
      }
      const blocks = queue.slice(0, t), ex = {};
      let M = 0;
      for (let q = 0; q < t; q++) M += bm[blocks[q]];
      let cut = null;
      if (M < 48) crumble(blocks, t); // 太小的一团：直接散成浮土
      else { cut = cutCluster(blocks, t); classify(blocks, t, ex); }
      // 这一团周围的裂缝随着它一起没了
      for (let q = 0; q < t; q++) {
        const n = blocks[q], gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
        const ids = [n, NB + n, 2 * NB + n, gi > 0 ? n - 1 : -1, gk > 0 ? NB + n - GI : 3 * NB + gi + GI * gj, gj > 0 ? 2 * NB + n - STR[2] : -1];
        for (let e = 0; e < 6; e++) if (ids[e] >= 0) { broken[ids[e]] = 0; dmg[ids[e]] = 1; over[ids[e]] = 0; }
      }
      if (!cut) { made += 0.01; continue; }
      Object.assign(cut, ex);
      out.push(cut);
      made++;
      cut.tag = S.info.last = `${ex.why} ${AXN}${cut.x0}-${cut.x1}` + (ex.mode === 'hinge' ? ' dir' + ex.dir : '');
      info.lastMass = M;
    }
    return made;
  }

  // ---------- 每次分析到这个单元时调用一次 ----------
  // 开销摊成两拍：这一拍从体素重新统计（约 4ms），下一拍求解（最多 St.iters 步迭代）。
  // 没有工具在作用时（St.quiet）墙不会变，就连着求解几拍，连锁断裂走得快一些。
  // 中间隔了一次别的脱落（structure.js 会调 interrupt）也要重新统计
  st.interrupt = function () { stale = true; };
  st.run = function (out) {
    const t0 = performance.now();
    if (phase === 0 || stale || cold) {
      const sg = build();
      nReach = flood();
      if (sg !== sig) { setup(); sig = sg; st.busy = true; }
      // 一上来就悬着的块（底下的墙刚被掏走、它又不和旁边粘着 —— 屋顶的泥层就是这样）：
      // 它的重量没处传，留在方程里解不出来，先卸掉；它自己等着被切下来
      if (nReach < nn) unload(true);
      stale = false;
      info.tBuild = performance.now() - t0;
      if (!cold) { phase = 1; crackSig(); return out; }
    }
    const t1 = performance.now(), n0 = out.length;
    let left = cold ? 3000 : St.quiet ? St.iters + 16 : St.iters, rounds = 0, brk = 0, settled = false;
    for (;;) {
      const ok = solve(left);
      left -= info.it;
      info.conv = ok;
      if (!ok) break;
      cold = false;
      const um = evaluate();
      if (!St.breaking || um <= ULIM) { settled = true; break; }
      const b = relax();
      rounds++;
      diag();
      if (b) { brk += b; unload(); }
      if (left <= 0 || rounds >= 16) break;
    }
    store();
    info.rounds = rounds; info.broke = brk; info.cracks += brk; info.float = nn - nReach - nHeld; info.held = nHeld;
    // 有悬空的块：等连锁断裂停下来（或者拖得太久）再一起切下来，这样掉下来的是完整的一大块而不是一串碎渣
    if (nReach + nHeld < nn) {
      pend++;
      // 屋面的泥不是被拉断才悬空的（底下的墙没了，它本来就只是搁着）：没有连锁断裂要等，马上掉
      if (settled || pend > 12 || (merge && !casc)) {
        // 裂缝还在往外长的时候先不掉：让人看得见它是先裂开、再塌下来的（最多等 HOLD 秒）
        if (holdT < 0) holdT = St.now;
        if (!St.animBusy() || St.now - holdT >= St.hold) { detach(out); pend = 0; sig = -1; holdT = -1; }
      }
    } else { pend = 0; holdT = -1; if (settled) casc = false; }
    st.busy = !settled || nReach + nHeld < nn;
    if (St.quiet && st.busy && out.length === n0 && quietRun < 5) { phase = 1; quietRun++; } else { phase = 0; quietRun = 0; }
    info.tSolve = performance.now() - t1;
    crackSig();
    return out;
  };

  // ---------- 裂缝贴图：只管画，不参与受力 ----------
  // 每个体素 4 个字节，前三个分别是"法线沿世界 x / y / z 的断面"在这里有多明显；渲染那边沿着块的边界面画线。
  // 全屋共用一张（见下面的 St.sync）；这里只管"我的裂缝变没变"和"把我的画上去"
  const SOFT = 0.5; // 还没断、但刚度已经掉到这以下的连接画成发丝细纹（完好的墙最低在 0.6 上下，不会被画上）
  const bcnt = new Uint8Array(NB);
  function crackSig() {
    let h = 0, cnt = 0;
    for (let id = 0; id < 3 * NB; id++) {
      const q = broken[id] ? 15 : dmg[id] < SOFT ? 1 + ((dmg[id] * 12) | 0) : 0;
      if (q) { h = (Math.imul(h ^ (id * 16 + q), 16777619) + 1) | 0; cnt++; }
    }
    h ^= cnt << 20;
    if (h === crkSig) return;
    crkSig = h;
    st.nCrack = cnt;
    crackStale = true;
  }
  st.stamp = function (crk, cb) {
    if (!st.nCrack) return;
    // 每块周围断了几个面：断得密的地方（马上要掉的那一片）只画一部分，免得画成一张方格网
    bcnt.fill(0);
    for (let id = 0; id < 3 * NB; id++) if (broken[id]) { const ax = (id / NB) | 0, n = id - ax * NB; bcnt[n]++; bcnt[n + STR[ax]]++; }
    const lim = [BW, BH, BD], CW = cb.w, CH = cb.h, ox = X0 - cb.x0, oy = Y0 - cb.y0, oz = Z0 - cb.z0;
    for (let id = 0; id < 3 * NB; id++) {
      const soft = !broken[id];
      if (soft && !(dmg[id] < SOFT)) continue;
      const ax = (id / NB) | 0, n = id - ax * NB;
      const g = [n % GI, ((n / GI) | 0) % GK, (n / STR[2]) | 0];
      // 有粗有细：真裂缝不会处处一样宽。贯穿墙厚的缝两面看到的粗细一样
      const r = hash01((ax === 2 ? n : g[0] + GI * g[1]) * 3 + ax + 1);
      let v;
      if (soft) v = 45 + ((SOFT - dmg[id]) / SOFT) * 60;
      else if (bcnt[n] + bcnt[n + STR[ax]] >= 5) v = r < 0.3 ? 255 : r < 0.55 ? 150 : r < 0.78 ? 85 : 0;
      else v = r < 0.45 ? 255 : r < 0.8 ? 150 : 85;
      if (!v) continue;
      const lo = [g[0] * B, g[1] * B, g[2] * B], hi = [lo[0] + B, lo[1] + B, lo[2] + B];
      lo[ax] = hi[ax] - 2; hi[ax] += 2; // 断面两侧各两格
      for (let d = 0; d < 3; d++) if (hi[d] > lim[d]) hi[d] = lim[d];
      if (!SWAP) {
        for (let z = lo[2]; z < hi[2]; z++)
          for (let y = lo[1]; y < hi[1]; y++) {
            let o = (ox + lo[0] + CW * (oy + y + CH * (oz + z))) * 4 + ax;
            for (let x = lo[0]; x < hi[0]; x++, o += 4) if (crk[o] < v) crk[o] = v;
          }
      } else {
        // 山墙：单元的 x 是世界的 z，法线方向也跟着对调
        for (let x = lo[0]; x < hi[0]; x++)
          for (let y = lo[1]; y < hi[1]; y++) {
            let o = (ox + lo[2] + CW * (oy + y + CH * (oz + x))) * 4 + 2 - ax;
            for (let z = lo[2]; z < hi[2]; z++, o += 4) if (crk[o] < v) crk[o] = v;
          }
      }
    }
  };

  // ---------- 调试 ----------
  // 现在还留着的裂缝：断开的连接 [方向, 块 i, 块 k, 块 j]（它与 +方向 邻块之间的那个面）；soft = 只是被压软、还没断的
  st.cracks = function (soft) {
    const out = [];
    for (let id = 0; id < 3 * NB; id++) {
      if (soft ? !(dmg[id] < 0.999 && !broken[id]) : !broken[id]) continue;
      const n = id % NB;
      out.push([(id / NB) | 0, n % GI, ((n / GI) | 0) % GK, (n / STR[2]) | 0, +dmg[id].toFixed(2)]);
    }
    return out;
  };
  // 某个方向上、块序号为 idx（即 idx 与 idx+1 两排块之间）的所有连接的合力与合力矩；idx = -1 且 ax = 1 表示地面
  st.section = function (ax, idx, keep) {
    let N = 0, Vu = 0, Vv = 0, A_ = 0, cx = 0, cy = 0, cz = 0, cnt = 0;
    const list = [];
    for (let b = 0; b < nb; b++) {
      if (bAx[b] !== ax) continue;
      const m2 = nBlk[bA2[b]], g = [m2 % GI, ((m2 / GI) | 0) % GK, (m2 / STR[2]) | 0];
      const lo = bA1[b] < 0 ? -1 : g[ax] - 1;
      if (lo !== idx) continue;
      if (keep && !keep(g[0], g[1], g[2])) continue;
      list.push(b);
      const a = bSec[b * 6];
      N += bFM[b * 6]; Vu += bFM[b * 6 + 1]; Vv += bFM[b * 6 + 2]; A_ += a; cnt++;
      cx += a * bP[b * 3]; cy += a * bP[b * 3 + 1]; cz += a * bP[b * 3 + 2];
    }
    if (!cnt) return null;
    cx /= A_; cy /= A_; cz /= A_;
    // 对截面形心的合力矩：各连接自己的弯矩 + 轴力 × 力臂
    const ua = ax === 0 ? 1 : 0, va = ax === 2 ? 1 : 2, c = [cx, cy, cz];
    let Mu = 0, Mv = 0, umax = 0;
    for (const b of list) {
      const du = bP[b * 3 + ua] - c[ua], dv = bP[b * 3 + va] - c[va];
      // (u, v, 法线) 在 y 方向的截面上是左手系，符号反过来
      if (ax === 1) { Mu += bFM[b * 6 + 4] + bFM[b * 6] * dv; Mv += bFM[b * 6 + 5] - bFM[b * 6] * du; }
      else { Mu += bFM[b * 6 + 4] - bFM[b * 6] * dv; Mv += bFM[b * 6 + 5] + bFM[b * 6] * du; }
      if (bU[b] > umax) umax = bU[b];
    }
    return { n: cnt, area: +A_.toFixed(1), N: +N.toFixed(1), Vu: +Vu.toFixed(1), Vv: +Vv.toFixed(1), Mu: +Mu.toFixed(0), Mv: +Mv.toFixed(0), at: [+(cx + NOX).toFixed(2), +(cy + NOY).toFixed(2), +(cz + NOZ).toFixed(2)], umax: +umax.toFixed(3) };
  };
  st.worst = function (k) {
    const idx = [];
    for (let b = 0; b < nb; b++) idx.push(b);
    idx.sort((p, q) => bU[q] - bU[p]);
    return idx.slice(0, k || 8).map((b) => {
      const m2 = nBlk[bA2[b]];
      return { ax: bAx[b], blk: [m2 % GI, ((m2 / GI) | 0) % GK, (m2 / STR[2]) | 0], U: +bU[b].toFixed(3), a: +bSec[b * 6].toFixed(1), bu: +bSec[b * 6 + 1].toFixed(1), bv: +bSec[b * 6 + 2].toFixed(1), fm: Array.from(bFM.subarray(b * 6, b * 6 + 6)).map((v) => +v.toFixed(1)) };
    });
  };
  // 求解没收敛时：残差集中在哪几块上（多半是那里有一块几乎没被拴住的）
  st.resid = function (k) {
    const idx = [];
    for (let a = 0; a < nn; a++) { let s = 0; for (let c = 0; c < 6; c++) s += R[a * 6 + c] * R[a * 6 + c]; idx.push([s, a]); }
    idx.sort((p, q) => q[0] - p[0]);
    return idx.slice(0, k || 8).map(([s, a]) => {
      const n = nBlk[a];
      let nbd = 0;
      for (let b = 0; b < nb; b++) if (bA1[b] === a || bA2[b] === a) nbd++;
      return { blk: [n % GI, ((n / GI) | 0) % GK, (n / STR[2]) | 0], r: +Math.sqrt(s).toFixed(3), f: +F[a * 6 + 1].toFixed(1), m: +bm[n].toFixed(1), bonds: nbd, x: Array.from(X.subarray(a * 6, a * 6 + 6)).map((v) => +v.toFixed(3)) };
    });
  };
  // 调试：与地面断开（不在 reach 里）的块：[gi, gk, gj, 质量, 草泥量, held]
  st.floating = function () {
    const o = [];
    for (let a = 0; a < nn; a++) {
      const n = nBlk[a];
      if (!reach[n]) o.push([n % GI, ((n / GI) | 0) % GK, (n / STR[2]) | 0, +bm[n].toFixed(1), bedM ? +bedM[n].toFixed(1) : 0, held[n]]);
    }
    return o;
  };
  // 某一块的位移和它身上的连接（对方是哪块、面积、刚度、用到几成）
  st.node = function (gi, gk, gj) {
    const n = gi + GI * (gk + GK * gj);
    let a = -1;
    for (let q = 0; q < nn; q++) if (nBlk[q] === n) { a = q; break; }
    if (a < 0) return null;
    const bonds = [];
    for (let b = 0; b < nb; b++) {
      if (bA1[b] !== a && bA2[b] !== a) continue;
      const o = bA1[b] === a ? bA2[b] : bA1[b], m = o < 0 ? -1 : nBlk[o];
      bonds.push({ ax: bAx[b], to: m < 0 ? 'support' : [m % GI, ((m / GI) | 0) % GK, (m / STR[2]) | 0], a: +bSec[b * 6].toFixed(1), kt: +bKt[b * 3].toFixed(2), U: +bU[b].toFixed(2), d: +dmg[bId[b]].toFixed(2), N: +bFM[b * 6].toFixed(1) });
    }
    return { m: +bm[n].toFixed(1), reach: reach[n], torn: torn[n], held: held[n], x: Array.from(X.subarray(a * 6, a * 6 + 6)).map((v) => +v.toFixed(3)), bonds };
  };
  // 块以上（含自己）的总质量，核对用
  st.massAbove = function (keep) {
    let m = 0, mx = 0, my = 0, mz = 0;
    for (let a = 0; a < nn; a++) {
      const n = nBlk[a], gi = n % GI, gk = ((n / GI) | 0) % GK, gj = (n / STR[2]) | 0;
      if (!keep(gi, gk, gj)) continue;
      m += bm[n]; mx += bm[n] * bcx[n]; my += bm[n] * bcy[n]; mz += bm[n] * bcz[n];
    }
    return { m: +m.toFixed(1), at: m ? [+(mx / m + NOX).toFixed(2), +(my / m + NOY).toFixed(2), +(mz / m + NOZ).toFixed(2)] : null };
  };
  st.reset();
  return st;
 };

  // ---------- 全屋合起来的那部分 ----------
  // 裂缝贴图有两份：crk 是求解给出的"应该有的裂缝"，shown 是画出来的。画出来的那份不是一下子变过去的 ——
  // 裂缝从起裂点（或者已有裂缝的尖端）沿着断面往外蔓延，每到一处先是一道发丝细纹，再慢慢张开到应有的宽度。
  let crk = new Uint8Array(4), shown = new Uint8Array(4), crk32 = new Uint32Array(crk.buffer), shown32 = new Uint32Array(shown.buffer);
  let crackStale = false;
  St.crackVol = shown;
  St.crackBox = { x0: 0, y0: 0, z0: 0, w: 1, h: 1, d: 1, B };
  St.crackRect = { x0: 0, y0: 0, z0: 0, x1: 0, y1: 0, z1: 0 }; // 贴图里变了的那一块（裂缝盒子内的坐标），渲染器传完清掉
  St.crackDirty = true;
  St.grow = true; // false：裂缝一出现就是最终的样子，脱落也不等（回归测试用）
  St.hold = 1.3; // 块体等裂缝长出来的时间上限（秒）
  St.now = 0;
  const SPEED = 110, TAU = 0.5; // 裂缝尖端每秒走多少格；一处从细纹张到全宽要多久
  // 正在张开的：o = 字节下标（体素 ×4 + 通道），s0 = 起始值，t0 = 开始张开的时刻
  let aO = new Int32Array(1 << 14), aS = new Uint8Array(1 << 14), aT = new Float32Array(1 << 14), aN = 0;
  let fr = new Int32Array(1 << 14), fr2 = new Int32Array(1 << 14), nf = 0; // 裂缝尖端（刚露头、还要往旁边传的）
  let pendL = new Int32Array(1 << 14), pendC = 0, pendN = 0, adv = 0; // 该有、但还没长到的
  const seeds = [], lastSeed = [0, 0, 0];
  function rectAll() { const r = St.crackRect, c = St.crackBox; r.x0 = 0; r.y0 = 0; r.z0 = 0; r.x1 = c.w - 1; r.y1 = c.h - 1; r.z1 = c.d - 1; }
  function rectNone() { const r = St.crackRect; r.x0 = 1e9; r.y0 = 1e9; r.z0 = 1e9; r.x1 = -1; r.y1 = -1; r.z1 = -1; }
  function rectAdd(t) {
    const c = St.crackBox, r = St.crackRect, x = t % c.w, y = ((t / c.w) | 0) % c.h, z = (t / (c.w * c.h)) | 0;
    if (x < r.x0) r.x0 = x; if (x > r.x1) r.x1 = x;
    if (y < r.y0) r.y0 = y; if (y > r.y1) r.y1 = y;
    if (z < r.z0) r.z0 = z; if (z > r.z1) r.z1 = z;
  }
  function rise(o, s0, t0) {
    if (aN === aO.length) {
      const nO = new Int32Array(aN * 2), nS = new Uint8Array(aN * 2), nT = new Float32Array(aN * 2);
      nO.set(aO); nS.set(aS); nT.set(aT);
      aO = nO; aS = nS; aT = nT;
    }
    aO[aN] = o; aS[aN] = s0; aT[aN++] = t0;
  }
  // 裂缝长到了这一处
  function reveal(o, t0) {
    if (shown[o] !== 0 || crk[o] === 0) return;
    shown[o] = 1;
    pendN--;
    rise(o, 0, t0);
    if (nf === fr.length) { const g = new Int32Array(nf * 2); g.set(fr); fr = g; const g2 = new Int32Array(nf * 2); fr2 = g2; }
    fr[nf++] = o;
  }
  // 这一处旁边有没有已经长出来的裂缝：同一个面上相邻的格子，或者同一格里拐向另一个方向的面
  function touching(o) {
    const c = St.crackBox, w4 = c.w * 4, wh4 = c.w * c.h * 4, t = o >> 2, b = t * 4;
    if (shown[b] | shown[b + 1] | shown[b + 2]) return true;
    const x = t % c.w, y = ((t / c.w) | 0) % c.h, z = (t / (c.w * c.h)) | 0;
    return (x > 0 && shown[o - 4] > 0) || (x < c.w - 1 && shown[o + 4] > 0) || (y > 0 && shown[o - w4] > 0) || (y < c.h - 1 && shown[o + w4] > 0) ||
      (z > 0 && shown[o - wh4] > 0) || (z < c.d - 1 && shown[o + wh4] > 0);
  }
  // 尖端往外走一步
  function spread(t0) {
    const c = St.crackBox, w4 = c.w * 4, wh4 = c.w * c.h * 4, cur = fr, n = nf;
    fr = fr2; fr2 = cur; nf = 0;
    if (fr.length < cur.length) fr = new Int32Array(cur.length);
    for (let k = 0; k < n; k++) {
      const o = cur[k], t = o >> 2, b = t * 4;
      const x = t % c.w, y = ((t / c.w) | 0) % c.h, z = (t / (c.w * c.h)) | 0;
      reveal(b, t0); reveal(b + 1, t0); reveal(b + 2, t0);
      if (x > 0) reveal(o - 4, t0);
      if (x < c.w - 1) reveal(o + 4, t0);
      if (y > 0) reveal(o - w4, t0);
      if (y < c.h - 1) reveal(o + w4, t0);
      if (z > 0) reveal(o - wh4, t0);
      if (z < c.d - 1) reveal(o + wh4, t0);
    }
  }
  // 起裂：离 (x, y, z)（世界坐标）最近的那处还没长出来的裂缝
  function ignite(x, y, z) {
    const c = St.crackBox;
    let best = -1, bd = 1e30;
    for (let k = 0; k < pendC; k++) {
      const o = pendL[k];
      if (shown[o] !== 0 || crk[o] === 0) continue;
      const t = o >> 2, dx = (t % c.w) + c.x0 - x, dy = (((t / c.w) | 0) % c.h) + c.y0 - y, dz = ((t / (c.w * c.h)) | 0) + c.z0 - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = o; }
    }
    if (best >= 0) reveal(best, St.now);
    return best >= 0;
  }
  St.seed = function (x, y, z) { seeds.push(x, y, z); };
  St.crackRectReset = rectNone;
  St.animBusy = () => St.grow && (pendN > 0 || aN > 0);

  // 裂缝贴图罩住所有单元。各单元的小块网格必须对得上（原点相差 4 的整数倍），着色器里只有一套网格
  St.attach = function (units) {
    St.units = []; St.u = {};
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1, y1 = -1, z1 = -1;
    for (const u of units) {
      if (!u.st) continue;
      St.units.push(u.st); St.u[u.name] = u.st;
      const b = u.box;
      if (b.x0 < x0) x0 = b.x0; if (b.y0 < y0) y0 = b.y0; if (b.z0 < z0) z0 = b.z0;
      if (b.x1 > x1) x1 = b.x1; if (b.y1 > y1) y1 = b.y1; if (b.z1 > z1) z1 = b.z1;
    }
    for (const u of units) {
      const b = u.box;
      if ((b.x0 - x0) % B || (b.y0 - y0) % B || (b.z0 - z0) % B) console.warn('statics: unit ' + u.name + ' is off the block lattice');
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1, d = z1 - z0 + 1;
    crk = new Uint8Array(w * h * d * 4); shown = St.crackVol = new Uint8Array(w * h * d * 4);
    crk32 = new Uint32Array(crk.buffer); shown32 = new Uint32Array(shown.buffer);
    St.crackBox = { x0, y0, z0, w, h, d, B };
    rectAll();
    aN = nf = pendC = pendN = 0; seeds.length = 0;
    St.crackDirty = true; crackStale = false;
  };
  // 每次结构分析之后：汇总忙不忙；有哪个单元的裂缝变了，就整张重画（单元之间有重叠，不能各擦各的）
  St.sync = function () {
    let busy = false;
    for (const s of St.units) if (s.busy) busy = true;
    St.busy = busy;
    if (!crackStale) { if (seeds.length && !pendN) seeds.length = 0; return; }
    crackStale = false;
    crk.fill(0);
    for (const s of St.units) s.stamp(crk, St.crackBox);
    if (!St.grow) {
      shown.set(crk);
      aN = nf = pendC = pendN = 0; seeds.length = 0;
      rectAll();
      St.crackDirty = true;
      return;
    }
    // 对一遍"应该有的"和"画出来的"：没了的、变细的立刻跟上；已经露头、还要再张开的接着张；剩下的是还没长到的
    aN = 0; nf = 0; pendC = 0;
    const now = St.now, nt = crk32.length;
    let dirty = false;
    for (let t = 0; t < nt; t++) {
      if (crk32[t] === shown32[t]) continue;
      for (let o = t * 4, e = o + 3; o < e; o++) {
        const T = crk[o], S = shown[o];
        if (T === S) continue;
        if (T < S) { shown[o] = T; rectAdd(t); dirty = true; }
        else if (S > 0) rise(o, S, now);
        else {
          if (pendC === pendL.length) { const g = new Int32Array(pendC * 2); g.set(pendL); pendL = g; }
          pendL[pendC++] = o;
        }
      }
    }
    pendN = pendC;
    // 挨着已有裂缝的：从那儿接着长（先挑出来再点，不然会顺着刚点着的一路点到底）
    let m = 0;
    if (fr2.length < pendC) fr2 = new Int32Array(pendC);
    for (let k = 0; k < pendC; k++) if (touching(pendL[k])) fr2[m++] = pendL[k];
    const first = fr2.slice(0, m);
    for (let k = 0; k < m; k++) reveal(first[k], now);
    // 求解报上来的起裂点
    for (let k = 0; k < seeds.length; k += 3) {
      lastSeed[0] = seeds[k]; lastSeed[1] = seeds[k + 1]; lastSeed[2] = seeds[k + 2];
      ignite(seeds[k], seeds[k + 1], seeds[k + 2]);
    }
    seeds.length = 0;
    if (dirty) St.crackDirty = true;
  };
  // 每个模拟步调一次：裂缝尖端往前走，露了头的慢慢张开
  St.animate = function (dt) {
    St.now += dt;
    if (!St.grow || (!aN && !pendN)) return;
    adv += SPEED * dt;
    let layers = adv | 0;
    adv -= layers;
    const sub = dt / Math.max(layers, 1);
    for (let l = 0; l < layers && nf; l++) spread(St.now - dt + sub * (l + 1));
    // 尖端走到头了，别处还有没长出来的（和哪儿都不挨着）：就近再起一处
    if (!nf && pendN > 0 && !ignite(lastSeed[0], lastSeed[1], lastSeed[2])) pendN = 0;
    const now = St.now;
    for (let k = 0; k < aN; k++) {
      const o = aO[k], T = crk[o], e = (now - aT[k]) / TAU;
      if (e <= 0) continue;
      let v;
      if (e >= 1) { v = T; aO[k] = aO[--aN]; aS[k] = aS[aN]; aT[k] = aT[aN]; k--; }
      else { v = (aS[k] + (T - aS[k]) * e * e * (3 - 2 * e)) | 0; if (v < 1) v = 1; }
      if (shown[o] !== v) { shown[o] = v; rectAdd(o >> 2); St.crackDirty = true; }
    }
  };
  St.reset = function () {
    for (const s of St.units) s.reset();
    shown.fill(0);
    aN = nf = pendC = pendN = 0; seeds.length = 0; adv = 0;
    St.now = 0;
    // 开局时是 false；上一局最后一拍留下的 true 会让重置那一次分析连着多解几拍（见 solve 末尾的 quietRun），第二局和第一局不一样
    St.quiet = false;
    St.sync();
    rectAll();
    St.crackDirty = true;
  };
  // 调试：各单元现在的状态
  St.status = function () {
    return St.units.map((s) => ({ name: s.name, busy: s.busy, nn: s.info.nn, nb: s.info.nb, umax: +s.info.umax.toFixed(3), cracks: s.nCrack | 0, conv: s.info.conv, it: s.info.it, tB: +s.info.tBuild.toFixed(1), tS: +s.info.tSolve.toFixed(1) }));
  };
})(window.A);
