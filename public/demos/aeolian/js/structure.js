// 结构稳定性。整栋房子拆成几个"单元"分别判断：
//   conn  —— 一个，罩住全部：按体素（4cm）从地面做一遍连通（S0）。没连上的小碎块就地散成浮土，
//            大块作为刚体坠落。这样不会有东西悬在半空
//   wall  —— 每面墙一个：切成 16cm 的单元，按"分条极限平衡"判断哪里该塌
//     S1 连通性   —— 在这面墙里与地面断开的部分直接掉落（墙不能吊在屋顶上）
//     S2 竖向承载 —— 每一竖条在最薄弱的高度上：上部自重 vs 该截面抗压承载力；
//                    悬空（截面为 0）的竖条靠两侧竖直面的抗剪拉住，拉不住就整段掉落
//     S3 倾覆     —— 每一竖条：上部重心相对支承边缘的倾覆力矩 vs 抗拉 + 邻段约束，
//                    超出就绕墙趾向外翻倒（单侧掏蚀墙脚的典型破坏）
//     S4 面内倾覆 —— 某一层的某一段是上面一大块的"唯一支承"时（细颈 / 独柱）：
//                    上部重心越出这段支承的边缘，就沿墙长方向歪倒
//     之后再交给三维受力求解（statics.js）看分条看不见的那些
//   roof  —— 屋架和屋面：只做三维受力求解
// 塌下来的范围不是把失稳的那一段竖着切到墙顶，而是一个往上收拢的拱（见 markArch）。
//
// 每个单元都在自己的坐标里算：x 沿墙长、y 向上、z 沿墙厚。山墙（沿世界 z 走的墙）把 x / z 对调一下就行。
// 墙单元每次分析前把自己那一块体素抄一份下来（木构架的体素不抄 —— 墙塌了，柱子和梁还在）。
(function (A) {
  'use strict';
  const C = A.cfg, W = A.world;
  const WNX = W.NX, WNY = W.NY;
  const Wden = W.den, Wwet = W.wet, Wburn = W.burn, Wloose = W.loose, Wtimber = W.timber, Wmat = W.mat;
  const MFC = W.matFC, MFT = W.matFT, MCO = W.matCO;
  let xvB = new Int32Array(4096), xvW = new Int32Array(4096), xvF = new Float32Array(4096), xvP = new Int32Array(4096); // extractVoxels 的候选名单
  const WETK = 0.45; // 浸透的夯土损失的强度比例（太大的话，墙还没怎么被冲就先软倒了）
  const CELL = C.CELL;
  const CRUMB = 160; // 少于这么多体素的断开碎块直接散成浮土
  const SLENDER = 6;
  const M_MIN = 1.5; // 少于这么多实土的单元视为碎渣
  const A_MIN = 0.6; // 连通所需的最小接触面积
  const A_GAP = 1.0; // 截面接触小于此值视为悬空
  const S = (A.structure = {});
  S.units = []; // 墙和屋顶
  S.conn = null; // 全屋连通
  S.lazy = false; // true：只分析有变化的单元，每拍最多 maxUnits 个、算到超过 budget 毫秒就留到下一拍
  S.maxUnits = 3; S.budget = 2;
  let lastJob = 1, connEdits = 0, connT = 0;
  // 还有没有等着算的（main.js 据此决定分析的节奏）
  S.pending = () => !!(S.conn && S.conn.dirty) || S.units.some((u) => u.dirty);
  S.info = { tick: 0, s2: 0, s3: 0, s4: 0, last: '' };
  S.total = 0;

  function mkUnit(cfg) {
    const kind = cfg.kind, swap = !!cfg.swap, wall = kind === 'wall', snap = wall;
    const X0 = cfg.x0, Y0 = cfg.y0, Z0 = cfg.z0;
    const BW = swap ? cfg.d : cfg.w, BH = cfg.h, BD = swap ? cfg.w : cfg.d;
    const BWH = BW * BH, VN = BWH * BD;
    // 单元坐标 → 世界坐标的偏移（沿墙长 / 向上 / 沿墙厚）。噪声也按"单元坐标 + 偏移"取
    const NOX = swap ? Z0 : X0, NOY = Y0, NOZ = swap ? X0 : Z0;
    const CI = Math.ceil(BW / CELL), CK = Math.ceil(BH / CELL), CJ = Math.ceil(BD / CELL);
    const NC = CI * CK * CJ, OI = 1, OKK = CI, OJ = CI * CK;
    const U = {
      name: cfg.name, kind, swap, cfg, dirty: true, last: 0, visits: 0, total: 0, st: null,
      box: { x0: X0, y0: Y0, z0: Z0, x1: X0 + cfg.w - 1, y1: Y0 + BH - 1, z1: Z0 + cfg.d - 1 },
      dims: { CI, CK, CJ, BW, BH, BD },
    };
    U.watch = cfg.watch || { x0: X0 - 1, y0: Y0 - 1, z0: Z0 - 1, x1: U.box.x1 + 1, y1: U.box.y1 + 1, z1: U.box.z1 + 1 };

    // ---- 体素数据：墙单元用自己抄的一份，其余直接读世界数组 ----
    const den = snap ? new Float32Array(VN) : Wden, wet = snap ? new Float32Array(VN) : Wwet, burn = snap ? new Float32Array(VN) : Wburn;
    const loose = snap ? new Uint8Array(VN) : Wloose, timber = snap ? new Uint8Array(VN) : Wtimber;
    const mt = snap ? new Uint8Array(VN) : Wmat; // 材料（砖），见 W.MAT
    const I0 = snap ? 0 : X0 + WNX * (Y0 + WNY * Z0), SYi = snap ? BW : WNX, SZi = snap ? BWH : WNX * WNY;
    if (!snap && swap) throw new Error('only wall units can be transposed');
    let tx = 0, ty = 0, tz = 0;
    const toW = swap
      ? (x, y, z) => { tx = X0 + z; ty = Y0 + y; tz = Z0 + x; return tx + WNX * (ty + WNY * tz); }
      : (x, y, z) => { tx = X0 + x; ty = Y0 + y; tz = Z0 + z; return tx + WNX * (ty + WNY * tz); };
    const toWb = (b) => toW(b % BW, ((b / BW) | 0) % BH, (b / BWH) | 0);
    // 世界下标 → 单元里的下标（不在这个单元里返回 -1）
    const toL = (wi) => {
      const x = wi % WNX, y = ((wi / WNX) | 0) % WNY - Y0, z = (wi / (WNX * WNY)) | 0;
      const lx = swap ? z - Z0 : x - X0, lz = swap ? x - X0 : z - Z0;
      if (lx < 0 || lx >= BW || y < 0 || y >= BH || lz < 0 || lz >= BD) return -1;
      return lx + BW * (y + BH * lz);
    };
    const FR = W.FRAME;
    // 落了地的散砖和落木、泥壳一样不算墙
    const rubble = (wi, t) => !t && W.tid[wi] !== 0 && (W.tid[wi] === W.CRUST ? W.crustAny : Wmat[wi] !== 0);
    // 墙单元不要屋面草泥：每列从 W.roof.floor 那格往上都不算墙（单元坐标，按列 x + BW·z）。单墙场景没有屋面，是 null
    let bedY = null;
    if (snap && W.roof) {
      bedY = new Int16Array(BW * BD);
      for (let z = 0; z < BD; z++)
        for (let x = 0; x < BW; x++) bedY[x + BW * z] = Math.min(10000, W.roof.floor(swap ? X0 + z : X0 + x, swap ? Z0 + x : Z0 + z) - Y0);
    }
    const resync = snap
      ? (b, wi) => {
        const t = Wtimber[wi];
        if ((t && t <= FR) || rubble(wi, t) || (bedY && ((b / BW) | 0) % BH >= bedY[(b % BW) + BW * ((b / BWH) | 0)])) { den[b] = 0; loose[b] = 0; timber[b] = 0; mt[b] = 0; } else { den[b] = Wden[wi]; loose[b] = Wloose[wi]; timber[b] = t; mt[b] = Wmat[wi]; }
        wet[b] = Wwet[wi]; burn[b] = Wburn[wi];
      }
      : () => {};
    U.gather = function () {
      if (!snap) return;
      let frame = false;
      if (!swap) {
        for (let z = 0; z < BD; z++)
          for (let y = 0; y < BH; y++) {
            const wi = X0 + WNX * (Y0 + y + WNY * (Z0 + z)), b = BW * (y + BH * z);
            den.set(Wden.subarray(wi, wi + BW), b); wet.set(Wwet.subarray(wi, wi + BW), b); burn.set(Wburn.subarray(wi, wi + BW), b);
            loose.set(Wloose.subarray(wi, wi + BW), b); timber.set(Wtimber.subarray(wi, wi + BW), b); mt.set(Wmat.subarray(wi, wi + BW), b);
          }
      } else {
        for (let x = 0; x < BW; x++)
          for (let y = 0; y < BH; y++) {
            let wi = X0 + WNX * (Y0 + y + WNY * (Z0 + x)), b = x + BW * y;
            for (let z = 0; z < BD; z++, wi++, b += BWH) {
              den[b] = Wden[wi]; wet[b] = Wwet[wi]; burn[b] = Wburn[wi]; loose[b] = Wloose[wi]; timber[b] = Wtimber[wi]; mt[b] = Wmat[wi];
            }
          }
      }
      if (W.fallenAny) {
        // 落了地的散砖：同上，是搁着的碎料，不是墙
        const Wtid = W.tid;
        for (let z = 0; z < BD; z++)
          for (let y = 0; y < BH; y++)
            for (let x = 0; x < BW; x++) {
              const b = x + BW * (y + BH * z);
              if (!mt[b]) continue;
              const wi = swap ? X0 + z + WNX * (Y0 + y + WNY * (Z0 + x)) : X0 + x + WNX * (Y0 + y + WNY * (Z0 + z));
              if (Wtid[wi] && !Wtimber[wi]) { den[b] = 0; loose[b] = 0; mt[b] = 0; }
            }
      }
      for (let b = 0; b < VN; b++) { const t = timber[b]; if (t && t <= FR) { den[b] = 0; loose[b] = 0; timber[b] = 0; frame = true; } }
      if (bedY)
        for (let z = 0; z < BD; z++)
          for (let x = 0; x < BW; x++) {
            const y0 = bedY[x + BW * z];
            for (let y = y0 < 0 ? 0 : y0; y < BH; y++) { const b = x + BW * (y + BH * z); den[b] = 0; loose[b] = 0; timber[b] = 0; mt[b] = 0; }
          }
      if (W.crustAny) {
        // 盖在落地木头上的土壳（塌下来的屋面泥）不是这面墙的一部分：它压在木头上，而木头在这里是看不见的，
        // 留着的话会被当成悬空的墙体摘掉。它托不托得住归全屋连通检查管
        const Wtid = W.tid, CR = W.CRUST;
        for (let z = 0; z < BD; z++)
          for (let y = 0; y < BH; y++)
            for (let x = 0; x < BW; x++) {
              const wi = swap ? X0 + z + WNX * (Y0 + y + WNY * (Z0 + x)) : X0 + x + WNX * (Y0 + y + WNY * (Z0 + z));
              if (Wtid[wi] === CR && !Wtimber[wi]) { const b = x + BW * (y + BH * z); den[b] = 0; loose[b] = 0; }
            }
      }
      U.hasFrame = frame;
    };
    // 世界坐标的包围盒（单元坐标给两个角）
    function markW(ax, ay, az, bx, by, bz, up) {
      const i0 = toW(ax, ay, az), x0 = tx, y0 = ty, z0 = tz;
      toW(bx, by, bz);
      W.mark(Math.min(x0, tx), y0, Math.min(z0, tz), Math.max(x0, tx), up ? WNY - 1 : ty, Math.max(z0, tz));
      return i0;
    }
    // 压在上面 / 旁边的松散土失去支撑，叫醒它们（一直查到顶）
    function wakeBox(ax, ay, az, bx, bz) {
      toW(ax, ay, az);
      const xa = tx, ya = ty, za = tz;
      toW(bx, ay, bz);
      const x0 = Math.max(Math.min(xa, tx), 0), x1 = Math.min(Math.max(xa, tx), WNX - 1);
      const z0 = Math.max(Math.min(za, tz), 0), z1 = Math.min(Math.max(za, tz), W.NZ - 1);
      for (let z = z0; z <= z1; z++)
        for (let y = ya; y < WNY; y++) {
          let i = x0 + WNX * (y + WNY * z);
          for (let x = x0; x <= x1; x++, i++) if (Wloose[i] && Wden[i] > 0.004) W.activate(i);
        }
    }
    // 怎么倒：lean = false 往墙厚方向翻（pv = 支点在墙厚方向的世界坐标），lean = true 沿墙长方向歪（pv = 支点在墙长方向的世界坐标）
    function hinge(ex, lean, pv, py, dir) {
      ex.mode = 'hinge'; ex.py = py; ex.dir = dir;
      if (lean !== swap) { ex.axis = 'z'; ex.px = pv; } else { ex.axis = 'x'; ex.pz = pv; }
    }

    const cellOf = new Int32Array(VN);
    const vflag = kind === 'roof' ? null : new Uint8Array(VN), vq = kind === 'roof' ? null : new Int32Array(VN);
    const vfr = wall ? new Float32Array(VN) : null; // 断口上的体素只切走一部分（0~1），与 vq 一一对应
    U.vflag = vflag;

    // ---- 以下这些只有墙单元用 ----
    const NCw = wall ? NC : 1, NS = wall ? CI * CK : 1, CIw = wall ? CI : 1, PN = wall ? BW * BH : 1;
    const mass = new Float32Array(NCw), mz = new Float32Array(NCw);
    const conX = new Float32Array(NCw), conY = new Float32Array(NCw), conZ = new Float32Array(NCw);
    const bxS = new Float32Array(NCw), bxT = new Float32Array(NCw); // 侧面抗剪：按土算的部分 / 木头多出来的部分
    const byA = new Float32Array(NCw), byC = new Float32Array(NCw), byT = new Float32Array(NCw);
    const byZ0 = new Float32Array(NCw), byZ1 = new Float32Array(NCw);
    const jointX = new Float32Array(NCw);
    const reach = new Uint8Array(NCw), mark = new Int32Array(NCw), comp = new Int32Array(NCw);
    const queue = new Int32Array(NCw);
    const mRow = new Float32Array(NS), mzRow = new Float32Array(NS);
    const cA = new Float32Array(NS), cC = new Float32Array(NS), cT = new Float32Array(NS);
    const zLo = new Float32Array(NS), zHi = new Float32Array(NS), pS = new Float32Array(NS), pT = new Float32Array(NS);
    const mSuf = new Float32Array(NS), mzSuf = new Float32Array(NS), pSuf = new Float32Array(NS);
    const kTop = new Int32Array(CIw);
    const E2 = new Float32Array(CIw), k2 = new Int32Array(CIw), h2 = new Uint8Array(CIw);
    const D3 = new Float32Array(CIw), k3 = new Int32Array(CIw), ze3 = new Float32Array(CIw);
    // 面内倾覆用：沿墙厚方向投影成一张 (x, y) 的体素精度"立面图"
    const pcnt = new Uint8Array(PN), pm = new Float32Array(PN), pcap = new Float32Array(PN), ptn = new Float32Array(PN);
    const pflag = new Uint8Array(PN), pq = new Int32Array(PN);
    const envH = new Float32Array(wall ? BW * BD : 1);

    function init() {
      const vn = A.vnoise;
      // 单元边界做了低频扭曲，断面才不会是整齐的方块
      for (let z = 0; z < BD; z++)
        for (let y = 0; y < BH; y++)
          for (let x = 0; x < BW; x++) {
            const X = x + NOX, Y = y + NOY, Z = z + NOZ;
            const wx = (vn(Y * 0.11 + 3.7, Z * 0.13 + 1.1, 5.5) - 0.5) * 3.2;
            const wy = (vn(X * 0.09 + 8.2, Z * 0.12 + 4.4, 2.5) - 0.5) * 2.2;
            const wz = (vn(X * 0.1 + 2.2, Y * 0.12 + 6.6, 9.5) - 0.5) * 2.4;
            const ci = A.clamp(Math.floor((x + wx) / CELL), 0, CI - 1);
            const ck = y === 0 ? 0 : A.clamp(Math.floor((y + wy) / CELL), 0, CK - 1);
            const cj = A.clamp(Math.floor((z + wz) / CELL), 0, CJ - 1);
            cellOf[x + BW * (y + BH * z)] = ci + CI * (ck + CK * cj);
          }
      if (!wall) return;
      // 版筑竖缝：每 12 个单元（约 1.9m）一道，上下层错缝，缝处抗剪只有三成
      for (let c = 0; c < NC; c++) {
        const ci = c % CI, ck = ((c / CI) | 0) % CK;
        const course = ck >> 1;
        jointX[c] = (ci + (course & 1 ? 6 : 0)) % 12 === 0 ? 0.3 : 1;
      }
    }

    function link(c, c2, w) {
      const dc = c2 - c;
      if (dc === OI) conX[c2] += w;
      else if (dc === -OI) conX[c] += w;
      else if (dc === OKK) conY[c2] += w;
      else if (dc === -OKK) conY[c] += w;
      else if (dc === OJ) conZ[c2] += w;
      else if (dc === -OJ) conZ[c] += w;
    }

    function scan() {
      mass.fill(0); mz.fill(0); conX.fill(0); conY.fill(0); conZ.fill(0);
      bxS.fill(0); bxT.fill(0); byA.fill(0); byC.fill(0); byT.fill(0); byZ0.fill(1e9); byZ1.fill(-1e9);
      const FC = C.FC, FT = C.FT, TAU = C.TAU, K255 = 1 / 255;
      for (let z = 0; z < BD; z++) {
        const zt = z + NOZ; // 墙厚方向的世界坐标
        for (let y = 0; y < BH; y++) {
          let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
          for (let x = 0; x < BW; x++, i++, b++) {
            const d = den[i];
            if (d < 0.05) continue;
            const a = d * (255 - loose[i]) * K255;
            if (a < 0.05) continue;
            const c = cellOf[b];
            mass[c] += a;
            mz[c] += a * (zt + 0.5);
            const wi = wet[i], ti = timber[i];
            if (y === 0) {
              byA[c] += a; conY[c] += a;
              byC[c] += a * FC * (1 - WETK * wi) * (ti ? 4 : 1);
              if (zt < byZ0[c]) byZ0[c] = zt;
              if (zt + 1 > byZ1[c]) byZ1[c] = zt + 1;
            }
            if (x + 1 < BW) {
              const i2 = i + 1, d2 = den[i2];
              if (d2 >= 0.05) {
                const a2 = d2 * (255 - loose[i2]) * K255;
                if (a2 >= 0.05) {
                  const c2 = cellOf[b + 1];
                  if (c2 !== c) {
                    const w = a < a2 ? a : a2;
                    if (c2 - c === OI) {
                      const ww = wi > wet[i2] ? wi : wet[i2];
                      conX[c2] += w;
                      const sh = w * TAU * (1 - WETK * ww) * jointX[c2] * (mt[i] && mt[i] === mt[i2] ? MCO[mt[i]] : 1);
                      bxS[c2] += sh;
                      if (ti && timber[i2]) bxT[c2] += 24 * sh;
                    } else link(c, c2, w);
                  }
                }
              }
            }
            if (y + 1 < BH) {
              const i2 = i + SYi, d2 = den[i2];
              if (d2 >= 0.05) {
                const a2 = d2 * (255 - loose[i2]) * K255;
                if (a2 >= 0.05) {
                  const c2 = cellOf[b + BW];
                  if (c2 !== c) {
                    const w = a < a2 ? a : a2;
                    if (c2 - c === OKK) {
                      const ww = wi > wet[i2] ? wi : wet[i2];
                      const tb = ti && timber[i2];
                      const bb = burn[i] > burn[i2] ? burn[i] : burn[i2];
                      // 砖压砖：抗压按材料表放大；抗拉还是那道泥灰缝，和夯土差不多
                      const mm = mt[i] && mt[i] === mt[i2] ? mt[i] : 0;
                      conY[c2] += w;
                      byA[c2] += w;
                      byC[c2] += w * FC * (1 - WETK * ww) * (tb ? 4 : 1) * (mm ? MFC[mm] : 1);
                      byT[c2] += w * FT * (1 - 0.6 * ww) * (1 - 0.5 * bb) * (tb ? 25 : 1) * (mm ? MFT[mm] : 1);
                      if (zt < byZ0[c2]) byZ0[c2] = zt;
                      if (zt + 1 > byZ1[c2]) byZ1[c2] = zt + 1;
                    } else link(c, c2, w);
                  }
                }
              }
            }
            if (z + 1 < BD) {
              const i2 = i + SZi, d2 = den[i2];
              if (d2 >= 0.05) {
                const a2 = d2 * (255 - loose[i2]) * K255;
                if (a2 >= 0.05) {
                  const c2 = cellOf[b + BWH];
                  if (c2 !== c) {
                    const w = a < a2 ? a : a2;
                    if (c2 - c === OJ) conZ[c2] += w; else link(c, c2, w);
                  }
                }
              }
            }
          }
        }
      }
    }

    function flood(seedFn, flag, val) {
      let qh = 0, qt = 0;
      const push = (n) => {
        if (flag[n] !== 0 || mass[n] <= M_MIN) return;
        flag[n] = val;
        queue[qt++] = n;
      };
      seedFn(push);
      while (qh < qt) {
        const c = queue[qh++];
        const ci = c % CI, ck = ((c / CI) | 0) % CK, cj = (c / OJ) | 0;
        if (ci > 0 && conX[c] > A_MIN) push(c - OI);
        if (ci < CI - 1 && conX[c + OI] > A_MIN) push(c + OI);
        if (ck > 0 && conY[c] > A_MIN) push(c - OKK);
        if (ck < CK - 1 && conY[c + OKK] > A_MIN) push(c + OKK);
        if (cj > 0 && conZ[c] > A_MIN) push(c - OJ);
        if (cj < CJ - 1 && conZ[c + OJ] > A_MIN) push(c + OJ);
      }
      return qt;
    }

    // 把一组单元从静态网格里抠出来，交给碎块系统
    function extract(cells) {
      mark.fill(0);
      let i0 = 1e9, i1 = -1, k0 = 1e9, k1 = -1, j0 = 1e9, j1 = -1;
      for (let n = 0; n < cells.length; n++) {
        const c = cells[n];
        mark[c] = n + 1;
        const ci = c % CI, ck = ((c / CI) | 0) % CK, cj = (c / OJ) | 0;
        if (ci < i0) i0 = ci; if (ci > i1) i1 = ci;
        if (ck < k0) k0 = ck; if (ck > k1) k1 = ck;
        if (cj < j0) j0 = cj; if (cj > j1) j1 = cj;
      }
      const x0 = Math.max(0, i0 * CELL - 4), x1 = Math.min(BW, (i1 + 1) * CELL + 4);
      const y0 = Math.max(0, k0 * CELL - 4), y1 = Math.min(BH, (k1 + 1) * CELL + 4);
      const z0 = Math.max(0, j0 * CELL - 4), z1 = Math.min(BD, (j1 + 1) * CELL + 4);
      let n = 0;
      for (let z = z0; z < z1; z++)
        for (let y = y0; y < y1; y++) {
          let i = I0 + x0 + SYi * y + SZi * z, b = x0 + BW * (y + BH * z);
          for (let x = x0; x < x1; x++, i++, b++)
            if (mark[cellOf[b]] && den[i] * (255 - loose[i]) > 5.1) n++;
        }
      if (!n) return null;
      // 候选名单；有砖的话按整块取舍（见 W.snapUnits）
      // 补进来的格子不会比名单里原有的多（一块被取走，至少一半本来就在名单里），留够 n 个空位就不会补不全
      const cap = 2 * n + 64, lb = new Int32Array(cap), wl = new Int32Array(cap), fl = new Float32Array(cap), pt = new Int32Array(cap);
      let m = 0;
      for (let z = z0; z < z1; z++)
        for (let y = y0; y < y1; y++) {
          let i = I0 + x0 + SYi * y + SZi * z, b = x0 + BW * (y + BH * z);
          for (let x = x0; x < x1; x++, i++, b++) {
            if (!mark[cellOf[b]] || den[i] * (255 - loose[i]) <= 5.1) continue;
            lb[m] = b; wl[m] = toW(x, y, z); fl[m] = 1; pt[m] = -1; m++;
          }
        }
      const n0 = n;
      n = W.snapUnits(lb, wl, fl, n, toL, pt);
      if (!n) return null;
      const pos = new Float32Array(n * 3), dd = new Float32Array(n);
      const at = new Uint8Array(n * 4), cl = new Int32Array(n), mtx = new Uint8Array(n), ag = new Uint8Array(n);
      let anyM = false;
      for (let k = 0; k < n; k++) {
        const b = lb[k], wi = wl[k];
        // 单元里的格子读抄下来的那份；补进来的、在单元外面的读世界数组
        const i = b < 0 ? -1 : snap ? b : wi;
        const dv = i < 0 ? Wden[wi] : den[i], lv = i < 0 ? Wloose[wi] : loose[i], tv = i < 0 ? Wtimber[wi] : timber[i];
        const wv = i < 0 ? Wwet[wi] : wet[i], bv = i < 0 ? Wburn[wi] : burn[i];
        pos[k * 3] = (wi % WNX) + 0.5; pos[k * 3 + 1] = (((wi / WNX) | 0) % WNY) + 0.5; pos[k * 3 + 2] = ((wi / (WNX * WNY)) | 0) + 0.5;
        dd[k] = (dv * (255 - lv)) / 255;
        at[k * 4] = Math.min(255, wv * 255); at[k * 4 + 1] = Math.min(255, Math.max(bv * 255, W.soot[wi] * 0.3));
        // 第三格：土 → 这一面是不是刚露出来的；木、砖 → 是哪一根 / 哪一块（见 world.js 的 tid）
        at[k * 4 + 2] = tv || Wmat[wi] ? W.tid[wi] : W.fresh[wi]; at[k * 4 + 3] = tv;
        if (tv) ag[k] = W.age[wi]; // 木头的风化跟着走（只管显示）
        if ((mtx[k] = Wmat[wi])) anyM = true;
        const mk = b >= 0 ? mark[cellOf[b]] : 0;
        cl[k] = (mk || mark[cellOf[pt[k]]]) - 1;
      }
      let ax = 1e9, ay = 1e9, az = 1e9, bx = -1, by = -1, bz = -1;
      for (let k = 0; k < n; k++) {
        const b = lb[k], wi = wl[k], rem = (Wden[wi] * Wloose[wi]) / 255;
        if (rem < 0.004) W.clearVox(wi);
        else { Wden[wi] = rem; Wloose[wi] = 255; Wtimber[wi] = 0; }
        if (b >= 0) resync(b, wi);
        if (n !== n0 || anyM) {
          const x = wi % WNX, y = ((wi / WNX) | 0) % WNY, z = (wi / (WNX * WNY)) | 0;
          if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y; if (z < az) az = z; if (z > bz) bz = z;
        }
      }
      markW(x0 - 1, y0 - 1, z0 - 1, x1, y1, z1, true);
      wakeBox(x0 - 1, y0, z0 - 1, x1, z1);
      if (bx >= 0) W.mark(ax - 1, ay - 1, az - 1, bx + 1, WNY - 1, bz + 1);
      return { n, pos, dd, at, cl, ag, nc: cells.length, mt: anyM ? mtx : null };
    }

    function loosenB(b) {
      const wi = toWb(b);
      // 砖不会散成土：记下来，debris.js 按整块敲下来
      if (Wmat[wi]) { W.popQ.push(wi); return; }
      Wloose[wi] = 255;
      Wtimber[wi] = 0; // 掉下来的焦木渣按散土算，不再带着木头的材质和强度
      W.touch(tx, ty, tz);
      W.activate(wi);
      resync(b, wi);
    }

    function loosenCrumbs() {
      let any = false;
      for (let c = 0; c < NC; c++) if (mass[c] > 0.05 && mass[c] <= M_MIN) { any = true; break; }
      if (!any) return;
      for (let z = 0; z < BD; z++)
        for (let y = 0; y < BH; y++) {
          let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
          for (let x = 0; x < BW; x++, i++, b++) {
            // 砖不算碎渣：单元边界扭曲后，墙面最外一层砖格子会落进外面那个几乎是空气的单元里
            if (den[i] < 0.02 || loose[i] === 255 || mt[i]) continue;
            const m = mass[cellOf[b]];
            if (m > 0.05 && m <= M_MIN) loosenB(b);
          }
        }
    }

    function strips() {
      for (let i = 0; i < CI; i++) {
        let top = -1;
        for (let k = 0; k < CK; k++) {
          let m = 0, mzz = 0, a = 0, cc = 0, ct = 0, z0 = 1e9, z1 = -1e9, ps = 0, pt = 0;
          for (let j = 0; j < CJ; j++) {
            const c = i + CI * (k + CK * j);
            if (!reach[c]) continue;
            m += mass[c]; mzz += mz[c]; ps += bxS[c]; pt += bxT[c];
            if (byA[c] > 0.01) {
              a += byA[c]; cc += byC[c]; ct += byT[c];
              if (byZ0[c] < z0) z0 = byZ0[c];
              if (byZ1[c] > z1) z1 = byZ1[c];
            }
          }
          const s = i * CK + k;
          mRow[s] = m; mzRow[s] = mzz; cA[s] = a; cC[s] = cc; cT[s] = ct; zLo[s] = z0; zHi[s] = z1; pS[s] = ps; pT[s] = pt;
          if (m > 0.5) top = k;
        }
        kTop[i] = top;
        let ms = 0, mzs = 0, pss = 0;
        for (let k = CK - 1; k >= 0; k--) {
          const s = i * CK + k;
          ms += mRow[s]; mzs += mzRow[s]; pss += pS[s];
          // 木梁只托得住紧挨着它的那段悬空（窗洞上方）；梁底下隔了好几层的土并不是吊在梁上的，
          // 所以木头多出来的抗剪只算到断面往上两层以内
          mSuf[s] = ms; mzSuf[s] = mzs;
          pSuf[s] = pss + pT[s] + (k + 1 < CK ? pT[s + 1] : 0) + (k + 2 < CK ? pT[s + 2] : 0);
          // 这一层底下是空的（悬着）：它和它上面的土并不压在更下面的土上，重量往下重新累计。
          // （侧面的抗剪 pSuf 不重置：悬着的那段和邻条之间的接触面还在，照样能传剪力）
          if (ms > 0.5 && cA[s] < A_GAP) { ms = 0; mzs = 0; }
        }
      }
    }

    // 找使 Σ需求 − 两端约束 最大的连续竖条段
    function bestRun(Dv, kv, capFn) {
      let best = 0, ba = -1, bb = -1;
      for (let a = 0; a < CI; a++) {
        if (Dv[a] <= 0) continue;
        const cl = a > 0 ? capFn(a, kv[a]) : 0;
        let sum = 0;
        for (let b = a; b < CI && Dv[b] > 0; b++) {
          sum += Dv[b];
          const cr = b + 1 < CI ? capFn(b + 1, kv[b]) : 0;
          const sc = sum - cl - cr;
          if (sc > best) { best = sc; ba = a; bb = b; }
        }
      }
      return best > 0 ? { score: best, a: ba, b: bb } : null;
    }
    const capShear = (i, k) => pSuf[i * CK + k];
    const capTwist = (i, k) => {
      const kt = Math.max(kTop[i], kTop[i - 1]);
      return (C.CR / C.TAU) * pSuf[i * CK + k] * Math.max(kt - k + 1, 1) * CELL * 0.5;
    };

    // ---------- 塌落范围：往上收拢的拱 ----------
    // 一段墙失稳时，并不是从破坏面一直齐刷刷切到墙顶。两侧的墙还能把上面的土"挑"住：
    // 越往上、越靠近两端，留下的越多，塌掉的部分像一个拱（一侧没有墙可依的话就是半个拱）。
    // 断面按体素来切，带随机起伏，并且爱沿夯层的缝走。结果写进 vq[0..t)，交给 extractVoxels。
    // 紧挨着这一段外侧的两列，在 y0..y1 这段高度上是不是实打实连着地面的墙
    function sideHold(xa, xb, y0, y1) {
      if (xa < 0 || xb >= BW || y1 - y0 < 4) return false;
      let ok = 0;
      for (let y = y0; y < y1; y++) {
        let n = 0;
        for (let z = 0; z < BD; z++) {
          const b = BW * (y + BH * z);
          if (vflag[b + xa] === 2) n++;
          if (vflag[b + xb] === 2) n++;
        }
        if (n >= 8) ok++;
      }
      return ok >= 0.6 * (y1 - y0);
    }
    const archAt = (u, p) => 1 - Math.pow(Math.abs(2 * u - 1), p);
    function markArch(a, b, kv) {
      const vn = A.vnoise;
      const xa = a * CELL, xb = Math.min(BW, (b + 1) * CELL), L = xb - xa;
      const x0 = Math.max(0, xa - 3), x1 = Math.min(BW, xb + 3);
      let yb = 1e9, yt = 0;
      for (let i = a; i <= b; i++) {
        const k = Math.max(kv[i], 0) * CELL, tp = (kTop[i] + 1) * CELL;
        if (k < yb) yb = k;
        if (tp > yt) yt = tp;
      }
      if (yt > BH) yt = BH;
      // 同一处破坏每次算出来的形状一样（不用随机数，方便对比）
      const r1 = A.ihash(a, b, 31), r2 = A.ihash(b + 5, kv[a] + 7, 57), r3 = A.ihash(a + 3, kv[b] + 11, 91);
      const hm = (0.72 + 0.3 * r1) * L; // 拱高 ≈ 跨度的 0.7~1 倍
      const yp = Math.min(yt, yb + 2 + Math.max(8, Math.round(hm)));
      const holdL = sideHold(xa - 4, xa - 3, yb + 2, yp), holdR = sideHold(xb + 2, xb + 3, yb + 2, yp);
      const both = holdL && holdR, none = !holdL && !holdR;
      const g = Math.log(0.5) / Math.log(0.42 + 0.16 * r2); // 拱顶偏左或偏右一点
      const hmx = both ? hm : 2 * hm;
      const uOf = (x) => {
        const f = A.clamp((x + 0.5 - xa) / L, 0, 1);
        return both ? Math.pow(f, g) : holdL ? 0.5 * f : 0.5 * (1 - f);
      };
      // 两种结果：
      //   挑得住 —— 上面留下一道拱，塌掉的是拱下面圆顶的一块；
      //   挑不住 —— 一直塌穿到墙顶，口子两壁斜着往上收（下宽上窄）。
      // 拱顶上面至少得剩 crownMin 这么厚才算挑得住
      const crownMin = Math.max(10, (both ? 0.25 : 0.4) * L), TIP = 5, OVMAX = 20; // OVMAX：土墙侧壁最多能往外挑多远（体素）
      const amp = A.clamp(0.1 * hmx, 1.5, 5), sx = r1 * 37.1, sz = r3 * 51.7;
      // 断口的起伏：三档噪声叠加（C.ROUGH 越大，细碎的起伏越多）。
      // 最细一档也有 5 格左右：比这再细的起伏体素网格表现不出来，只会变成一格一格的方块
      const RG = C.ROUGH;
      const nz = (x, z) => {
        let f = 0.05, w = 1, s = 0, n = 0;
        for (let o = 0; o < 3; o++) {
          s += w * (vn(x * f + sx + 7.3 * o, z * f * 1.15 + sz, 3.3 + 2.9 * o) - 0.5);
          n += w; w *= RG; f *= 2;
        }
        return (s / n) * 3.6 * amp;
      };
      let open = none;
      const fill = () => {
        for (let z = 0; z < BD; z++)
          for (let x = x0; x < x1; x++) {
            const H = hmx * archAt(uOf(x), 1.6) + 3 + nz(x, z);
            envH[x + BW * z] = H < 2 ? 2 : H;
          }
      };
      // 塌穿时的断面：从两侧墙根斜着往上、往里收，各挑出一段（不超过 OVMAX），中间全塌。
      // 高度从这一段最低的破坏面 yb 算起，所以悬挑再次失稳时不会把斜面越削越直。
      const fillOpen = () => {
        const Ht = 1.05 * (yt - yb), ov = Math.min((both ? 0.5 : 0.65) * L, OVMAX);
        const ovL = ov * (0.85 + 0.3 * r2), ovR = ov * (1.15 - 0.3 * r2);
        for (let z = 0; z < BD; z++)
          for (let x = x0; x < x1; x++) {
            let pf = 1;
            if (holdL) { const d = x + 0.5 - xa; if (d < ovL) pf = 1 - Math.pow(1 - Math.max(d, 0) / ovL, 1.15); }
            if (holdR) { const d = xb - x - 0.5; if (d < ovR) pf = Math.min(pf, 1 - Math.pow(1 - Math.max(d, 0) / ovR, 1.15)); }
            envH[x + BW * z] = Ht * pf + 3 + nz(x, z);
          }
      };
      // mark = false：只数一数切面以上还剩多少土；mark = true：把切面以下的体素收进 vq。
      // 切面穿过的那个体素按比例分（vfr），断口就不会是一格一格的台阶
      const sweep = (mark) => {
        let t = 0, left = 0;
        for (let z = 0; z < BD; z++)
          for (let y = 0; y < BH; y++) {
            let bb = x0 + BW * (y + BH * z);
            for (let x = x0; x < x1; x++, bb++) {
              if (vflag[bb] !== 2) continue;
              const c = cellOf[bb], ci = c % CI;
              if (ci < a || ci > b) continue;
              const k = Math.max(kv[ci], 0);
              if (((c / CI) | 0) % CK < k) continue;
              if (!none) {
                const top = (kTop[ci] + 1) * CELL;
                let yc = (open ? yb : k * CELL) + envH[x + BW * z];
                if (yc < k * CELL + 2) yc = k * CELL + 2;
                const cl = top - yc; // 切面上方还剩多厚
                if (open) { if (cl < TIP) yc = 1e9; } // 墙顶上剩不下薄薄的一片
                else if (cl < 0.8 * crownMin) yc = top - 0.8 * crownMin;
                if (yc < 1e8) {
                  // 只在零星几处顺着夯层的缝错开一级（真实断口偶尔有台阶，不会层层都有）
                  const st = vn(x * 0.05 + sz, z * 0.07 + sx, 12.7);
                  if (st > 0.62) yc += Math.min(1, (st - 0.62) * 8) * 0.8 * (3 * Math.round(yc / 3) - yc);
                }
                // 按到切面的垂直距离分：切面越陡，过渡带在竖直方向上拉得越长，斜着的断口才不会出锯齿
                let fr = 1;
                if (yc < 1e8) {
                  const e = x + BW * z;
                  const gx = (envH[x + 1 < x1 ? e + 1 : e] - envH[x > x0 ? e - 1 : e]) * 0.5;
                  const gz = (envH[z + 1 < BD ? e + BW : e] - envH[z > 0 ? e - BW : e]) * 0.5;
                  let sl = Math.sqrt(1 + gx * gx + gz * gz);
                  if (sl > 6) sl = 6;
                  fr = 0.5 + (yc - y - 0.5) / sl;
                }
                if (fr < 0.5) {
                  left++;
                  if (fr <= 0.02) continue;
                }
                if (mark) { vfr[t] = fr < 1 ? fr : 1; vflag[bb] = 3; vq[t++] = bb; }
                continue;
              }
              if (mark) { vfr[t] = 1; vflag[bb] = 3; vq[t++] = bb; }
            }
          }
        return mark ? t : left;
      };
      if (!none) {
        let minC = 1e9;
        for (let i = a; i <= b; i++) {
          const c = (kTop[i] + 1) * CELL - (Math.max(kv[i], 0) * CELL + hmx * archAt(uOf((i + 0.5) * CELL), 1.6) + 3);
          if (c < minC) minC = c;
        }
        open = minC < crownMin;
        if (!open) {
          fill();
          // 留在上面的那一拱，两端的抗剪挂不挂得住？挂不住就别分两次塌了，这一次直接塌穿
          const cap = (a > 0 ? pSuf[a * CK + Math.max(kv[a], 0)] : 0) + (b + 1 < CI ? pSuf[(b + 1) * CK + Math.max(kv[b], 0)] : 0);
          if (sweep(false) > 0.8 * cap) open = true;
        }
        if (open) fillOpen();
      }
      return sweep(true);
    }

    // ---------- S0：体素级连通（只有 conn 单元做） ----------
    const solidA = (i) => den[i] * (255 - loose[i]); // ×255 的"完整土"密度
    // 屋顶单元要知道：它底面下方的东西，是不是"不靠屋顶自己"就连着地面（烧断的柱子吊在梁上，不能算支承）。
    // 所以连通分两步走：先只在屋顶底面以下蔓延，记下贴着底面那一层谁连上了；再放开往上走
    const RY = kind === 'conn' && cfg.roofY > Y0 ? cfg.roofY - Y0 : -1;
    const below = RY > 0 ? new Uint8Array(BW * BD) : null, vdef = RY > 0 ? new Int32Array(BW * BD) : null;
    U.below = below;
    function voxelPass(out) {
      // 1 = 实心未连通，2 = 已连到地面，3 = 已归入某个断开的块
      let qh = 0, qt = 0, nd = 0;
      const fallen = W.fallenAny, FALLEN = W.FALLEN, tidW = W.tid, CR = W.CRUST;
      // 塌下来的东西：落了地的木头、盖在它上面结块的泥、落了地的散砖
      const debris = (i) => (timber[i] ? timber[i] <= FALLEN : tidW[i] === CR || (tidW[i] !== 0 && Wmat[i] !== 0));
      const soilAt = (i) => den[i] * loose[i] > 64;
      // 压在散土上的落木：这堆散土自己是不是落了地的？一路往下都是散土直到地面才算；
      // 散土底下是实心的东西（别的木头、残墙）就不在这里定，等蔓延到那个东西的时候再顺着散土往上带（见下面）——
      // 不然搁在半空的木头背上落了一层散土、散土上又压着别的木头，这一摞就永远"连着地"了
      const grounded = (i, y) => {
        while (y > 0 && soilAt(i - SYi)) { i -= SYi; y--; }
        return y === 0 || solidA(i - SYi) < 127.5;
      };
      for (let z = 0; z < BD; z++)
        for (let y = 0; y < BH; y++) {
          let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
          for (let x = 0; x < BW; x++, i++, b++) {
            const s = solidA(i) >= 127.5;
            // 连着地面的起点：贴地的实心体素；还有躺在散土堆上的落木（散土不算"实心"，但它托得住木头）
            if (s && (y === 0 || (fallen && soilAt(i - SYi) && debris(i) && grounded(i - SYi, y - 1)))) { vflag[b] = 2; vq[qt++] = b; }
            else vflag[b] = s ? 1 : 0;
          }
        }
      for (let stage = RY > 0 ? 0 : 1; stage < 2; stage++) {
        while (qh < qt) {
          const b = vq[qh++];
          const x = b % BW, y = ((b / BW) | 0) % BH, z = (b / BWH) | 0;
          if (x > 0 && vflag[b - 1] === 1) { vflag[b - 1] = 2; vq[qt++] = b - 1; }
          if (x < BW - 1 && vflag[b + 1] === 1) { vflag[b + 1] = 2; vq[qt++] = b + 1; }
          if (y > 0 && vflag[b - BW] === 1) { vflag[b - BW] = 2; vq[qt++] = b - BW; }
          if (y < BH - 1 && vflag[b + BW] === 1) {
            if (stage === 0 && y + 1 === RY) vdef[nd++] = b + BW;
            else { vflag[b + BW] = 2; vq[qt++] = b + BW; }
          } else if (fallen && y < BH - 2 && vflag[b + BW] === 0) {
            // 上面是一堆散土：散土上压着的落木 / 泥块也算被它托着
            let c = b + BW, i = I0 + x + SYi * (y + 1) + SZi * z, yy = y + 1;
            if (soilAt(i)) {
              while (yy < BH - 1 && vflag[c] === 0 && soilAt(i)) { c += BW; i += SYi; yy++; }
              if (vflag[c] === 1 && debris(i)) {
                if (stage === 0 && yy >= RY) { if (nd < vdef.length) vdef[nd++] = c; }
                else { vflag[c] = 2; vq[qt++] = c; }
              }
            }
          }
          if (z > 0 && vflag[b - BWH] === 1) { vflag[b - BWH] = 2; vq[qt++] = b - BWH; }
          if (z < BD - 1 && vflag[b + BWH] === 1) { vflag[b + BWH] = 2; vq[qt++] = b + BWH; }
        }
        if (stage === 0) {
          for (let z = 0; z < BD; z++) {
            const o = BW * (RY - 1 + BH * z);
            for (let x = 0; x < BW; x++) below[x + BW * z] = vflag[o + x] === 2 ? 1 : 0;
          }
          for (let k = 0; k < nd; k++) { const b = vdef[k]; if (vflag[b] === 1) { vflag[b] = 2; vq[qt++] = b; } }
        }
      }
      // 没连上的实心体素：按连通块处理
      let changed = false;
      for (let b0 = 0; b0 < VN; b0++) {
        if (vflag[b0] !== 1) continue;
        let h = 0, t = 0;
        vflag[b0] = 3; vq[t++] = b0;
        while (h < t) {
          const b = vq[h++];
          const x = b % BW, y = ((b / BW) | 0) % BH, z = (b / BWH) | 0;
          if (x > 0 && vflag[b - 1] === 1) { vflag[b - 1] = 3; vq[t++] = b - 1; }
          if (x < BW - 1 && vflag[b + 1] === 1) { vflag[b + 1] = 3; vq[t++] = b + 1; }
          if (y > 0 && vflag[b - BW] === 1) { vflag[b - BW] = 3; vq[t++] = b - BW; }
          if (y < BH - 1 && vflag[b + BW] === 1) { vflag[b + BW] = 3; vq[t++] = b + BW; }
          if (z > 0 && vflag[b - BWH] === 1) { vflag[b - BWH] = 3; vq[t++] = b - BWH; }
          if (z < BD - 1 && vflag[b + BWH] === 1) { vflag[b + BWH] = 3; vq[t++] = b + BWH; }
        }
        changed = true;
        if (t < CRUMB) {
          for (let k = 0; k < t; k++) loosenB(vq[k]);
        } else {
          const ex = extractVoxels(t);
          if (ex) { ex.mode = 'free'; ex.why = 'detached'; out.push(ex); }
        }
      }
      // 贴在表面的半透明"皮"：身边没有连着地面的实心体素，就也散掉
      for (let z = 0; z < BD; z++)
        for (let y = 1; y < BH; y++) {
          let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
          for (let x = 0; x < BW; x++, i++, b++) {
            if (vflag[b] !== 0) continue;
            const a = solidA(i);
            if (a < 12.75) continue;
            if ((x > 0 && vflag[b - 1] === 2) || (x < BW - 1 && vflag[b + 1] === 2) ||
                vflag[b - BW] === 2 || (y < BH - 1 && vflag[b + BW] === 2) ||
                (z > 0 && vflag[b - BWH] === 2) || (z < BD - 1 && vflag[b + BWH] === 2)) continue;
            loosenB(b);
            changed = true;
          }
        }
      return changed;
    }
    U.voxelPass = voxelPass;

    // 墙单元不自己做连通：从 conn 单元抄"连着地面"的标记（木构架的体素在墙单元里不存在，自然也不算）
    U.importFlags = function (cu) {
      if (!vflag) return;
      const cf = cu.vflag, cb = cu.cfg, cW = cb.w, cWH = cb.w * cb.h;
      if (!swap) {
        for (let z = 0; z < BD; z++)
          for (let y = 0; y < BH; y++) {
            let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z);
            let q = X0 - cb.x0 + cW * (Y0 + y - cb.y0) + cWH * (Z0 + z - cb.z0);
            for (let x = 0; x < BW; x++, i++, b++, q++) vflag[b] = cf[q] === 2 && solidA(i) >= 127.5 ? 2 : 0;
          }
      } else {
        for (let x = 0; x < BW; x++)
          for (let y = 0; y < BH; y++) {
            let b = x + BW * y, q = X0 - cb.x0 + cW * (Y0 + y - cb.y0) + cWH * (Z0 + x - cb.z0);
            for (let z = 0; z < BD; z++, b += BWH, q++) vflag[b] = cf[q] === 2 && solidA(b) >= 127.5 ? 2 : 0;
          }
      }
    };

    // 把 vq[0..t) 这一块断开的体素（连同贴着它的皮）抠成一个刚体。
    // soft：vfr[k] 给出每个体素切走的比例，剩下的留在墙上
    function extractVoxels(t, soft) {
      // 先把紧贴的皮体素也收进来（不再往外扩）
      let n = t;
      for (let k = 0; k < t; k++) {
        const b = vq[k];
        const x = b % BW, y = ((b / BW) | 0) % BH, z = (b / BWH) | 0;
        const nb = [x > 0 ? b - 1 : -1, x < BW - 1 ? b + 1 : -1, y > 0 ? b - BW : -1, y < BH - 1 ? b + BW : -1, z > 0 ? b - BWH : -1, z < BD - 1 ? b + BWH : -1];
        for (let q = 0; q < 6; q++) {
          const b2 = nb[q];
          if (b2 < 0 || vflag[b2] !== 0) continue;
          const x2 = b2 % BW, y2 = ((b2 / BW) | 0) % BH, z2 = (b2 / BWH) | 0;
          if (solidA(I0 + x2 + SYi * y2 + SZi * z2) < 12.75) continue;
          vflag[b2] = 3;
          vq[n++] = b2;
        }
      }
      // 候选名单；有砖的话按整块取舍（见 W.snapUnits）
      if (xvB.length < 2 * n + 64) { const s = Math.max(2 * n + 64, xvB.length * 2); xvB = new Int32Array(s); xvW = new Int32Array(s); xvF = new Float32Array(s); xvP = new Int32Array(s); }
      for (let k = 0; k < n; k++) {
        const b = vq[k];
        xvB[k] = b; xvW[k] = toWb(b); xvF[k] = soft && k < t ? vfr[k] : 1; xvP[k] = -1;
      }
      n = W.snapUnits(xvB, xvW, xvF, n, toL, xvP);
      if (!n) return null;
      const pos = new Float32Array(n * 3), dd = new Float32Array(n), at = new Uint8Array(n * 4), cl = new Int32Array(n), mtx = new Uint8Array(n), ag = new Uint8Array(n);
      const cmap = new Map();
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1, y1 = -1, z1 = -1, anyM = false;
      for (let k = 0; k < n; k++) {
        const b = xvB[k], i = xvW[k];
        const x = i % WNX, y = ((i / WNX) | 0) % WNY, z = (i / (WNX * WNY)) | 0;
        // 单元坐标（噪声用）；补进来的格子可能在单元外面，噪声只用于土，砖用不着
        const xl = swap ? z - Z0 : x - X0, yl = y - Y0, zl = swap ? x - X0 : z - Z0;
        if (b >= 0 && vflag) vflag[b] = 3;
        pos[k * 3] = x + 0.5; pos[k * 3 + 1] = y + 0.5; pos[k * 3 + 2] = z + 0.5;
        const fr = xvF[k], sol = (Wden[i] * (255 - Wloose[i])) / 255;
        dd[k] = sol * fr;
        at[k * 4] = Math.min(255, Wwet[i] * 255); at[k * 4 + 1] = W.burnByte(i); at[k * 4 + 3] = Wtimber[i];
        at[k * 4 + 2] = Wtimber[i] || Wmat[i] ? W.tid[i] : W.fresh[i];
        if (Wtimber[i]) ag[k] = W.age[i]; // 木头的风化跟着走（只管显示）
        if ((mtx[k] = Wmat[i])) anyM = true;
        const c = cellOf[b >= 0 ? b : xvP[k]];
        let ci = cmap.get(c);
        if (ci === undefined) { ci = cmap.size; cmap.set(c, ci); }
        cl[k] = ci;
        const rem = (Wden[i] * Wloose[i]) / 255, keep = sol * (1 - fr);
        if (keep > 0.02) {
          Wden[i] = rem + keep;
          // 断口上零星的几小撮：留下的这点土不再粘在墙上，散成碎渣往下掉
          if (!Wtimber[i] && A.vnoise((xl + NOX) * 0.33, (yl + NOY) * 0.31, (zl + NOZ) * 0.35) > 0.62) { Wloose[i] = 255; W.activate(i); }
          else { Wloose[i] = Math.round((255 * rem) / (rem + keep)); if (rem > 0.004) W.activate(i); }
        } else if (rem < 0.004) W.clearVox(i); else { Wden[i] = rem; Wloose[i] = 255; Wtimber[i] = 0; W.activate(i); }
        if (b >= 0) resync(b, i);
        W.wakeAround(x, y, z);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      W.mark(x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
      return { n, pos, dd, at, cl, ag, nc: cmap.size, mt: anyM ? mtx : null };
    }

    // ---------- S4：面内倾覆（细颈 / 独柱撑不住偏心的上部） ----------
    // 立面图：每个 (x, y) 上沿墙厚累计的"连着地面的实土"
    function project() {
      pcnt.fill(0); pm.fill(0); pcap.fill(0); ptn.fill(0);
      const FC = C.FC, FT = C.FT, K255 = 1 / 255;
      for (let z = 0; z < BD; z++)
        for (let y = 0; y < BH; y++) {
          let i = I0 + SYi * y + SZi * z, b = BW * (y + BH * z), p = BW * y;
          for (let x = 0; x < BW; x++, i++, b++, p++) {
            if (vflag[b] !== 2) continue;
            const a = solidA(i) * K255, w = wet[i], t = timber[i];
            pcnt[p]++;
            pm[p] += a;
            const m = mt[i];
            pcap[p] += a * FC * (1 - WETK * w) * (t ? 4 : 1) * (m ? MFC[m] : 1);
            ptn[p] += a * FT * (1 - 0.6 * w) * (1 - 0.5 * burn[i]) * (t ? 25 : 1) * (m ? MFT[m] : 1);
          }
        }
    }

    // 对某一行上的每一段实土：假设它不存在，看上面哪些部分会与地面断开 —— 那些部分全靠这一段撑着。
    // 它们的重心如果越出了这段支承的边缘（扣掉被压碎的宽度和一点抗拉），就沿墙长方向歪倒。
    function inPlane(phase) {
      let best = null;
      for (let y = phase % 4; y < BH - 1; y += 4) {
        const row = y * BW;
        let x = 0;
        while (x < BW) {
          if (pcnt[row + x] < 2) { x++; continue; }
          const ra = x;
          while (x < BW && pcnt[row + x] >= 2) x++;
          const rb = x - 1;
          pflag.fill(0);
          for (let a = ra; a <= rb; a++) pflag[row + a] = 2;
          let h = 0, t = 0;
          for (let a = 0; a < BW; a++) if (pcnt[a] >= 2 && !pflag[a]) { pflag[a] = 1; pq[t++] = a; }
          while (h < t) {
            const p = pq[h++], px = p % BW, py = (p / BW) | 0;
            let q;
            if (px > 0 && !pflag[q = p - 1] && pcnt[q] >= 2) { pflag[q] = 1; pq[t++] = q; }
            if (px < BW - 1 && !pflag[q = p + 1] && pcnt[q] >= 2) { pflag[q] = 1; pq[t++] = q; }
            if (py > 0 && !pflag[q = p - BW] && pcnt[q] >= 2) { pflag[q] = 1; pq[t++] = q; }
            if (py < BH - 1 && !pflag[q = p + BW] && pcnt[q] >= 2) { pflag[q] = 1; pq[t++] = q; }
          }
          let MU = 0, MX = 0, yTop = y;
          for (let p = 0; p < PN; p++) {
            if (pflag[p] || pcnt[p] < 2) continue;
            MU += pm[p];
            MX += pm[p] * (p % BW + 0.5);
            yTop = (p / BW) | 0; // p 递增，最后一个就是最高的一行
          }
          if (MU < 120) continue;
          // 上部压在这一段上的接触面
          let Cc = 0, Ct = 0, ca = 1e9, cb = -1e9;
          for (let a = ra; a <= rb; a++) {
            const p = row + BW + a;
            if (pflag[p] || pcnt[p] < 2) continue;
            Cc += Math.min(pcap[p], pcap[p - BW]);
            Ct += Math.min(ptn[p], ptn[p - BW]);
            if (a < ca) ca = a;
            if (a + 1 > cb) cb = a + 1;
          }
          const L = cb - ca;
          if (L < 1 || Cc <= 0) continue;
          const xc = MX / MU;
          let ac = (L * MU) / Cc; // 承压需要的宽度：支承边缘先被压碎这么宽
          if (ac > L) ac = L;
          const mr = Ct * L * 0.5;
          const dl = MU * (ca + 0.5 * ac - xc) - mr; // 往 −x 歪
          const dr = MU * (xc - (cb - 0.5 * ac)) - mr; // 往 +x 歪
          let d = dl > dr ? dl : dr, dir = dl > dr ? -1 : 1;
          // 细长比：支承宽度不到上部高度的 1/6，这么细的一条土自己就站不住（刀片状的残墙）
          const H = yTop - y;
          if (d <= 0 && H > SLENDER * L) { d = (MU * H) / L; dir = xc < 0.5 * (ca + cb) ? -1 : 1; }
          if (d > 0 && (!best || d > best.score)) {
            best = { score: d, y, ra, rb, dir, px: NOX + (dir < 0 ? ca + 0.5 * ac : cb - 0.5 * ac), py: Y0 + y + 1, U: pflag.slice() };
          }
        }
      }
      if (!best) return null;
      // 把这些立面像素对应的体素收集起来
      let t = 0;
      const Uf = best.U;
      for (let z = 0; z < BD; z++)
        for (let p = 0; p < PN; p++) {
          if (Uf[p] || pcnt[p] < 2) continue;
          const b = p + BWH * z;
          if (vflag[b] === 2) { vflag[b] = 3; vq[t++] = b; }
        }
      best.t = t;
      return best;
    }

    // 屋顶单元：底面上哪些位置下面有靠得住的支承
    const sup = kind === 'roof' ? new Uint8Array(BW * BD) : null;
    function refreshSupport(cu) {
      const cb = cu.cfg, bl = cu.below;
      if (!bl || cb.roofY !== Y0) { sup.fill(1); return; }
      for (let z = 0; z < BD; z++) {
        const q = X0 - cb.x0 + cb.w * (Z0 + z - cb.z0);
        for (let x = 0; x < BW; x++) sup[x + BW * z] = bl[q + x];
      }
    }

    // 返回这一次有没有东西脱落。phase：面内倾覆这一拍查哪几行
    U.analyze = function (out, phase, cu) {
      const n0 = out.length, info = S.info, st = U.st && A.statics.on ? U.st : null;
      if (!wall) {
        refreshSupport(cu);
        if (st) st.run(out);
        return out.length > n0;
      }
      scan();
      let tot = 0;
      for (let c = 0; c < NC; c++) tot += mass[c];
      U.total = tot;
      loosenCrumbs();

      // S1：从地面出发的连通域
      reach.fill(0);
      flood((push) => {
        for (let j = 0; j < CJ; j++)
          for (let i = 0; i < CI; i++) {
            const c = i + CI * CK * j;
            if (byA[c] > A_MIN) push(c);
          }
      }, reach, 1);
      comp.fill(0);
      for (let c = 0; c < NC; c++) {
        if (reach[c] || comp[c] || mass[c] <= M_MIN) continue;
        const n = flood((push) => push(c), comp, 1);
        const cells = Array.from(queue.subarray(0, n));
        const ex = extract(cells);
        if (ex) { ex.mode = 'free'; ex.why = 'detached'; out.push(ex); }
      }
      if (out.length > n0) { info.last = 'detached×' + (out.length - n0); if (U.st) U.st.interrupt(); return true; }

      strips();

      // S3：倾覆
      let top3 = null;
      for (let dir = 1; dir >= -1; dir -= 2) {
        for (let i = 0; i < CI; i++) {
          let bD = -1e9, bK = -1, bZ = 0;
          for (let k = 0; k <= kTop[i]; k++) {
            const s = i * CK + k, Wt = mSuf[s];
            if (Wt < 12 || cA[s] < A_GAP) continue;
            const bw = zHi[s] - zLo[s];
            if (bw < 0.5) continue;
            const zb = mzSuf[s] / Wt;
            const ze = dir > 0 ? zHi[s] : zLo[s];
            let wc = (Wt * bw) / Math.max(cC[s], 1e-3);
            if (wc > bw) wc = bw;
            const D = Wt * (dir * (zb - ze) + 0.5 * wc) - cT[s] * bw * 0.5;
            if (D > bD) { bD = D; bK = k; bZ = ze - dir * 0.5 * wc; } // 墙趾压碎后，转轴往里退半个承压宽度
          }
          D3[i] = bD; k3[i] = bK; ze3[i] = bZ;
        }
        const r = bestRun(D3, k3, capTwist);
        if (r && (!top3 || r.score > top3.score)) {
          let ws = 0, py = 0, pz = 0;
          for (let i = r.a; i <= r.b; i++) {
            const w = mSuf[i * CK + k3[i]];
            ws += w; py += w * (Y0 + k3[i] * CELL); pz += w * ze3[i];
          }
          top3 = { score: r.score, a: r.a, b: r.b, dir, kv: Int32Array.from(k3), py: py / ws, pz: pz / ws };
        }
      }
      info.s3 = top3 ? top3.score : 0;
      if (top3) {
        const t3 = markArch(top3.a, top3.b, top3.kv);
        const ex = t3 ? extractVoxels(t3, true) : null;
        if (ex) {
          hinge(ex, false, top3.pz, top3.py, top3.dir); ex.why = 'topple';
          out.push(ex);
          info.last = `topple ${top3.a}-${top3.b} dir${top3.dir}`;
          if (U.st) U.st.interrupt();
          return true;
        }
      }

      // S4：面内倾覆
      project();
      const lean = inPlane(phase);
      info.s4 = lean ? lean.score : 0;
      if (lean && lean.t > 0) {
        const ex = extractVoxels(lean.t);
        if (ex) {
          hinge(ex, true, lean.px, lean.py, lean.dir); ex.why = 'lean';
          out.push(ex);
          info.last = `lean y${lean.y} x${lean.ra}-${lean.rb} dir${lean.dir}`;
          if (U.st) U.st.interrupt();
          return true;
        }
      }

      // S2：压溃 / 悬空掉落
      for (let i = 0; i < CI; i++) {
        let Wc = 0, bE = -1e9, bK = -1, bH = 0;
        for (let k = kTop[i]; k >= 0; k--) {
          const s = i * CK + k;
          Wc += mRow[s];
          if (Wc < 3) continue;
          let E, h = 0;
          if (cA[s] < A_GAP) { E = Wc; h = 1; } else E = Wc - cC[s];
          if (E > bE) { bE = E; bK = k; bH = h; }
          if (h) Wc = 0;
        }
        E2[i] = bE; k2[i] = bK; h2[i] = bH;
      }
      const r2 = bestRun(E2, k2, capShear);
      info.s2 = r2 ? r2.score : 0;
      if (r2) {
        const t2 = markArch(r2.a, r2.b, k2);
        const ex = t2 ? extractVoxels(t2, true) : null;
        if (ex) {
          let hang = 0;
          for (let i = r2.a; i <= r2.b; i++) hang += h2[i];
          ex.mode = 'free';
          ex.why = hang * 2 > r2.b - r2.a + 1 ? 'span' : 'crush';
          out.push(ex);
          info.last = `${ex.why} ${r2.a}-${r2.b}`;
          if (U.st) U.st.interrupt();
          return true;
        }
      }
      // 上面这些分条判定只看得见沿墙长方向的失稳；墙厚方向的偏心、挂在墙面上的土块、薄檐交给三维受力求解
      if (st) st.run(out);
      return out.length > n0;
    };

    // 屋面草泥从哪一格开始（单元坐标，按列 x + BW·z；不在屋面上的列很大）：见 W.roof.floor。
    // 只给屋顶单元，statics 里这一格以上的泥块之间没有侧向连接
    let bed = null;
    if (cfg.bed && W.roof) {
      bed = new Int16Array(BW * BD);
      for (let z = 0; z < BD; z++) for (let x = 0; x < BW; x++) bed[x + BW * z] = Math.min(10000, W.roof.floor(X0 + x, Z0 + z) - Y0);
    }
    // 三维受力求解（statics.js）要用到的内部量
    U.I = {
      bed, bedCos: W.roof ? W.roof.cos : 1,
      unit: U, name: cfg.name, kind, swap, X0, Y0, Z0, BW, BH, BD, NOX, NOY, NOZ,
      den, wet, burn, loose, timber, mt, I0, SYi, SZi, cellOf, sup,
      toW, toL, wpos: () => [tx, ty, tz], resync, loosenB, hinge, WETK, M_MIN, A_MIN,
      timberK: cfg.timberK || null, noLat: cfg.noLat, joints: wall, lumpY: kind === 'roof', tileLoad: !!(cfg.tileLoad && !swap),
    };

    // 调试：每个竖条的安全裕度
    U.debugStrips = function () {
      const rows = [];
      for (let i = 0; i < CI; i++) rows.push({ i, top: kTop[i], E2: +E2[i].toFixed(0), k2: k2[i], D3: +D3[i].toFixed(0), k3: k3[i], p2: +pSuf[i * CK + Math.max(Math.min(k2[i], CK - 1), 0)].toFixed(0), p0: +pSuf[i * CK + 2].toFixed(0) });
      return rows;
    };

    init();
    return U;
  }

  // 按场景（world.js 给出的单元清单）建好各个单元
  S.init = function () {
    S.units.length = 0;
    S.conn = null;
    S.byName = {};
    for (const cfg of W.scene.units) {
      const u = mkUnit(cfg);
      S.byName[cfg.name] = u;
      if (cfg.kind === 'conn') S.conn = u;
      else { S.units.push(u); u.st = A.mkStatics(u.I); }
    }
    A.statics.attach(S.units);
  };

  S.reset = function () {
    S.info.tick = 0; S.info.last = ''; lastJob = 1; connT = 0; connEdits = W.edits;
    S.lazy = !!W.scene.lazy;
    if (S.conn) S.conn.dirty = true;
    for (const u of S.units) { u.dirty = true; u.last = 0; u.visits = 0; }
    A.statics.reset();
  };

  const hit = (a, b) => a.x1 >= b.x0 && a.x0 <= b.x1 && a.y1 >= b.y0 && a.y0 <= b.y1 && a.z1 >= b.z0 && a.z0 <= b.z1;
  // chg：这段时间里动过的范围；cut：其中实土变少了的范围（只有它会改变连通）
  S.notify = function (chg, cut) {
    if (chg && chg.x1 >= chg.x0) for (const u of S.units) if (hit(chg, u.watch)) u.dirty = true;
    if (cut && cut.x1 >= cut.x0 && S.conn && hit(cut, S.conn.watch)) S.conn.dirty = true;
  };

  // 返回本次需要脱落的碎块列表
  // full：不管有没有变化，所有单元都算一遍（开场、重置时用）
  S.analyze = function (full) {
    const out = [], info = S.info, conn = S.conn, lazy = S.lazy && !full;
    info.tick++;
    W.scanChanges();
    S.notify(W.changed, W.cut);
    W.resetBox(W.changed); W.resetBox(W.cut);
    // 惰性模式下一拍只干一样：要么查一遍全屋连通，要么算几个单元，两样轮着来（每拍的开销压在几毫秒以内）
    const pend = lazy && S.units.some((u) => u.dirty || (u.st && u.st.busy));
    // 落定的木头可能是搁在浮土堆上的。浮土后来滑走、被冲走不算"切掉了实心的东西"，上面的 notify 不会叫连通检查；
    // 所以场上有落定的木头、世界又动过的时候，隔一阵补查一遍，免得木头悬在半空
    if (lazy && W.fallenAny && W.edits !== connEdits && A.statics.now - connT > 1.5) conn.dirty = true;
    if (!lazy || (conn.dirty && !(pend && lastJob === 0))) {
      conn.dirty = false; lastJob = 0;
      connEdits = W.edits; connT = A.statics.now;
      conn.voxelPass(out);
      if (out.length) {
        info.last = 'detached×' + out.length;
        for (const ex of out) ex.unit = conn.name;
        for (const u of S.units) { u.dirty = true; if (u.st) u.st.interrupt(); }
        return out;
      }
      if (lazy) { A.statics.sync(); return out; }
    }
    lastJob = 1;
    // 有变化的、求解还没稳下来的单元先算；隔得最久没算的排前面
    const order = lazy ? S.units.slice().sort((a, b) => a.last - b.last) : S.units;
    const t0 = performance.now();
    let ran = 0, tot = 0;
    for (const u of order) {
      if (lazy && (!(u.dirty || (u.st && u.st.busy)) || (ran && (ran >= S.maxUnits || performance.now() - t0 > S.budget)))) continue;
      u.dirty = false; u.last = info.tick; u.visits++;
      u.gather();
      u.importFlags(conn);
      ran++;
      if (u.analyze(out, lazy ? u.visits : info.tick, conn)) {
        // 这一拍只处理这一处：别的单元下一拍照着新的形状重新来
        for (const ex of out) ex.unit = u.name;
        for (const v of S.units) { v.dirty = true; if (v !== u && v.st) v.st.interrupt(); }
        break;
      }
    }
    for (const u of S.units) tot += u.total;
    S.total = tot;
    A.statics.sync();
    return out;
  };
})(window.A);
