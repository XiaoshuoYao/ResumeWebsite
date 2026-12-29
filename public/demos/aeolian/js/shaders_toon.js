// 卡通画风：平涂色块 + 两段明暗 + 等深线
// 思路：不靠贴图细节，靠"线"和"色阶"说话 ——
//   · 没动过的墙皮是一种浅沙色；被蚀掉的地方刚露出来时是潮的橙褐色新土，晾一阵子褪成比墙皮略深的土色
//   · 蚀得越深颜色越重，每过一个深度就是一圈等深线，像地形图
//   · 小坑小槽靠棱上的亮边、缝里的暗边和轮廓墨线显形
(function (A) {
  'use strict';
  const SH = A.shaders;
  // 调色板按 sRGB 十六进制写，这里换算成线性
  const lin = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const f = (v) => Math.pow(v / 255, 2.2).toFixed(4);
    return `vec3f(${f((n >> 16) & 255)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
  };

  SH.toon = /* wgsl */ `
// ================================================================ 卡通画风
const INK = ${lin('#3A2418')};
const T_LIT = vec3f(1.0, 0.985, 0.95);
const T_SHADE = vec3f(0.44, 0.46, 0.98);     // 阴影偏蓝紫
const T_DEEP = vec3f(0.30, 0.29, 0.66);      // 缝隙深处
const T_SKIN_A = ${lin('#E6C28C')};
const T_SKIN_B = ${lin('#DEB67D')};
const T_SKIN_C = ${lin('#ECCD9C')};
const T_FRESH_0 = ${lin('#D68E4E')};      // 刚露出来的土（潮）：浅 → 深
const T_FRESH_1 = ${lin('#B76A3A')};
const T_FRESH_2 = ${lin('#7C4428')};
const T_AGED_0 = ${lin('#DDB47B')};       // 晾干以后：和墙皮接近，只按深度略略压一点
const T_AGED_1 = ${lin('#CFA169')};
const T_AGED_2 = ${lin('#AE8252')};
const T_INDOOR = vec3f(0.35, 0.36, 0.78);    // 屋里（头顶看不见天）
const T_PEB_A = ${lin('#F7EEDB')};
const T_PEB_B = ${lin('#8E7458')};
const T_RUB_A = ${lin('#DDB47C')};
const T_RUB_B = ${lin('#CDA068')};
const T_RUB_GAP = ${lin('#B88A58')};
const T_TIMBER = ${lin('#8A5A34')};
const T_TIMBER_G1 = ${lin('#8C735D')};    // 风化：灰褐 → 灰 → 银灰
const T_TIMBER_G2 = ${lin('#9A9082')};
const T_TIMBER_G3 = ${lin('#B0AAA0')};
const T_TIMBER_S = ${lin('#5F564C')};     // 水渍：暗灰褐（比烟熏、炭化浅得多）
const T_CHAR = ${lin('#2A201B')};
const T_SOOT = ${lin('#3B302C')};
const T_SMOKE = vec3f(0.62, 0.58, 0.57);      // 薄烟痕：乘在底色上
const T_BAKED = ${lin('#C7653F')};
const T_BAKED_D = ${lin('#974330')};
const T_GND_A = ${lin('#F4E4BE')};
const T_GND_B = ${lin('#F0DDB2')};
const T_GND_C = ${lin('#F7EACB')};
const T_WET1 = vec3f(0.76, 0.71, 0.68);      // 潮：压暗、偏棕（和偏蓝紫的阴影靠色相区分）
const T_WET2 = vec3f(0.74, 0.70, 0.70);      // 湿透：再压一档
const T_HAZE = ${lin('#F4E5C4')};
const T_SKY_Z = ${lin('#3F97C4')};
const T_SKY_M = ${lin('#8BCBD8')};
const T_SKY_H = ${lin('#F6EACB')};
const T_CLOUD = ${lin('#FFFAEC')};
const T_MESA_FAR = ${lin('#E3BE98')};
const T_MESA_NEAR = ${lin('#D69F78')};

fn aastep(th: f32, v: f32, fw: f32) -> f32 {
  let w = max(fw, 1e-5) * 0.75;
  return smoothstep(th - w, th + w, v);
}
// v 穿过 th 处的一条等值线，宽约 wpx 个像素
fn isoLine(th: f32, v: f32, fw: f32, wpx: f32) -> f32 {
  let d = abs(v - th) / max(fw, 1e-5);
  return 1.0 - smoothstep(wpx * 0.5, wpx * 0.5 + 1.0, d);
}

// 这一点被蚀掉了多深（体素）。浅处直接比对开局密度，深处查烘焙好的距离
fn erodeDepth(rp: vec3f) -> f32 {
  let r = textureSampleLevel(vol2, samp, rp / u.dims.xyz, 0.0).rg;
  if (r.x > 0.97) { return max(r.y * 16.0, 0.47); }
  return r.x - 0.5;
}

struct Toon {
  col: vec3f,     // 平涂底色
  ink: f32,       // 墨线覆盖
  gloss: f32,     // 水光
  rub: f32,       // 松散土（不画棱线）
  emis: vec4f,    // 自发光颜色 + 覆盖
};

// fw = fwidth(蚀深, 湿, 灼, 温)
// fr0 = 断面是不是刚露出来（1 → 0），gax = 木纹的轴
// wetv 是"看上去的湿"：比实际的湿慢半拍（world.js 的 wetShow），所以水浇上去是一小块慢慢洇开，不是整片立刻变色
// bm = 这里是砖的程度（0..1），bs = 砖缝（见 brickAt）；tlm = 这里是瓦的程度，ts = 瓦面（见 tileAt）
// agev = 木头的风化（0..1，见 woodAgeOf），nrm = 表面法线（坠落块是它自己静止坐标下的）
fn toonEarth(rp: vec3f, ed: f32, fw: vec4f, pxw: f32, wetv: f32, burnv: f32, loosev: f32, timberv: f32, tempv: f32, fr0: f32, gax: i32, bm: f32, bs: BrickS, tlm: f32, ts: TileS, agev: f32, nrm: vec3f) -> Toon {
  var o: Toon;
  let yr = rp.y - u.dims.w;
  let near = 1.0 - smoothstep(0.09, 0.24, pxw);
  let fwE = max(fw.x, 1e-5);

  // ---- 原墙皮：按模板的板高分成几道平涂色带
  let wv = (vnoise(vec3f(rp.x * 0.06, rp.z * 0.06, 1.7)) - 0.5) * 0.6;
  let cr = hash11(floor((yr + wv) / 9.0) * 1.371 + 2.1);
  var skin = mix(T_SKIN_A, T_SKIN_B, step(0.45, cr));
  skin = mix(skin, T_SKIN_C, step(0.8, cr));

  // ---- 蚀出来的土：越深越重，一圈圈等深线。头一档要磨进去小半格（一两厘米）才出现 ——
  // 墙皮底下紧挨着的还是一样的干土，擦掉薄薄一层不该立刻换一种颜色
  var T = array<f32, 8>(0.38, 0.85, 1.5, 2.3, 3.4, 5.0, 7.0, 10.0);
  // 潮气在墙芯里：断面离原来的墙面越深才越显潮（浅浅崩掉一层皮，露出来的也是干土）
  let fr = fr0 * smoothstep(0.3, 2.4, ed);
  var bi = 0.0;
  var ink = 0.0;
  for (var k = 0; k < 8; k++) {
    let th = T[k];
    bi += aastep(th, ed, fwE);
    let sp = max(0.28, th * 0.33);
    let fade = 1.0 - smoothstep(0.16, 0.38, fwE / sp);      // 线挤到一起就淡掉
    // 第一道（皮→新土）最重；越往深处线越淡，免得深坑里线条糊成一片
    let wgt = select(select(0.20, 0.34, k < 3), 0.85, k == 0);
    ink = max(ink, isoLine(th, ed, fwE, 1.1) * fade * wgt);
  }
  let fresh = clamp(bi, 0.0, 1.0);
  let b1 = clamp((bi - 1.0) / 3.5, 0.0, 1.0);
  let b2 = clamp((bi - 4.5) / 3.5, 0.0, 1.0);
  let fcol = mix(mix(T_FRESH_0, T_FRESH_1, b1), T_FRESH_2, b2);
  let acol = mix(mix(T_AGED_0, T_AGED_1, b1), T_AGED_2, b2);
  var col = mix(skin, mix(acol, fcol, fr), fresh);
  ink *= mix(0.72, 1.0, fr);

  // ---- 夯层的缝：细而断续；每三层一道板缝，画得实一些
  let ly = (yr + wv) / 3.0;
  let li = floor(ly + 0.5);
  let dj = abs(ly - li) * 3.0;
  let lw = pxw * 0.85;
  let isBoard = step(li - 3.0 * floor(li / 3.0), 0.5);
  let brk = smoothstep(0.40, 0.52, vnoise(vec3f(rp.x * 0.11, li * 3.71, rp.z * 0.11)));
  let jl = (1.0 - smoothstep(lw * 0.5, lw * 1.4, dj)) * mix(brk * 0.34, 0.5, isBoard) * mix(0.6, 0.8, fresh);
  ink = max(ink, jl);

  // ---- 骨料：近看才有的小石子，新土里更多
  if (near > 0.01) {
    let pb = cellNear(rp * 0.62);
    let prad = 0.13 + 0.2 * fract(pb.w * 7.31);
    let aa = pxw * 0.62;
    let pm = (1.0 - smoothstep(prad - aa, prad + aa, length(pb.xyz))) * step(pb.w, mix(0.10, 0.40, fresh)) * near;
    col = mix(col, mix(T_PEB_A, T_PEB_B, step(0.5, fract(pb.w * 13.7))), pm * 0.9);
  }

  // ---- 青砖：两三档灰蓝的平涂，一块一块略有深浅；灰缝是一道浅色细线，掏空了变成一道暗槽，槽底描一笔墨线。
  // 砖上不画蚀深的等深线、不画夯层缝（那是夯土的）
  if (bm > 0.001) {
    var kc = mix(BRK_TA, BRK_TB, step(0.5, bs.tone));
    kc = mix(kc, mix(BRK_TA, vec3f(1.0), 0.12), step(0.86, bs.tone));
    let dr = smoothstep(0.0, 1.0, bs.deep / max(bs.jm, 1e-3));
    let mc = mix(BRK_TM, BRK_TM * T_DEEP, dr * 0.85);
    kc = mix(kc, mc, bs.jm);
    kc = mix(kc, mix(kc, T_SKIN_A, 0.45), step(0.5, bs.mud)); // 掉下来的砖断面上残留的泥灰：土色，掺一半
    // 摔断的新茬：浅一档的砖芯色，近看一粒粒暗的气孔
    if (bs.fr > 0.5) {
      // 两档平涂的斑（断口不平）
      kc = mix(BRK_TF, BRK_TF * 0.88, step(0.56, vnoise(rp * 1.4 + 11.0)));
      if (near > 0.01) {
        let pc = cellNear(rp * 2.6);
        let aa = pxw * 0.8;
        let pore = (1.0 - smoothstep(0.15 - aa, 0.15 + aa, length(pc.xyz))) * step(pc.w, 0.7) * near;
        kc = mix(kc, BRK_TFP, pore * 0.85);
      }
    }
    col = mix(col, kc, bm);
    ink = mix(ink, bs.deep * 0.55, bm);
  }

  // ---- 小青瓦：两档灰蓝的平涂（合瓦亮一档），弧面向光的一半再亮一档、背光的一半暗一档；
  // 垄与垄之间、瓦头搭接处是墨线，瓦头前面一小条影子。瓦上不画蚀深的等深线和夯层缝
  if (tlm > 0.001) {
    // 一垄一个色（合瓦亮、仰瓦暗），整垄连成一条；块与块之间只差一点点
    var kc = mix(mix(TIL_TB, TIL_TA, ts.cv), mix(TIL_TB, TIL_TA, ts.cv) * 1.06, step(0.75, ts.tone) * ts.ok);
    let lit = ts.dn.x * u.sunDir.x;
    kc *= select(1.0, select(0.84, 1.1, lit > 0.0), abs(ts.dn.x) > 0.22);
    kc = mix(kc, kc * T_DEEP, step(0.5, ts.lip) * 0.55);
    col = mix(col, kc, tlm);
    ink = mix(ink, ts.ink * 0.6, tlm);
  }

  // ---- 松散土：一粒粒的土块
  let lm = smoothstep(0.35, 0.65, loosev);
  if (lm > 0.001) {
    let lc = cellNear(rp * 0.42);
    let aa = pxw * 0.42;
    let clod = 1.0 - smoothstep(0.42 - aa, 0.42 + aa, length(lc.xyz));
    var rc = mix(T_RUB_GAP, mix(T_RUB_A, T_RUB_B, step(0.5, fract(lc.w * 5.3))), clod);
    rc = mix(mix(T_RUB_A, T_RUB_B, 0.5), rc, 1.0 - smoothstep(0.12, 0.30, pxw));
    col = mix(col, rc, lm);
    ink *= 1.0 - lm;
  }
  o.rub = lm;

  // ---- 木头：几道木纹
  // 风化：发灰分三档平涂（褐 → 灰褐 → 灰 → 银灰），门槛顺纹上下错开一点（一绺一绺地灰过去，不是整面一下子变色）；
  // 旧到一定程度木纹线加重（起棱），再旧几笔顺纹的墨线裂纹；泡过水的地方一块块暗灰褐的水渍（不是烟熏、炭化那种近黑）
  let tm = smoothstep(0.3, 0.7, timberv);
  let gp = grainCoord(rp, gax);
  let av = agev + (woodStreak(gp) - 0.5) * 0.28;
  let fa = max(fwidth(av), 1e-4);
  let ckv = woodCheck(gp) - 0.5;
  let ckw = max(fwidth(ckv), 1e-5);
  if (tm > 0.001) {
    let gq = woodRing(gp);
    let gd = abs(fract(gq) - 0.5);
    let gw = pxw * 1.2;
    let g1 = aastep(0.24, av, fa);
    let g2 = aastep(0.42, av, fa);
    let g3 = aastep(0.58, av, fa);
    let gl = (1.0 - smoothstep(gw * 0.5, gw * 1.4, gd)) * mix(0.5, 0.75, g2) * (1.0 - smoothstep(0.10, 0.30, pxw));
    var tc = mix(T_TIMBER, T_TIMBER_G1, g1);
    tc = mix(tc, T_TIMBER_G2, g2);
    tc = mix(tc, T_TIMBER_G3, g3);
    let sb = woodBlot(gp) * 0.75 + woodWetSide(nrm, gax) * 0.32;
    // 水渍只在风化值过了"风能吹到的上限"（0.66，见 tools.js 的 AGE_WIND_MAX）以后才有：光被风吹的木头只发灰，不发暗
    let stn = aastep(0.6, sb, max(fwidth(sb), 1e-4)) * aastep(0.72, agev, fa);
    tc = mix(tc, T_TIMBER_S, stn * 0.85);
    col = mix(col, tc, tm);
    let chk = (1.0 - smoothstep(0.6, 1.6, abs(ckv) / ckw)) * step(0.6, woodCheckOn(gp)) * aastep(0.48, av, fa) * (1.0 - smoothstep(0.12, 0.3, pxw)) * (1.0 - smoothstep(0.08, 0.2, ckw));
    ink = mix(ink, max(gl, chk * 0.6), tm);
  }

  // ---- 火：熏黑 → 烧成砖红 → 烧透；木头炭化
  let fwB = max(fw.z, 1e-5);
  // 熏、烤的痕迹分两档：外面一圈发灰的薄烟痕，往里才是黑的
  let smoke = aastep(0.05, burnv, fwB);
  let soot = aastep(0.14, burnv, fwB);
  col = mix(col, col * T_SMOKE, smoke);
  let baked = aastep(0.45, burnv, fwB) * (1.0 - tm);
  let hardb = aastep(0.80, burnv, fwB) * (1.0 - tm);
  col = mix(col, mix(col * 0.3, T_SOOT, 0.7), soot);
  col = mix(col, T_BAKED, baked);
  col = mix(col, T_BAKED_D, hardb);
  // 烧过的浮土堆（木头烧塌下来的那一堆）：是焦黑的残堆，不是砖红的烧土面
  col = mix(col, mix(T_CHAR, T_SOOT, 0.35), lm * baked * 0.9);
  col = mix(col, T_CHAR, tm * aastep(0.25, burnv, fwB));
  let bfade = 1.0 - smoothstep(0.08, 0.2, fwB);
  ink = max(ink, max(isoLine(0.05, burnv, fwB, 1.0), isoLine(0.45, burnv, fwB, 1.0)) * 0.4 * bfade);
  // 烧硬的土面上的龟裂
  let cv = fbm3(rp * 0.38 + 70.0) - 0.5;
  let cw = max(fwidth(cv), 1e-5);
  ink = max(ink, (1.0 - smoothstep(0.6, 1.6, abs(cv) / cw)) * baked * 0.55 * near * (1.0 - smoothstep(0.05, 0.15, cw)));

  // ---- 水：分"潮"和"湿透"两档，边上一道水渍线
  let fwW = max(fw.y, 1e-5);
  let w1 = aastep(0.12, wetv, fwW);
  let w2 = aastep(0.55, wetv, fwW);
  col = mix(col, col * T_WET1, w1);
  col = mix(col, col * T_WET2, w2);
  ink = max(ink, isoLine(0.12, wetv, fwW, 1.0) * 0.55 * (1.0 - smoothstep(0.08, 0.2, fwW)) * (1.0 - lm));
  o.gloss = 0.35 * w1 + 0.65 * w2;

  // ---- 烧红
  let fwT = max(fw.w, 1e-5);
  let flick = (vnoise(rp * 0.9 + vec3f(0.0, u.camPos.w * 2.3, 0.0)) - 0.5) * 0.14 * step(0.2, tempv);
  let tv = tempv + flick;
  let h1 = aastep(mix(0.45, 0.30, tm), tv, fwT);
  let h2 = aastep(mix(0.72, 0.55, tm), tv, fwT);
  o.emis = vec4f(mix(vec3f(1.0, 0.46, 0.10), vec3f(1.0, 0.86, 0.36), h2), h1 * 0.92);

  o.col = col;
  o.ink = ink;
  return o;
}

fn toonGround(p: vec3f, wetv: f32, fwWet: f32, pxw: f32) -> Toon {
  var o: Toon;
  let q = vec3f(p.x, 13.7, p.z);
  let near = 1.0 - smoothstep(0.10, 0.30, pxw);
  // 大块的平涂色斑
  let m = fbm3(q * 0.013 + 5.0);
  var col = mix(T_GND_A, T_GND_B, aastep(0.5, m, fwidth(m)));
  let m2 = vnoise(q * 0.05 + 9.0);
  col = mix(col, T_GND_C, aastep(0.72, m2, fwidth(m2)) * 0.5);
  // 风纹：几道断续的弧线
  let rz = q.z * 0.16 + 2.6 * fbm3(q * 0.011 + 2.0) + 0.5 * vnoise(q * 0.045);
  let rw = max(fwidth(rz), 1e-5);
  let rmask = smoothstep(0.50, 0.60, vnoise(q * 0.021 + 17.0));
  var ink = (1.0 - smoothstep(0.6, 1.6, abs(fract(rz) - 0.5) / rw)) * rmask * (1.0 - smoothstep(0.06, 0.18, rw)) * 0.22;
  // 小石子
  if (near > 0.01) {
    let pb = cellNear(q * 0.5 + vec3f(0.0, 0.5, 0.0));
    let prad = 0.1 + 0.22 * fract(pb.w * 7.31);
    let aa = pxw * 0.5;
    let pm = (1.0 - smoothstep(prad - aa, prad + aa, length(pb.xyz))) * step(pb.w, 0.22) * near;
    col = mix(col, mix(T_PEB_A, T_PEB_B, step(0.45, fract(pb.w * 13.7))), pm * 0.85);
  }
  let fwW = max(fwWet, 1e-5);
  let w1 = aastep(0.12, wetv, fwW);
  let w2 = aastep(0.55, wetv, fwW);
  col = mix(col, col * T_WET1, w1);
  col = mix(col, col * T_WET2, w2);
  ink = max(ink, isoLine(0.12, wetv, fwW, 1.0) * 0.4 * (1.0 - smoothstep(0.08, 0.2, fwW)));
  o.col = col;
  o.ink = ink;
  o.gloss = 0.35 * w1 + 0.65 * w2;
  o.rub = 1.0;
  o.emis = vec4f(0.0);
  return o;
}

fn toonSky(rd: vec3f) -> vec3f {
  let h = rd.y;
  var c = mix(T_SKY_H, T_SKY_M, smoothstep(0.0, 0.24, h));
  c = mix(c, T_SKY_Z, smoothstep(0.18, 0.80, h));
  // 太阳：平涂圆盘 + 一圈光晕
  let sd = dot(rd, u.sunDir.xyz);
  c = mix(c, vec3f(1.0, 0.97, 0.84), smoothstep(0.984, 0.9925, sd) * 0.30);
  c = mix(c, vec3f(1.0, 0.985, 0.90), smoothstep(0.9966, 0.9971, sd));
  // 云：几条压扁的平涂色块（用方向的 xz 做坐标，绕一圈没有接缝）
  let d2 = normalize(rd.xz + vec2f(1e-5, 0.0));
  let cn = fbm3(vec3f(d2 * 2.3, h * 9.0 + 4.0)) + 0.25 * vnoise(vec3f(d2 * 9.0, h * 30.0));
  let cm = smoothstep(0.735, 0.75, cn) * smoothstep(0.05, 0.11, h) * smoothstep(0.62, 0.40, h);
  c = mix(c, T_CLOUD, cm * 0.92);
  // 远山：两层剪影
  let h1 = 0.014 + 0.055 * fbm3(vec3f(d2 * 2.6, 0.3)) + 0.018 * vnoise(vec3f(d2 * 9.0, 2.0));
  c = mix(c, T_MESA_FAR, smoothstep(h1 + 0.0012, h1 - 0.0012, h));
  let h2 = 0.004 + 0.034 * fbm3(vec3f(d2 * 3.7 + 5.0, 4.1)) + 0.010 * vnoise(vec3f(d2 * 14.0, 7.0));
  c = mix(c, T_MESA_NEAR, smoothstep(h2 + 0.0012, h2 - 0.0012, h));
  return c;
}

fn toonFog(col: vec3f, dist: f32) -> vec3f {
  return mix(col, T_HAZE, 1.0 - exp(-dist / 2600.0));
}

fn fireAmt(pos: vec3f, n: vec3f, f: vec4f) -> f32 {
  if (f.w <= 0.001) { return 0.0; }
  let d = f.xyz - pos;
  let r2 = dot(d, d);
  let ndl = max(dot(n, d * inverseSqrt(r2 + 1e-4)), 0.0) * 0.8 + 0.2;
  return f.w * ndl * 110.0 / (r2 + 60.0);
}

// 水光。照着真实的镜面反射去画的话，平地上是白花花一整片，碎土上是一地碎亮斑 —— 在平涂的画面里太"真"了。
// 这里画成手绘的样子：湿透的地方零星几笔短横（顺着画面的水平方向，两头收尖），每一笔隔一阵换个地方，
// 朝着光的那一带多几笔。amt：这一格里画不画的概率，pxw：一个像素有多大（体素）
fn glint(pos: vec3f, n: vec3f, V: vec3f, amt: f32, pxw: f32) -> f32 {
  let K = 0.17;                                         // 一格约 6 个体素，每格至多一笔
  let c = cellNear(pos * K);
  let r = c.xyz / K;                                    // 到这一笔中心的偏移
  let t = normalize(cross(n, V) + vec3f(1e-4, 0.0, 2e-4));
  let a = dot(r, t);
  let b = dot(r, cross(n, t));
  let sc = clamp(pxw / 0.11, 0.75, 1.7);                // 离远了画粗一点，不然就看不见了
  let tick = floor(u.camPos.w * 1.5 + c.w * 23.0);      // 各格各换各的，大约 0.7 秒一次
  let pick = fract(sin(c.w * 91.7 + tick * 12.9898) * 43758.5453);
  let L = mix(0.9, 1.6, fract(c.w * 5.3 + tick * 0.37)) * sc;
  let wd = 0.17 * sc * (1.0 - (a * a) / (L * L));
  let e = pxw * 0.7;
  let m = (1.0 - smoothstep(wd - e, wd + e, abs(b))) * step(abs(a), L) * step(abs(dot(r, n)), 1.2);
  return m * step(pick, amt) * (1.0 - smoothstep(0.3, 0.55, pxw));
}

// 两段明暗 + 缝隙暗部；curv：凸棱为负、凹缝为正
// vis = 头顶看得见多少天（0 屋里 / 1 露天）；pxw = 一个像素有多大（体素）
fn toonShade(pos: vec3f, n: vec3f, tn: Toon, V: vec3f, sh: f32, ao: f32, curv: f32, vis: f32, pxw: f32) -> vec3f {
  let L = u.sunDir.xyz;
  let lit = smoothstep(0.10, 0.19, dot(n, L)) * smoothstep(0.14, 0.30, sh);
  let deep = 1.0 - smoothstep(0.28, 0.36, ao);
  var c = mix(tn.col * T_SHADE, tn.col * T_LIT, lit);
  c = mix(c, tn.col * T_INDOOR, (1.0 - vis) * (1.0 - lit));
  c = mix(c, tn.col * T_DEEP, deep * (1.0 - 0.55 * lit));
  // 棱上提亮、缝里压暗 —— 小坑小槽靠这个显形
  let solid = 1.0 - tn.rub;
  let rim = smoothstep(0.72, 0.84, -curv) * solid;
  let crs = smoothstep(0.72, 0.84, curv) * solid;
  c = mix(c, c * 1.10 + vec3f(0.055, 0.05, 0.035), rim * (0.35 + 0.65 * lit));
  c = mix(c, c * vec3f(0.70, 0.64, 0.74), crs);
  // 火光：两档
  let fl = fireAmt(pos, n, u.fireA) + fireAmt(pos, n, u.fireB);
  c = mix(c, c * vec3f(1.18, 0.92, 0.70) + vec3f(0.10, 0.035, 0.0), smoothstep(0.07, 0.10, fl) * 0.8);
  c = mix(c, tn.col * vec3f(1.25, 0.90, 0.55) + vec3f(0.16, 0.06, 0.0), smoothstep(0.30, 0.36, fl) * 0.8);
  // 湿透的面上几笔水光（只是潮的不画）
  if (tn.gloss > 0.55) {
    let H = normalize(L + V);
    let toward = smoothstep(0.75, 0.96, dot(normalize(mix(n, vec3f(0.0, 1.0, 0.0), 0.7 * tn.rub)), H));
    let g = glint(pos, n, V, mix(0.4, 0.9, toward) * smoothstep(0.55, 0.9, tn.gloss), pxw);
    c = mix(c, vec3f(1.0, 0.99, 0.95), g * mix(0.6, 0.92, lit));
  }
  c = mix(c, INK, tn.ink);
  c = mix(c, tn.emis.rgb, tn.emis.a);
  return c;
}

// 粒子：硬边的平涂小色块。col 是 particles.js 写进来的预乘颜色，pk 是粒子种类
fn toonParticle(uv: vec2f, col: vec4f, pk: f32) -> vec4f {
  let r2 = dot(uv, uv);
  let disc = 1.0 - smoothstep(0.76, 0.86, r2);
  let pa = col.a;
  var c = vec3f(1.0);
  var a = 0.0;
  if (pk < 0.5) {                 // 雨丝
    c = vec3f(0.86, 0.95, 1.0);
    a = (1.0 - smoothstep(0.35, 0.6, abs(uv.x))) * (1.0 - smoothstep(0.75, 1.0, abs(uv.y))) * 0.6;
  } else if (pk < 1.5) {          // 水花
    c = vec3f(0.92, 0.98, 1.0);
    a = disc * clamp(pa * 2.4, 0.0, 0.9);
  } else if (pk < 2.5) {          // 扬尘
    c = ${lin('#F0DDB6')};
    a = disc * clamp(pa * 5.5, 0.0, 0.5);
  } else if (pk < 3.5) {          // 烟
    c = ${lin('#6F6670')};
    a = disc * clamp(pa * 2.0, 0.0, 0.36);
  } else if (pk < 4.5) {          // 火苗：上尖下圆，按年龄黄 → 橙 → 红
    let f = col.r / 2.6;
    let age = clamp((1.25 - 2.6 * col.g / max(col.r, 1e-4)) / 1.02, 0.0, 1.0);
    c = mix(vec3f(1.0, 0.86, 0.30), vec3f(1.0, 0.55, 0.12), smoothstep(0.12, 0.18, age));
    c = mix(c, vec3f(0.90, 0.28, 0.08), smoothstep(0.42, 0.48, age));
    let w = 1.0 - 0.75 * smoothstep(-0.2, 1.0, uv.y);
    let d = length(vec2f(uv.x / max(w, 0.15), uv.y));
    a = (1.0 - smoothstep(0.80, 0.90, d)) * smoothstep(0.06, 0.14, f);
  } else if (pk < 5.5) {          // 火星
    c = vec3f(1.0, 0.78, 0.28);
    a = disc * clamp(col.r / 9.0 * 1.6, 0.0, 1.0);
  } else if (pk < 6.5 || pk > 8.5) { // 碎屑：带墨边的小土块（9 = 砖崩下来的青灰碎屑，一样画）
    let base = clamp(col.rgb / max(pa, 1e-3) * 0.9, vec3f(0.0), vec3f(1.0));
    c = mix(base, INK, smoothstep(0.42, 0.52, r2));
    a = disc * smoothstep(0.1, 0.4, pa);
  } else if (pk < 7.5) {          // 蒸汽
    c = vec3f(0.97, 0.98, 1.0);
    a = disc * clamp(pa * 5.0, 0.0, 0.55);
  } else {                        // 风沙
    c = vec3f(0.99, 0.93, 0.78);
    a = (1.0 - smoothstep(0.3, 0.6, abs(uv.x))) * (1.0 - smoothstep(0.6, 1.0, abs(uv.y))) * clamp(pa * 5.0, 0.0, 0.6);
  }
  return vec4f(c * a, a);
}
`;

  // 卡通画风的瓦（tiles.js 的实体瓦）：青灰的平涂，合瓦亮一档、仰瓦暗一档，一片一片略有深浅（三档）；
  // 合瓦的两条长边描墨线（一垄一垄顺坡下来的线），每片的下端描一道淡线（一行一行的瓦口），离远了线就淡掉。
  // 只在瓦的着色器里用（要 Tile 这个结构，见 shaders.js 的 tileMesh）
  SH.toonTile = /* wgsl */ `
const TT_COVER = ${lin('#A7AFB4')};
const TT_TROUGH = ${lin('#8E979E')};
const TT_RIDGE = ${lin('#9BA3A9')};
const TT_BODY = ${lin('#B4B6B3')};       // 断面（端面、长边）：瓦胎的颜色
const TT_FRESH = ${lin('#D3CFC4')};      // 碎块上新断开的断口：瓦胎，比原来的瓦边还浅
const TT_W_ROW = 0.8;                       // 垄线（合瓦长边）
const TT_W_COURSE = 0.38;                   // 瓦口线（每片下端）

const TT_FIRED = ${lin('#6E5D57')};      // 烧透了的瓦胎：发红的暗灰
fn toonTile(x: Tile, ab: vec3f, kd: f32, pxw: f32, rd: vec3f, mk: f32) -> Toon {
  var o: Toon;
  var col = select(select(TT_RIDGE, TT_COVER, kd < 1.5), TT_TROUGH, kd < 0.5);
  col *= select(select(1.0, 1.05, x.m.x > 0.67), 0.95, x.m.x < 0.33);
  // 碎块新断开的边（面号加了 8）：浅色的瓦胎，带一点颗粒，不描墨（外轮廓已经有描边，再描就是双线）
  let frac = ab.z > 7.5;
  let face = select(ab.z, ab.z - 8.0, frac);
  if (face > 1.5) { col = mix(col, TT_BODY, 0.5); }
  if (frac) { col = TT_FRESH * select(1.0, 0.93, hash31(vec3f(floor(ab.x * 14.0), floor(ab.y * x.sh.x * 5.0), x.m.x * 97.0)) > 0.6); }
  // 线：到长边、到下端的距离（体素），线宽约一个像素
  let phi = x.p.w;
  let Rb = mix(x.sh.y, x.sh.z, ab.y) / (2.0 * sin(phi));
  let de = (1.0 - abs(ab.x)) * phi * Rb;
  let dl = ab.y * x.sh.x;
  // 线宽按屏幕上的实际导数算（斜着看的时候顺坡方向压得很扁）；一行瓦在屏幕上挤到几个像素以内，瓦口线就淡掉，免得低角度看过去密成一片
  let fe = max(fwidth(de), 1e-4);
  let fl = max(fwidth(dl), 1e-4);
  let lm = 1.0 - smoothstep(fe * 0.5, fe * 1.1, de);
  let lc = 1.0 - smoothstep(fl * 0.5, fl * 1.1, dl);
  let az = tqrot(x.q, vec3f(0.0, 0.0, 1.0));
  let ax = tqrot(x.q, vec3f(1.0, 0.0, 0.0));
  let cpx = 2.0 * sqrt(max(1.0 - dot(rd, az) * dot(rd, az), 0.0)) / pxw;    // 一行瓦（露 2 格）在屏幕上多少像素
  let rpx = 5.0 * sqrt(max(1.0 - dot(rd, ax) * dot(rd, ax), 0.0)) / pxw;    // 一片瓦宽多少像素
  let wr = select(TT_W_ROW, TT_W_ROW * 0.5, kd < 0.5) * smoothstep(3.0, 7.0, rpx);
  let wc = select(TT_W_COURSE, 0.6, kd > 1.5) * smoothstep(4.0, 9.0, cpx);
  // 瓦端、瓦边这几个窄面：在屏幕上只有一两个像素宽时整面涂墨（就是那条线）；离近了变宽，就只当瓦胎，不再是一整条黑带
  let thin = 1.0 - smoothstep(2.0, 4.0, x.sh.w / pxw);
  var ink = 0.0;
  if (face < 1.5) { ink = max(lm * wr, lc * wc); }
  else if (frac) { ink = 0.0; }
  else if (face > 3.5) { ink = wr * thin; }
  else { ink = wc * thin; }
  ink *= 1.0 - smoothstep(0.35, 0.7, pxw);
  // 火烧的痕迹（tilemarks.js）三档：外圈一层薄烟痕，往里是黑的，烧透的地方是发红的暗灰（过了火的瓦胎）
  // （不放在 if 里：fwidth 要在一致的控制流里）
  let md = mk + (vnoise(vec3f(ab.x * 6.0, ab.y * x.sh.x * 1.4, x.m.x * 31.0)) - 0.5) * 0.1 * step(0.02, mk);
  let mfw = max(fwidth(md), 1e-4);
  col = mix(col, col * T_SMOKE, aastep(0.07, md, mfw));
  col = mix(col, mix(col * 0.3, T_SOOT, 0.7), aastep(0.33, md, mfw));
  col = mix(col, TT_FIRED, aastep(0.8, md, mfw));
  // 湿：两档（潮 / 湿透），压暗偏棕，和墙一样
  let w1 = step(0.12, x.m.y);
  let w2 = step(0.55, x.m.y);
  col = mix(col, col * T_WET1, w1);
  col = mix(col, col * T_WET2, w2);
  o.col = col;
  o.ink = ink;
  o.gloss = 0.35 * w1 + 0.65 * w2;
  o.rub = 0.0;
  o.emis = vec4f(0.0);
  return o;
}
`;
})(window.A);
