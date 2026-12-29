// Aeolian 侵蚀 demo —— 配置、噪声、数学工具
'use strict';
(function () {
  const A = (window.A = {});

  // 所有模拟都在"体素单位"下进行：1 体素 = 4 cm
  A.cfg = {
    VOX: 0.04,
    NX: 248, NY: 104, NZ: 200, // 9.92 m × 4.16 m × 8 m（民居的屋脊要这么高）
    GY: 4, // 地面厚度（体素），墙脚在 y = GY
    CELL: 4, // 结构分析单元 / 粗网格边长
    // 场景：house = 民居；wall / wallT = 原来那段单墙（及其转 90° 的版本），只在核对结构算法时用（?scene=wall）
    SCENE: (function () { try { return new URLSearchParams(location.search).get('scene') || 'house'; } catch (e) { return 'house'; } })(),
    // 单墙场景
    WX0: 26, WX1: 166, WH: 60, ZC: 64, HALF_BASE: 9.0, HALF_TOP: 7.0,
    // 窗洞与木过梁
    WIN_X0: 104, WIN_X1: 130, WIN_Y0: 26, WIN_Y1: 46,
    LINTEL_R: 2.7, LINTEL_BEAR: 9,
    G: 245, // 9.81 m/s² ÷ 0.04 m
    // 结构强度，单位是"自重体素高度"（1 单位 ≈ 0.75 kPa，ρ = 1900 kg/m³）
    FC: 300, // 抗压
    FT: 20, // 抗拉
    TAU: 11, // 等效抗剪（决定最大悬挑 / 跨度）
    CR: 2.5, // 相邻墙段对倾覆的约束
    // 三维受力求解（statics.js）用的
    CO: 30, // 黏聚力（纯剪）
    MU: 0.6, // 摩擦系数
    KB: 0.34, // 受弯时受拉区的折减（脆性材料不能按满拉算）
    GRAV: 1, // 重力倍数（目前只作用于三维受力求解，分条判定不受它影响）：调大 = 墙更容易塌
    ROUGH: 0.6, // 断口粗糙度：越大细碎的起伏越多
    FRAC_AMP: 0.7, // 断口起伏的幅度
  };

  // ---------- 随机与噪声 ----------
  A.mulberry = function (seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  function ihash(x, y, z) {
    let h = (Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f)) | 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }
  A.ihash = ihash;

  function vnoise(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let fx = x - xi, fy = y - yi, fz = z - zi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const a = ihash(xi, yi, zi), b = ihash(xi + 1, yi, zi);
    const c = ihash(xi, yi + 1, zi), d = ihash(xi + 1, yi + 1, zi);
    const e = ihash(xi, yi, zi + 1), f = ihash(xi + 1, yi, zi + 1);
    const g = ihash(xi, yi + 1, zi + 1), h = ihash(xi + 1, yi + 1, zi + 1);
    const ab = a + (b - a) * fx, cd = c + (d - c) * fx;
    const ef = e + (f - e) * fx, gh = g + (h - g) * fx;
    const abcd = ab + (cd - ab) * fy, efgh = ef + (gh - ef) * fy;
    return abcd + (efgh - abcd) * fz;
  }
  A.vnoise = vnoise;

  A.fbm = function (x, y, z, oct) {
    let s = 0, a = 0.5, n = 0;
    for (let i = 0; i < oct; i++) {
      s += a * vnoise(x, y, z);
      n += a;
      a *= 0.5;
      x = x * 2.03 + 11.7; y = y * 2.03 + 5.3; z = z * 2.03 + 8.1;
    }
    return s / n;
  };

  A.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  A.smooth = function (a, b, v) {
    let t = (v - a) / (b - a);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
  };

  // ---------- 矩阵（列主序，WebGPU 0..1 深度） ----------
  const M = (A.mat = {});
  M.perspective = function (out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = far / (near - far);
    out[11] = -1;
    out[14] = (near * far) / (near - far);
    return out;
  };
  M.lookAt = function (out, e, t, basis) {
    let zx = e[0] - t[0], zy = e[1] - t[1], zz = e[2] - t[2];
    let l = 1 / Math.hypot(zx, zy, zz);
    zx *= l; zy *= l; zz *= l;
    // x = up × z
    let xx = zz, xy = 0, xz = -zx;
    l = 1 / Math.hypot(xx, xy, xz);
    xx *= l; xz *= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * e[0] + xy * e[1] + xz * e[2]);
    out[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
    out[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
    out[15] = 1;
    if (basis) {
      basis.right[0] = xx; basis.right[1] = xy; basis.right[2] = xz;
      basis.up[0] = yx; basis.up[1] = yy; basis.up[2] = yz;
      basis.fwd[0] = -zx; basis.fwd[1] = -zy; basis.fwd[2] = -zz;
    }
    return out;
  };
  M.mul = function (out, a, b) {
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  };
})();
