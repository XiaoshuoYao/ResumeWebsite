// WGSL 着色器
(function (A) {
  'use strict';
  const SH = (A.shaders = {});

  // ---------------------------------------------------------------- 公共部分
  SH.common = /* wgsl */ `
diagnostic(off, derivative_uniformity);
struct U {
  camPos: vec4f,     // xyz, time
  camRight: vec4f,   // 已乘 tan(fov/2)*aspect
  camUp: vec4f,      // 已乘 tan(fov/2)
  camFwd: vec4f,
  viewProj: mat4x4f,
  sunDir: vec4f,
  sunCol: vec4f,
  dims: vec4f,       // NX NY NZ GY
  brush: vec4f,      // xyz, 半径
  brushCol: vec4f,   // rgb, 强度
  fireA: vec4f,      // xyz, 强度
  fireB: vec4f,
  misc: vec4f,       // resX resY frame debug
  wallA: vec4f,      // WX0 WX1 WTOP ZC
  wallB: vec4f,      // HALF_BASE HALF_TOP WH 画风(0 写实 / 1 卡通)
  wallC: vec4f,      // WIN_X0 WIN_X1 WIN_Y0 WIN_Y1
  sunVP: mat4x4f,    // 太阳方向的正交投影（坠落墙块的阴影图）
  sunP: vec4f,       // x 有没有墙块在落  y 一个纹素  z 深度偏移
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var vol0: texture_3d<f32>;   // r 密度 g 湿 b 灼 a 松散
@group(0) @binding(3) var vol1: texture_3d<f32>;   // r 温度 g 木（255 - 轴 - 4·类别） b 新露出来的土
@group(0) @binding(4) var coarse: texture_3d<f32>;
@group(0) @binding(5) var vol2: texture_3d<f32>;   // 开局快照：r 密度 g 深度/16
@group(0) @binding(6) var smap: texture_depth_2d;  // 坠落墙块从太阳看过去的深度
@group(0) @binding(7) var scmp: sampler_comparison;
@group(0) @binding(8) var vol3: texture_3d<f32>;   // 结构裂缝：rgb = 法线沿 x / y / z 的断面有多明显
@group(0) @binding(9) var vol4: texture_3d<f32>;   // 材料：r 砖 g 瓦 b 风化 a 灰缝掉了多少（1 = 落地的散砖，不画缝）

fn hash11(p: f32) -> f32 {
  var x = fract(p * 0.1031);
  x *= x + 33.33;
  x *= x + x;
  return fract(x);
}
fn hash31(p: vec3f) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.zyx + 31.32);
  return fract((q.x + q.y) * q.z);
}
fn hash33(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = mix(hash31(i), hash31(i + vec3f(1.0, 0.0, 0.0)), w.x);
  let b = mix(hash31(i + vec3f(0.0, 1.0, 0.0)), hash31(i + vec3f(1.0, 1.0, 0.0)), w.x);
  let c = mix(hash31(i + vec3f(0.0, 0.0, 1.0)), hash31(i + vec3f(1.0, 0.0, 1.0)), w.x);
  let d = mix(hash31(i + vec3f(0.0, 1.0, 1.0)), hash31(i + vec3f(1.0, 1.0, 1.0)), w.x);
  return mix(mix(a, b, w.y), mix(c, d, w.y), w.z);
}
fn fbm3(p: vec3f) -> f32 {
  return (vnoise(p) * 0.5 + vnoise(p * 2.03 + 11.7) * 0.25 + vnoise(p * 4.09 + 5.3) * 0.125) / 0.875;
}
fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

fn den(p: vec3f) -> f32 {
  return textureSampleLevel(vol0, samp, p / u.dims.xyz, 0.0).r;
}
fn occAt(p: vec3f) -> f32 {
  let c = clamp(vec3i(floor(p * 0.25)), vec3i(0), vec3i(u.dims.xyz * 0.25) - vec3i(1));
  return textureLoad(coarse, c, 0).r;
}
fn boxHit(ro: vec3f, ird: vec3f) -> vec2f {
  let t0 = (vec3f(0.0, u.dims.w, 0.0) - ro) * ird;
  let t1 = (u.dims.xyz - ro) * ird;
  let a = min(t0, t1);
  let b = max(t0, t1);
  return vec2f(max(max(a.x, a.y), a.z), min(min(b.x, b.y), b.z));
}
fn safeInv(d: vec3f) -> vec3f {
  let e = vec3f(1e-5);
  let s = select(vec3f(-1.0), vec3f(1.0), d >= vec3f(0.0));
  return 1.0 / (s * max(abs(d), e));
}
// 跳到当前粗单元的出口
fn cellSkip(p: vec3f, rd: vec3f, ird: vec3f) -> f32 {
  let c = floor(p * 0.25) * 4.0;
  let tb = (c + step(vec3f(0.0), rd) * 4.0 - p) * ird;
  return max(min(min(tb.x, tb.y), tb.z), 0.0) + 0.03;
}

// 主射线：返回命中 t（未命中为 -1）
fn marchVol(ro: vec3f, rd: vec3f, jit: f32) -> f32 {
  let ird = safeInv(rd);
  let bh = boxHit(ro, ird);
  let t0 = max(bh.x, 0.0);
  if (bh.y <= t0) { return -1.0; }
  var t = t0 + 0.02 + jit * 0.3;
  var prev = t;
  for (var i = 0; i < 420; i++) {
    if (t >= bh.y) { break; }
    let p = ro + rd * t;
    if (occAt(p) < 0.5) {
      t += cellSkip(p, rd, ird);
      prev = t;
      continue;
    }
    let d = den(p);
    if (d > 0.5) {
      var a = prev;
      var b = t;
      for (var k = 0; k < 5; k++) {
        let m = 0.5 * (a + b);
        if (den(ro + rd * m) > 0.5) { b = m; } else { a = m; }
      }
      return b;
    }
    prev = t;
    t += max(0.28, (0.5 - d) * 1.3);
  }
  return -1.0;
}

// 朝太阳的阴影射线
fn shadowRay(p0: vec3f, l: vec3f, jit: f32) -> f32 {
  let ird = safeInv(l);
  let bh = boxHit(p0, ird);
  let t0 = max(bh.x, 0.0);
  if (bh.y <= t0) { return 1.0; }
  var t = t0 + 0.3 + jit * 0.9;
  var sh = 1.0;
  for (var i = 0; i < 150; i++) {
    if (t >= bh.y || sh < 0.03) { break; }
    let p = p0 + l * t;
    if (occAt(p) < 0.5) {
      t += cellSkip(p, l, ird);
      continue;
    }
    let d = den(p);
    sh = min(sh, 1.0 - smoothstep(0.22, 0.58, d));
    t += 0.9;
  }
  return sh;
}

// 坠落墙块投在地面和墙上的影子：墙块不在墙体的体积贴图里，阴影射线打不到，另查一张阴影图
fn fragShadow(p: vec3f, spread: f32, jit: f32) -> f32 {
  if (u.sunP.x < 0.5) { return 1.0; }
  let c = u.sunVP * vec4f(p, 1.0);
  let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) { return 1.0; }
  let zr = clamp(c.z, 0.0, 1.0) - u.sunP.z;
  let a = jit * 6.2832;
  let r = vec2f(cos(a), sin(a)) * spread * u.sunP.y;
  let q = vec2f(-r.y, r.x);
  var s = textureSampleCompareLevel(smap, scmp, uv + r, zr);
  s += textureSampleCompareLevel(smap, scmp, uv - r, zr);
  s += textureSampleCompareLevel(smap, scmp, uv + q, zr);
  s += textureSampleCompareLevel(smap, scmp, uv - q, zr);
  return s * 0.25;
}

fn volNormal(p: vec3f) -> vec3f {
  let e = 0.9;
  let g = vec3f(
    den(p + vec3f(e, 0.0, 0.0)) - den(p - vec3f(e, 0.0, 0.0)),
    den(p + vec3f(0.0, e, 0.0)) - den(p - vec3f(0.0, e, 0.0)),
    den(p + vec3f(0.0, 0.0, e)) - den(p - vec3f(0.0, 0.0, e)));
  let l = length(g);
  if (l < 1e-4) { return vec3f(0.0, 1.0, 0.0); }
  return -g / l;
}

// 法线 + 曲率（凸棱为负、凹缝为正），六个采样两用
fn volNormalCurv(p: vec3f) -> vec4f {
  let e = 0.9;
  let ax = den(p + vec3f(e, 0.0, 0.0));
  let bx = den(p - vec3f(e, 0.0, 0.0));
  let ay = den(p + vec3f(0.0, e, 0.0));
  let by = den(p - vec3f(0.0, e, 0.0));
  let az = den(p + vec3f(0.0, 0.0, e));
  let bz = den(p - vec3f(0.0, 0.0, e));
  let g = vec3f(ax - bx, ay - by, az - bz);
  let l = length(g);
  if (l < 1e-4) { return vec4f(0.0, 1.0, 0.0, 0.0); }
  return vec4f(-g / l, 2.0 * (ax + bx + ay + by + az + bz - 3.0) / (e * l));
}

fn volAO(p: vec3f, n: vec3f) -> f32 {
  var tx = normalize(cross(n, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9)));
  let ty = cross(n, tx);
  var o = 0.0;
  o += den(p + n * 1.6) * 0.55;
  o += den(p + n * 3.4) * 0.55;
  o += den(p + n * 7.0) * 0.45;
  o += den(p + n * 3.0 + tx * 3.2) * 0.5;
  o += den(p + n * 3.0 - tx * 3.2) * 0.5;
  o += den(p + n * 3.0 + ty * 3.2) * 0.5;
  o += den(p + n * 3.0 - ty * 3.2) * 0.5;
  o += den(p + n * 6.0 + tx * 8.0) * 0.3;
  o += den(p + n * 6.0 - tx * 8.0) * 0.3;
  o += den(p + n * 6.0 + ty * 8.0) * 0.3;
  o += den(p + n * 6.0 - ty * 8.0) * 0.3;
  return clamp(1.0 - o * 0.42, 0.0, 1.0);
}

// ------------------------------------------------ 材质
struct Surf {
  albedo: vec3f,
  n: vec3f,
  gloss: f32,
  spec: f32,
  emis: vec3f,
};

// 最近特征点：xyz = 指向它的向量, w = id
fn cellNear(p: vec3f) -> vec4f {
  let i = floor(p);
  let f = fract(p);
  var best = vec4f(0.0);
  var md = 9.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let g = vec3f(f32(x), f32(y), f32(z));
        let r = g + hash33(i + g) - f;
        let d = dot(r, r);
        if (d < md) { md = d; best = vec4f(r, hash31(i + g + 3.7)); }
      }
    }
  }
  return best;
}

// 烟熏（world.js 的 soot，只管显示）折成"灼"的刻度：最多到熏黑那一档 —— 烧结（0.45 以上）得真烤过才有。
// 乘一层竖向拉长的噪声：烟痕的边是一绺一绺的，不是光滑的等值线
fn sootBurn(b: f32, s: f32, p: vec3f) -> f32 {
  if (s < 0.004) { return b; }
  let m = 0.7 + 0.6 * vnoise(p * vec3f(0.21, 0.07, 0.21) + 31.0);
  return max(b, 0.3 * s * m);
}

// 木纹顺着哪根轴（0 x / 1 y / 2 z）：木材字节 = 255 - 轴 - 4·类别
fn grainOf(b: f32) -> i32 {
  if (b < 0.94) { return -1; }
  return i32(round(255.0 - b * 255.0)) % 4;
}
fn grainAxis(q: vec3f, n: vec3f) -> i32 {
  let hi = vec3i(u.dims.xyz) - vec3i(1);
  var g = grainOf(textureLoad(vol1, clamp(vec3i(floor(q)), vec3i(0), hi), 0).g);
  if (g < 0) { g = grainOf(textureLoad(vol1, clamp(vec3i(floor(q - n * 1.3)), vec3i(0), hi), 0).g); }
  return max(g, 0);
}
// 把坐标换成"顺纹 / 横纹 / 横纹"（换回去也是同一个对调）
fn grainCoord(rp: vec3f, ax: i32) -> vec3f {
  if (ax == 1) { return rp.yxz; }
  if (ax == 2) { return rp.zyx; }
  return rp;
}

// ---- 木头的风化（world.js 的 age，只管显示）。两种画风共用的几样花纹，gp = grainCoord 换过的坐标（x 顺纹）
// 风化程度：体积里 age 只记在木头体素上，线性插值会被旁边的空气、土冲淡，除以同一处的"木头占比"找回来
fn woodAgeOf(a: f32, tw: f32) -> f32 { return clamp(a / max(tw, 0.25), 0.0, 1.0); }
// 顺纹拉长的条痕：同一面上发灰不是一下子整片变，是一绺一绺顺着纹理爬过去
fn woodStreak(gp: vec3f) -> f32 { return vnoise(vec3f(gp.x * 0.045, gp.y * 0.55, gp.z * 0.55) + 17.0); }
// 横纹方向的木纹坐标（和卡通画风的木纹线是同一套）：fract 的两头是晚材（硬，磨不掉的棱），中间是早材（软，风沙先磨掉的槽）
fn woodRing(gp: vec3f) -> f32 { return gp.y * 1.1 + gp.z * 0.7 + 0.8 * vnoise(vec3f(gp.x * 0.07, gp.y * 0.9, gp.z * 0.9)); }
// 顺纹的细裂：这个值的 0.5 等值线就是裂缝，woodCheckOn 挑出其中一部分（不是满面都是）
fn woodCheck(gp: vec3f) -> f32 { return vnoise(vec3f(gp.x * 0.05, gp.y * 1.4, gp.z * 1.4) + 41.0); }
fn woodCheckOn(gp: vec3f) -> f32 { return vnoise(vec3f(gp.x * 0.09, gp.y * 0.6, gp.z * 0.6) + 63.0); }
// 水渍：顺纹拉长的一块块斑；朝上的面（存水）、端头（吸水）、底面（滴水）上多
fn woodBlot(gp: vec3f) -> f32 { return fbm3(vec3f(gp.x * 0.05, gp.y * 0.3, gp.z * 0.3) + 5.0); }
fn woodWetSide(n: vec3f, ax: i32) -> f32 {
  let e = abs(select(select(n.x, n.y, ax == 1), n.z, ax == 2));
  return clamp(0.2 + 0.8 * max(max(n.y, 0.0), smoothstep(0.55, 0.85, e)) + 0.35 * max(-n.y, 0.0), 0.0, 1.0);
}

// 头顶看不看得见天：朝上打两条线（一条顺着法线斜出去，一条几乎直上）。屋里的环境光靠它暗下来
fn skyRay(p0: vec3f, d: vec3f) -> f32 {
  let ird = safeInv(d);
  let bh = boxHit(p0, ird);
  var t = max(bh.x, 0.0) + 0.4;
  for (var i = 0; i < 56; i++) {
    if (t >= bh.y) { break; }
    let p = p0 + d * t;
    if (occAt(p) < 0.5) {
      t += cellSkip(p, d, ird);
      continue;
    }
    if (den(p) > 0.5) { return 0.0; }
    t += 1.1;
  }
  return 1.0;
}
fn skyVis(p: vec3f, n: vec3f) -> f32 {
  let p0 = p + n * 2.2;
  let a = skyRay(p0, normalize(vec3f(n.x, max(n.y, 0.0) + 0.6, n.z)));
  let b = skyRay(p0, normalize(vec3f(n.x * 0.3, 1.0, n.z * 0.3)));
  return 0.5 * (a + b);
}
// 体素表面、坠落块用的这三样还要算上铺着的瓦（瓦是实体，不在体积贴图里；见 tiles.js 的 coverWGSL）。
// 瓦自己的着色不用这三样（瓦面就在那张面附近，会把自己挡住）
fn shadowRayR(p0: vec3f, l: vec3f, jit: f32) -> f32 {
  return shadowRay(p0, l, jit) * roofOpen(p0, l);
}
fn skyVisR(p: vec3f, n: vec3f) -> f32 {
  let p0 = p + n * 2.2;
  let da = normalize(vec3f(n.x, max(n.y, 0.0) + 0.6, n.z));
  let db = normalize(vec3f(n.x * 0.3, 1.0, n.z * 0.3));
  return 0.5 * (skyRay(p0, da) * roofOpen(p0, da) + skyRay(p0, db) * roofOpen(p0, db));
}
fn volAOR(p: vec3f, n: vec3f) -> f32 {
  var tx = normalize(cross(n, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9)));
  let ty = cross(n, tx);
  var o = 0.0;
  o += max(den(p + n * 1.6), roofIn(p + n * 1.6)) * 0.55;
  o += max(den(p + n * 3.4), roofIn(p + n * 3.4)) * 0.55;
  o += max(den(p + n * 7.0), roofIn(p + n * 7.0)) * 0.45;
  o += max(den(p + n * 3.0 + tx * 3.2), roofIn(p + n * 3.0 + tx * 3.2)) * 0.5;
  o += max(den(p + n * 3.0 - tx * 3.2), roofIn(p + n * 3.0 - tx * 3.2)) * 0.5;
  o += max(den(p + n * 3.0 + ty * 3.2), roofIn(p + n * 3.0 + ty * 3.2)) * 0.5;
  o += max(den(p + n * 3.0 - ty * 3.2), roofIn(p + n * 3.0 - ty * 3.2)) * 0.5;
  o += max(den(p + n * 6.0 + tx * 8.0), roofIn(p + n * 6.0 + tx * 8.0)) * 0.3;
  o += max(den(p + n * 6.0 - tx * 8.0), roofIn(p + n * 6.0 - tx * 8.0)) * 0.3;
  o += max(den(p + n * 6.0 + ty * 8.0), roofIn(p + n * 6.0 + ty * 8.0)) * 0.3;
  o += max(den(p + n * 6.0 - ty * 8.0), roofIn(p + n * 6.0 - ty * 8.0)) * 0.3;
  return clamp(1.0 - o * 0.42, 0.0, 1.0);
}

// 结构裂缝：受力求解里断开的块间面，在墙面上画成一条细线。
// n = 表面的几何法线，pxw = 一个像素在这里有多大（体素）。返回线的覆盖度 0..1
fn crackLine(rp: vec3f, n: vec3f, pxw: f32) -> f32 {
  let m = textureSampleLevel(vol3, samp, rp / u.dims.xyz, 0.0).rgb;
  if (max(m.x, max(m.y, m.z)) < 0.03 || pxw > 1.4) { return 0.0; }
  // 扭一扭，线才不笔直（最多偏一格左右，还在遮罩范围里）
  let wa = vec3f(vnoise(rp * 0.21 + 31.0), vnoise(rp * 0.21 + 57.0), vnoise(rp * 0.21 + 83.0)) - 0.5;
  let wb = vec3f(vnoise(rp * 0.83 + 11.0), vnoise(rp * 0.83 + 37.0), vnoise(rp * 0.83 + 63.0)) - 0.5;
  let q = rp - CRK0 + wa * 2.0 + wb * 0.55;
  var d = abs(fract(q / CRKB + 0.5) - 0.5) * CRKB;    // 到最近一个块边界面的距离
  // 水平的裂缝顺着离它最近的那道夯层缝走（那里本来就是弱面），再带一点上下的锯齿
  let yr = rp.y - u.dims.w;
  let wv = (vnoise(vec3f(rp.x * 0.06, rp.z * 0.06, 1.7)) - 0.5) * 0.6;
  let pl = round((rp.y - CRK0.y) / CRKB) * CRKB + CRK0.y - u.dims.w;
  let seam = round((pl + wv) / 3.0) * 3.0 - wv;
  d.y = abs(yr - seam + wb.y * 0.9 + wa.y * 0.5);
  // 表面和断面平行的地方（侧壁、墙顶）不该涂成一片：线宽按夹角收窄，快平行时淡掉
  let tg = sqrt(max(vec3f(1.0) - n * n, vec3f(0.0)));
  let hw = max(mix(vec3f(0.05), vec3f(0.21), smoothstep(vec3f(0.25), vec3f(1.0), m)), vec3f(pxw * 0.62)) * tg;
  let aa = max(pxw * 0.75, 0.05) * tg + vec3f(1e-4);
  // 遮罩越弱线越淡：断开的面画实线，只是被压软的画发丝细纹
  let al = smoothstep(vec3f(0.04), vec3f(0.22), m) * mix(vec3f(0.5), vec3f(1.0), smoothstep(vec3f(0.3), vec3f(0.6), m));
  let l = (vec3f(1.0) - smoothstep(hw, hw + aa, d)) * al * smoothstep(vec3f(0.2), vec3f(0.45), tg);
  return max(l.x, max(l.y, l.z)) * (1.0 - smoothstep(0.7, 1.4, pxw));
}

fn bumpH(p: vec3f) -> f32 {
  return vnoise(p * 0.55) * 0.9 + vnoise(p * 1.9) * 0.5 + vnoise(p * 5.3) * 0.2;
}

// ed = 这里比当年的墙面蚀进去多深（体素），fr = 这片断面是不是刚露出来（1 → 0，随时间褪掉），gax = 木纹的轴
// bm = 这里是砖的程度（0..1），bs = 砖缝（见 brickAt）；tm = 这里是瓦的程度，ts = 瓦面（见 tileAt）
// agev = 木头的风化（0..1，已经按木头占比找回来了，见 woodAgeOf）
fn earthSurf(rp: vec3f, n0: vec3f, wetv: f32, burnv: f32, loosev: f32, timberv: f32, tempv: f32, lod: f32, ed: f32, fr: f32, gax: i32, bm: f32, bs: BrickS, tm: f32, ts: TileS, agev: f32) -> Surf {
  var s: Surf;
  let yr = rp.y - u.dims.w;
  // pat：当年的墙皮（板缝、抹平的面只有它有）。patC：颜色上"风化到和墙皮差不多"的程度 ——
  // 断面刚露出来时是潮的生土色，晾一阵子就和外面的墙皮接近了，只剩质地（石子、粗糙）不一样
  let pat = (1.0 - smoothstep(0.5, 3.2, ed)) * (1.0 - loosev);
  let patC = max(pat, 0.84 * (1.0 - fr) * (1.0 - loosev));

  // ---- 夯层
  let wv = (vnoise(vec3f(rp.x * 0.06, rp.z * 0.06, 1.7)) - 0.5) * 0.6;
  let ly = (yr + wv) / 3.0;
  let li = floor(ly);
  let lf = ly - li;
  let r1 = hash11(li * 1.371 + 2.1);
  let r2 = hash11(li * 2.713 + 9.4);
  var col = mix(vec3f(0.43, 0.285, 0.15), vec3f(0.54, 0.385, 0.215), 0.2 + 0.6 * r1);
  col = mix(col, vec3f(0.36, 0.24, 0.135), smoothstep(0.72, 1.0, r2) * 0.4);
  col *= mix(0.93, 1.03, smoothstep(0.0, 0.75, lf));
  let cbreak = 0.25 + 0.75 * smoothstep(0.32, 0.68, vnoise(vec3f(rp.x * 0.11, li * 3.71, rp.z * 0.11)));
  let crease = smoothstep(0.13, 0.0, min(lf, 1.0 - lf)) * (1.0 - loosev) * cbreak;
  col *= 1.0 - 0.2 * crease;
  // 版筑模板的接缝
  let cy = fract(yr / 9.0);
  let board = smoothstep(0.04, 0.0, min(cy, 1.0 - cy)) * pat;
  col *= 1.0 - 0.2 * board;

  // ---- 斑驳与颗粒
  let m1 = fbm3(rp * 0.07 + 3.1);
  let m2 = fbm3(rp * 0.31 + 11.0);
  let gr = vnoise(rp * 2.7);
  col *= 0.76 + 0.48 * m1;
  col *= mix(vec3f(0.95, 1.0, 1.05), vec3f(1.08, 0.98, 0.86), m2);
  col *= mix(1.0, 0.86 + 0.28 * gr, 1.0 - lod);

  // ---- 骨料（小石子）
  let pb = cellNear(rp * 0.62);
  let pd = length(pb.xyz);
  let prad = 0.13 + 0.2 * fract(pb.w * 7.31);
  let pebOn = step(pb.w, 0.34 + 0.3 * (1.0 - smoothstep(0.0, 0.6, lf)));
  let pm = (1.0 - smoothstep(prad * 0.7, prad, pd)) * pebOn * (1.0 - pat * 0.65) * (1.0 - lod);
  let pcol = mix(vec3f(0.30, 0.285, 0.26), vec3f(0.60, 0.56, 0.49), fract(pb.w * 13.7));
  col = mix(col, pcol, pm * 0.85);

  // ---- 风化的墙皮：发灰发白、雨痕、返潮、泛碱
  let lum = dot(col, vec3f(0.3, 0.5, 0.2));
  var skin = mix(col, vec3f(lum) * vec3f(1.10, 1.0, 0.86), 0.22) * 1.04;
  let st = fbm3(vec3f(rp.x * 0.45, rp.y * 0.035, rp.z * 0.45));
  skin *= 1.0 - 0.32 * smoothstep(0.5, 0.75, st) * smoothstep(0.0, 30.0, yr);
  let damp = smoothstep(15.0, 2.0, yr + (m1 - 0.5) * 12.0);
  skin *= 1.0 - 0.3 * damp;
  let salt = smoothstep(0.5, 0.78, fbm3(rp * vec3f(0.25, 0.6, 0.25) + 40.0)) * smoothstep(4.0, 11.0, yr) * smoothstep(26.0, 13.0, yr);
  skin = mix(skin, vec3f(0.70, 0.66, 0.58), salt * 0.5);
  col = mix(col * 0.92, skin, patC);
  // 刚露出来的土带着潮气：深一些、颜色浓一些
  let moist = fr * (1.0 - pat);
  col *= mix(1.0, 0.72, moist);
  col = max(mix(vec3f(dot(col, vec3f(0.33))), col, 1.0 + 0.25 * moist), vec3f(0.0));

  // ---- 青砖：灰蓝的砖面，块块深浅略有不同，泥灰缝发白；缝掏进去以后是一道暗槽
  if (bm > 0.001) {
    var kc = mix(BRK_RA, BRK_RB, bs.tone) * (0.86 + 0.28 * fbm3(rp * 0.9 + 7.0));
    kc *= mix(1.0, 0.9 + 0.2 * gr, 1.0 - lod);
    kc = mix(kc, kc * vec3f(0.92, 0.9, 0.86), smoothstep(0.55, 0.8, fbm3(rp * 0.23 + 21.0)) * 0.6);   // 泛黄的旧斑
    let mc = BRK_RM * (0.9 + 0.2 * m2);
    kc = mix(kc, mc * mix(1.0, 0.28, smoothstep(0.0, 1.0, bs.deep / max(bs.jm, 1e-3))), bs.jm);
    // 断面上残留的泥灰：土色，往砖色里掺一半（对比很低）
    kc = mix(kc, mix(kc, vec3f(0.36, 0.27, 0.17) * (0.9 + 0.2 * m2), 0.55), bs.mud);
    // 摔断的新茬：砖芯，没晒过、没旧斑，比砖皮浅一点、偏冷一点；细细的气孔（暗点）和几粒发白的砂
    if (bs.fr > 0.5) {
      var fc = mix(BRK_FR, BRK_FR * vec3f(1.04, 0.98, 0.93), bs.tone) * (0.9 + 0.2 * vnoise(rp * 3.3 + 2.0));
      let pc = cellNear(rp * 2.6);
      let pore = 1.0 - smoothstep(0.1, 0.2, length(pc.xyz));
      fc *= 1.0 - 0.55 * pore * step(pc.w, 0.45) * (1.0 - lod);
      let gc = cellNear(rp * 1.7 + 9.0);
      fc = mix(fc, vec3f(0.42, 0.42, 0.40), (1.0 - smoothstep(0.08, 0.16, length(gc.xyz))) * step(gc.w, 0.25) * (1.0 - lod));
      kc = fc;
    }
    col = mix(col, kc, bm);
  }

  // ---- 小青瓦：灰蓝偏暗，块块深浅略有不同，合瓦比仰瓦亮一点；压缝、瓦头的影子是暗的
  if (tm > 0.001) {
    var tc = mix(TIL_RB, TIL_RA, ts.cv) * (0.93 + 0.14 * ts.tone) * (0.88 + 0.24 * fbm3(rp * 0.7 + 13.0));
    tc *= mix(1.0, 0.92 + 0.16 * gr, 1.0 - lod);
    tc = mix(tc, tc * vec3f(0.95, 0.97, 0.92), smoothstep(0.55, 0.8, fbm3(rp * 0.19 + 31.0)) * 0.5);   // 青苔、旧斑
    tc *= 1.0 - 0.45 * ts.lip;
    tc = mix(tc, TIL_RM, ts.ink * 0.8);
    col = mix(col, tc, tm);
  }

  // ---- 松散土 / 碎块
  let lcl = cellNear(rp * 0.42);
  let lcol = mix(vec3f(0.43, 0.31, 0.185), vec3f(0.58, 0.44, 0.27), fbm3(rp * 0.4 + 17.0)) * (0.82 + 0.3 * fract(lcl.w * 5.3));
  col = mix(col, lcol * (0.9 + 0.2 * gr), loosev);

  // ---- 木材
  let gp = grainCoord(rp, gax);
  let ring = fbm3(vec3f(gp.x * 0.11, gp.y * 1.7, gp.z * 1.7));
  var tcol = mix(vec3f(0.13, 0.078, 0.042), vec3f(0.29, 0.185, 0.10), ring);
  tcol *= 0.78 + 0.44 * vnoise(vec3f(gp.x * 0.45, gp.y * 6.0, gp.z * 6.0));
  // 风化：晒、吹得发灰发白（顺纹一绺一绺地灰过去），早材磨掉、晚材起棱，顺纹细裂；泡过水的地方一块块发暗，干了也还在。
  // 和烟熏、炭化分开：那是近黑的，水渍是暗灰褐；炭化放在后面，烧过的照旧是炭
  var wdn = vec3f(0.0);
  if (agev > 0.004 && timberv > 0.01) {
    let g = smoothstep(0.06, 0.64, agev + (woodStreak(gp) - 0.5) * 0.35);
    let silver = vec3f(0.33, 0.315, 0.29) * (0.74 + 0.5 * ring);
    tcol = mix(tcol, silver, g * 0.92);
    let gq = woodRing(gp);
    let fq = fract(gq) - 0.5;
    let groove = 1.0 - smoothstep(0.08, 0.3, abs(fq));       // 早材那条槽
    tcol *= 1.0 - 0.38 * groove * g;
    // 起棱：槽两边的斜面（横纹方向的法线扰动，换回世界坐标）
    let gg = grainCoord(vec3f(0.0, 1.1, 0.7), gax);
    wdn = -normalize(gg - n0 * dot(gg, n0) + vec3f(1e-4)) * sign(fq) * groove * 0.55 * g * (1.0 - lod);
    // 细裂
    let ck = (1.0 - smoothstep(0.0, 0.028, abs(woodCheck(gp) - 0.5))) * smoothstep(0.56, 0.64, woodCheckOn(gp));
    tcol *= 1.0 - 0.7 * ck * smoothstep(0.36, 0.62, agev) * (1.0 - lod);
    // 水渍：风化值过了风能吹到的上限（0.66，见 tools.js 的 AGE_WIND_MAX）才有，光被风吹的木头只发灰
    let stn = smoothstep(0.52, 0.66, woodBlot(gp) * 0.75 + woodWetSide(n0, gax) * 0.32) * smoothstep(0.68, 0.86, agev);
    tcol = mix(tcol, vec3f(0.105, 0.092, 0.078) * (0.85 + 0.3 * ring), stn * 0.7);
  }
  col = mix(col, tcol, timberv);

  // ---- 火：先熏黑，再烧成砖红；木头炭化
  let soot = smoothstep(0.02, 0.28, burnv) * (1.0 - smoothstep(0.45, 0.85, burnv) * (1.0 - timberv));
  let baked = smoothstep(0.45, 0.95, burnv) * (1.0 - timberv);
  col = mix(col, col * 0.1 + vec3f(0.010, 0.009, 0.008), soot * 0.93);
  let bcol = mix(vec3f(0.47, 0.18, 0.085), vec3f(0.62, 0.30, 0.15), m2) * (0.82 + 0.36 * gr);
  col = mix(col, bcol, baked);
  let ck = smoothstep(0.035, 0.0, abs(fbm3(rp * 0.38 + 70.0) - 0.5));
  col *= 1.0 - 0.65 * ck * max(baked, soot * 0.4);

  // ---- 水：变深、变润
  let wv2 = smoothstep(0.03, 0.65, wetv);
  col *= mix(1.0, 0.44, wv2);
  let wl = dot(col, vec3f(0.33));
  col = max(mix(vec3f(wl), col, 1.0 + 0.3 * wv2), vec3f(0.0));

  // ---- 法线扰动
  var n = n0;
  if (lod < 0.98) {
    let e = 0.33;
    let h0 = bumpH(rp);
    var gb = vec3f(bumpH(rp + vec3f(e, 0.0, 0.0)), bumpH(rp + vec3f(0.0, e, 0.0)), bumpH(rp + vec3f(0.0, 0.0, e))) - h0;
    gb = gb / e;
    gb -= n0 * dot(gb, n0);
    let nb = 1.0 - max(bm, tm) * (1.0 - loosev);   // 砖面、瓦面平整：夯土那套起伏、夯层的棱、石子都不要
    let amp = mix(mix(0.62, 0.38, pat), 0.85, loosev) * (1.0 - 0.6 * wv2) * (1.0 - lod) * mix(0.25, 1.0, nb);
    n = n0 - gb * amp;
    n.y += select(crease, -crease, lf < 0.5) * 0.3 * (1.0 - lod) * nb;
    n -= normalize(pb.xyz + vec3f(1e-4)) * pm * 0.7 * nb;
    n += bs.dn * bm * (1.0 - loosev) * (1.0 - lod);
    n += ts.dn * tm * (1.0 - lod);
    n += wdn * timberv;
    n -= normalize(lcl.xyz + vec3f(1e-4)) * (1.0 - smoothstep(0.2, 0.75, length(lcl.xyz))) * loosev * 0.55 * (1.0 - lod);
    n = normalize(n);
  }
  s.n = n;
  s.albedo = col;
  s.gloss = wv2 * 0.8;
  s.spec = 0.015 + 0.24 * wv2;

  // ---- 高温自发光
  let fl = 0.7 + 0.6 * vnoise(rp * 0.9 + vec3f(0.0, u.camPos.w * 2.3, 0.0));
  let hot = smoothstep(0.42, 1.0, tempv);
  var em = vec3f(2.6, 0.5, 0.05) * hot * hot * 2.2 * fl;
  em += timberv * smoothstep(0.3, 0.75, tempv) * vec3f(4.0, 1.0, 0.1) * fl * (0.3 + 0.7 * vnoise(rp * 1.7 - vec3f(0.0, u.camPos.w * 3.1, 0.0)));
  s.emis = em;
  return s;
}

fn groundSurf(p: vec3f, wetv: f32, lod: f32) -> Surf {
  var s: Surf;
  let q = vec3f(p.x, 13.7, p.z);
  let m1 = fbm3(q * 0.021 + 5.0);
  let m2 = fbm3(q * 0.16 + 9.0);
  let gr = vnoise(q * 2.3);
  var col = mix(vec3f(0.33, 0.24, 0.145), vec3f(0.47, 0.36, 0.225), m1);
  col *= 0.80 + 0.4 * m2;
  col *= mix(1.0, 0.86 + 0.28 * gr, 1.0 - lod);
  let pb = cellNear(q * 0.5 + vec3f(0.0, 0.5, 0.0));
  let pd = length(pb.xyz);
  let prad = 0.1 + 0.22 * fract(pb.w * 7.31);
  let pm = (1.0 - smoothstep(prad * 0.7, prad, pd)) * step(pb.w, 0.3) * (1.0 - lod);
  col = mix(col, mix(vec3f(0.28, 0.265, 0.24), vec3f(0.62, 0.58, 0.5), fract(pb.w * 13.7)), pm * 0.9);
  let wv2 = smoothstep(0.03, 0.6, wetv);
  col *= mix(1.0, 0.38, wv2);
  var n = vec3f(0.0, 1.0, 0.0);
  if (lod < 0.98) {
    let e = 0.4;
    let h0 = bumpH(q);
    let gx = (bumpH(q + vec3f(e, 0.0, 0.0)) - h0) / e;
    let gz = (bumpH(q + vec3f(0.0, 0.0, e)) - h0) / e;
    let amp = 0.34 * (1.0 - lod) * (1.0 - 0.7 * wv2);
    n = normalize(vec3f(-gx * amp, 1.0, -gz * amp) - vec3f(pb.x, 0.0, pb.z) * pm * 1.6);
  }
  s.n = n;
  s.albedo = col;
  s.gloss = wv2 * 0.85;
  s.spec = 0.015 + 0.3 * wv2;
  s.emis = vec3f(0.0);
  return s;
}

// ------------------------------------------------ 天空与光照
const SKY_ZEN = vec3f(0.15, 0.29, 0.62);
const SKY_HOR = vec3f(0.70, 0.74, 0.78);
const SKY_DUST = vec3f(0.74, 0.68, 0.59);

fn skyCol(rd: vec3f) -> vec3f {
  let L = u.sunDir.xyz;
  let h = max(rd.y, 0.0);
  var c = mix(SKY_HOR, SKY_ZEN, pow(h, 0.45));
  c = mix(c, SKY_DUST, exp(-h * 14.0) * 0.75);
  let sd = max(dot(rd, L), 0.0);
  c += vec3f(1.0, 0.72, 0.42) * pow(sd, 6.0) * 0.28;
  c += vec3f(1.0, 0.86, 0.66) * pow(sd, 64.0) * 0.6;
  c += vec3f(1.0, 0.93, 0.80) * smoothstep(0.9994, 0.9998, sd) * 40.0;
  // 远山
  let az = atan2(rd.z, rd.x);
  let hill = 0.012 + 0.05 * fbm3(vec3f(az * 2.2, 0.3, 1.1)) + 0.018 * vnoise(vec3f(az * 11.0, 2.0, 0.0));
  let hm = smoothstep(hill + 0.004, hill - 0.004, rd.y);
  c = mix(c, mix(vec3f(0.36, 0.32, 0.29), SKY_DUST, 0.5), hm);
  return c;
}

fn fogMix(col: vec3f, dist: f32, rd: vec3f) -> vec3f {
  let f = 1.0 - exp(-dist / 3000.0);
  let fc = mix(SKY_DUST, vec3f(1.0, 0.8, 0.55), pow(max(dot(rd, u.sunDir.xyz), 0.0), 4.0) * 0.35);
  return mix(col, fc, f);
}

fn fireLit(pos: vec3f, n: vec3f, f: vec4f) -> vec3f {
  if (f.w <= 0.001) { return vec3f(0.0); }
  let d = f.xyz - pos;
  let r2 = dot(d, d);
  let ndl = max(dot(n, d * inverseSqrt(r2 + 1e-4)), 0.0) * 0.8 + 0.2;
  return vec3f(1.0, 0.42, 0.11) * f.w * ndl * 110.0 / (r2 + 60.0);
}

fn shade(pos: vec3f, s: Surf, V: vec3f, sh: f32, ao: f32) -> vec3f {
  let L = u.sunDir.xyz;
  let ndl = max(dot(s.n, L), 0.0);
  let sun = u.sunCol.rgb * ndl * sh;
  let skyA = vec3f(0.34, 0.46, 0.68) * 0.82;
  let gndA = vec3f(0.44, 0.34, 0.22) * 0.62;
  let amb = mix(gndA, skyA, s.n.y * 0.5 + 0.5) * ao;
  var col = s.albedo * (sun + amb);
  col += s.albedo * (fireLit(pos, s.n, u.fireA) + fireLit(pos, s.n, u.fireB)) * (0.35 + 0.65 * ao);
  // 高光：干土几乎没有，湿土有一层水光
  let H = normalize(L + V);
  let sp = mix(10.0, 260.0, s.gloss);
  col += u.sunCol.rgb * sh * ndl * pow(max(dot(s.n, H), 0.0), sp) * s.spec * (sp + 8.0) * 0.04;
  let fres = pow(1.0 - max(dot(s.n, V), 0.0), 5.0);
  let R = reflect(-V, s.n);
  col += skyCol(vec3f(R.x, abs(R.y), R.z)) * s.gloss * (0.03 + 0.5 * fres) * ao;
  col += s.emis;
  return col;
}
`;

  // ---------------------------------------------------------------- 成块的材料（砖）：砖缝和砖面
  // 排布（brickBox）是 world.js 按房子的尺寸生成的（W.brickWGSL），和那边算"哪一格属于哪块砖"的是同一套
  SH.matCommon = (function () {
    const lin = (hex) => {
      const n = parseInt(hex.slice(1), 16);
      const f = (v) => Math.pow(v / 255, 2.2).toFixed(4);
      return `vec3f(${f((n >> 16) & 255)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
    };
    const c = A.world.MAT[1].col, t = A.world.MAT[2].col;
    return /* wgsl */ `
const TIL_TA = ${lin(t.tA)};
const TIL_TB = ${lin(t.tB)};
const TIL_TM = ${lin(t.tM)};
const TIL_RA = ${lin(t.rA)};
const TIL_RB = ${lin(t.rB)};
const TIL_RM = ${lin(t.rM)};

// 小青瓦：瓦面只有一格厚，弧面、搭接全是画出来的（排布见 world.js 的 W.tileWGSL）
struct TileS {
  ok: f32,       // 1 = 原位的瓦（画瓦垄、瓦行），0 = 落了地的碎瓦
  cv: f32,       // 1 = 合瓦（凸），0 = 仰瓦（凹）
  tone: f32,     // 这一块的色差 0..1
  ink: f32,      // 垄与垄之间的压缝、瓦行搭接处的暗线 0..1
  lip: f32,      // 后一行瓦头压过来的那道影子 / 檐口瓦头断面里暗的地方 0..1
  dn: vec3f,     // 弧面：法线往两边（合瓦）或往中间（仰瓦）倒多少
};

fn tileAt(rp: vec3f, n: vec3f, pxw: f32, lo: f32) -> TileS {
  var s: TileS;
  s.ok = 0.0; s.cv = 0.0; s.ink = 0.0; s.lip = 0.0; s.dn = vec3f(0.0);
  let c = vec3i(floor(rp - n * 0.3));
  let b = tileBox(vec3i(c.x, TL_Y, c.z));     // 侧面取样时 c.y 可能落到下面那格泥里，按瓦那一层查
  if (lo > 0.98 || !b.ok) {
    s.tone = hash31(floor(rp * 0.5) + 5.7);
    return s;
  }
  s.ok = 1.0;
  s.cv = select(0.0, 1.0, (b.row & 1) == 1);
  s.tone = hash31(vec3f(b.lo) * 0.29 + 2.3);
  let su = clamp((rp.x - f32(b.lo.x)) / f32(b.hi.x - b.lo.x), 0.0, 1.0) * 2.0 - 1.0;   // 垄中间 0，两边 ±1
  let far = 1.0 - smoothstep(0.35, 0.9, pxw);
  let aa = max(pxw * 0.7, 0.03);
  if (n.y > 0.5) {
    s.dn = vec3f(select(-0.5, 0.7, s.cv > 0.5) * su * far, 0.0, 0.0);
    // 合瓦压在两边仰瓦的边上：垄与垄之间一道暗缝
    let dx = min(rp.x - f32(b.lo.x), f32(b.hi.x) - rp.x);
    s.ink = (1.0 - smoothstep(0.12 - aa, 0.12 + aa, dx)) * 0.9 * far;
    // 后一行（靠后、z 小）的瓦头压在这一行的后端上：瓦头一道线，前面一小段影子
    let dz = rp.z - f32(b.lo.z);
    s.ink = max(s.ink, (1.0 - smoothstep(0.08 - aa, 0.08 + aa, dz)) * 0.45 * far);
    s.lip = (1.0 - smoothstep(0.05, 0.9, dz)) * far;
  } else if (n.z > 0.6 && rp.z > f32(TL_Z1) - 1.2) {
    // 前檐：瓦头的断面。合瓦是一道拱（∩），仰瓦是一道槽（∪）；拱底下、槽里是暗的
    let fy = clamp(rp.y - f32(TL_Y), 0.0, 1.0);
    let cy = select(0.12 + 0.8 * su * su, 1.0 - 0.8 * su * su, s.cv > 0.5);
    let band = 1.0 - smoothstep(0.22 - aa, 0.22 + aa, abs(fy - cy));
    s.lip = (1.0 - band) * select(0.75, 0.55, s.cv > 0.5) * far;
    s.ink = (1.0 - smoothstep(0.1 - aa, 0.1 + aa, min(su + 1.0, 1.0 - su) * 0.5 * f32(b.hi.x - b.lo.x))) * 0.7 * far;
  }
  return s;
}

const BRK_TA = ${lin(c.tA)};
const BRK_TB = ${lin(c.tB)};
const BRK_TM = ${lin(c.tM)};
const BRK_RA = ${lin(c.rA)};
const BRK_RB = ${lin(c.rB)};
const BRK_RM = ${lin(c.rM)};
const BRK_FR = ${lin('#8C979C')};   // 摔断的砖芯（写实）
const BRK_TF = ${lin('#A3ADB0')};   // 摔断的砖芯（卡通）
const BRK_TFP = ${lin('#5F6B72')};  // 卡通画风断面上的气孔
const BRK_JW = 0.17;       // 灰缝半宽（体素）：约 1.4cm 宽的缝
const BRK_GD = 0.7;        // 灰缝全掏空时缝有多深（体素）

struct BrickS {
  jm: f32,       // 这一点落在灰缝上的程度 0..1
  deep: f32,     // 缝被掏进去多少 0..1（乘过 jm）
  tone: f32,     // 这块砖的色差 0..1
  dn: vec3f,     // 缝两边的砖棱：法线往缝里歪多少（写实画风用）
  mud: f32,      // 掉下来的砖断开的面上粘着的泥灰 0..1（只有砖团有）
  fr: f32,       // 砖摔断的新茬 0..1（只有砖团有）
};

// cell 这一格是不是砖：tex 是哪张体积（墙体的 vol4，或者坠落块自己的那张），off = 世界格子 → 这张体积的格子，ch 选通道
fn bkIs(tex: texture_3d<f32>, cell: vec3i, off: vec3i, ch: vec4f) -> bool {
  let q = cell - off;
  let d = vec3i(textureDimensions(tex)) - vec3i(1);
  if (any(q < vec3i(0)) || any(q > d)) { return false; }
  return dot(textureLoad(tex, q, 0), ch) > 0.5;
}

// 砖面上的一点：rp = 静止坐标（墙体就是世界坐标），n = 表面法线，pxw = 一个像素多大（体素），mo = 灰缝掉了多少（0..1）。
// 只在两块砖相接的面上画缝 —— 砖垛、砖基的外棱，砖和夯土的交界都不画
fn brickAt(rp: vec3f, n: vec3f, pxw: f32, mo: f32, tex: texture_3d<f32>, off: vec3i, ch: vec4f) -> BrickS {
  var s: BrickS;
  s.jm = 0.0; s.deep = 0.0; s.dn = vec3f(0.0);
  let c = vec3i(floor(rp - n * 0.3));
  let b = brickBox(c);
  if (!b.ok || mo > 0.98) {
    s.tone = hash31(floor(rp * 0.4) + 3.1);
    return s;
  }
  s.tone = hash31(vec3f(b.lo) * 0.37 + 1.3);
  let dl = rp - vec3f(b.lo);
  let dh = vec3f(b.hi) - rp;
  var best = 1e3;
  var dir = vec3f(0.0);
  if (abs(n.x) < 0.7) {
    if (dl.x < best && bkIs(tex, vec3i(b.lo.x - 1, c.y, c.z), off, ch)) { best = dl.x; dir = vec3f(-1.0, 0.0, 0.0); }
    if (dh.x < best && bkIs(tex, vec3i(b.hi.x, c.y, c.z), off, ch)) { best = dh.x; dir = vec3f(1.0, 0.0, 0.0); }
  }
  if (abs(n.y) < 0.7) {
    if (dl.y < best && bkIs(tex, vec3i(c.x, b.lo.y - 1, c.z), off, ch)) { best = dl.y; dir = vec3f(0.0, -1.0, 0.0); }
    if (dh.y < best && bkIs(tex, vec3i(c.x, b.hi.y, c.z), off, ch)) { best = dh.y; dir = vec3f(0.0, 1.0, 0.0); }
  }
  if (abs(n.z) < 0.7) {
    if (dl.z < best && bkIs(tex, vec3i(c.x, c.y, b.lo.z - 1), off, ch)) { best = dl.z; dir = vec3f(0.0, 0.0, -1.0); }
    if (dh.z < best && bkIs(tex, vec3i(c.x, c.y, b.hi.z), off, ch)) { best = dh.z; dir = vec3f(0.0, 0.0, 1.0); }
  }
  if (best > 50.0) { return s; }
  // 缝掏进去以后两边的砖棱也跟着磨圆一点，看上去缝变宽了
  let w = BRK_JW + 0.12 * mo;
  let aa = max(pxw * 0.7, 0.02);
  let far = 1.0 - smoothstep(0.35, 0.9, pxw);           // 离得太远，缝细过一个像素就不画了
  s.jm = (1.0 - smoothstep(w - aa, w + aa, best)) * far;
  s.deep = s.jm * smoothstep(0.06, 0.55, mo);
  // 缝口的斜面：砖面往缝里倒（缝越深倒得越多）
  let e = 0.3;
  let k = smoothstep(w, w + e, best) * (1.0 - smoothstep(w + e, w + 2.0 * e, best));
  s.dn = dir * (BRK_GD * mo / e) * k * 0.6 * far;
  return s;
}
`;
  })();

  // ---------------------------------------------------------------- 主体：体素光线步进
  SH.march = /* wgsl */ `
struct VSO { @builtin(position) pos: vec4f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VSO {
  var o: VSO;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

struct FOut { @location(0) color: vec4f, @location(1) gd: vec4f, @builtin(frag_depth) depth: f32 };

@fragment fn fs(@builtin(position) fc: vec4f) -> FOut {
  var o: FOut;
  let res = u.misc.xy;
  let ndc = vec2f(fc.x / res.x * 2.0 - 1.0, 1.0 - fc.y / res.y * 2.0);
  let ro = u.camPos.xyz;
  let rd = normalize(u.camFwd.xyz + ndc.x * u.camRight.xyz + ndc.y * u.camUp.xyz);
  let toon = u.wallB.w > 0.5;
  // 卡通画风要干净的色块边缘，不能用逐像素抖动
  let jit = select(ign(fc.xy), 0.5, toon);
  let gy = u.dims.w;

  var t = marchVol(ro, rd, jit);
  var isVol = t > 0.0;
  if (!isVol && rd.y < -1e-4 && ro.y > gy) { t = (gy - ro.y) / rd.y; }
  if (t <= 0.0) {
    if (toon) { o.color = vec4f(toonSky(rd), 0.0); } else { o.color = vec4f(skyCol(rd), 0.0); }
    o.gd = vec4f(2.0e4, 0.0, 0.0, 0.0);
    o.depth = 1.0;
    return o;
  }
  let p = ro + rd * t;
  let lod = smoothstep(260.0, 1100.0, t);
  var n = vec3f(0.0, 1.0, 0.0);
  var ao = 1.0;
  var sh = 1.0;
  var col: vec3f;
  let inGrid = p.x > 0.5 && p.x < u.dims.x - 0.5 && p.z > 0.5 && p.z < u.dims.z - 0.5;
  let pxw = t * 2.0 * length(u.camUp.xyz) / res.y;   // 一个像素在这个距离上有多大（体素）
  if (toon) {
    var tn: Toon;
    var curv = 0.0;
    if (isVol) {
      let nc = volNormalCurv(p);
      n = nc.xyz;
      curv = nc.w;
      let q = p - n * 0.8;
      let a0 = textureSampleLevel(vol0, samp, q / u.dims.xyz, 0.0);
      let a1 = textureSampleLevel(vol1, samp, q / u.dims.xyz, 0.0);
      let ed = erodeDepth(p);
      let bv = sootBurn(a0.b, a1.a, p);
      let fw = fwidth(vec4f(ed, a0.g, bv, a1.r));
      let a4 = textureSampleLevel(vol4, samp, q / u.dims.xyz, 0.0);
      let bm = smoothstep(0.3, 0.7, a4.r);
      var bs: BrickS;
      if (bm > 0.001) { bs = brickAt(p, n, pxw, a4.a, vol4, vec3i(0), vec4f(1.0, 0.0, 0.0, 0.0)); }
      // 瓦只有一格厚：在表面往里半格处取，免得瓦面边上读到一半是下面的泥
      let a4t = textureSampleLevel(vol4, samp, (p - n * 0.5) / u.dims.xyz, 0.0);
      let tm = smoothstep(0.3, 0.7, a4t.g);
      var tls: TileS;
      if (tm > 0.001) { tls = tileAt(p, n, pxw, a4t.a); }
      tn = toonEarth(p, ed, fw, pxw, a0.g, bv, a0.a, a1.g, a1.r, clamp(a1.b * 1.4, 0.0, 1.0), grainAxis(q, n), bm, bs, tm, tls, woodAgeOf(a4.b, a1.g), n);
      // 结构裂缝：一道比夯层缝更重的墨线
      tn.ink = max(tn.ink, crackLine(p, n, pxw) * 0.95 * (1.0 - tn.rub) * (1.0 - smoothstep(0.3, 0.7, a1.g)));
      let gmask = smoothstep(gy + 0.15, gy - 0.35, q.y);
      if (gmask > 0.001) {
        let tg = toonGround(p, a0.g, fw.y, pxw);
        tn.col = mix(tn.col, tg.col, gmask);
        tn.ink = mix(tn.ink, tg.ink, gmask);
        tn.gloss = mix(tn.gloss, tg.gloss, gmask);
        tn.rub = mix(tn.rub, 1.0, gmask);
      }
      ao = volAOR(p, n);
    } else {
      var gw = 0.0;
      if (inGrid) {
        gw = textureSampleLevel(vol0, samp, vec3f(p.x, gy - 0.5, p.z) / u.dims.xyz, 0.0).g;
        ao = volAOR(p, n);
      }
      tn = toonGround(p, gw, fwidth(gw), pxw);
    }
    sh = shadowRayR(p + n * 1.3, u.sunDir.xyz, 0.5) * fragShadow(p + n * 1.3, 0.75, 0.5);
    var vis = 1.0;
    if (inGrid) { vis = skyVisR(p, n); }
    col = toonShade(p, n, tn, -rd, sh, ao, curv, vis, pxw);
    // 笔刷指示环：一道干净的细线
    if (u.brushCol.a > 0.001) {
      let bd = length(p - u.brush.xyz);
      let w = max(pxw * 1.6, 0.12);
      let ring = 1.0 - smoothstep(w * 0.6, w * 1.2, abs(bd - u.brush.w));
      col = mix(col, mix(u.brushCol.rgb, vec3f(1.0), 0.55), ring * 0.85 * u.brushCol.a);
      col += u.brushCol.rgb * smoothstep(u.brush.w, 0.0, bd) * 0.04 * u.brushCol.a;
    }
    col = toonFog(col, t);
  } else {
    var s: Surf;
    if (isVol) {
      n = volNormal(p);
      let q = p - n * 0.8;
      let a0 = textureSampleLevel(vol0, samp, q / u.dims.xyz, 0.0);
      let a1 = textureSampleLevel(vol1, samp, q / u.dims.xyz, 0.0);
      let gmask = smoothstep(gy + 0.15, gy - 0.35, q.y);
      let a4 = textureSampleLevel(vol4, samp, q / u.dims.xyz, 0.0);
      let bm = smoothstep(0.3, 0.7, a4.r);
      var bs: BrickS;
      if (bm > 0.001) { bs = brickAt(p, n, pxw, a4.a, vol4, vec3i(0), vec4f(1.0, 0.0, 0.0, 0.0)); }
      let a4t = textureSampleLevel(vol4, samp, (p - n * 0.5) / u.dims.xyz, 0.0);
      let tm = smoothstep(0.3, 0.7, a4t.g);
      var tls: TileS;
      if (tm > 0.001) { tls = tileAt(p, n, pxw, a4t.a); }
      s = earthSurf(p, n, a0.g, sootBurn(a0.b, a1.a, p), a0.a, a1.g, a1.r, lod, erodeDepth(p), clamp(a1.b * 1.4, 0.0, 1.0), grainAxis(q, n), bm, bs, tm, tls, woodAgeOf(a4.b, a1.g));
      // 结构裂缝：一道发黑的细缝
      let ck = crackLine(p, n, pxw) * (1.0 - a0.a) * (1.0 - a1.g);
      s.albedo *= 1.0 - 0.86 * ck;
      s.spec *= 1.0 - ck;
      if (gmask > 0.001) {
        let gs = groundSurf(p, a0.g, lod);
        s.albedo = mix(s.albedo, gs.albedo, gmask);
        s.n = normalize(mix(s.n, n + (gs.n - vec3f(0.0, 1.0, 0.0)), gmask));
        s.gloss = mix(s.gloss, gs.gloss, gmask);
        s.spec = mix(s.spec, gs.spec, gmask);
      }
      ao = volAOR(p, n);
    } else {
      var gw = 0.0;
      if (inGrid) { gw = textureSampleLevel(vol0, samp, vec3f(p.x, gy - 0.5, p.z) / u.dims.xyz, 0.0).g; }
      s = groundSurf(p, gw, lod);
      if (inGrid) { ao = volAOR(p, n); }
    }
    sh = shadowRayR(p + n * 1.3, u.sunDir.xyz, jit) * fragShadow(p + n * 1.3, 2.5, jit);
    if (inGrid) { ao *= mix(0.34, 1.0, skyVisR(p, n)); }
    col = shade(p, s, -rd, sh, ao);

    // 笔刷指示环
    if (u.brushCol.a > 0.001) {
      let bd = length(p - u.brush.xyz);
      let ring = smoothstep(0.9, 0.0, abs(bd - u.brush.w)) * 0.6 + smoothstep(u.brush.w, 0.0, bd) * 0.05;
      col += u.brushCol.rgb * ring * u.brushCol.a;
    }
    col = fogMix(col, t, rd);
  }

  let dbg = u.misc.w;
  if (dbg > 0.5 && dbg < 1.5) { col = n * 0.5 + 0.5; }
  if (dbg > 1.5 && dbg < 2.5) { col = vec3f(ao * sh); }

  let clip = u.viewProj * vec4f(p, 1.0);
  o.color = vec4f(col, 0.0);       // alpha 留给粒子记覆盖度（描边时避开烟尘）
  o.gd = vec4f(t, 0.0, 0.0, 0.0);
  o.depth = clamp(clip.z / clip.w, 0.0, 1.0);
  return o;
}
`;

  // ---------------------------------------------------------------- 坠落的墙块
  // 每块带一张自己的小体积贴图，在它的包围盒里按"静止坐标"做同样的等值面步进，
  // 所以脱落的一瞬间外观和墙体完全一致，不会变成方块。
  SH.frag = /* wgsl */ `
struct Xf { pos: vec4f, quat: vec4f, rest: vec4f, bmin: vec4f, bsize: vec4f };
@group(1) @binding(0) var<storage, read> xfs: array<Xf>;
@group(2) @binding(0) var fvol: texture_3d<f32>;   // r 密度 g 湿 b 灼 a 木
@group(2) @binding(1) var fvol2: texture_3d<f32>;  // r 新断面（刚从墙上掰开的那几面） g 砖 b 瓦 a 灰缝掉了多少

struct FV {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) slot: u32,
  @location(1) lpos: vec3f,
};
struct FOut { @location(0) color: vec4f, @location(1) gd: vec4f, @builtin(frag_depth) depth: f32 };

fn qrot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn fden(p: vec3f, b0: vec3f, ib: vec3f) -> f32 {
  return textureSampleLevel(fvol, samp, (p - b0) * ib, 0.0).r;
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> FV {
  var o: FV;
  let x = xfs[ii];
  var cube = CUBE_V;
  let lp = x.bmin.xyz + (cube[vi] * 0.5 + 0.5) * x.bsize.xyz;
  let wp = x.pos.xyz + qrot(x.quat, lp - x.rest.xyz);
  o.pos = u.viewProj * vec4f(wp, 1.0);
  o.slot = ii;
  o.lpos = lp;
  return o;
}

@fragment fn fs(i: FV) -> FOut {
  var o: FOut;
  let x = xfs[i.slot];
  let res = u.misc.xy;
  let ndc = vec2f(i.pos.x / res.x * 2.0 - 1.0, 1.0 - i.pos.y / res.y * 2.0);
  let rdw = normalize(u.camFwd.xyz + ndc.x * u.camRight.xyz + ndc.y * u.camUp.xyz);
  let qc = vec4f(-x.quat.xyz, x.quat.w);
  let ro = qrot(qc, u.camPos.xyz - x.pos.xyz) + x.rest.xyz;
  let rd = qrot(qc, rdw);
  let b0 = x.bmin.xyz;
  let bs = x.bsize.xyz;
  let ib = 1.0 / bs;
  let ird = safeInv(rd);
  let ta = (b0 - ro) * ird;
  let tb = (b0 + bs - ro) * ird;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  let tn = max(max(lo.x, lo.y), lo.z);
  let tf = min(min(hi.x, hi.y), hi.z);
  // 每个像素只在包围盒的"出射面"上算一次（镜头钻进盒子里也成立）
  let tfr = dot(i.lpos - ro, rd);
  if (abs(tfr - tf) > abs(tfr - tn)) { discard; }

  let toon = u.wallB.w > 0.5;
  let jit = select(ign(i.pos.xy), 0.5, toon);
  var t = max(tn, 0.0) + 0.02 + jit * 0.3;
  var prev = t;
  var hit = -1.0;
  for (var k = 0; k < 320; k++) {
    if (t >= tf) { break; }
    let d = fden(ro + rd * t, b0, ib);
    if (d > 0.5) {
      var a = prev;
      var b = t;
      for (var m = 0; m < 5; m++) {
        let mid = 0.5 * (a + b);
        if (fden(ro + rd * mid, b0, ib) > 0.5) { b = mid; } else { a = mid; }
      }
      hit = b;
      break;
    }
    prev = t;
    t += max(0.28, (0.5 - d) * 1.3);
  }
  if (hit < 0.0) { discard; }

  let p = ro + rd * hit;
  let e = 0.9;
  let ax = fden(p + vec3f(e, 0.0, 0.0), b0, ib);
  let bx = fden(p - vec3f(e, 0.0, 0.0), b0, ib);
  let ay = fden(p + vec3f(0.0, e, 0.0), b0, ib);
  let by = fden(p - vec3f(0.0, e, 0.0), b0, ib);
  let az = fden(p + vec3f(0.0, 0.0, e), b0, ib);
  let bz = fden(p - vec3f(0.0, 0.0, e), b0, ib);
  let g = vec3f(ax - bx, ay - by, az - bz);
  let gl = length(g);
  var nl = vec3f(0.0, 1.0, 0.0);
  var curv = 0.0;
  if (gl > 1e-4) {
    nl = -g / gl;
    curv = 2.0 * (ax + bx + ay + by + az + bz - 3.0) / (e * gl);
  }
  let at = textureSampleLevel(fvol, samp, (p - nl * 0.8 - b0) * ib, 0.0);
  let at2 = textureSampleLevel(fvol2, samp, (p - nl * 0.8 - b0) * ib, 0.0);
  let frv = clamp(at2.r * 1.4, 0.0, 1.0);
  let bm = smoothstep(0.3, 0.7, at2.g);
  let fhi = vec3i(bs) - vec3i(1);
  var gax = grainOf(textureLoad(fvol, clamp(vec3i(floor(p - nl * 0.8 - b0)), vec3i(0), fhi), 0).a);
  if (gax < 0) { gax = grainOf(textureLoad(fvol, clamp(vec3i(floor(p - nl * 2.0 - b0)), vec3i(0), fhi), 0).a); }
  gax = max(gax, 0);
  let wp = x.pos.xyz + qrot(x.quat, p - x.rest.xyz);
  let lod = smoothstep(260.0, 1100.0, hit);

  // 自身遮蔽与自阴影（在块自己的体积里）
  var tx = normalize(cross(nl, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(nl.y) > 0.9)));
  let ty = cross(nl, tx);
  var oc = fden(p + nl * 1.6, b0, ib) * 0.55 + fden(p + nl * 3.4, b0, ib) * 0.55 + fden(p + nl * 7.0, b0, ib) * 0.45;
  oc += (fden(p + nl * 3.0 + tx * 3.2, b0, ib) + fden(p + nl * 3.0 - tx * 3.2, b0, ib)
       + fden(p + nl * 3.0 + ty * 3.2, b0, ib) + fden(p + nl * 3.0 - ty * 3.2, b0, ib)) * 0.5;
  let ao = clamp(1.0 - oc * 0.42, 0.0, 1.0);
  let sl = qrot(qc, u.sunDir.xyz);
  var sh = 1.0;
  var ts = 1.3 + jit * 0.9;
  let ps = p + nl * 1.3;
  for (var k = 0; k < 48; k++) {
    let q = ps + sl * ts;
    if (any(q < b0) || any(q > b0 + bs) || sh < 0.03) { break; }
    sh = min(sh, 1.0 - smoothstep(0.22, 0.58, fden(q, b0, ib)));
    ts += 1.0;
  }
  var col: vec3f;
  let pxw = hit * 2.0 * length(u.camUp.xyz) / res.y;
  // 砖缝：按静止坐标查排布，相邻的是不是砖看块自己的体积（墙上那一块已经空了）
  // 第二张体积的 a 通道：砖、瓦上是"散砖 / 碎瓦"（1 = 不画缝），木头上是风化 —— 砖挨着木头的地方减掉插值带过来的那一份
  var bks: BrickS;
  if (bm > 0.001) { bks = brickAt(p, nl, pxw, max(at2.a - at.a * 1.04, 0.0), fvol2, vec3i(floor(b0)), vec4f(0.0, 1.0, 0.0, 0.0)); }
  let agf = woodAgeOf(at2.a, at.a);
  // 瓦：第二张体积的 b 通道，表面往里半格处取；a 通道满的是落过地的碎瓦（不画瓦垄）
  let at2t = textureSampleLevel(fvol2, samp, (p - nl * 0.5 - b0) * ib, 0.0);
  let tm = smoothstep(0.3, 0.7, at2t.b);
  var tls: TileS;
  if (tm > 0.001) { tls = tileAt(p, nl, pxw, at2t.a); }
  if (toon) {
    // 和墙体用同一套材质，按"静止坐标"查蚀深 —— 断面上能看到一圈圈的新土
    let ed = erodeDepth(p);
    let fw = fwidth(vec4f(ed, at.g, at.b, 0.0));
    let tn2 = toonEarth(p, ed, fw, pxw, at.g, at.b, 0.0, at.a, 0.0, frv, gax, bm, bks, tm, tls, agf, nl);
    let nw = normalize(qrot(x.quat, nl));
    sh *= shadowRayR(wp + nw * 1.3, u.sunDir.xyz, 0.5);
    col = toonShade(wp, nw, tn2, -rdw, sh, ao, curv, 1.0, pxw);
    col = toonFog(col, hit);
  } else {
    var s = earthSurf(p, nl, at.g, at.b, 0.0, at.a, 0.0, lod, erodeDepth(p), frv, gax, bm, bks, tm, tls, agf);
    let nw = normalize(qrot(x.quat, s.n));
    s.n = nw;
    sh *= shadowRayR(wp + nw * 1.3, u.sunDir.xyz, jit);
    col = shade(wp, s, -rdw, sh, ao);
    col = fogMix(col, hit, rdw);
  }
  let clip = u.viewProj * vec4f(wp, 1.0);
  o.color = vec4f(col, 0.0);
  o.gd = vec4f(hit, 0.0, 0.0, 0.0);
  o.depth = clamp(clip.z / clip.w, 0.0, 1.0);
  return o;
}
`;

  // ---------------------------------------------------------------- 坠落墙块的阴影图
  // 从太阳方向正交地看过去，只写深度。和上面一样在每块自己的体积里步进，所以影子的轮廓就是墙块的轮廓
  SH.fragShadow = /* wgsl */ `
struct LU { lvp: mat4x4f, ldir: vec4f };
@group(0) @binding(0) var<uniform> lu: LU;
@group(0) @binding(1) var samp: sampler;
struct Xf { pos: vec4f, quat: vec4f, rest: vec4f, bmin: vec4f, bsize: vec4f };
@group(1) @binding(0) var<storage, read> xfs: array<Xf>;
@group(2) @binding(0) var fvol: texture_3d<f32>;

struct SV {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) slot: u32,
  @location(1) lpos: vec3f,
};
fn qrot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn fden(p: vec3f, b0: vec3f, ib: vec3f) -> f32 {
  return textureSampleLevel(fvol, samp, (p - b0) * ib, 0.0).r;
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> SV {
  var o: SV;
  let x = xfs[ii];
  var cube = CUBE_V;
  let lp = x.bmin.xyz + (cube[vi] * 0.5 + 0.5) * x.bsize.xyz;
  let wp = x.pos.xyz + qrot(x.quat, lp - x.rest.xyz);
  o.pos = lu.lvp * vec4f(wp, 1.0);
  o.slot = ii;
  o.lpos = lp;
  return o;
}

@fragment fn fs(i: SV) -> @builtin(frag_depth) f32 {
  let x = xfs[i.slot];
  let qc = vec4f(-x.quat.xyz, x.quat.w);
  let rd = qrot(qc, -lu.ldir.xyz);          // 光从太阳射下来
  let ro = i.lpos;
  let b0 = x.bmin.xyz;
  let bs = x.bsize.xyz;
  let ib = 1.0 / bs;
  let sg = select(vec3f(-1.0), vec3f(1.0), rd >= vec3f(0.0));
  let ird = 1.0 / (sg * max(abs(rd), vec3f(1e-5)));
  let ta = (b0 - ro) * ird;
  let tb = (b0 + bs - ro) * ird;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  let tn = max(max(lo.x, lo.y), lo.z);
  let tf = min(min(hi.x, hi.y), hi.z);
  // 只在光线进盒子的那一面上算，出去的那一面丢掉
  if (tf < -tn) { discard; }
  var t = max(tn, 0.0) + 0.05;
  var prev = t;
  var hit = -1.0;
  for (var k = 0; k < 320; k++) {
    if (t >= tf) { break; }
    let d = fden(ro + rd * t, b0, ib);
    if (d > 0.5) {
      var a = prev;
      var b = t;
      for (var m = 0; m < 4; m++) {
        let mid = 0.5 * (a + b);
        if (fden(ro + rd * mid, b0, ib) > 0.5) { b = mid; } else { a = mid; }
      }
      hit = b;
      break;
    }
    prev = t;
    t += max(0.28, (0.5 - d) * 1.3);
  }
  if (hit < 0.0) { discard; }
  let p = ro + rd * hit;
  let wp = x.pos.xyz + qrot(x.quat, p - x.rest.xyz);
  let c = lu.lvp * vec4f(wp, 1.0);
  return clamp(c.z, 0.0, 1.0);
}
`;

  // ---------------------------------------------------------------- 瓦（tiles.js 里的每一片一个实例）
  // 网格在顶点着色器里按顶点号现算：外弧面、内弧面各 TNA 段，两头的端面各 TNA 段，两条长边各一块，都是真的面（不剔背面）。
  // 形状的约定见 tiles.js 开头：瓦自己的坐标里 z 顺瓦长，凸面朝 +y，拱顶中面在 y = Ya
  SH.tileMesh = /* wgsl */ `
struct Tile {
  p: vec4f,      // 形心 xyz, φ（半圆心角）
  q: vec4f,      // 朝向（四元数）
  sh: vec4f,     // 长 L, 下端宽 w0, 上端宽 w1, 厚
  clip: vec4f,   // 碎块（(a, b) 平面上的凸四边形）四个角的 a：(u,v) = (0,0) (1,0) (0,1) (1,1)；整片 = (-1, 1, -1, 1)
  env: vec4f,    // 描边用的包络面（法向, d）；法向为 0 = 不用
  m: vec4f,      // 色差, 湿, 烟熏, 种类 + 4·不画
  clip2: vec4f,  // 同上四个角的 b（顺长，0..1）；整片 = (0, 0, 1, 1)
};
@group(1) @binding(0) var<storage, read> tl: array<Tile>;
const TNA = 10u;
const TNB = 3u;   // 顺长也分几段：碎块的四边形是斜的，顺长一段直线会从弧面底下抄近路（整片瓦顺长本来就是直的，分不分一样）

fn tqrot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

// ab = (a, b, 面：0 外弧 1 内弧 2 下端 3 上端 4/5 长边；碎块上新断开的那几条边（不在瓦原来的边上）再加 8)
struct TVert { wp: vec3f, wn: vec3f, ab: vec3f };

fn tileVert(vi: u32, x: Tile) -> TVert {
  var o: TVert;
  let qd = vi / 6u;
  let c = vi % 6u;
  let cu = f32((0x16u >> c) & 1u);
  let cv = f32((0x34u >> c) & 1u);
  let na = f32(TNA);
  let nb = f32(TNB);
  let NF = TNA * TNB;
  var a = 0.0;
  var b = 0.0;
  var r = 1.0;
  var face = 0.0;
  if (qd < NF) {
    a = -1.0 + 2.0 * (f32(qd % TNA) + cu) / na; b = (f32(qd / TNA) + cv) / nb; r = 1.0; face = 0.0;
  } else if (qd < 2u * NF) {
    let q2 = qd - NF;
    a = -1.0 + 2.0 * (f32(q2 % TNA) + cu) / na; b = (f32(q2 / TNA) + cv) / nb; r = -1.0; face = 1.0;
  } else if (qd < 2u * NF + TNA) {
    a = -1.0 + 2.0 * (f32(qd - 2u * NF) + cu) / na; b = 0.0; r = cv * 2.0 - 1.0; face = 2.0;
  } else if (qd < 2u * NF + 2u * TNA) {
    a = -1.0 + 2.0 * (f32(qd - 2u * NF - TNA) + cu) / na; b = 1.0; r = cv * 2.0 - 1.0; face = 3.0;
  } else {
    let q2 = qd - 2u * NF - 2u * TNA;
    let s0 = q2 < TNB;
    a = select(1.0, -1.0, s0); b = (f32(q2 % TNB) + cu) / nb; r = cv * 2.0 - 1.0; face = select(5.0, 4.0, s0);
  }
  // 碎块：只取瓦的一部分 —— (u, v) ∈ [0,1]² 双线性地对到 (a, b) 平面上那个四边形
  let uu = a * 0.5 + 0.5;
  let ac = mix(mix(x.clip.x, x.clip.y, uu), mix(x.clip.z, x.clip.w, uu), b);
  let bc = mix(mix(x.clip2.x, x.clip2.y, uu), mix(x.clip2.z, x.clip2.w, uu), b);
  let phi = x.p.w;
  let sp = sin(phi);
  let L = x.sh.x;
  let th = x.sh.w;
  let R = mix(x.sh.y, x.sh.z, bc) / (2.0 * sp);
  let dR = (x.sh.z - x.sh.y) / (2.0 * sp * L);          // dR/dz（大小头）
  let ya = (x.sh.y + x.sh.z) / (4.0 * sp) * (1.0 - sp / phi);
  let t = ac * phi;
  let st = sin(t);
  let ct = cos(t);
  let rr = R + 0.5 * th * r;
  let lp = vec3f(rr * st, ya - R + rr * ct, (bc - 0.5) * L);
  var ln: vec3f;
  if (face < 1.5) {
    ln = normalize(vec3f(st, ct, -dR * (1.0 - ct))) * select(-1.0, 1.0, face < 0.5);
  } else {
    // 端面、长边（碎块上就是断口）：沿着这条边的方向 × 半径方向，朝外（背着四边形里面）
    let ta = vec3f(ct, -st, 0.0) * (phi * rr);           // a 每变 1 走多远
    let tb = vec3f(0.0, 0.0, L);                          // b 每变 1 走多远
    var e: vec3f;
    var inw: vec3f;
    if (face < 3.5) {
      // v = 0 / 1 那条边（沿 u 走），里面朝 v 的另一头
      let v0 = select(0.0, 1.0, face > 2.5);
      let da = mix(x.clip.x, x.clip.z, v0) - mix(x.clip.y, x.clip.w, v0);
      let db = mix(x.clip2.x, x.clip2.z, v0) - mix(x.clip2.y, x.clip2.w, v0);
      e = ta * da + tb * db;
      inw = (ta * (mix(mix(x.clip.x, x.clip.y, uu), mix(x.clip.z, x.clip.w, uu), 1.0 - v0) - ac) + tb * (mix(mix(x.clip2.x, x.clip2.y, uu), mix(x.clip2.z, x.clip2.w, uu), 1.0 - v0) - bc));
    } else {
      // u = 0 / 1 那条边（沿 v 走），里面朝 u 的另一头
      let u0 = select(1.0, 0.0, face < 4.5);
      let da = mix(x.clip.z, x.clip.w, u0) - mix(x.clip.x, x.clip.y, u0);
      let db = mix(x.clip2.z, x.clip2.w, u0) - mix(x.clip2.x, x.clip2.y, u0);
      e = ta * da + tb * db;
      inw = ta * (mix(mix(x.clip.x, x.clip.y, 1.0 - u0), mix(x.clip.z, x.clip.w, 1.0 - u0), b) - ac) + tb * (mix(mix(x.clip2.x, x.clip2.y, 1.0 - u0), mix(x.clip2.z, x.clip2.w, 1.0 - u0), b) - bc);
    }
    var nn = cross(e, vec3f(st, ct, 0.0));
    let nl = length(nn);
    if (nl < 1e-6) { nn = vec3f(0.0, 0.0, 1.0); } else { nn = nn / nl; }
    ln = select(nn, -nn, dot(nn, inw) > 0.0);
  }
  // 这条边是不是新断开的：两头都在瓦原来的边上（a = ±1 同一侧，或者 b = 0 / 1）就是原来的瓦边，不然是断口
  var fr = 0.0;
  if (face > 1.5) {
    var e0 = vec2f(x.clip.x, x.clip2.x);
    var e1 = vec2f(x.clip.y, x.clip2.y);
    if (face > 2.5 && face < 3.5) { e0 = vec2f(x.clip.z, x.clip2.z); e1 = vec2f(x.clip.w, x.clip2.w); }
    else if (face > 3.5 && face < 4.5) { e1 = vec2f(x.clip.z, x.clip2.z); }
    else if (face > 4.5) { e0 = vec2f(x.clip.y, x.clip2.y); e1 = vec2f(x.clip.w, x.clip2.w); }
    let orig = (abs(e0.x) > 0.995 && abs(e1.x) > 0.995 && e0.x * e1.x > 0.0) || (e0.y < 0.005 && e1.y < 0.005) || (e0.y > 0.995 && e1.y > 0.995);
    fr = select(8.0, 0.0, orig);
  }
  o.wp = x.p.xyz + tqrot(x.q, lp);
  o.wn = tqrot(x.q, ln);
  o.ab = vec3f(ac, bc, face + fr);
  return o;
}
`;

  SH.tile = /* wgsl */ `
// 火烧的痕迹（tilemarks.js）：每片瓦 9 × 9 一块（r 外弧 g 内弧），按片号一行 112 片
@group(1) @binding(1) var burnTex: texture_2d<f32>;
const TB_PER = 112u;
fn tileMark(id: u32, a: f32, b: f32) -> vec2f {
  let u = clamp((a + 1.0) * 4.0, 0.0, 8.0);
  let v = clamp(b * 8.0, 0.0, 8.0);
  let u0 = min(floor(u), 7.0);
  let v0 = min(floor(v), 7.0);
  let fu = u - u0;
  let fv = v - v0;
  let o = vec2i(i32((id % TB_PER) * 9u) + i32(u0), i32((id / TB_PER) * 9u) + i32(v0));
  let c00 = textureLoad(burnTex, o, 0).rg;
  let c10 = textureLoad(burnTex, o + vec2i(1, 0), 0).rg;
  let c01 = textureLoad(burnTex, o + vec2i(0, 1), 0).rg;
  let c11 = textureLoad(burnTex, o + vec2i(1, 1), 0).rg;
  return mix(mix(c00, c10, fu), mix(c01, c11, fu), fv);
}
// 着色的这一面用哪个值：外弧 / 内弧各自的；端面、长边（瓦边）取两面里大的打个折；新断口是干净的瓦胎
fn markOf(id: u32, ab: vec3f) -> f32 {
  if (ab.z > 7.5) { return 0.0; }
  let m = tileMark(id, ab.x, ab.y);
  if (ab.z < 0.5) { return m.r; }
  if (ab.z < 1.5) { return m.g; }
  return max(m.r, m.g) * 0.75;
}
const TL_SOFF = 0.35;      // 查阴影图时往外让开多少（体素）
const TL_ENV0 = 0.06;     // 一个像素小于这么多体素（很近）：描边按瓦的真实距离
const TL_ENV1 = 0.13;      // 大于这么多：按包络面
const TR_ALB_A = vec3f(0.150, 0.168, 0.185);   // 写实：青灰（深一点的 / 浅一点的）
const TR_ALB_B = vec3f(0.205, 0.220, 0.232);
const TR_FRESH = vec3f(0.36, 0.355, 0.34);     // 新断口的瓦胎
struct TV {
  @builtin(position) @invariant pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) wn: vec3f,
  @location(2) ab: vec3f,
  @location(3) @interpolate(flat) id: u32,
};
struct TOut { @location(0) color: vec4f, @location(1) gd: vec4f };

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> TV {
  var o: TV;
  let x = tl[ii];
  o.id = ii;
  if (x.m.w > 3.5) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }   // 不画
  let v = tileVert(vi, x);
  o.pos = u.viewProj * vec4f(v.wp, 1.0);
  o.wp = v.wp;
  o.wn = v.wn;
  o.ab = v.ab;
  return o;
}

// 深度预渲染：先只写深度，着色那一遍按"相等"比，每个像素只着一次色
@fragment fn fsZ(i: TV) -> TOut {
  var o: TOut;
  o.color = vec4f(0.0);
  o.gd = vec4f(0.0);
  return o;
}

// 写实画风的瓦面：青灰、哑光，块块深浅略有不同，面上一点斑驳（按瓦自己的坐标，跟着瓦走）
fn tileSurf(x: Tile, ab: vec3f, n: vec3f, lod: f32, mk: f32) -> Surf {
  var s: Surf;
  let kd = x.m.w - 4.0 * floor(x.m.w / 4.0);
  let lq = vec3f(ab.x * 3.2, ab.y * x.sh.x, ab.z * 0.0) + vec3f(x.m.x * 37.0, 0.0, kd * 11.0);
  var col = mix(TR_ALB_A, TR_ALB_B, x.m.x) * select(1.0, 0.93, kd < 0.5);
  col *= 0.86 + 0.28 * fbm3(lq * 0.9 + 3.0);
  col *= mix(1.0, 0.92 + 0.16 * vnoise(lq * 4.1), 1.0 - lod);
  col = mix(col, col * vec3f(0.96, 0.98, 0.9), smoothstep(0.55, 0.8, fbm3(lq * 0.45 + 9.0)) * 0.5);   // 旧斑
  // 端面、长边是断面：比瓦面略浅（瓦胎）
  let frac = ab.z > 7.5;
  if (ab.z > 1.5 && !frac) { col *= 1.12; }
  // 新断口：瓦胎露出来，浅一大截、偏一点暖，糙（颗粒斑点），烟熏只沾一点
  if (frac) {
    let fq = vec3f(ab.x * 9.0, ab.y * x.sh.x * 3.0, x.m.x * 53.0);
    col = TR_FRESH * (0.82 + 0.3 * vnoise(fq * 2.3)) * (0.9 + 0.2 * x.m.x);
  }
  // 火烧的痕迹（tilemarks.js）：外圈一层发黄的烟痕，往里熏黑，烧透的地方烟灰烧掉，露出发红的暗灰（过了火的瓦胎）
  if (mk > 0.02) {
    let gq = vec3f(ab.x * 6.0, ab.y * x.sh.x * 1.4, x.m.x * 31.0);
    let d = mk + (vnoise(gq) - 0.5) * 0.12;
    col = mix(col, col * vec3f(0.62, 0.57, 0.5), smoothstep(0.05, 0.3, d));
    col = mix(col, vec3f(0.016, 0.014, 0.012), smoothstep(0.28, 0.55, d) * 0.93);
    let fired = smoothstep(0.7, 0.95, d) * (0.55 + 0.35 * vnoise(gq * 2.3 + 7.0));
    col = mix(col, vec3f(0.14, 0.075, 0.052) * (0.85 + 0.3 * vnoise(gq * 1.7 + 3.0)), fired);
  }
  let wv = smoothstep(0.03, 0.65, x.m.y);
  col *= mix(1.0, 0.5, wv);
  s.albedo = col;
  s.n = n;
  s.gloss = wv * 0.7;
  s.spec = 0.03 + 0.25 * wv;
  s.emis = vec3f(0.0);
  return s;
}

@fragment fn fs(i: TV) -> TOut {
  var o: TOut;
  let x = tl[i.id];
  let p = i.wp;
  var n = normalize(i.wn);
  let ro = u.camPos.xyz;
  let dv = p - ro;
  let t = length(dv);
  let rd = dv / t;
  let res = u.misc.xy;
  let pxw = t * 2.0 * length(u.camUp.xyz) / res.y;
  let toon = u.wallB.w > 0.5;
  let jit = select(ign(i.pos.xy), 0.5, toon);
  let kd = x.m.w - 4.0 * floor(x.m.w / 4.0);
  // 太阳的影子：墙体体积（往外让开 1.3 格，免得打到瓦底下的椽子）× 阴影图（瓦、坠落块都在里面；只让开一点，瓦和瓦之间的影子要留着）。
  // 朝屋里的那一面（瓦底）再算上盖着的瓦（roofOpen）：从屋里往上看，瓦底是暗的；朝外的那一面不算（会把自己挡住）
  let inner = dot(n, roofUp(p)) < -0.1;
  var sh = shadowRay(p + n * 1.3, u.sunDir.xyz, jit) * fragShadow(p + n * TL_SOFF, select(2.5, 0.75, toon), jit);
  if (inner) { sh *= roofOpen(p + n * 1.3, u.sunDir.xyz); }
  let inGrid = p.x > 0.5 && p.x < u.dims.x - 0.5 && p.z > 0.5 && p.z < u.dims.z - 0.5 && p.y < u.dims.y - 0.5;
  var vis = 1.0;
  if (inGrid) { vis = select(skyVis(p, n), skyVisR(p, n), inner); }
  let ao = select(volAO(p, n), volAOR(p, n), inner);
  var col: vec3f;
  let mk = markOf(i.id, i.ab);
  if (toon) {
    var tn = toonTile(x, i.ab, kd, pxw, rd, mk);
    col = toonShade(p, n, tn, -rd, sh, ao, 0.0, vis, pxw);
    if (u.brushCol.a > 0.001) {
      let bd = length(p - u.brush.xyz);
      let w = max(pxw * 1.6, 0.12);
      let ring = 1.0 - smoothstep(w * 0.6, w * 1.2, abs(bd - u.brush.w));
      col = mix(col, mix(u.brushCol.rgb, vec3f(1.0), 0.55), ring * 0.85 * u.brushCol.a);
      col += u.brushCol.rgb * smoothstep(u.brush.w, 0.0, bd) * 0.04 * u.brushCol.a;
    }
    col = toonFog(col, t);
  } else {
    let lod = smoothstep(260.0, 1100.0, t);
    let s = tileSurf(x, i.ab, n, lod, mk);
    col = shade(p, s, -rd, sh, ao * mix(0.34, 1.0, vis));
    if (u.brushCol.a > 0.001) {
      let bd = length(p - u.brush.xyz);
      let ring = smoothstep(0.9, 0.0, abs(bd - u.brush.w)) * 0.6 + smoothstep(u.brush.w, 0.0, bd) * 0.05;
      col += u.brushCol.rgb * ring * u.brushCol.a;
    }
    col = fogMix(col, t, rd);
  }
  let dbg = u.misc.w;
  if (dbg > 0.5 && dbg < 1.5) { col = n * 0.5 + 0.5; }
  if (dbg > 1.5 && dbg < 2.5) { col = vec3f(ao * sh); }
  // 写给描边用的距离：原位的瓦按"这一坡的包络面"写（一整坡是一张平滑的面，瓦和瓦之间的台阶不会被当成轮廓），
  // 只在离得近、一格瓦占好几个像素时才渐渐换成真实距离。屋面的外轮廓（檐口、山墙边、屋脊）照样有深度断开
  var gd = t;
  if (dot(x.env.xyz, x.env.xyz) > 0.5) {
    let dn = dot(x.env.xyz, rd);
    if (abs(dn) > 0.06) {
      let te = clamp((x.env.w - dot(x.env.xyz, ro)) / dn, t - 3.0, t + 3.0);
      gd = mix(t, te, smoothstep(TL_ENV0, TL_ENV1, pxw));
    }
  }
  o.color = vec4f(col, 0.0);
  o.gd = vec4f(gd, 0.0, 0.0, 0.0);
  return o;
}
`;

  // 瓦画进太阳的阴影图（只写深度）
  SH.tileShadow = /* wgsl */ `
struct LU { lvp: mat4x4f, ldir: vec4f };
@group(0) @binding(0) var<uniform> lu: LU;
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> @builtin(position) vec4f {
  let x = tl[ii];
  if (x.m.w > 3.5) { return vec4f(2.0, 2.0, 2.0, 1.0); }
  let v = tileVert(vi, x);
  return lu.lvp * vec4f(v.wp, 1.0);
}
`;

  // ---------------------------------------------------------------- 掉下来的砖（bricks.js 的砖团）：每块砖一个盒子
  // 盒子按静止坐标（原来在墙上的那几格）给，跟着所在那一团的位姿走。色差按排布里的砖盒子取（和墙上那块一样），
  // 同团相邻的砖之间画缝（和 brickAt 一样的宽窄），断开的面（原来是缝、或贴着墙）上一片片粘着灰浆
  SH.brickInst = /* wgsl */ `
struct Bk {
  p: vec4f,      // 这一团的质心（世界）, 面标记（低 6 位：哪几面挨着同团的砖；再 6 位：哪几面是断开的）
  q: vec4f,      // 这一团的姿态
  r: vec4f,      // 这一团的质心（静止坐标）, 湿
  a: vec4f,      // 砖盒子的下角（静止坐标）, 灼
  b: vec4f,      // 上角, 1 = 不画
  lo: vec4f,     // 排布里这块砖的盒子下角（定色差）, 灰缝掉了多少
  e: vec4f,      // 每面的烟熏（字节，三面拼一个数）：x = -x +x -y，y = +y -z +z；z = 哪几面是摔断的断面（面位同 p.w 的低 6 位）
};
// 断口用的哈希（阴影那一趟也要用，不靠 common 里的）
fn bkH(p: vec3f) -> f32 {
  var q = fract(p * 0.1031 + 0.37);
  q += dot(q, q.zyx + 31.32);
  return fract((q.x + q.y) * q.z);
}
// 这一面（静止坐标里的面法线 n）的烟熏，折成"灼"的刻度（和墙上的一样）
fn bkFaceBurn(x: Bk, n: vec3f) -> f32 {
  let a = u32(x.e.x + 0.5);
  let b = u32(x.e.y + 0.5);
  var v = 0u;
  if (n.x < -0.5) { v = a & 255u; } else if (n.x > 0.5) { v = (a >> 8u) & 255u; } else if (n.y < -0.5) { v = (a >> 16u) & 255u; }
  else if (n.y > 0.5) { v = b & 255u; } else if (n.z < -0.5) { v = (b >> 8u) & 255u; } else { v = (b >> 16u) & 255u; }
  return f32(v) / 255.0;
}
@group(1) @binding(0) var<storage, read> bks: array<Bk>;
fn bkq(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
struct BkV { wp: vec3f, wn: vec3f, rp: vec3f, ln: vec3f };
fn bkVert(vi: u32, x: Bk) -> BkV {
  var o: BkV;
  let c = CUBE_V[vi];
  let n = CUBE_N[vi / 6u];
  var rp = mix(x.a.xyz, x.b.xyz, c * 0.5 + 0.5);
  // 摔断的断面不是一刀切齐的：断面上的四个角沿砖的长边各挪一点（最多三分之一格）。按角的静止坐标取哈希，
  // 断开的另一截在同一个角上挪得一样，两截的断口对得上；一个角的三份顶点挪得一样，盒子不裂缝
  let fm = u32(x.e.z + 0.5);
  if (fm != 0u) {
    let h = (bkH(rp) - 0.5) * 0.66;
    if ((c.x < 0.0 && (fm & 1u) != 0u) || (c.x > 0.0 && (fm & 2u) != 0u)) { rp.x += h; }
    if ((c.y < 0.0 && (fm & 4u) != 0u) || (c.y > 0.0 && (fm & 8u) != 0u)) { rp.y += h; }
    if ((c.z < 0.0 && (fm & 16u) != 0u) || (c.z > 0.0 && (fm & 32u) != 0u)) { rp.z += h; }
  }
  o.rp = rp;
  o.ln = n;
  o.wp = x.p.xyz + bkq(x.q, rp - x.r.xyz);
  o.wn = bkq(x.q, n);
  return o;
}
`;

  SH.brickPass = /* wgsl */ `
struct BV {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) wn: vec3f,
  @location(2) rp: vec3f,
  @location(3) ln: vec3f,
  @location(4) @interpolate(flat) id: u32,
};
struct BOut { @location(0) color: vec4f, @location(1) gd: vec4f };

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> BV {
  var o: BV;
  let x = bks[ii];
  o.id = ii;
  if (x.b.w > 0.5) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  let v = bkVert(vi, x);
  o.pos = u.viewProj * vec4f(v.wp, 1.0);
  o.wp = v.wp;
  o.wn = v.wn;
  o.rp = v.rp;
  o.ln = v.ln;
  return o;
}

// 砖面上的一点（静止坐标 rp，盒子自己的面法线 n）：同团相邻的那几面画缝，断开的面上粘着灰浆
fn chunkBrick(rp: vec3f, n: vec3f, pxw: f32, x: Bk) -> BrickS {
  var s: BrickS;
  s.jm = 0.0; s.deep = 0.0; s.dn = vec3f(0.0);
  s.tone = hash31(x.lo.xyz * 0.37 + 1.3);
  let fl = u32(x.p.w + 0.5);
  let mo = x.lo.w;
  let dl = rp - x.a.xyz;
  let dh = x.b.xyz - rp;
  var best = 1e3;
  var dir = vec3f(0.0);
  if (abs(n.x) < 0.7) {
    if ((fl & 1u) != 0u && dl.x < best) { best = dl.x; dir = vec3f(-1.0, 0.0, 0.0); }
    if ((fl & 2u) != 0u && dh.x < best) { best = dh.x; dir = vec3f(1.0, 0.0, 0.0); }
  }
  if (abs(n.y) < 0.7) {
    if ((fl & 4u) != 0u && dl.y < best) { best = dl.y; dir = vec3f(0.0, -1.0, 0.0); }
    if ((fl & 8u) != 0u && dh.y < best) { best = dh.y; dir = vec3f(0.0, 1.0, 0.0); }
  }
  if (abs(n.z) < 0.7) {
    if ((fl & 16u) != 0u && dl.z < best) { best = dl.z; dir = vec3f(0.0, 0.0, -1.0); }
    if ((fl & 32u) != 0u && dh.z < best) { best = dh.z; dir = vec3f(0.0, 0.0, 1.0); }
  }
  let far = 1.0 - smoothstep(0.35, 0.9, pxw);
  if (best < 50.0) {
    let w = BRK_JW + 0.12 * mo;
    let aa = max(pxw * 0.7, 0.02);
    s.jm = (1.0 - smoothstep(w - aa, w + aa, best)) * far;
    s.deep = s.jm * smoothstep(0.06, 0.55, mo);
    let e = 0.3;
    let k = smoothstep(w, w + e, best) * (1.0 - smoothstep(w + e, w + 2.0 * e, best));
    s.dn = dir * (BRK_GD * mo / e) * k * 0.6 * far;
  }
  // 断开的面（原来挨着别的砖、挨着墙）：薄薄几片干了的泥灰，土色、和砖面差得不多，多半粘在砖棱附近，
  // 面当中只零星几点（缝掏得越空，剩得越少）。原来露在外面的那几面什么都不加，和墙上的砖一样
  var fb = 2048u;
  if (n.x < -0.7) { fb = 64u; } else if (n.x > 0.7) { fb = 128u; } else if (n.y < -0.7) { fb = 256u; } else if (n.y > 0.7) { fb = 512u; } else if (n.z < -0.7) { fb = 1024u; }
  if ((fl & fb) != 0u) {
    // 离这一面四条棱最近多远（面内的两个方向）
    var e = 1e3;
    if (abs(n.x) < 0.7) { e = min(e, min(dl.x, dh.x)); }
    if (abs(n.y) < 0.7) { e = min(e, min(dl.y, dh.y)); }
    if (abs(n.z) < 0.7) { e = min(e, min(dl.z, dh.z)); }
    let aa = max(pxw * 0.5, 0.02);
    let pn = vnoise(rp * 2.3 + x.lo.xyz * 0.13);
    let rim = (1.0 - smoothstep(0.12, 0.85, e)) * smoothstep(0.42 - aa, 0.42 + aa, pn);
    let spk = smoothstep(0.7 - aa, 0.7 + aa, vnoise(rp * 1.3 + x.lo.zxy * 0.17 + 5.0)) * smoothstep(0.5 - aa, 0.5 + aa, pn);
    s.mud = clamp(max(rim, spk * 0.7) * (1.0 - 0.7 * mo), 0.0, 1.0) * mix(1.0, 0.5, 1.0 - far);
  }
  // 摔断的新茬：没有灰浆、没有缝，面是糙的（法线按噪声起伏，写实画风用）
  let fm = u32(x.e.z + 0.5);
  if ((fm & (fb >> 6u)) != 0u) {
    s.fr = 1.0;
    s.mud = 0.0;
    s.jm = 0.0; s.deep = 0.0;
    let q = rp * 3.1 + x.lo.xyz * 0.11;
    let e = 0.12;
    let h0 = vnoise(q) + 0.5 * vnoise(q * 2.3 + 3.0);
    var g = vec3f(vnoise(q + vec3f(e, 0.0, 0.0)) + 0.5 * vnoise((q + vec3f(e, 0.0, 0.0)) * 2.3 + 3.0),
                  vnoise(q + vec3f(0.0, e, 0.0)) + 0.5 * vnoise((q + vec3f(0.0, e, 0.0)) * 2.3 + 3.0),
                  vnoise(q + vec3f(0.0, 0.0, e)) + 0.5 * vnoise((q + vec3f(0.0, 0.0, e)) * 2.3 + 3.0)) - h0;
    g = g / e;
    g -= n * dot(g, n);
    let gl = length(g);
    s.dn = -g * (0.16 / max(1.0, gl * 0.35)) * far;   // 细碎的起伏，斜得不多（太大了一面全是暗斑）
  }
  return s;
}

@fragment fn fs(i: BV) -> BOut {
  var o: BOut;
  let x = bks[i.id];
  let p = i.wp;
  let n = normalize(i.wn);
  let ln = i.ln;
  let ro = u.camPos.xyz;
  let dv = p - ro;
  let t = length(dv);
  let rd = dv / t;
  let res = u.misc.xy;
  let pxw = t * 2.0 * length(u.camUp.xyz) / res.y;
  let toon = u.wallB.w > 0.5;
  let jit = select(ign(i.pos.xy), 0.5, toon);
  let sh = shadowRay(p + n * 1.3, u.sunDir.xyz, jit) * fragShadow(p + n * 0.35, select(2.5, 0.75, toon), jit);
  let inGrid = p.x > 0.5 && p.x < u.dims.x - 0.5 && p.z > 0.5 && p.z < u.dims.z - 0.5 && p.y < u.dims.y - 0.5;
  var vis = 1.0;
  if (inGrid) { vis = skyVis(p, n); }
  let ao = volAO(p, n);
  let bs = chunkBrick(i.rp, ln, pxw, x);
  let fbn = bkFaceBurn(x, ln);   // 烟熏按面：原来在墙里的面、断开的面是干净的
  var tls: TileS;
  var col: vec3f;
  if (toon) {
    let tn = toonEarth(i.rp, 0.0, vec4f(0.0), pxw, x.r.w, fbn, 0.0, 0.0, 0.0, 0.0, 0, 1.0, bs, 0.0, tls, 0.0, ln);
    col = toonShade(p, n, tn, -rd, sh, ao, 0.0, vis, pxw);
    col = toonFog(col, t);
  } else {
    let lod = smoothstep(260.0, 1100.0, t);
    var s = earthSurf(i.rp, ln, x.r.w, fbn, 0.0, 0.0, 0.0, lod, 0.0, 0.0, 0, 1.0, bs, 0.0, tls, 0.0);
    s.n = normalize(bkq(x.q, s.n));
    col = shade(p, s, -rd, sh, ao * mix(0.34, 1.0, vis));
    col = fogMix(col, t, rd);
  }
  let dbg = u.misc.w;
  if (dbg > 0.5 && dbg < 1.5) { col = n * 0.5 + 0.5; }
  o.color = vec4f(col, 0.0);
  o.gd = vec4f(t, 0.0, 0.0, 0.0);
  return o;
}
`;

  // 砖画进太阳的阴影图（只写深度）
  SH.brickShadow = /* wgsl */ `
struct LU { lvp: mat4x4f, ldir: vec4f };
@group(0) @binding(0) var<uniform> lu: LU;
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> @builtin(position) vec4f {
  let x = bks[ii];
  if (x.b.w > 0.5) { return vec4f(2.0, 2.0, 2.0, 1.0); }
  let v = bkVert(vi, x);
  return lu.lvp * vec4f(v.wp, 1.0);
}
`;

  // ---------------------------------------------------------------- 粒子
  SH.particle = /* wgsl */ `
struct PV {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) col: vec4f,
  @location(2) kind: f32,                      // 形状：0 圆 1 条 2 硬边
  @location(3) @interpolate(flat) pk: f32,     // 粒子种类（particles.js 里的 K）
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) ps: vec4f, @location(1) col: vec4f, @location(2) sk: vec4f) -> PV {
  var Q = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let q = Q[vi];
  var o: PV;
  var wp: vec3f;
  if (dot(sk.xyz, sk.xyz) > 1e-6) {
    let toCam = normalize(u.camPos.xyz - ps.xyz);
    let side = normalize(cross(sk.xyz, toCam)) * ps.w;
    wp = ps.xyz + sk.xyz * (q.y * 0.5) + side * q.x;
  } else {
    wp = ps.xyz + (normalize(u.camRight.xyz) * q.x + normalize(u.camUp.xyz) * q.y) * ps.w;
  }
  o.pos = u.viewProj * vec4f(wp, 1.0);
  o.uv = q;
  o.col = col;
  let kf = floor(sk.w / 4.0 + 0.01);
  o.kind = sk.w - 4.0 * kf;
  o.pk = kf;
  return o;
}
@fragment fn fs(i: PV) -> @location(0) vec4f {
  if (u.wallB.w > 0.5) { return toonParticle(i.uv, i.col, i.pk); }
  let r2 = dot(i.uv, i.uv);
  var a = 1.0 - smoothstep(0.0, 1.0, r2);
  if (i.kind > 0.5 && i.kind < 1.5) {          // 拉长的条痕
    a = (1.0 - smoothstep(0.2, 1.0, abs(i.uv.x))) * (1.0 - smoothstep(0.4, 1.0, abs(i.uv.y)));
  } else if (i.kind > 1.5) {                    // 硬边碎屑
    a = step(r2, 0.85);
  }
  return i.col * a;
}
`;

  // ---------------------------------------------------------------- 后处理
  SH.post = /* wgsl */ `
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var psamp: sampler;
@group(0) @binding(2) var gdist: texture_2d<f32>;   // 沿视线的距离
@group(0) @binding(3) var<uniform> pu: vec4f;       // x：画风
struct VSO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VSO {
  var o: VSO;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
// 距离的倒数：在屏幕上，平面的 1/t 是线性的，所以它的二阶差分只在"深度断开"的地方不为零
fn gz(ip: vec2i) -> f32 {
  let dim = vec2i(textureDimensions(gdist));
  return 1.0 / textureLoad(gdist, clamp(ip, vec2i(0), dim - vec2i(1)), 0).r;
}
const P_INK = vec3f(0.0420, 0.0176, 0.0091);
@fragment fn fs(i: VSO) -> @location(0) vec4f {
  let fc = i.pos;
  let px = 1.0 / vec2f(textureDimensions(hdr));
  if (pu.x > 0.5) {
    // ---- 卡通：不做电影式的色调映射，只描轮廓线
    let h = textureSampleLevel(hdr, psamp, i.uv, 0.0);
    var tc = h.rgb;
    let ip = vec2i(fc.xy);
    let st = i32(max(1.0, round(f32(textureDimensions(gdist).y) / 1000.0)));
    let zc = gz(ip);
    let lap = abs(gz(ip + vec2i(st, 0)) + gz(ip - vec2i(st, 0)) - 2.0 * zc)
            + abs(gz(ip + vec2i(0, st)) + gz(ip - vec2i(0, st)) - 2.0 * zc);
    var edge = smoothstep(0.0035, 0.0075, lap / zc);
    edge *= smoothstep(1.0 / 3500.0, 1.0 / 1400.0, zc);   // 太远的地方不描
    edge *= 1.0 - clamp(h.a, 0.0, 1.0);                  // 烟尘挡住的地方不描
    tc = mix(tc, P_INK, edge * 0.92);
    let dv = i.uv - vec2f(0.5);
    tc *= 1.0 - dot(dv, dv) * 0.20;
    tc = pow(clamp(tc, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
    return vec4f(tc, 1.0);
  }
  var c = textureSampleLevel(hdr, psamp, i.uv, 0.0).rgb;
  // 很轻的辉光：只让火焰和高光溢出一点
  var g = vec3f(0.0);
  for (var k = 0; k < 8; k++) {
    let a = f32(k) * 0.7853982;
    let o1 = vec2f(cos(a), sin(a));
    g += max(textureSampleLevel(hdr, psamp, i.uv + o1 * px * 5.0, 0.0).rgb - vec3f(1.6), vec3f(0.0));
    g += max(textureSampleLevel(hdr, psamp, i.uv + o1 * px * 13.0, 0.0).rgb - vec3f(1.6), vec3f(0.0)) * 0.6;
  }
  c += g * 0.045;
  c *= 0.47;
  c = aces(c);
  let lum = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3f(lum), c, 1.14), vec3f(0.0));
  let d = i.uv - vec2f(0.5);
  c *= 1.0 - dot(d, d) * 0.55;
  c = pow(c, vec3f(1.0 / 2.2));
  let n = fract(sin(dot(fc.xy, vec2f(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 160.0;
  return vec4f(c, 1.0);
}
`;

  // 立方体顶点表
  SH.cube = (function () {
    const F = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
    ];
    const Q = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    const v = [], n = [];
    const f3 = (a) => `vec3f(${a[0].toFixed(1)}, ${a[1].toFixed(1)}, ${a[2].toFixed(1)})`;
    for (const [nn, a, b] of F) {
      n.push(f3(nn));
      for (const q of Q) v.push(f3([nn[0] + a[0] * q[0] + b[0] * q[1], nn[1] + a[1] * q[0] + b[1] * q[1], nn[2] + a[2] * q[0] + b[2] * q[1]]));
    }
    return `const CUBE_V = array<vec3f, 36>(${v.join(', ')});\nconst CUBE_N = array<vec3f, 6>(${n.join(', ')});\n`;
  })();
})(window.A);
