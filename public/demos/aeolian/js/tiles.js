// 瓦：屋面上的每一片小青瓦都是一个独立的实体（位置、朝向、形状、状态各记一份），按合瓦（阴阳瓦）的铺法铺在硬山顶上。
// 这里只管数据和铺法（开局、重置时按 W.roof 和下面的参数重新铺一遍）；画在 renderer.js（每片一个实例，真的弧形瓦片网格）。
// 往后的物理（滑落、碰撞、碎裂、风、雨）直接改这里的数组，改完调 touch(i)，渲染那边只重传改过的那一段。
//
// 一片瓦（板瓦）的形状，在它自己的坐标里（单位：体素）：
//   z 轴顺着瓦长，z = -L/2 是"下端"（铺在坡上时朝檐口、露在外面的那头），z = +L/2 是"上端"（压在上一片底下的那头）；
//   横截面是一段圆弧（圆心角 2φ，轴顺着 z），凸面朝 +y（"∩"），弧宽（弦长）从下端的 w0 线性变到上端的 w1；
//   厚 th，沿半径方向。弧的中面上一点 = (R sinθ, Ya + R (cosθ - 1), z)，|θ| ≤ φ，R = w/(2 sinφ)：
//   拱顶那条线在 y = Ya 处、和 z 轴平行（大小头的 R 不一样，拱顶仍是一条直线，叠瓦就是拱顶线平行地压着）；
//   Ya = Rm (1 - sinφ/φ)，Rm 是半中间那截的 R —— 这样原点就在形心上（两头差不到 0.02）。
// 仰瓦（底瓦，凹面朝上）就是同一个形状绕自己的 z 轴转半圈；合瓦（盖瓦）和脊瓦凸面朝上。三种瓦只差朝向。
(function (A) {
  'use strict';
  const W = A.world;

  // ---------------- 参数（都在这里）----------------
  const P = {
    L: 5.0, // 瓦长（20cm）
    W_WIDE: 5.0, // 大头宽
    W_NARROW: 4.5, // 小头宽
    RISE: 1.0, // 大头的弧高（拱起多少）：和宽一起定下圆心角，约四分之一圆
    THICK: 0.4, // 厚（比真瓦略厚一点，边才看得出来）
    // 垄距 = 椽距（W.house.RDX，每根椽子上一垄合瓦，见 input.coverXs）
    EXPOSE: 2.0, // 每一行瓦露出来的长度（压六露四）的目标值：实际值按"整数行正好从檐口铺到屋脊"取最近的
    EAVE_PROJ: 1.25, // 檐口第一行瓦伸出檐线多少（顺坡量）
    RIDGE_MARGIN: 0.3, // 最上面一行瓦的上端离屋脊还差多少（顺坡量）
    CLEAR: 0.1, // 瓦和底下搁着的东西（椽子顶、墙顶）之间留的一点空（体素画出来的等值面和解析的面差不到 0.1）
    RIDGE_EXPOSE: 2.5, // 脊瓦每片露出来的长度
    // 手铺的不齐：位置、角度、尺寸上的一点随机（定种子，重置后一模一样）
    SEED: 1907,
    JIT_X: 0.1, // 横向
    JIT_S: 0.06, // 顺坡
    JIT_YAW: 0.012, // 绕屋面法向转（弧度）
    JIT_ROLL: 0.012, // 绕瓦长转（弧度）
    JIT_SIZE: 0.05, // 长、宽的相对误差
    // 瓦比屋面平多少按"露长 × sin(倾角差) = 瓦厚 + STACK_SLACK"定：多出来的这一点让每行瓦的上端都落回泥面上，
    // 不然大小头、手铺的歪带来的一点点余量会一行一行累积上去，越往屋脊瓦越浮
    STACK_SLACK: 0.15,
    EAVE_COVER_IN: 0.7,
  };
  const gapStat = [];
  const MAX = 8192; // 最多多少片（含碎成的小块）；渲染那边的实例缓冲按这个开。满了以后再碎的瓦少碎几块（见 tilephys.js 的 breakTile）
  const GPU_STRIDE = 28; // 每片传给着色器的 float 个数（见 pack）
  const RCS = 12; // 睡着的瓦记几个搁置点（见 tilephys.js 的 rest）
  const KIND = { trough: 0, cover: 1, ridge: 2 };

  const T = (A.tiles = {
    P, MAX, KIND, GPU_STRIDE, n: 0, version: 0,
    // ---- 每片一份（下标 i）
    pos: new Float32Array(MAX * 3), // 形心的世界坐标
    quat: new Float32Array(MAX * 4), // 朝向（x y z w）：瓦自己的坐标 → 世界
    kind: new Uint8Array(MAX), // 0 仰瓦 1 合瓦 2 脊瓦
    shape: new Float32Array(MAX * 5), // L, w0（下端宽）, w1（上端宽）, th, φ（半圆心角）
    // 只画瓦的一部分（碎块用）：碎块是 (a, b) 平面上的一个凸四边形（a = θ/φ，-1..1 横向；b = z/L + 0.5，0..1 顺长），
    // 四个角按 (u, v) = (0,0) (1,0) (0,1) (1,1) 排：clip 是四个角的 a，clip2 是四个角的 b。整片瓦 = (-1, 1, -1, 1) / (0, 0, 1, 1)
    clip: new Float32Array(MAX * 4),
    clip2: new Float32Array(MAX * 4),
    m: new Float64Array(MAX), // 质量（体素质量：体积 × 1）；碎块按面积分，几块加起来正好是原来那片
    gen: new Uint8Array(MAX), // 0 整片，1 碎过一次的碎块，2 碎块又碎了（不再碎）
    parent: new Int32Array(MAX), // 碎块是从哪一片碎下来的（整片是它自己）
    // 原来铺的位姿（重置核对、"还在原位附近"用）
    opos: new Float32Array(MAX * 3), oquat: new Float32Array(MAX * 4),
    // 睡着（state 2）的瓦记下来的搁置点：每片 RCS 个槽，rcT = -1 实土（体素）、-2 地面、-3 木头刚体、-4 浮土堆，≥0 搁在那片瓦上；
    // rcP 每个槽 6 个数：世界坐标（搁在体素上的是贴着表面的那一点）、这一点在那片瓦自己坐标里的位置（看它动没动）
    RCS, rcN: new Uint8Array(MAX), rcT: new Int32Array(MAX * RCS), rcP: new Float32Array(MAX * RCS * 6),
    state: new Uint8Array(MAX), // 见 T.STATE
    hidden: new Uint8Array(MAX), // 1 = 不画（调试、或者已经碎没了）
    seed: new Uint32Array(MAX), // 这一片自己的随机种子
    tone: new Float32Array(MAX), // 色差 0..1（窑里烧出来深浅不一）
    wet: new Float32Array(MAX), // 湿 0..1（只管显示）
    soot: new Float32Array(MAX), // 烟熏 0..1（只管显示）
    // ---- 铺法上的位置：坡（1 前坡，-1 后坡，0 屋脊）、垄号（从左山 x 小的那头数，偶数是合瓦垄，奇数是仰瓦垄；脊瓦是从右山数的第几片）、行号（从檐口往上数）
    slope: new Int8Array(MAX),
    row: new Int16Array(MAX),
    course: new Int16Array(MAX),
    // 谁压着谁：underList[underStart[i] .. underStart[i+1]) 是盖在 i 底下（和它重叠、比它低）的瓦，over 反过来
    underStart: new Int32Array(MAX + 1), underList: new Int32Array(MAX * 16),
    overStart: new Int32Array(MAX + 1), overList: new Int32Array(MAX * 16),
    // 传给 GPU 的一份（pack 填）
    gpu: new Float32Array(MAX * GPU_STRIDE),
    // 原位的瓦描边时用的"屋面包络面"（见 renderer / 着色器）：按坡一张平面 n·p = d
    env: new Float32Array(MAX * 4),
    dirtyLo: 0, dirtyHi: -1,
    layout: null,
  });

  // ---------------- 小工具：四元数 ----------------
  function qFromBasis(out, o, lx, ly, lz) {
    // 列向量 lx ly lz 组成的旋转矩阵 → 四元数
    const m00 = lx[0], m10 = lx[1], m20 = lx[2], m01 = ly[0], m11 = ly[1], m21 = ly[2], m02 = lz[0], m12 = lz[1], m22 = lz[2];
    const tr = m00 + m11 + m22;
    let x, y, z, w;
    if (tr > 0) {
      const S = Math.sqrt(tr + 1) * 2;
      w = 0.25 * S; x = (m21 - m12) / S; y = (m02 - m20) / S; z = (m10 - m01) / S;
    } else if (m00 > m11 && m00 > m22) {
      const S = Math.sqrt(1 + m00 - m11 - m22) * 2;
      w = (m21 - m12) / S; x = 0.25 * S; y = (m01 + m10) / S; z = (m02 + m20) / S;
    } else if (m11 > m22) {
      const S = Math.sqrt(1 + m11 - m00 - m22) * 2;
      w = (m02 - m20) / S; x = (m01 + m10) / S; y = 0.25 * S; z = (m12 + m21) / S;
    } else {
      const S = Math.sqrt(1 + m22 - m00 - m11) * 2;
      w = (m10 - m01) / S; x = (m02 + m20) / S; y = (m12 + m21) / S; z = 0.25 * S;
    }
    const l = 1 / Math.hypot(x, y, z, w);
    out[o] = x * l; out[o + 1] = y * l; out[o + 2] = z * l; out[o + 3] = w * l;
  }
  function qrot(q, o, v) {
    const qx = q[o], qy = q[o + 1], qz = q[o + 2], qw = q[o + 3];
    const tx = 2 * (qy * v[2] - qz * v[1]), ty = 2 * (qz * v[0] - qx * v[2]), tz = 2 * (qx * v[1] - qy * v[0]);
    return [v[0] + qw * tx + (qy * tz - qz * ty), v[1] + qw * ty + (qz * tx - qx * tz), v[2] + qw * tz + (qx * ty - qy * tx)];
  }
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  // v 绕单位轴 ax 转 ang（罗德里格斯）
  function rotAxis(v, ax, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), d = (v[0] * ax[0] + v[1] * ax[1] + v[2] * ax[2]) * (1 - c), k = cross(ax, v);
    return [v[0] * c + k[0] * s + ax[0] * d, v[1] * c + k[1] * s + ax[1] * d, v[2] * c + k[2] * s + ax[2] * d];
  }


  // ---------------- 铺瓦的两个输入（屋面换了做法，只改这里，整个屋面就按新的重铺）----------------
  // support(x, z)：瓦底下能搁东西的面在 (x, z) 处的世界高度，没有东西的地方给 -1e9。
  //   冷摊瓦：椽子正上方给椽子顶面（W.roof.under），椽子之间给墙顶（W.roof.seat，只在底下真有墙的地方），别处 -1e9。
  //   铺法在每片瓦的整个宽度上取样，所以仰瓦两条长边搁在两根椽子上、中间悬空，也照样算得出来。
  // coverXs()：合瓦垄（盖瓦）中线的 x，从左到右；仰瓦垄在相邻两垄合瓦的正中间。
  //   冷摊瓦：每根椽子正上方一垄合瓦（头尾两根椽子压在山墙顶上，上面那两垄就是梢垄，外边和山墙外皮齐平）
  const INPUT = (T.input = {
    //   给的是体素画出来的那张面（实土 = 0.5 的等值面）的高度，不是解析的面：体素在椽子的棱上是圆的，比解析的面低半格左右，
    //   照解析的面铺，瓦搁在椽子棱上的那一头会悬空一指
    support: (x, z) => {
      const R = W.roof;
      let y;
      if (R.rafterAt(x, z) >= 0) y = R.under(z);
      else if (R.inside(x, z)) y = R.seat(x, z);
      else return -1e9;
      // 从解析面往上 0.3 到往下 1.2 之间二分找等值面（下面没实土就是没东西搁）
      let hi = y + 0.3, lo = y - 1.2;
      if (solidAt(x, lo, z) <= 0.5) return -1e9;
      if (solidAt(x, hi, z) > 0.5) return hi;
      for (let it = 0; it < 9; it++) { const m = 0.5 * (hi + lo); if (solidAt(x, m, z) > 0.5) lo = m; else hi = m; }
      return lo;
    },
    coverXs: () => W.roof.rafters.xs.slice(),
  });

  // ---------------- 铺瓦 ----------------
  // 横截面（垂直于瓦长）上的轮廓，都从拱顶量起（th = 厚，sp / cp = sinφ / cosφ，Rr = 这一截的中面半径）
  const sag = (r, dx) => r - Math.sqrt(Math.max(r * r - dx * dx, 0));
  // 仰瓦（"∪"）：外弧最低点在 0，横向 dx 处顶面多高（-1e9 = 那里没有瓦）
  function troughTop(dx, Rr, th, sp, cp) {
    const ri = Rr - th / 2, ro = Rr + th / 2, adx = Math.abs(dx);
    if (adx <= ri * sp) return th + sag(ri, adx);
    if (adx <= ro * sp) return ro - (adx * cp) / sp; // 瓦边的断面
    return -1e9;
  }
  // 仰瓦：外弧最低点在 0，横向 dx 处底面多高（1e9 = 那里没有瓦）
  function troughBot(dx, Rr, th, sp) {
    const ro = Rr + th / 2, adx = Math.abs(dx);
    return adx <= ro * sp ? sag(ro, adx) : 1e9;
  }
  // 合瓦（"∩"）：内弧拱顶在 0，横向 dx 处底面多高（1e9 = 那里没有瓦）
  function coverBot(dx, Rr, th, sp, cp) {
    const ri = Rr - th / 2, adx = Math.abs(dx);
    if (adx <= ri * sp) return -sag(ri, adx);
    if (adx <= (Rr + th / 2) * sp) return -ri + (adx * cp) / sp;
    return 1e9;
  }
  // 两片同向的弧拱顶对齐叠着：贴合的两个面半径 ra（弯得急的那面该是它）、rb，上面那片的拱顶还得再抬多少才不扎进去
  // 两片同向的弧叠着（上面那片的中线比下面的偏出 dl）：上面那片的拱顶比下面那片贴合面的拱顶至少还得高多少。
  // 合瓦（∩）：ru = 上片内弧、rl = 下片外弧；仰瓦（∪）：ru = 上片外弧、rl = 下片内弧（cup = true）
  const nestC = new Map();
  function nest(ru, rl, dl, sp, cup) {
    const key = Math.round(ru * 50) + ',' + Math.round(rl * 50) + ',' + Math.round(dl * 50) + (cup ? 'u' : 'n');
    let v = nestC.get(key);
    if (v !== undefined) return v;
    v = 0;
    for (let q = 0; q <= 40; q++) {
      const dx = (q / 20 - 1) * ru * sp, dd = dx + dl;
      if (Math.abs(dd) > rl * sp) continue;
      v = Math.max(v, cup ? sag(rl, dd) - sag(ru, dx) : sag(ru, dx) - sag(rl, dd));
    }
    nestC.set(key, v);
    return v;
  }

  T.build = function () {
    T.n = 0; T.version++;
    T.dirtyLo = 0; T.dirtyHi = -1;
    T.layout = null;
    const R = W.roof;
    if (!R) { settle(); return; }
    T.state.fill(0); T.hidden.fill(0); T.wet.fill(0); T.soot.fill(0); T.rcN.fill(0);
    gapStat.length = 0; T.gapStat = gapStat;
    const t0 = performance.now();
    const s = R.slope, c = R.cos, L = P.L, th = P.THICK;
    const PHI = 2 * Math.atan((2 * P.RISE) / P.W_WIDE);
    const sp = Math.sin(PHI), cp = Math.cos(PHI), KC = sp / PHI;
    const rOf = (w) => w / (2 * sp);
    const yaOf = (w0, w1) => rOf(0.5 * (w0 + w1)) * (1 - KC); // 拱顶中面离形心多高
    const rnd = (k1, k2, ch) => A.ihash(k1 * 131 + 7, k2 * 977 + ch * 31 + 3, P.SEED) * 2 - 1;

    // ---- 垄：合瓦垄在 coverXs，仰瓦垄在两垄合瓦正中间；垄号 j 从左往右，偶数合瓦、奇数仰瓦
    const cx = INPUT.coverXs();
    const rowXs = [];
    for (let k = 0; k < cx.length; k++) { rowXs.push(cx[k]); if (k + 1 < cx.length) rowXs.push(0.5 * (cx[k] + cx[k + 1])); }
    const NR = rowXs.length;
    const gx0 = R.gables.left, gx1 = R.gables.right, span = gx1 - gx0;
    // 横向取样（相对垄中线），算搁置时用：支撑面在这些点上取
    const DXS = [];
    for (let k = -11; k <= 11; k++) DXS.push(k * 0.25); // 椽子的棱（离垄中线 ±1.5）正好落在取样点上
    // 合瓦搁在一边的仰瓦上：合瓦内弧拱顶至少比那片仰瓦外弧最低点高多少（off = 两垄中线的横向距离），按半径缓存
    const dAc = new Map();
    const dA = (Rc, Rt, off) => {
      const key = Math.round(Rc * 40) + ',' + Math.round(Rt * 40) + ',' + Math.round(off * 20);
      let v = dAc.get(key);
      if (v !== undefined) return v;
      v = -1e9;
      for (let q = 0; q <= 60; q++) {
        const dx = (q / 30 - 1) * (Rc + th / 2) * sp;
        v = Math.max(v, troughTop(dx - off, Rt, th, sp, cp) - coverBot(dx, Rc, th, sp, cp));
      }
      dAc.set(key, v);
      return v;
    };

    let n = 0;
    const ul = []; // 每片底下压着的瓦（铺完再压成 CSR）
    const idx = {}; // "坡,垄,行" → 下标
    const key = (sd, j, k) => sd + ',' + j + ',' + k;
    const DS = 0.1; // 顺坡的采样间距
    const slopes = [];

    function put(kd, pos, lx, ly, lz, w0, w1, len, sd, j, k, sdk) {
      const i = n++;
      T.pos[i * 3] = pos[0]; T.pos[i * 3 + 1] = pos[1]; T.pos[i * 3 + 2] = pos[2];
      qFromBasis(T.quat, i * 4, lx, ly, lz);
      T.kind[i] = kd;
      const o = i * 5;
      T.shape[o] = len; T.shape[o + 1] = w0; T.shape[o + 2] = w1; T.shape[o + 3] = th; T.shape[o + 4] = PHI;
      T.clip[i * 4] = -1; T.clip[i * 4 + 1] = 1; T.clip[i * 4 + 2] = -1; T.clip[i * 4 + 3] = 1;
      T.clip2[i * 4] = 0; T.clip2[i * 4 + 1] = 0; T.clip2[i * 4 + 2] = 1; T.clip2[i * 4 + 3] = 1;
      T.m[i] = len * 0.5 * (w0 + w1) * (PHI / Math.sin(PHI)) * th;
      T.gen[i] = 0; T.parent[i] = i; T.rcN[i] = 0;
      for (let k = 0; k < 3; k++) T.opos[i * 3 + k] = pos[k];
      for (let k = 0; k < 4; k++) T.oquat[i * 4 + k] = T.quat[i * 4 + k];
      T.state[i] = 0; T.hidden[i] = 0;
      T.seed[i] = (A.ihash(sd + 5, j * 389 + 11, k * 7919 + P.SEED) * 4294967296) >>> 0;
      T.tone[i] = (rnd(sdk, j, 9) + 1) * 0.5;
      T.wet[i] = 0; T.soot[i] = 0;
      T.slope[i] = sd; T.row[i] = j; T.course[i] = k;
      ul[i] = [];
      return i;
    }

    // ---- 两坡
    for (const sd of [1, -1]) {
      const zE = sd > 0 ? R.eaves.front.z : R.eaves.back.z;
      const Sl = Math.abs(R.ridge.z - zE) / c; // 坡长（屋面，从檐口边到屋脊）
      const yP = (z) => R.under(z); // 椽子顶面：σ、n 从它量
      const U = [0, s * c, -sd * c], Nn = [0, c, sd * s * c]; // 顺坡朝上、屋面法向
      // 顺坡坐标 σ（从檐口边往上量）、法向坐标 n（离理想坡面多高）→ 世界
      const wpt = (x, sg, nv) => { const z = zE - sd * sg * c; return [x, yP(z) + nv * c, z + nv * sd * s * c]; };
      // 行数、每行露多长、瓦比屋面平多少（叠着的瓦彼此平行地压着：露长 × sin(倾角差) = 瓦厚）
      let e = P.EXPOSE, al = Math.asin(Math.min(0.5, (th + P.STACK_SLACK) / e)), K = 2;
      for (let it = 0; it < 4; it++) {
        const run = Sl + P.EAVE_PROJ - L * Math.cos(al) - P.RIDGE_MARGIN;
        K = Math.max(2, Math.round(run / P.EXPOSE) + 1);
        e = run / (K - 1);
        al = Math.asin(Math.min(0.5, (th + P.STACK_SLACK) / e));
      }
      const ta = Math.tan(al), ca = Math.cos(al), sa = Math.sin(al), lc = L * ca;
      const s0 = -P.EAVE_PROJ - 0.5, NS = Math.ceil((Sl + 1 - s0) / DS) + 1;
      const si = (sg) => Math.round((sg - s0) / DS);
      // 支撑面（法向坐标）：每垄、每个横向取样点、每个 σ
      const sup = [];
      for (let j = 0; j < NR; j++) {
        const a = new Float32Array(DXS.length * NS);
        for (let k = 0; k < DXS.length; k++)
          for (let q = 0; q < NS; q++) {
            const z = zE - sd * (s0 + q * DS) * c, y = INPUT.support(rowXs[j] + DXS[k], z);
            a[k * NS + q] = y > -1e8 ? (y - yP(z)) * c + P.CLEAR : -1e9;
          }
        sup[j] = a;
      }
      // 每垄沿中线的几条线（法向坐标，按 σ 采样）
      const Bt = [], Rt = [], Co = [], Rc = [], Xt = [];
      const TLs = [], CLs = []; // 每垄、每个 σ 上已经铺了的所有仰瓦 / 合瓦：[外弧最低点（合瓦：外弧拱顶）, 中面半径, 中线 x, ...]
      for (let j = 0; j < NR; j++) {
        TLs[j] = new Array(NS); CLs[j] = new Array(NS);
        Bt[j] = new Float32Array(NS).fill(-1e9); // 仰瓦：最上面那片的外弧最低点
        Rt[j] = new Float32Array(NS); // 　　　　　那片在这里的中面半径
        Co[j] = new Float32Array(NS).fill(-1e9); // 合瓦：最上面那片的外弧拱顶
        Rc[j] = new Float32Array(NS);
        Xt[j] = new Float32Array(NS); // 那片的中线 x（手铺的歪也算上）
      }
      const S = { sd, K, e, al, Sl, wpt, Bt, Rt, Co, Rc, Xt, si, s0, NS };
      slopes.push(S);
      // 先铺仰瓦（每垄从檐口往上），再铺合瓦（合瓦要让开它底下所有仰瓦，包括上面两行压进来的瓦头）
      for (const pass of [0, 1]) {
        for (let j = pass ? 0 : 1; j < NR; j += 2) {
          for (let k = 0; k < K; k++) {
            const sdk = sd * 1000 + j * 50 + k;
            const sz = 1 + P.JIT_SIZE * rnd(sdk, j, 1);
            const len = L * (1 + 0.6 * P.JIT_SIZE * rnd(sdk, j, 2));
            const w0 = (pass ? P.W_WIDE : P.W_NARROW) * sz, w1 = (pass ? P.W_NARROW : P.W_WIDE) * sz; // 仰瓦小头朝下，合瓦大头朝下
            // 横向的歪：叠着的弧会自己对中，同一垄里一片和一片之间只差一点点；整垄可以略偏一点
            let x = rowXs[j] + P.JIT_X * (0.8 * rnd(sd * 1000 + j * 50, j, 3) + 0.2 * rnd(sdk, j, 3));
            const hwm = 0.5 * Math.max(w0, w1);
            if (j === 0) x = Math.max(x, gx0 + hwm); // 梢垄外边不出山墙外皮（大一点的瓦往里让）
            if (j === NR - 1) x = Math.min(x, gx1 - hwm);
            // 檐口第一行合瓦往上让 EAVE_COVER_IN：合瓦拱得高，按法向叠出去本来就比仰瓦往外多伸出近一格，
            // 不让的话它下半片底下只有第一行仰瓦（低一格多），重心正落在第二行仰瓦的瓦头上，搁不稳
            const sLo = -P.EAVE_PROJ + k * e + P.JIT_S * rnd(sdk, j, 4) + (pass && k === 0 ? P.EAVE_COVER_IN : 0);
            const rAt = (sg) => rOf(w0 + (w1 - w0) * A.clamp((sg - sLo) / lc, 0, 1));
            const q0 = si(sLo), q1 = si(sLo + lc);
            // 拱顶线（仰瓦：外弧最低点；合瓦：内弧拱顶）在每个 σ 处至少要多高
            const vq = new Float32Array(q1 - q0 + 1).fill(-1e9);
            for (let q = q0; q <= q1; q++) {
              const sg = s0 + q * DS, rr = rAt(sg);
              let v = -1e9;
              for (let kk = 0; kk < DXS.length; kk++) {
                const h = sup[j][kk * NS + q];
                if (h < -1e8) continue;
                const dx = DXS[kk] + rowXs[j] - x; // 取样点相对这片瓦中线
                v = Math.max(v, h - (pass ? coverBot(dx, rr, th, sp, cp) : troughBot(dx, rr, th, sp)));
              }
              // 底下已经铺了的每一片（不只是最上面那片：下面那片的大头比压在它上面那片的小头宽，瓦边会从旁边露出来）
              if (!pass) {
                const l = TLs[j][q];
                if (l) for (let m = 0; m < l.length; m += 3) v = Math.max(v, l[m] + th / ca + nest(rr + th / 2, l[m + 1] - th / 2, x - l[m + 2], sp, true) / ca);
              } else {
                for (const jn of [j - 1, j + 1]) {
                  const l = jn >= 0 && jn < NR ? TLs[jn][q] : null;
                  if (l) for (let m = 0; m < l.length; m += 3) v = Math.max(v, l[m] + dA(rr, l[m + 1], Math.abs(l[m + 2] - x)));
                }
                const l = CLs[j][q];
                if (l) for (let m = 0; m < l.length; m += 3) v = Math.max(v, l[m] + nest(rr - th / 2, l[m + 1] + th / 2, x - l[m + 2], sp, false) / ca);
              }
              vq[q - q0] = v;
            }
            // 每一行下端垫在前一行上，比屋面平 al（定倾角，一行一行叠上去不累积）。檐口第一行也一样斜，下端由椽子头上的连檐垫着（见 seatEdges）。
            // 最上面一行（上端底下没有下一行的瓦头、也没有椽子）按"直杆放在这些点上躺稳"定倾角：
            // 取这些点 (σ, v) 的上凸包，瓦中点正下方那一段就是瓦底线
            let tm = ta;
            if (k === K - 1) {
              const hx = [], hy = [];
              for (let q = q0; q <= q1; q++) {
                const v = vq[q - q0];
                if (v < -1e8) continue;
                const xq = s0 + q * DS;
                while (hx.length >= 2) {
                  const m = hx.length - 1;
                  if ((hy[m] - hy[m - 1]) * (xq - hx[m - 1]) <= (v - hy[m - 1]) * (hx[m] - hx[m - 1])) { hx.pop(); hy.pop(); } else break;
                }
                hx.push(xq); hy.push(v);
              }
              const sc = sLo + 0.5 * lc;
              for (let m = 0; m + 1 < hx.length; m++)
                if (hx[m] <= sc && sc <= hx[m + 1] && hx[m + 1] - hx[m] > 1e-6) { tm = A.clamp(-(hy[m + 1] - hy[m]) / (hx[m + 1] - hx[m]), -0.35, ta); break; }
            }
            let b = -1e9, bq = -1;
            for (let q = q0; q <= q1; q++) if (vq[q - q0] > -1e8) { const v = vq[q - q0] + tm * (s0 + q * DS - sLo); if (v > b) { b = v; bq = q; } }
            if (b < -1e8) continue;
            gapStat.push(sd, j, k, pass, (bq - q0) / Math.max(1, q1 - q0), tm);
            const ai = Math.atan(tm), sai = Math.sin(ai), cai = Math.cos(ai);
            const Uti = add(U.map((v) => v * cai), Nn, -sai), Nti = add(Nn.map((v) => v * cai), U, sai);
            for (let q = q0; q <= q1; q++) {
              const sg = s0 + q * DS, bl = b - tm * (sg - sLo);
              if (!pass) { Bt[j][q] = bl; Rt[j][q] = rAt(sg); } else { Co[j][q] = bl + th / ca; Rc[j][q] = rAt(sg); }
              Xt[j][q] = x;
            }
            // 给后铺的瓦让位用的那份（每个 σ 上所有铺过的瓦，不只最上面那片）
            {
              const LS = pass ? CLs : TLs;
              for (let q = q0; q <= q1; q++) {
                const sg = s0 + q * DS, bl = b - tm * (sg - sLo);
                (LS[j][q] || (LS[j][q] = [])).push(pass ? bl + th / ca : bl, rAt(sg), x);
              }
            }
            // 瓦的坐标轴：长向 Ut（朝屋脊），"上"：合瓦朝外（Nt），仰瓦朝里（-Nt）；再加一点手铺的歪
            const sm = sLo + 0.5 * L * cai, nm = b - 0.5 * L * sai;
            const yaw = P.JIT_YAW * rnd(sdk, j, 5), roll = P.JIT_ROLL * rnd(sdk, j, 6);
            const lz = rotAxis(Uti, Nn, yaw);
            let ly = rotAxis(pass ? Nti : Nti.map((v) => -v), Nn, yaw);
            ly = rotAxis(ly, lz, roll);
            const lx = cross(ly, lz), ya = yaOf(w0, w1);
            // 拱顶线的中点 → 形心：仰瓦的外弧最低点在形心下面 ya + th/2，合瓦的内弧拱顶在形心上面 ya - th/2
            const pos = add(wpt(x, sm, nm), Nti, pass ? -(ya - th / 2) : ya + th / 2);
            const i = put(pass, pos, lx, ly, lz, w0, w1, len, sd, j, k, sdk);
            idx[key(sd, j, k)] = i;
          }
        }
      }
      // 谁压着谁（同垄下面几行；合瓦底下还有两边垄里和它重叠的那几行仰瓦）
      const ov = Math.ceil(lc / e) - 1;
      for (let j = 0; j < NR; j++)
        for (let k = 0; k < K; k++) {
          const i = idx[key(sd, j, k)];
          if (i === undefined) continue;
          for (let m = 1; m <= ov; m++) { const u = idx[key(sd, j, k - m)]; if (u !== undefined) ul[i].push(u); }
          if (j % 2 === 0)
            for (const jn of [j - 1, j + 1])
              for (let m = -ov; m <= ov; m++) { const u = idx[key(sd, jn, k + m)]; if (u !== undefined) ul[i].push(u); }
        }
      // 包络面：这一坡瓦顶的平均高度处、平行于坡面的一张平面（合瓦拱顶和仰瓦槽底的中间）
      let sum = 0, cnt = 0;
      for (let j = 0; j < NR; j++)
        for (let q = si(0); q < si(Sl - 3); q++) {
          const v = j % 2 ? Bt[j][q] + th / ca : Co[j][q];
          if (v > -1e8) { sum += v; cnt++; }
        }
      S.envN = cnt ? sum / cnt : 1;
      const p0 = wpt(gx0, 0, S.envN);
      S.env = [Nn[0], Nn[1], Nn[2], Nn[0] * p0[0] + Nn[1] * p0[1] + Nn[2] * p0[2]];
    }
    const nSlope = n;

    // ---- 屋脊：一溜合着扣在屋脊上的瓦（凸面朝上，长向顺着 x），一片压一片，露出来的那头朝右山（+x）
    const zr = R.ridge.z;
    let er = P.RIDGE_EXPOSE, ar = Math.asin((th + P.STACK_SLACK) / er), M = 2;
    for (let it = 0; it < 4; it++) {
      const run = span - L * Math.cos(ar);
      M = Math.max(2, Math.round(run / P.RIDGE_EXPOSE) + 1);
      er = run / (M - 1);
      ar = Math.asin(Math.min(0.5, (th + P.STACK_SLACK) / er));
    }
    {
      // 屋脊两边的高度图（世界 y）：两坡瓦顶和支撑面，脊瓦按它找搁的地方
      const GX0 = gx0 - 1, GZ0 = zr - 5, GD = 0.25, GNX = Math.ceil((span + 2) / GD) + 1, GNZ = Math.ceil(10 / GD) + 1;
      const hm = new Float32Array(GNX * GNZ);
      for (let gz = 0; gz < GNZ; gz++) for (let gx = 0; gx < GNX; gx++) hm[gx + GNX * gz] = INPUT.support(GX0 + gx * GD, GZ0 + gz * GD);
      const splat = (p) => {
        const gx = Math.round((p[0] - GX0) / GD), gz = Math.round((p[2] - GZ0) / GD);
        if (gx < 0 || gx >= GNX || gz < 0 || gz >= GNZ) return;
        const o = gx + GNX * gz;
        if (p[1] > hm[o]) hm[o] = p[1];
      };
      for (const S of slopes) {
        for (let j = 0; j < NR; j++) {
          const x = rowXs[j];
          for (let q = S.si(S.Sl - 7); q < S.NS; q++) {
            const sg = S.s0 + q * DS;
            for (let dx = -2.75; dx <= 2.751; dx += 0.125) {
              let v;
              if (j % 2) { if (S.Bt[j][q] < -1e8) continue; v = troughTop(dx, S.Rt[j][q], th, sp, cp); if (v < -1e8) continue; v += S.Bt[j][q]; }
              else { const ro = S.Rc[j][q] + th / 2; if (S.Co[j][q] < -1e8 || Math.abs(dx) > ro * sp) continue; v = S.Co[j][q] - sag(ro, dx); }
              splat(S.wpt(x + dx, sg, v));
            }
          }
        }
      }
      const hAt = (x, z) => {
        const gx = Math.round((x - GX0) / GD), gz = Math.round((z - GZ0) / GD);
        return gx < 0 || gx >= GNX || gz < 0 || gz >= GNZ ? -1e9 : hm[gx + GNX * gz];
      };
      const tar = Math.tan(ar), car = Math.cos(ar), sar = Math.sin(ar), lcr = L * car;
      const NSR = Math.ceil((span + 1) / DS) + 2;
      const Hr = new Float32Array(NSR).fill(-1e9), Rr0 = new Float32Array(NSR), Zr0 = new Float32Array(NSR); // 脊瓦自己叠着：最上面那片的外弧拱顶、半径（按离右山的距离采样）
      const lz = [-car, -sar, 0], ly = [-sar, car, 0];
      for (let m = 0; m < M; m++) {
        const sdk = 9000 + m;
        const sz = 1 + P.JIT_SIZE * rnd(sdk, 0, 1);
        const w0 = P.W_WIDE * sz, w1 = P.W_NARROW * sz;
        const uLo = m * er + (m ? P.JIT_S * rnd(sdk, 0, 4) : 0); // 下端离右山多远
        const zc = zr + P.JIT_X * 0.1 * rnd(sdk, 0, 3);
        const rAt = (u) => rOf(w0 + (w1 - w0) * A.clamp((u - uLo) / lcr, 0, 1));
        let b = -1e9;
        const q0 = Math.round(uLo / DS), q1 = Math.round((uLo + lcr) / DS);
        for (let q = q0; q <= q1; q++) {
          const u = q * DS, x = gx1 - u, k = tar * (u - uLo), rr = rAt(u);
          if (Hr[q] > -1e8) b = Math.max(b, Hr[q] + nest(rr - th / 2, Rr0[q] + th / 2, zc - Zr0[q], sp, false) / car + k);
          for (let dz = -(rr + th / 2) * sp; dz <= (rr + th / 2) * sp + 1e-3; dz += 0.125) {
            const h = hAt(x, zc + dz);
            if (h > -1e8) b = Math.max(b, h + P.CLEAR - coverBot(dz, rr, th, sp, cp) + k);
          }
        }
        for (let q = q0; q <= q1; q++) { Hr[q] = b - tar * (q * DS - uLo) + th / car; Rr0[q] = rAt(q * DS); Zr0[q] = zc; }
        const xm = gx1 - uLo - 0.5 * lcr, ym = b - 0.5 * L * sar;
        const yaw = P.JIT_YAW * rnd(sdk, 0, 5);
        const lzj = rotAxis(lz, [0, 1, 0], yaw), lyj = rotAxis(ly, [0, 1, 0], yaw), lxj = cross(lyj, lzj);
        const pos = add([xm, ym, zc], lyj, -(yaOf(w0, w1) - th / 2));
        const i = put(2, pos, lxj, lyj, lzj, w0, w1, L, 0, m, 0, sdk);
        idx[key(0, m, 0)] = i;
        // 底下：前一两片脊瓦，和两坡最上面几行里被它盖住的瓦
        for (let mm = 1; mm * er < lcr; mm++) { const u = idx[key(0, m - mm, 0)]; if (u !== undefined) ul[i].push(u); }
        const xa = gx1 - uLo - lcr, xb = gx1 - uLo;
        for (let k2 = 0; k2 < nSlope; k2++) {
          const j = T.row[k2], S = slopes[T.slope[k2] > 0 ? 0 : 1];
          const hw = 0.5 * P.W_WIDE + 0.2;
          if (rowXs[j] + hw < xa || rowXs[j] - hw > xb) continue;
          const sHi = -P.EAVE_PROJ + T.course[k2] * S.e + L * Math.cos(S.al);
          if (sHi > S.Sl - ((rOf(P.W_WIDE) + th / 2) * sp + 0.5) / c) ul[i].push(k2);
        }
      }
      T.ridgeInfo = { n: M, expose: er, tiltDeg: (ar * 180) / Math.PI };
    }

    T.n = n;
    // 压成 CSR；over 是 under 反过来
    const ol = [];
    for (let i = 0; i < n; i++) ol[i] = [];
    for (let i = 0; i < n; i++) for (const u of ul[i]) ol[u].push(i);
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) {
      T.underStart[i] = a; for (const u of ul[i]) T.underList[a++] = u;
      T.overStart[i] = b; for (const u of ol[i]) T.overList[b++] = u;
    }
    T.underStart[n] = a; T.overStart[n] = b;
    // 包络面：两坡的瓦用各自那一坡的，脊瓦不用（按真实的距离描边）
    for (let i = 0; i < n; i++) {
      const sd = T.slope[i], o = i * 4;
      if (sd) { const e2 = slopes[sd > 0 ? 0 : 1].env; T.env[o] = e2[0]; T.env[o + 1] = e2[1]; T.env[o + 2] = e2[2]; T.env[o + 3] = e2[3]; }
      else T.env[o] = T.env[o + 1] = T.env[o + 2] = T.env[o + 3] = 0;
    }
    T.idx = idx;
    T.rowXs = rowXs;
    T.layout = {
      rows: NR, coverRows: cx.length, pitch: cx.length > 1 ? (cx[cx.length - 1] - cx[0]) / (cx.length - 1) : 0, phiDeg: (PHI * 180) / Math.PI,
      front: { courses: slopes[0].K, expose: slopes[0].e, tiltDeg: (slopes[0].al * 180) / Math.PI, slopeLen: slopes[0].Sl, envN: slopes[0].envN },
      back: { courses: slopes[1].K, expose: slopes[1].e, tiltDeg: (slopes[1].al * 180) / Math.PI, slopeLen: slopes[1].Sl, envN: slopes[1].envN },
      ridge: T.ridgeInfo,
      ms: performance.now() - t0,
    };
    T.dirtyLo = 0; T.dirtyHi = n - 1;
    settle();
    T.layout.msAll = performance.now() - t0;
  };

  // ======================================================================================================
  // 铺完以后：瓦和房子的其余部分对上（压边泥、连檐），搁置关系（每片瓦搁在哪些体素、哪些瓦上），盖瓦图，荷载
  // ======================================================================================================
  const NXw = W.NX, NYw = W.NY, NZw = W.NZ, SYw = W.NX, SZw = W.NX * W.NY;
  // 实土（不算浮土）的三线性插值，和 W.sample 同一套取样点
  function solidAt(x, y, z) {
    const den = W.den, loose = W.loose;
    let fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
    if (fx < 0) fx = 0; else if (fx > NXw - 1.001) fx = NXw - 1.001;
    if (fy < 0) fy = 0; else if (fy > NYw - 1.001) fy = NYw - 1.001;
    if (fz < 0) fz = 0; else if (fz > NZw - 1.001) fz = NZw - 1.001;
    const x0 = fx | 0, y0 = fy | 0, z0 = fz | 0, tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const i = x0 + NXw * (y0 + NYw * z0);
    const s = (j) => (den[j] * (255 - loose[j])) / 255;
    const a = s(i) + (s(i + 1) - s(i)) * tx, b = s(i + SYw) + (s(i + SYw + 1) - s(i + SYw)) * tx;
    const c = s(i + SZw) + (s(i + SZw + 1) - s(i + SZw)) * tx, d = s(i + SZw + SYw) + (s(i + SZw + SYw + 1) - s(i + SZw + SYw)) * tx;
    const ab = a + (b - a) * ty, cd = c + (d - c) * ty;
    return ab + (cd - ab) * tz;
  }
  T.solidAt = solidAt;
  const laid = (T.laid = (i) => T.state[i] === 0 && !T.hidden[i]);
  // 状态：0 = 铺在原位（不动，不花时间）；1 = 醒着的刚体；2 = 睡着（停在哪儿都算：屋面上、墙顶上、地上、碎土堆上）。
  // 整片瓦没有"没了"这一说；removed 只给测试用（T.remove 直接拿走几片）
  T.STATE = { laid: 0, awake: 1, rest: 2, removed: 3 };
  // 一片瓦有多重（体素质量 = 体积 × 土的密度 1）：铺的时候按 长 × 平均弧长 × 厚 算好，碎块按面积分（见 T.m）
  T.mass = (i) => T.m[i];
  // 瓦的底面在 r 的哪一面：仰瓦凸面朝下（外弧 r = 1），合瓦、脊瓦凹面朝下（内弧 r = -1）
  const underR = (i) => (T.kind[i] === 0 ? 1 : -1);

  // ---- 照着铺好的瓦的底面补到体素里的几样东西（铺法本身不看它们，所以先铺瓦再补，补出来的正好贴着瓦底，留 SEAT_GAP）：
  //   压边泥（土）：梢垄（最外一垄合瓦）外半边底下是空的拱，从山墙那头看进去是一道缝 —— 真房子在这里用灰泥把梢垄压在山墙顶上。
  //                 最外一根椽子以外、底下有墙的那几列，从椽子顶往下两格起，填到合瓦内弧底下；
  //   压边木（木头，和椽子算一根）：最外两根椽子的外半边上垫到合瓦内弧底下 —— 梢垄只有里边搁在仰瓦上，外边靠它托着（挑出墙外的那一段没有泥）；
  //   连檐（木头，沿 x）：每一行瓦都比屋面平一点（见 STACK_SLACK），檐口第一行的下端离椽子头有一格多高，
  //                 真房子在椽子头上钉一道连檐（瓦口板），上沿照着瓦的弧刻。这里在前后檐椽子头的最后 EAVE_BOARD 格上补
  const SEAT_GAP = 0.25, EAVE_BOARD = 3;
  function seatEdges() {
    const R = W.roof, c = R.cos, H = W.house, den = W.den, timber = W.timber, loose = W.loose, mat = W.mat, tid = W.tid, wet = W.wet, hard = W.hard;
    const xs = R.rafters.xs, xl = xs[0], xr = xs[xs.length - 1], hw = 0.5 * R.rafters.w, NR = T.rowXs.length;
    const hm = new Map(); // 体素列 → 这一列上方瓦底最低的地方（世界 y）
    const put = (p) => {
      const k = Math.floor(p[0]) + NXw * Math.floor(p[2]), v = hm.get(k);
      if (v === undefined || p[1] < v) hm.set(k, p[1]);
    };
    for (let i = 0; i < T.n; i++) {
      if (!T.slope[i] || (T.row[i] !== 0 && T.row[i] !== NR - 1 && T.course[i] > 0)) continue;
      const r = underR(i);
      for (let qa = 0; qa <= 32; qa++) for (let qb = 0; qb <= 48; qb++) put(T.point(i, qa / 16 - 1, qb / 48, r));
    }
    const box = W.mkBox();
    const fill = (x, y, z, top, code) => {
      const i = x + NXw * (y + NYw * z), d = Math.min(1, top - y);
      if (d <= 0.02 || (timber[i] && den[i] >= d) || den[i] >= d) return;
      if (timber[i] && timber[i] !== code) return; // 椽子本身不动
      den[i] = d; loose[i] = 0; mat[i] = 0; tid[i] = 0; wet[i] = 0;
      if (code) timber[i] = code; else hard[i] = 140;
      W.growBox(box, x, y, z, x, y, z);
    };
    const gx0 = Math.floor(R.gables.left), gx1 = Math.ceil(R.gables.right) - 1;
    // 连檐钉在椽子头上，外皮比椽头再出一格（合瓦比仰瓦往外多伸一点，下端要它托着）
    const zf0 = Math.floor(H.RZ1) - EAVE_BOARD + 1, zf1 = Math.floor(H.RZ1), zb0 = Math.floor(H.RZ0) - 1, zb1 = Math.floor(H.RZ0) + EAVE_BOARD - 2;
    // 先补连檐，再补压边木、压边泥（压边的那几列在檐口上也照样补）
    for (const pass of [0, 1])
      for (const [k, v] of hm) {
        const x = k % NXw, z = (k / NXw) | 0, top = v - SEAT_GAP, ub = R.under(z + 0.5), px = x + 0.5;
        if (x < gx0 || x > gx1) continue;
        if (!pass) {
          if ((z >= zf0 && z <= zf1) || (z >= zb0 && z <= zb1)) for (let y = Math.floor(ub) - 1; y <= Math.ceil(top); y++) fill(x, y, z, top, W.TIMBER.purlin);
          continue;
        }
        const onRaf = R.rafterAt(px, z + 0.5) >= 0;
        if (px < xl - hw || px > xr + hw || ((px < xl || px > xr) && !onRaf)) {
          // 压边泥：最外一根椽子以外（它埋在山墙顶里的那一段只有里半边，见 W.roof 的 edgeCut），底下（或往里一两列）有墙的地方。
          // 山墙外皮那一列（只有半格土）不补：梢垄的瓦边参差，只有零星几列够得着，补出来是墙皮上一排小疙瘩
          if (x === gx0 || x === gx1) continue;
          const yb = Math.floor(ub - 2 / c), inw = x < xl ? 1 : -1;
          let wall = false;
          for (let d = 0; d <= 2 && !wall; d++) wall = solidAt(x + d * inw + 0.5, yb - 0.5, z + 0.5) > 0.5 && !timber[x + d * inw + NXw * (yb - 1 + NYw * z)];
          if (wall) for (let y = yb; y <= Math.ceil(top); y++) fill(x, y, z, top, 0);
        } else if ((px < xl || px > xr) && onRaf) {
          // 压边木：最外两根椽子的外半边
          for (let y = Math.floor(ub) - 1; y <= Math.ceil(top); y++) fill(x, y, z, top, W.TIMBER.rafter);
        }
      }
    if (box.x1 >= box.x0) {
      W.mark(box.x0, box.y0, box.z0, box.x1, box.y1, box.z1);
      W.markT(box.x0, box.y0, box.z0, box.x1, box.y1, box.z1);
      W.updateCoarse(box);
    }
    return box;
  }

  // ---- 搁置关系：每片瓦底面上取一张网格（横向 a 9 个、顺长 b 7 个），从每个点竖直往下探 CT_DEPTH，
  //      先碰到实心体素就记一个"搁在体素上"的点，先碰到它底下压着的某片瓦就记一个"搁在那片瓦上"的点。
  //      往后只看这些点：体素那头的点还实不实（T.solidAt），瓦那头的那片还在不在原位
  const CA = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1], CB = [0.04, 0.2, 0.36, 0.44, 0.56, 0.64, 0.8, 0.96];
  // CT_DEPTH：往下探多深还算"搁在上面"。铺法是按一条中线定的，瓦的上端常常离椽子、离旁边的瓦还差半格到一格（瓦是斜着叠的），
  // 真要失去下端的支承，它往下沉这么一点就又搁住了 —— 这样的点也算支承（它不会掉）
  const CT_DEPTH = 1.1, CT_STEP = 0.1, COM_MARG = 0.03;
  T.ct = { start: new Int32Array(MAX + 1), a: null, b: null, p: null, t: null, n: 0 };
  let dep = []; // 每片瓦：哪些瓦搁在它上面（它一没，要回头查它们）
  let vbin = new Map(); // 体素格子按 4×4 的列分桶 → 有点搁在这一桶里的瓦
  function detect(i, out) {
    const ul = T.under(i), r = underR(i);
    // 两坡的瓦沿屋面法向往下探（铺法是按法向叠的：竖直往下探，檐口、屋脊那头会从瓦边上滑出去），脊瓦竖直往下
    const nv = T.slope[i] ? W.roof.normal(0, T.slope[i] > 0 ? W.roof.ridge.z + 1 : W.roof.ridge.z - 1) : [0, 1, 0];
    for (const a of CA)
      for (const b of CB) {
        const p = T.point(i, a, b, r);
        let got = false;
        for (let d = 0.04; d <= CT_DEPTH && !got; d += CT_STEP) {
          const q = [p[0] - nv[0] * d, p[1] - nv[1] * d, p[2] - nv[2] * d];
          if (solidAt(q[0], q[1], q[2]) > 0.5) { out.push(a, b, q[0], q[1], q[2], -1); got = true; break; }
          for (const u of ul) if (T.state[u] === 0 && !T.hidden[u] && T.inside(u, q, 0)) { out.push(a, b, q[0], q[1], q[2], u); got = true; break; }
        }
      }
    return out;
  }
  function computeContacts() {
    const all = [], C = T.ct;
    for (let i = 0; i < T.n; i++) { C.start[i] = all.length / 6; detect(i, all); }
    const K = all.length / 6;
    C.start[T.n] = K; C.n = K;
    C.a = new Float32Array(K); C.b = new Float32Array(K); C.p = new Float32Array(K * 3); C.t = new Int32Array(K);
    for (let k = 0; k < K; k++) {
      C.a[k] = all[k * 6]; C.b[k] = all[k * 6 + 1];
      C.p[k * 3] = all[k * 6 + 2]; C.p[k * 3 + 1] = all[k * 6 + 3]; C.p[k * 3 + 2] = all[k * 6 + 4];
      C.t[k] = all[k * 6 + 5];
    }
    dep = [];
    for (let i = 0; i < T.n; i++) dep[i] = [];
    vbin = new Map();
    if (!W.tileSup) W.tileSup = new Uint8Array(W.N);
    else W.tileSup.fill(0);
    for (let i = 0; i < T.n; i++)
      for (let k = C.start[i]; k < C.start[i + 1]; k++) {
        const u = C.t[k];
        if (u >= 0) { if (dep[u][dep[u].length - 1] !== i) dep[u].push(i); continue; }
        const x = C.p[k * 3], y = C.p[k * 3 + 1], z = C.p[k * 3 + 2];
        const bk = ((x >> 2) & 0xffff) | ((z >> 2) << 16);
        let s = vbin.get(bk);
        if (!s) vbin.set(bk, (s = new Set()));
        s.add(i);
        // 三线性取样碰到的那 8 格都记上：它们哪一格的实土少了，W.scanChanges 就会告诉我们（W.onTileCut）
        const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), z0 = Math.floor(z - 0.5);
        for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) W.tileSup[x0 + dx + NXw * (y0 + dy + NYw * (z0 + dz))] = 1;
      }
  }
  // 一组搁置点（a, b，扁平数组）能不能托住瓦：重心（a = 0，b = 0.5）要落在这些点围成的凸包里，离每条边至少 COM_MARG
  function holds(pts) {
    const n = pts.length / 2;
    if (n < 3) return false;
    const P2 = [];
    for (let k = 0; k < n; k++) P2.push([pts[2 * k], pts[2 * k + 1]]);
    P2.sort((u, v) => u[0] - v[0] || u[1] - v[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const p of P2) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let k = P2.length - 1; k >= 0; k--) { const p = P2[k]; while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    const h = lo.slice(0, -1).concat(hi.slice(0, -1));
    if (h.length < 3) return false;
    for (let k = 0; k < h.length; k++) {
      const a = h[k], b = h[(k + 1) % h.length], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
      if (l < 1e-6) continue;
      if ((ex * (0.5 - a[1]) - ey * (0 - a[0])) / l < COM_MARG) return false;
    }
    return true;
  }
  // 一片瓦搁着的那片瓦还托着它吗：铺着的、睡着的算托着（醒着的那片正在动，荷载这一刻不往它身上传）
  const holdsUp = (u) => (T.state[u] === 0 || T.state[u] === 2 || T.state[u] === 5) && !T.hidden[u]; // 5：埋在土里的
  const liveCt = (k) => {
    const C = T.ct, u = C.t[k];
    if (u >= 0) return holdsUp(u);
    return solidAt(C.p[k * 3], C.p[k * 3 + 1], C.p[k * 3 + 2]) > 0.45;
  };
  T.liveCt = liveCt;
  // 第 i 片瓦现在还搁得住吗（按记下来的搁置点；只是自检用，掉不掉由刚体那边算）
  T.stable = function (i) {
    const C = T.ct, pts = [];
    for (let k = C.start[i]; k < C.start[i + 1]; k++) if (liveCt(k)) pts.push(C.a[k], C.b[k]);
    return holds(pts);
  };
  // 叫不叫醒用的那一份（tilephys.js 的 physCut）：搁着的那片瓦只要还在（铺着、睡着、醒着、被木头驮着都算 —— 醒着的那片挪没挪开另有 depCheck 管），
  // 体素那头的点还实，就算托着
  // 合瓦另外还要横向托得住：同一垄里叠着的合瓦是同轴的两段"∩"扣在一起，接触面的法向都穿过弧的轴线（在瓦底下），
  // 挡不住它绕这条轴往一边翻（仰瓦"∪"套"∪"重心在轴线底下，自己会摆正，不用管）。所以合瓦两边都得另有东西托着：
  // 两边垄里还在的仰瓦（按压在它底下的那几片算，铺法探点只记先碰到的那样东西，叠着的部分底下的仰瓦探不到），
  // 或者那一边还实的体素搁置点 —— 梢垄合瓦外半边的压边泥没了，只剩里边的仰瓦和底下那片合瓦，就托不住
  const ROLL_A = 0.2;
  function sideOf(i, u) {
    // u 在 i 的哪一边：i 自己的横轴（a 增大的方向）上的投影
    const p1 = T.point(i, 1, 0.5, 0), p0 = T.point(i, -1, 0.5, 0);
    return (p1[0] - p0[0]) * (T.pos[u * 3] - T.pos[i * 3]) + (p1[2] - p0[2]) * (T.pos[u * 3 + 2] - T.pos[i * 3 + 2]) > 0 ? 1 : -1;
  }
  T.holdsNow = function (i) {
    const C = T.ct, pts = [];
    let lo = false, hi = false, vox = false;
    for (let k = C.start[i]; k < C.start[i + 1]; k++) {
      const u = C.t[k];
      if (u >= 0 ? T.state[u] !== 3 && !T.hidden[u] : solidAt(C.p[k * 3], C.p[k * 3 + 1], C.p[k * 3 + 2]) > 0.45) {
        pts.push(C.a[k], C.b[k]);
        if (u < 0) { vox = true; if (C.a[k] <= -ROLL_A) lo = true; if (C.a[k] >= ROLL_A) hi = true; }
      }
    }
    // 仰瓦得自己有一处搁在实的东西上（椽子、墙顶、连檐、压边泥）。一片仰瓦三分之二压在下面那片上，光看"下面那片还在"的话，
    // 椽子烧没了以后整坡的仰瓦一片压一片地挂在檐口那一片上，底下空着也不掉。铺的时候每片仰瓦的上半截都搁着椽子，没有例外
    if (T.kind[i] === 0 && !vox) return false;
    if (T.kind[i] === 1 && !(lo && hi))
      for (let k = T.underStart[i]; k < T.underStart[i + 1] && !(lo && hi); k++) {
        const u = T.underList[k];
        if (T.kind[u] !== 0 || T.state[u] === 3 || T.hidden[u]) continue;
        if (sideOf(i, u) > 0) hi = true; else lo = true;
      }
    return (T.kind[i] !== 1 || (lo && hi)) && holds(pts);
  };
  T.holds = holds;

  // ---- 叫醒一片瓦（变成刚体）由 tilephys.js 管（T.wake）。release 留着当它的别名，老的测试脚本照样跑
  T.stats = { released: 0, why: {} };
  T.onRelease = null; // 调试、测试用：叫醒一片时回调 (i, why)
  let loadsDirty = false, loadAcc = 0;
  T.markLoads = () => { loadsDirty = true; };
  T.release = (i, why) => (T.wake ? T.wake(i, why || 'debug') : undefined);
  T.settleQueue = () => 0;
  // 体素少了（W.scanChanges 在搁着瓦的那几格上发现实土少了，传来格子号）：这几格附近的瓦交给刚体那边查（见 tilephys.js 的 onCut）
  function onCut(list) {
    if (T.physCut) {
      const seen = new Set();
      for (let k = 0; k < list.length; k++) {
        const i = list[k], x = i % NXw, z = (i / SZw) | 0;
        const s = vbin.get(((x >> 2) & 0xffff) | ((z >> 2) << 16));
        if (s) for (const t of s) seen.add(t);
      }
      if (seen.size) T.physCut(seen);
    }
    list.length = 0;
  }
  // 睡着的瓦搁在体素上的点也按 4×4 的列分桶（和铺着的瓦同一张表），醒了就拿掉
  T.binAdd = function (i, x, y, z) {
    const bk = ((x >> 2) & 0xffff) | ((z >> 2) << 16);
    let s = vbin.get(bk);
    if (!s) vbin.set(bk, (s = new Set()));
    s.add(i);
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), z0 = Math.floor(z - 0.5);
    if (W.tileSup && x0 >= 0 && y0 >= 0 && z0 >= 0 && x0 < NXw - 1 && y0 < NYw - 1 && z0 < NZw - 1)
      for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) W.tileSup[x0 + dx + NXw * (y0 + dy + NYw * (z0 + dz))] = 1;
  };
  T.binDel = function (i, x, z) {
    const s = vbin.get(((x >> 2) & 0xffff) | ((z >> 2) << 16));
    if (s && T.state[i] !== 0) s.delete(i);
  };
  // 谁搁在第 u 片上（铺着的按铺的时候探的，睡着的在睡下时登记进来；醒了的、不再挨着的留着也无妨 —— 只是多查一下）
  T.dep = (u) => dep[u] || (dep[u] = []);

  // ---- 荷载：每片铺着的瓦的重量（加上搁在它上面那些瓦传下来的）平分到它的搁置点上：点在体素上就落到那一格，点在瓦上就传给那片瓦。
  //      按"上面的先算"的次序（沿搁置关系的拓扑序）一遍走完。结果 T.loads = [x, y, z, m, ...]（世界体素坐标，格子中心），
  //      受力求解里屋顶单元把它加到对应的块上（statics.js 的 scan）
  T.loads = new Float32Array(0); T.loadVer = 0; T.loadSum = 0;
  // 一片瓦的第 k 个搁置点（铺着的：T.ct 那张表；睡着的：rc 槽）。返回搁在哪（≥0 瓦号，-1 实土，-2 地面，-3 刚体，-4 浮土）
  const ctLo = (i) => (T.state[i] === 0 ? T.ct.start[i] : 0);
  const ctHi = (i) => (T.state[i] === 0 ? T.ct.start[i + 1] : T.state[i] === 2 || T.state[i] === 5 ? T.rcN[i] : 0);
  const ctT = (i, k) => (T.state[i] === 0 ? T.ct.t[k] : T.rcT[i * RCS + k]);
  // 这个点还托着吗（荷载用）：瓦 → 那片铺着或睡着；实土 → 还实；地面、浮土 → 托着（荷载落到地上、土堆上，不进受力分析）
  function ctLive(i, k) {
    if (T.state[i] === 0) return liveCt(k);
    const t = T.rcT[i * RCS + k];
    if (t >= 0) return holdsUp(t);
    if (t === -1) { const o = (i * RCS + k) * 6; return solidAt(T.rcP[o], T.rcP[o + 1], T.rcP[o + 2]) > 0.45; }
    return t !== -3;
  }
  const ctP = (i, k, a) => (T.state[i] === 0 ? T.ct.p[k * 3 + a] : T.rcP[(i * RCS + k) * 6 + a]);
  function computeLoads() {
    loadsDirty = false; loadAcc = 0;
    const n = T.n, inc = new Float64Array(n), seen = new Uint8Array(n), order = [];
    const carry = (i) => holdsUp(i);
    // 后序：先把一片瓦搁着的那些瓦排进去，再排它自己；倒过来就是"上面的先算"
    for (let s = 0; s < n; s++) {
      if (seen[s] || !carry(s)) continue;
      const st = [s, ctLo(s)];
      seen[s] = 1;
      while (st.length) {
        const top = st.length - 2, i = st[top];
        let k = st[top + 1];
        const hi = ctHi(i);
        for (; k < hi; k++) {
          const u = ctT(i, k);
          if (u >= 0 && !seen[u] && carry(u)) break;
        }
        if (k < hi) { st[top + 1] = k + 1; const u = ctT(i, k); seen[u] = 1; st.push(u, ctLo(u)); }
        else { st.length = top; order.push(i); }
      }
    }
    const vox = new Map();
    let sum = 0;
    for (let q = order.length - 1; q >= 0; q--) {
      const i = order[q], tot = T.mass(i) + inc[i], lo = ctLo(i), hi = ctHi(i);
      let nl = 0;
      for (let k = lo; k < hi; k++) if (ctLive(i, k)) nl++;
      if (!nl) continue;
      const sh = tot / nl;
      for (let k = lo; k < hi; k++) {
        if (!ctLive(i, k)) continue;
        const u = ctT(i, k);
        if (u >= 0) { inc[u] += sh; continue; }
        if (u !== -1) continue; // 地面、浮土堆：不进受力分析
        // 落到点底下那一格实心的（点在等值面上，往下找半格到一格）
        const x = Math.floor(ctP(i, k, 0)), z = Math.floor(ctP(i, k, 2));
        let y = Math.floor(ctP(i, k, 1) - 0.3);
        if (y < 0 || x < 0 || z < 0 || x >= NXw || z >= NZw || y >= NYw) continue;
        if (y > 0 && W.den[x + NXw * (y + NYw * z)] < 0.3) y--;
        const key = x + NXw * (y + NYw * z);
        vox.set(key, (vox.get(key) || 0) + sh);
        sum += sh;
      }
    }
    const L = new Float32Array(vox.size * 4);
    let o = 0;
    for (const [key, m] of vox) { L[o++] = key % NXw; L[o++] = ((key / NXw) | 0) % NYw; L[o++] = (key / SZw) | 0; L[o++] = m; }
    // 和上一回一模一样（比如只是瓦湿了、显示变了）：不用叫受力分析重算
    const P0 = T.loads;
    let same = P0.length === L.length;
    for (let k = 0; same && k < L.length; k++) if (P0[k] !== L[k]) same = false;
    if (same) return;
    T.loads = L; T.loadVer++; T.loadSum = sum;
    const S = A.structure;
    const ru = S && S.byName && S.byName.roof;
    if (ru) { ru.dirty = true; if (ru.st) ru.st.interrupt(); }
  }
  T.computeLoads = computeLoads;

  // ---- 盖瓦图：屋面的平面（x, z）按 0.5 格一格，记每一格上面盖着几片铺在原位的瓦（一片瓦按它四个角在平面上的投影围成的四边形算）。
  //      "这条线 / 这个点被瓦挡没挡住"都按这张图和 W.roof 的那张挡东西的面（mid，椽子顶往上 midN）来判断：线穿过那张面的地方盖着瓦就算挡住。
  //      着色器里也有同一份（renderer.js 传成一张小贴图，见 shaders.js 的 roofOpen）
  const CV = (T.cover = { x0: 0, z0: 0, d: 0.5, nx: 0, nz: 0, cnt: null, img: null, ver: 0 });
  const coverOn = new Uint8Array(MAX);
  T.quad = new Float32Array(MAX * 8);
  // 盖瓦图的范围只看屋面的几何（一开始就定下来，渲染器按它开贴图）；宽度凑成 4 的倍数（传贴图时一行的字节数）
  function coverDims() {
    const R = W.roof;
    if (!R) { CV.nx = CV.nz = 0; return; }
    CV.x0 = Math.floor(R.gables.left) - 2; CV.z0 = Math.floor(R.eaves.back.z - P.EAVE_PROJ) - 4;
    CV.nx = (Math.ceil((R.gables.right + 2 - CV.x0) / CV.d) + 4) & ~3; CV.nz = Math.ceil((R.eaves.front.z + P.EAVE_PROJ + 4 - CV.z0) / CV.d) + 1;
  }
  coverDims();
  function coverInit() {
    coverDims();
    if (!CV.cnt || CV.cnt.length !== CV.nx * CV.nz) { CV.cnt = new Uint8Array(CV.nx * CV.nz); CV.img = new Uint8Array(CV.nx * CV.nz); }
    CV.cnt.fill(0); CV.img.fill(0); coverOn.fill(0); CV.ver++;
  }
  // 着色器那边的同一套判断（renderer.js 拼进公共部分）：roofOpen(p0, d) = 从 p0 沿 d 的射线有没有穿过盖着瓦的屋面（0 挡住 / 1 没挡）
  T.coverWGSL = function () {
    const R = W.roof, f = (v) => (Number.isInteger(v) ? v + '.0' : String(v));
    const decl = '@group(0) @binding(10) var covTex: texture_2d<f32>;\n';
    if (!R || !CV.nx) return decl + 'fn roofOpen(p0: vec3f, d: vec3f) -> f32 { return 1.0; }\nfn roofIn(p: vec3f) -> f32 { return 0.0; }\nfn roofUp(p: vec3f) -> vec3f { return vec3f(0.0, 1.0, 0.0); }\n';
    return decl + `const RF_Y = ${f(R.ridge.y + R.midN / R.cos)};
const RF_ZR = ${f(R.ridge.z)};
const RF_S = ${f(R.slope)};
const RF_C = ${f(R.cos)};
const CV_0 = vec2f(${f(CV.x0)}, ${f(CV.z0)});
const CV_N = vec2f(${f(CV.nx)}, ${f(CV.nz)});
const CV_D = ${f(CV.d)};
fn covAt(x: f32, z: f32) -> f32 {
  let uv = (vec2f(x, z) - CV_0) / (CV_D * CV_N);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 0.0; }
  return textureSampleLevel(covTex, samp, uv, 0.0).r;
}
// 射线 p0 + t·d（t > 0）穿过盖着瓦的屋面（W.roof 的 mid 那张面）没有：两坡各求一次交点
fn roofOpen(p0: vec3f, d: vec3f) -> f32 {
  var o = 1.0;
  for (var k = 0; k < 2; k++) {
    let sd = select(-1.0, 1.0, k == 0);
    let g = d.y + RF_S * sd * d.z;
    if (abs(g) < 1e-6) { continue; }
    let t = -(p0.y + RF_S * sd * (p0.z - RF_ZR) - RF_Y) / g;
    if (t <= 1e-3) { continue; }
    let q = p0 + d * t;
    if (sd * (q.z - RF_ZR) < -0.02) { continue; }
    o = min(o, 1.0 - smoothstep(0.3, 0.7, covAt(q.x, q.z)));
  }
  return o;
}
// (x, z) 处屋面朝外的法向（屋脊上朝上）
fn roofUp(p: vec3f) -> vec3f {
  let sd = sign(p.z - RF_ZR) * step(0.5, abs(p.z - RF_ZR));
  return normalize(vec3f(0.0, 1.0, sd * RF_S));
}
// 这一点在瓦层里（瓦底到瓦顶之间、头顶盖着瓦）的份额：给环境光遮蔽当成"那里有东西"
fn roofIn(p: vec3f) -> f32 {
  let n = (p.y - (RF_Y - RF_S * abs(p.z - RF_ZR))) * RF_C;
  return covAt(p.x, p.z) * (1.0 - smoothstep(1.3, 1.8, abs(n)));
}
`;
  };
  // 一片瓦（碎块按它自己那一块）四个角在平面上的投影，按当前位姿
  function quadOf(i) {
    const o = i * 8, a = T.clip, b = T.clip2, q = i * 4;
    const c = [T.point(i, a[q], b[q], 0), T.point(i, a[q + 1], b[q + 1], 0), T.point(i, a[q + 3], b[q + 3], 0), T.point(i, a[q + 2], b[q + 2], 0)];
    for (let k = 0; k < 4; k++) { T.quad[o + 2 * k] = c[k][0]; T.quad[o + 2 * k + 1] = c[k][2]; }
  }
  // 平面上的点在不在第 i 片瓦的四边形里（凸的，四条边的叉积同号）
  function inQuad(i, x, z) {
    const q = T.quad, o = i * 8;
    let pos = 0, neg = 0;
    for (let k = 0; k < 4; k++) {
      const ax = q[o + 2 * k], az = q[o + 2 * k + 1], bx = q[o + 2 * ((k + 1) & 3)], bz = q[o + 2 * ((k + 1) & 3) + 1];
      const cr = (bx - ax) * (z - az) - (bz - az) * (x - ax);
      if (cr > 0) pos++; else if (cr < 0) neg++;
    }
    return !(pos && neg);
  }
  T.inQuad = inQuad;
  function raster(i, dl) {
    const q = T.quad, o = i * 8;
    let xa = 1e9, xb = -1e9, za = 1e9, zb = -1e9;
    for (let k = 0; k < 4; k++) { xa = Math.min(xa, q[o + 2 * k]); xb = Math.max(xb, q[o + 2 * k]); za = Math.min(za, q[o + 2 * k + 1]); zb = Math.max(zb, q[o + 2 * k + 1]); }
    const ca = Math.max(0, Math.floor((xa - CV.x0) / CV.d)), cb = Math.min(CV.nx - 1, Math.ceil((xb - CV.x0) / CV.d));
    const ra = Math.max(0, Math.floor((za - CV.z0) / CV.d)), rb = Math.min(CV.nz - 1, Math.ceil((zb - CV.z0) / CV.d));
    for (let r = ra; r <= rb; r++)
      for (let cc = ca; cc <= cb; cc++) {
        if (!inQuad(i, CV.x0 + (cc + 0.5) * CV.d, CV.z0 + (r + 0.5) * CV.d)) continue;
        const k = cc + CV.nx * r, v = CV.cnt[k] + dl;
        CV.cnt[k] = v < 0 ? 0 : v > 255 ? 255 : v;
        CV.img[k] = CV.cnt[k] ? 255 : 0;
      }
  }
  function coverSet(i, on) {
    if (!CV.cnt || (coverOn[i] ? 1 : 0) === (on ? 1 : 0)) return;
    raster(i, on ? 1 : -1);
    coverOn[i] = on ? 1 : 0;
    CV.ver++;
  }
  T.coverSet = coverSet; T.quadOf = quadOf; T.coverOn = coverOn;
  // 状态、显示改了以后调：盖瓦图、荷载跟上（不回头查别的瓦搁不搁得住 —— 那是刚体那边的事）
  T.sync = function (i) { coverSet(i, laid(i)); loadsDirty = true; };
  // (x, z) 上面有没有盖着铺在原位的瓦
  const covAt = (T.covAt = function (x, z) {
    if (!CV.cnt) return false;
    const cc = Math.floor((x - CV.x0) / CV.d), r = Math.floor((z - CV.z0) / CV.d);
    return cc >= 0 && r >= 0 && cc < CV.nx && r < CV.nz && CV.cnt[cc + CV.nx * r] > 0;
  });
  // 射线 o + t·d（0 < t < tmax）第一次穿过"盖着瓦的屋面"（W.roof 的 mid 那张面上、盖瓦图里有瓦的地方）的 t；没穿过返回 -1。
  // 两坡各是一张平面，分别求交，交点得落在那一坡那一侧
  // nOff：用哪一张面（沿法向，从椽子顶面量），默认挡东西的那张（midN）
  T.rayCover = function (ox, oy, oz, dx, dy, dz, tmax, nOff) {
    const R = W.roof;
    if (!R || !T.n || !CV.cnt) return -1;
    const s = R.slope, ZR = R.ridge.z, Y = R.ridge.y + (nOff === undefined ? R.midN : nOff) / R.cos;
    let best = -1;
    for (let sd = 1; sd >= -1; sd -= 2) {
      const g = dy + s * sd * dz;
      if (Math.abs(g) < 1e-9) continue;
      const t = -(oy + s * sd * (oz - ZR) - Y) / g;
      if (!(t > 1e-4 && t < tmax) || (best >= 0 && t >= best)) continue;
      const z = oz + dz * t;
      if (sd * (z - ZR) < -0.02) continue;
      if (covAt(ox + dx * t, z)) best = t;
    }
    return best;
  };
  // 线段 a → b 有没有穿过盖着瓦的屋面
  T.segCover = function (ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, l = Math.hypot(dx, dy, dz);
    return l > 1e-6 && T.rayCover(ax, ay, az, dx / l, dy / l, dz / l, l) >= 0;
  };
  // 这一点在不在瓦底下（挡东西的那张面以下、头顶盖着瓦）
  T.underCover = function (x, y, z) {
    const R = W.roof;
    return !!R && T.n > 0 && y < R.mid(x, z) && covAt(x, z);
  };

  // ---- 平面上 (x, z) 处最上面那片铺着的瓦（雨打湿、烟熏黑都落在它身上）
  let tbin = new Map();
  const TB = 6;
  const tkey = new Array(MAX); // 每片现在登记在哪一格
  function tbinPut(i) {
    const k = Math.floor(T.pos[i * 3] / TB) + ',' + Math.floor(T.pos[i * 3 + 2] / TB);
    if (tkey[i] === k) return;
    if (tkey[i] !== undefined) { const a = tbin.get(tkey[i]); if (a) { const j = a.indexOf(i); if (j >= 0) a.splice(j, 1); } }
    let a = tbin.get(k);
    if (!a) tbin.set(k, (a = []));
    a.push(i);
    tkey[i] = k;
  }
  function binTiles() {
    tbin = new Map();
    tkey.fill(undefined);
    for (let i = 0; i < T.n; i++) tbinPut(i);
  }
  T.rebin = tbinPut;
  T.topAt = function (x, z) {
    const bx = Math.floor(x / TB), bz = Math.floor(z / TB);
    let best = -1, bk = -1;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) {
        const l = tbin.get(bx + a + ',' + (bz + b));
        if (!l) continue;
        for (const i of l) {
          if (!coverOn[i] || !inQuad(i, x, z)) continue;
          // 脊瓦压着合瓦压着仰瓦；同一垄里上一行压着下一行。掉下来又落回屋面上的（睡着的）压在最上面
          // 脊瓦的行号都是 0，按片号（从右山往左铺，后铺的压着先铺的）
          const key = (T.state[i] === 2 ? 4000 : 0) + T.kind[i] * 1000 + (T.kind[i] === 2 ? T.row[i] : T.course[i]);
          if (key > bk) { bk = key; best = i; }
        }
      }
    return best;
  };
  // 雨落在瓦上：瓦湿（只管显示，慢慢晾干，见 T.step）
  const wetList = new Set();
  T.wetAt = function (x, z, amt) {
    const i = T.topAt(x, z);
    if (i < 0) return -1;
    T.wet[i] = Math.min(1, T.wet[i] + amt);
    wetList.add(i);
    T.touch(i);
    return i;
  };
  T.sootAt = function (x, z, amt) {
    const i = T.topAt(x, z);
    if (i < 0) return -1;
    if (T.soot[i] < 1) { T.soot[i] = Math.min(1, T.soot[i] + amt); T.touch(i); }
    return i;
  };
  // 每个模拟步：湿的瓦晾干（晴天几十秒），荷载变了就重算（瓦在动的时候一直在变：最多半秒算一回）
  const DRY_K = 1 / 25, DRY_C = 0.004;
  let dryAcc = 0;
  T.step = function (dt) {
    if (!T.n) return;
    if (T.physPre) T.physPre(dt);
    if (loadsDirty && (loadAcc += dt) >= 0.5) computeLoads();
    dryAcc += dt;
    if (dryAcc < 0.25 || !wetList.size) { if (!wetList.size) dryAcc = 0; return; }
    const h = dryAcc;
    dryAcc = 0;
    for (const i of wetList) {
      const v = T.wet[i] - (T.wet[i] * DRY_K + DRY_C) * h;
      if (v <= 0.005) { T.wet[i] = 0; wetList.delete(i); } else T.wet[i] = v;
      T.touch(i);
    }
  };

  // ---- 铺完瓦以后的那一串：压边泥 / 连檐 → 搁置点 → 盖瓦图 → 荷载 → 量瓦层的厚
  function settle() {
    const R = W.roof;
    wetList.clear(); dryAcc = 0; loadsDirty = false; loadAcc = 0;
    T.stats.released = 0; T.stats.why = {}; T.stats.carried = 0;
    if (T.physReset) T.physReset();
    if (!R || !T.n) { T.loads = new Float32Array(0); T.loadVer++; W.tileSup = null; W.onTileCut = null; CV.cnt = null; return; }
    const t0 = performance.now();
    const fb = seatEdges();
    const t1 = performance.now();
    computeContacts();
    const t2 = performance.now();
    coverInit();
    for (let i = 0; i < T.n; i++) { quadOf(i); coverSet(i, laid(i)); }
    binTiles();
    computeLoads();
    // 瓦层（沿法向，从椽子顶面量）：仰瓦外弧最低处、合瓦拱顶最高处
    let bot = 1e9, top = -1e9;
    for (let i = 0; i < T.n; i++) {
      if (!T.slope[i]) continue;
      for (const a of [-1, -0.5, 0, 0.5, 1])
        for (const b of [0, 0.5, 1])
          for (const r of [-1, 1]) {
            // 按这片瓦自己那一坡的平面量（屋脊那头的瓦会伸过脊线一点，用 under 量会量到另一坡上去）
            const p = T.point(i, a, b, r), n = (p[1] - (R.ridge.y - R.slope * T.slope[i] * (p[2] - R.ridge.z))) * R.cos;
            if (n < bot) bot = n;
            if (n > top) top = n;
          }
    }
    R.botN = bot; R.thick = top;
    // 瓦面（看得见的那层）的平均高度：鼠标、雨落在瓦上按这张面算落点
    R.skinN = 0.5 * (T.layout.front.envN + T.layout.back.envN);
    W.onTileCut = onCut;
    if (!W.tileCut) W.tileCut = [];
    W.tileCut.length = 0;
    T.layout.settle = { fill: fb.x1 >= fb.x0 ? [fb.x0, fb.y0, fb.z0, fb.x1, fb.y1, fb.z1] : null, contacts: T.ct.n, msFill: +(t1 - t0).toFixed(1), msContacts: +(t2 - t1).toFixed(1), ms: +(performance.now() - t0).toFixed(1), botN: +bot.toFixed(3), topN: +top.toFixed(3), midN: R.midN, load: +T.loadSum.toFixed(1) };
  }


  // ---- 射线求交带上瓦：W.raycast（鼠标、雨落点、火的落点都走它）先照体素求交，再看射线在那之前有没有穿过盖着瓦的屋面。
  //      从屋面上方来的射线按瓦面（skinN）算落点，从屋里往上的按瓦底（椽子顶往上一点）算。
  //      打在瓦上时 out.tile = 那一处最上面那片瓦的下标（没打在瓦上是 -1），out.ground = false，法向取屋面法向（朝着射线来的那边）
  const rayVox = W.raycast;
  W.raycast = function (ox, oy, oz, dx, dy, dz, tmax, out) {
    out.tile = -1; out.onTile = false;
    const hit = rayVox(ox, oy, oz, dx, dy, dz, tmax, out);
    const R = W.roof;
    if (!R || !T.n || !CV.cnt) return hit;
    const above = oy > R.ridge.y - R.slope * Math.abs(oz - R.ridge.z) + R.midN / R.cos;
    const t = T.rayCover(ox, oy, oz, dx, dy, dz, hit ? out.t : tmax, above ? R.skinN : 0.15);
    if (t < 0) return hit;
    out.t = t; out.x = ox + dx * t; out.y = oy + dy * t; out.z = oz + dz * t;
    const nv = R.normal(out.x, out.z), sg = nv[0] * dx + nv[1] * dy + nv[2] * dz > 0 ? -1 : 1;
    out.nx = nv[0] * sg; out.ny = nv[1] * sg; out.nz = nv[2] * sg;
    out.ground = false;
    // onTile：打在瓦上；tile：那一处最上面那片（盖瓦图说盖着、平面上却没找着哪一片的瓦边上一点点，给 -1，照样算打在瓦上）
    out.onTile = true;
    out.tile = T.topAt(out.x, out.z);
    return true;
  };

  // ---------------- 对外的接口 ----------------
  T.at = (sd, j, k) => { const i = T.idx ? T.idx[sd + ',' + j + ',' + (k || 0)] : undefined; return i === undefined ? -1 : i; };
  T.under = (i) => Array.from(T.underList.subarray(T.underStart[i], T.underStart[i + 1]));
  T.over = (i) => Array.from(T.overList.subarray(T.overStart[i], T.overStart[i + 1]));
  // 改了第 i 片的任何东西以后调一下：渲染那边下一帧重传 [dirtyLo, dirtyHi] 这一段
  T.touch = function (i, j) {
    if (j === undefined) j = i;
    if (i < T.dirtyLo || T.dirtyHi < T.dirtyLo) T.dirtyLo = i;
    if (j > T.dirtyHi) T.dirtyHi = j;
  };
  T.setPose = function (i, p, q) {
    T.pos[i * 3] = p[0]; T.pos[i * 3 + 1] = p[1]; T.pos[i * 3 + 2] = p[2];
    if (q) { const l = 1 / Math.hypot(q[0], q[1], q[2], q[3]); for (let k = 0; k < 4; k++) T.quat[i * 4 + k] = q[k] * l; }
    T.touch(i);
  };
  T.move = (i, dx, dy, dz) => T.setPose(i, [T.pos[i * 3] + dx, T.pos[i * 3 + 1] + dy, T.pos[i * 3 + 2] + dz]);
  // 藏起来 / 拿出来（调试用：藏起来的瓦不挡雨、不挡光、不算荷载，但不回头查搁在它上面的瓦 —— 要连带的用 release）
  T.hide = (i, v) => { T.hidden[i] = v === false ? 0 : 1; T.touch(i); T.sync(i); };
  T.set = function (i, o) {
    for (const k of ['wet', 'soot', 'tone', 'state', 'hidden']) if (o[k] !== undefined) T[k][i] = o[k];
    T.touch(i);
    if (o.state !== undefined || o.hidden !== undefined) T.sync(i);
  };
  // 拱顶的中面在瓦自己坐标里的 y（见文件开头的形状说明）
  T.ya = function (i) {
    const o = i * 5, phi = T.shape[o + 4], sp = Math.sin(phi);
    return ((T.shape[o + 1] + T.shape[o + 2]) / (4 * sp)) * (1 - sp / phi);
  };
  // 瓦上的一点：a 横向（-1..1），b 顺长（0 下端 .. 1 上端），r 厚度方向（-1 凹面 .. 1 凸面）→ 世界坐标
  T.point = function (i, a, b, r) {
    const o = i * 5, L = T.shape[o], w = T.shape[o + 1] + (T.shape[o + 2] - T.shape[o + 1]) * b, th = T.shape[o + 3], phi = T.shape[o + 4];
    const Rr = w / (2 * Math.sin(phi)), th0 = a * phi, rr = Rr + 0.5 * th * r;
    const lp = [rr * Math.sin(th0), T.ya(i) - Rr + rr * Math.cos(th0), (b - 0.5) * L];
    const v = qrot(T.quat, i * 4, lp);
    return [T.pos[i * 3] + v[0], T.pos[i * 3 + 1] + v[1], T.pos[i * 3 + 2] + v[2]];
  };
  // 碎块（clip / clip2 那个四边形）上 (u, v) ∈ [0,1]² 对应的 (a, b)；整片就是 (2u - 1, v)
  T.clipAB = function (i, u, v) {
    const c = T.clip, d = T.clip2, o = i * 4;
    return [(c[o] + (c[o + 1] - c[o]) * u) * (1 - v) + (c[o + 2] + (c[o + 3] - c[o + 2]) * u) * v, (d[o] + (d[o + 1] - d[o]) * u) * (1 - v) + (d[o + 2] + (d[o + 3] - d[o + 2]) * u) * v];
  };
  // 世界里的一点有没有在第 i 片瓦的实体里面（往里至少 marg 那么深）
  T.inside = function (i, p, marg) {
    const q = [-T.quat[i * 4], -T.quat[i * 4 + 1], -T.quat[i * 4 + 2], T.quat[i * 4 + 3]];
    const lp = qrot(q, 0, [p[0] - T.pos[i * 3], p[1] - T.pos[i * 3 + 1], p[2] - T.pos[i * 3 + 2]]);
    const o = i * 5, L = T.shape[o], th = T.shape[o + 3], phi = T.shape[o + 4];
    const b = lp[2] / L + 0.5;
    if (b <= 0 || b >= 1) return false;
    const w = T.shape[o + 1] + (T.shape[o + 2] - T.shape[o + 1]) * b, Rr = w / (2 * Math.sin(phi));
    const yc = lp[1] - (T.ya(i) - Rr), r = Math.hypot(lp[0], yc), ang = Math.atan2(lp[0], yc);
    const m = marg || 0;
    if (!(Math.abs(r - Rr) < 0.5 * th - m)) return false;
    if (T.gen[i]) return T.clipDist(i, ang / phi, b) > m; // 碎块：落在它那一块（clip 四边形）里，离断口、瓦边至少 m
    return Math.abs(ang) * Rr < phi * Rr - m && Math.min(b, 1 - b) * L > m;
  };
  // (a, b) 离第 i 片（碎块按 clip 四边形）的边界多远（往里为正；横向按中间那截的弧长、顺长按长量）
  T.clipDist = function (i, a, b) {
    const o = i * 5, L = T.shape[o], phi = T.shape[o + 4], ks = (phi * 0.5 * (T.shape[o + 1] + T.shape[o + 2])) / (2 * Math.sin(phi));
    const c = T.clip, d = T.clip2, q = i * 4, X = a * ks, Y = b * L;
    const PX = [c[q] * ks, c[q + 1] * ks, c[q + 3] * ks, c[q + 2] * ks], PY = [d[q] * L, d[q + 1] * L, d[q + 3] * L, d[q + 2] * L];
    let ar = 0;
    for (let k = 0; k < 4; k++) { const k2 = (k + 1) & 3; ar += PX[k] * PY[k2] - PX[k2] * PY[k]; }
    const sg = ar >= 0 ? 1 : -1;
    let mn = 1e9;
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) & 3, ex = PX[k2] - PX[k], ey = PY[k2] - PY[k], l = Math.hypot(ex, ey);
      if (l < 1e-6) continue;
      mn = Math.min(mn, (sg * (ex * (Y - PY[k]) - ey * (X - PX[k]))) / l);
    }
    return mn;
  };
  // 碎块抄了一份湿：也跟着晾干
  T.wetTrack = (i) => { if (T.wet[i] > 0) wetList.add(i); };
  // 自检：从屋面底下往外看，透不透天。在两坡上按 step 的网格取点，沿屋面法向（vert = true 时沿竖直方向，
  // tilt 再往顺坡方向斜多少）打一条线，看有没有穿过至少一片瓦。返回透的点数和几个例子（只看两坡的瓦面范围，屋脊、檐口、山墙边各让开一点）
  T.gaps = function (step, vert, tilt) {
    const R = W.roof;
    if (!R || !T.n) return null;
    const st = step || 0.5, s = R.slope, c = R.cos;
    const bin = new Map(), BK = 6;
    for (let i = 0; i < T.n; i++) {
      if (T.hidden[i]) continue;
      const kx = Math.floor(T.pos[i * 3] / BK), kz = Math.floor(T.pos[i * 3 + 2] / BK);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const k = kx + a + ',' + (kz + b); if (!bin.has(k)) bin.set(k, []); bin.get(k).push(i); }
    }
    let pts = 0, open = 0;
    const ex = [];
    for (const sd of [1, -1]) {
      const zE = sd > 0 ? R.eaves.front.z : R.eaves.back.z;
      let d = vert ? [0, 1, 0] : [0, c, sd * s * c];
      if (tilt) { d = [d[0], d[1] + tilt * s * c, d[2] - tilt * sd * c]; const l = Math.hypot(d[0], d[1], d[2]); d = d.map((v) => v / l); }
      // 从屋脊正中（脊瓦底下）一直看到檐线、两山外皮，起点在椽子顶面往下 1 格（墙顶、椽子之间的空当里）
      for (let z = R.ridge.z + sd * 0.25; sd > 0 ? z < zE - 0.25 : z > zE + 0.25; z += sd * st)
        for (let x = R.gables.left + 0.25; x < R.gables.right - 0.25; x += st) {
          const y0 = R.under(z) - 1;
          const cand = bin.get(Math.floor(x / BK) + ',' + Math.floor(z / BK)) || [];
          let hit = false;
          for (let t = 0; t < 7 && !hit; t += 0.08) {
            const p = [x + d[0] * t, y0 + d[1] * t, z + d[2] * t];
            for (const i of cand) if (T.inside(i, p, 0)) { hit = true; break; }
          }
          pts++;
          if (!hit) { open++; if (ex.length < 12) ex.push([+x.toFixed(2), +z.toFixed(2)]); }
        }
    }
    return { pts, open, ex };
  };
  // 自检：每片瓦表面上取一些点，看有没有扎进它上下压着的那几片里（深过 marg）
  T.check = function (marg) {
    const m = marg === undefined ? 0.03 : marg;
    let bad = 0, pairs = 0;
    const worst = [];
    for (let i = 0; i < T.n; i++) {
      const nb = T.under(i).concat(T.over(i));
      let hit = 0;
      for (let ia = 0; ia <= 6; ia++)
        for (let ib = 0; ib <= 6; ib++)
          for (const r of [-1, 1]) {
            const p = T.point(i, ia / 3 - 1, ib / 6, r);
            for (const u of nb) if (T.inside(u, p, m)) hit++;
          }
      if (hit) { bad++; worst.push([i, hit]); }
      pairs += nb.length;
    }
    worst.sort((x, y) => y[1] - x[1]);
    return { tiles: T.n, bad, pairs, worst: worst.slice(0, 8) };
  };
  // 自检：瓦有没有扎进体素（墙顶、椽子、压边泥、连檐）：瓦身上取点（横 13 × 长 13 × 厚 3），实土 > thr 的算扎进去，
  // 同时记下瓦身上离实土最近的点有多"实"（max），和扎进去的最深的那片
  T.checkVox = function (thr) {
    const th = thr === undefined ? 0.5 : thr;
    let bad = 0, pts = 0, mx = 0;
    const worst = [];
    for (let i = 0; i < T.n; i++) {
      if (!laid(i)) continue;
      let hit = 0, m = 0;
      for (let ia = 0; ia <= 12; ia++)
        for (let ib = 0; ib <= 12; ib++)
          for (const r of [-0.9, 0, 0.9]) {
            const p = T.point(i, ia / 6 - 1, 0.02 + (0.96 * ib) / 12, r), v = solidAt(p[0], p[1], p[2]);
            pts++;
            if (v > m) m = v;
            if (v > th) hit++;
          }
      if (m > mx) mx = m;
      if (hit) { bad++; worst.push([i, hit, +m.toFixed(2), T.pos.subarray(i * 3, i * 3 + 3).map((v) => +v.toFixed(1)).join(',')]); }
    }
    worst.sort((x, y) => y[1] - x[1]);
    return { bad, pts, max: +mx.toFixed(3), worst: worst.slice(0, 8) };
  };
  // 自检：每片仰瓦两条长边各搁在椽子上多宽（小头那一端，横向量，单位格）：瓦的外弧在 a = ±1 附近往里扫，
  // 直到点的正下方（竖直往下 ≤ 0.4）是椽子为止；返回最小值、平均值和最差的几片
  T.bearing = function () {
    const R = W.roof, hw = 0.5 * R.rafters.w;
    let mn = 1e9, sum = 0, n = 0;
    const worst = [];
    for (let i = 0; i < T.n; i++) {
      if (T.kind[i] !== 0 || !T.slope[i]) continue;
      const res = [];
      for (const b of [0.02, 0.98]) {
        const e = [];
        for (const sg of [-1, 1]) {
          const p0 = T.point(i, sg, b, 1), k = R.rafters.xs.findIndex((x) => Math.abs(x - p0[0]) < hw + 1.5);
          if (k < 0) { e.push(0); continue; }
          const rx = R.rafters.xs[k];
          // 瓦边到椽子另一侧的距离 = 搁在椽子上的那段宽（瓦边越过椽子中线朝外为正）
          const over = sg < 0 ? rx + hw - p0[0] : p0[0] - (rx - hw);
          e.push(A.clamp(over, 0, R.rafters.w));
        }
        res.push(e);
      }
      // 小头：仰瓦小头朝下（b = 0）
      const nar = Math.min(res[0][0], res[0][1]), wid = Math.min(res[1][0], res[1][1]);
      mn = Math.min(mn, nar); sum += nar; n++;
      worst.push([i, +nar.toFixed(2), +wid.toFixed(2)]);
    }
    worst.sort((x, y) => x[1] - y[1]);
    return { troughs: n, minNarrow: +mn.toFixed(3), meanNarrow: +(sum / n).toFixed(3), worst: worst.slice(0, 6) };
  };
  // 自检：哪些铺着的瓦已经搁不住了。按铺的时候记下来的搁置点里还在的那些（搁着的瓦还铺着 / 睡着 / 埋着，体素那头还实）看重心
  // 落不落在里面（T.stable）。以前是从头重新探一遍搁置点，探到的和记下的不是同一批点，报出来的瓦叫醒了也不掉。
  // 没用 holdsNow：它多了"仰瓦要自己搁在实处""合瓦两边都要有托"两条，是点被削掉时决定叫不叫醒的保守判法，
  // 山墙边那两片合瓦（504、1004）开局就过不了，叫醒了也不动。睡着的瓦也不算：restHolds 只看睡下时记的几个点，
  // 风吹过以后 18 片、烧过以后 838 片过不了，全叫醒只掉 0 / 17 片。ids 是报出来的全部，worst 只留前 12 个（老的写法）
  T.checkSupport = function () {
    let n = 0;
    const ids = [];
    for (let i = 0; i < T.n; i++) {
      if (!laid(i)) continue;
      n++;
      if (!T.stable(i)) ids.push(i);
    }
    return { laid: n, unsupported: ids.length, ids, worst: ids.slice(0, 12) };
  };
  T.info = function (i) {
    if (i === undefined) {
      const k = [0, 0, 0];
      for (let j = 0; j < T.n; j++) k[T.kind[j]]++;
      return { n: T.n, trough: k[0], cover: k[1], ridge: k[2], layout: T.layout };
    }
    return {
      i, kind: ['trough', 'cover', 'ridge'][T.kind[i]], slope: T.slope[i], row: T.row[i], course: T.course[i],
      pos: Array.from(T.pos.subarray(i * 3, i * 3 + 3)), quat: Array.from(T.quat.subarray(i * 4, i * 4 + 4)),
      shape: Array.from(T.shape.subarray(i * 5, i * 5 + 5)), state: T.state[i], hidden: T.hidden[i], seed: T.seed[i],
      tone: T.tone[i], wet: T.wet[i], soot: T.soot[i], under: T.under(i), over: T.over(i),
    };
  };

  // 打包成着色器那边的格式（每片 24 个 float）：
  //   0..2 形心  3 φ | 4..7 四元数 | 8 L 9 w0 10 w1 11 厚 | 12..15 clip（a0 a1 b0 b1）| 16..19 包络面（法向, d；法向为 0 = 不用）
  //   20 色差 21 湿 22 烟熏 23 种类 + 4·（不画）| 24..27 clip2（碎块四个角的 b）
  //   包络面只给铺着的、和睡回原位附近的（不然一片醒过又睡回去的瓦在一整坡里单独描一圈边）
  T.near = new Uint8Array(MAX);
  T.pack = function (lo, hi) {
    const g = T.gpu;
    for (let i = lo; i <= hi; i++) {
      const o = i * GPU_STRIDE;
      g[o] = T.pos[i * 3]; g[o + 1] = T.pos[i * 3 + 1]; g[o + 2] = T.pos[i * 3 + 2]; g[o + 3] = T.shape[i * 5 + 4];
      for (let k = 0; k < 4; k++) { g[o + 4 + k] = T.quat[i * 4 + k]; g[o + 12 + k] = T.clip[i * 4 + k]; g[o + 24 + k] = T.clip2[i * 4 + k]; }
      g[o + 8] = T.shape[i * 5]; g[o + 9] = T.shape[i * 5 + 1]; g[o + 10] = T.shape[i * 5 + 2]; g[o + 11] = T.shape[i * 5 + 3];
      const laid = T.state[i] === 0 || (T.state[i] === 2 && T.near[i]);
      for (let k = 0; k < 4; k++) g[o + 16 + k] = laid ? T.env[i * 4 + k] : 0;
      g[o + 20] = T.tone[i]; g[o + 21] = T.wet[i]; g[o + 22] = T.soot[i];
      g[o + 23] = T.kind[i] + (T.hidden[i] ? 4 : 0);
    }
  };
})(window.A);
