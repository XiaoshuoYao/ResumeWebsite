// 瓦的刚体物理。tiles.js 管铺法、盖瓦图、荷载；这里管瓦从原位上下来以后怎么动：
//   状态 0 铺在原位（不动，不花时间）→ 1 醒着（刚体：重力、和体素 / 木头刚体 / 别的瓦相碰、摩擦）→ 2 睡着（停在哪儿都行，照样挡雨、挡光、压着屋面）。
//   什么时候醒：搁着它的体素没了（被冲走、切走、烧掉、整块变成刚体掉下去 —— 那就带上那块刚体在接触点的速度）；
//               被东西狠狠撞了一下；搁着它的那片瓦真的挪动了（只是醒了不算）；被风掀起来（见 wind）。
//   碰撞：每片瓦在自己的中面上取一把点（每个点是一个半径 = 半个瓦厚的小球）：查体素的密度场（梯度当法向），
//         查木头刚体的体积（debris.js 的 bodySample），查邻近那几片瓦的真实形状（离中面多远，见 sdTile）。
//   铺着的瓦彼此本来就有一点重叠（铺法的误差）：一片瓦刚醒的时候，每个点对它挨着的每样东西各记一份当时扎进去多深，当"不算数的余量"（SLC / SLV），
//   只有扎得比这个更深才往外推，所以醒过来的瓦不会被那点重叠弹飞；分开了余量就跟着变小，不会再长回去。
//   摔得狠的碎成几块（碎块 = 同一片瓦上的一个凸四边形，见 tiles.js 的 clip），碎块还能再碎一次。
(function (A) {
  'use strict';
  const W = A.world, T = A.tiles, D = A.debris, P = A.particles;
  const G = A.cfg.G, NX = W.NX, NY = W.NY, NZ = W.NZ, GY = W.GY;
  const MAX = T.MAX, RCS = T.RCS;

  // ---------------- 参数 ----------------
  // 静摩擦 / 动摩擦（瓦对木头、瓦对瓦、瓦对土都按这个）。坡度 24.2° 的 tan 是 0.45：搁着的不滑；动摩擦取 0.45 的话真滑起来的
  // （摩擦顶到头）在坡上一点不减速，一整坡跟着檐口一路滑。扫过 0.45–0.8（锯掉前檐椽头）：0.5 时檐口掉下去以后，往上两三米的瓦还会
  // 跟着往下蹭零点几格到一格多；0.6 起这种蹭基本只剩檐口上面那几行，掉到地上的那一堆、屋面开洞那一圈几乎不变；再大也没什么好处
  let MU_S = 0.7, MU_K = 0.6;
  let REST_E = 0.15, REST_V = 30; // 撞得比 REST_V 快才弹一点
  let IMPACT_FRESH = 1;
  let SLEEP_V = 2.5, SLEEP_W = 0.7, SLEEP_T = 0.3; // 速度（体素/秒）、角速度（弧度/秒）一直低于这个 SLEEP_T 秒就睡（0.5 时整条带叫醒以后多晃几步，最多挪 0.043；0.3 是 0.037）
  let MOVE_T = 0.15; // 搁着别的瓦的那一点被挪开这么远，上面那片才醒
  const MARGIN = 0.05; // 接触的提前量（再加上这一步能走多远：快的瓦提前看见，不穿过去）
  const SLK_GAP = -0.5; // 刚醒的瓦离东西这么近以内的点算挨着（铺的时候的缝：铺法按一条中线定高，瓦边离底下的瓦常差零点几格）
  const SLK_SEP = 0.15; // 算挨着的缝（负的余量）：真分开了这么远才不算（小抖一下不算）
  const POS_K = 0.35, POS_CAP = 0.05, SLOP = 0.02; // 扎进去的部分（超过余量的）按位置往外推，每步最多 POS_CAP，不加速度
  const HIT_V = 14; // 醒着的瓦撞上铺着 / 睡着的瓦，法向相对速度超过这个就把它也撞醒
  let ITER = 6;
  const LIN_D = 0.1, ANG_D = 0.3, CT_ANG_D = 2.5; // 阻尼（每秒）：空中很小；贴着东西时转动多耗一点（滚动阻力）
  const NPM = 21; // 每片最多取几个碰撞点
  // ---- 散落的瓦（LOOSE = 1）：从木头上放下来的、离开了屋面的。一直算到它睡下为止（中途不变回来）。
  //   和别的一样两两相碰（试过散落的两片只从高的那片上找点：快一点点，可睡下时扎在别的瓦里的多一半，1226 对比 848），
  //   区别只在：接触只迭代 ITER_L 轮，慢下来 SLEEP_TL 秒就睡；只托在木头上 / 托着的瓦上的，"慢"按相对那根木头算。
  //   睡下之前查一遍没有扎在别的瓦里（见 rest），扎着就再等一会儿，等够 OVL_MAX 秒照样睡（不能一直醒着）
  let ITER_L = 3; // 散落的瓦的接触迭代几轮（屋面上的照旧 ITER 轮）
  let SLEEP_TL = 0.25; // 散落的瓦慢下来多久就睡
  const OVL_T = 0.12; // 睡下时扎进别的瓦这么深以上就先不睡
  // 被木头驮着、木头狠狠撞了一下放开的瓦：相对木头弹回来一点，再加一点乱（大小按木头这一下停得多猛，每片按自己的种子）：
  // 平着飞出去 SC_H、往上 SC_V、转起来 SC_W（弧度/秒 ÷ 每体素/秒）
  let SC_E = 0.2, SC_H = 0.16, SC_V = 0.1, SC_W = 0.09;
  const LOOSE = new Uint8Array(MAX);
  // ---- 摔碎：法向撞击速度（体素/秒）超过这一片自己的门槛就碎。门槛 = BREAK_V ×（1 ± BREAK_R），每片按种子定。
  //   量过（不碎的时候）：檐口椽头锯掉、从檐口掉到地上的瓦落地那一下最慢 81、一成在 122 以下、中位 160；
  //   屋面上翻一下、滑一段、开洞往洞里滑、四面墙抽掉山墙边那几垄塌下去还搁在屋面上的，最快 35（多数在 30 以内）。
  //   门槛 51–77：最低的那片也比 35 高出近一半，最高的那片也比从檐口掉下来最慢的那片低
  let BREAK = 1, BREAK_V = 64, BREAK_R = 0.2;
  const BREAK_V2 = 1.35; // 碎块再碎要再狠这么多（小块结实一点）
  const SHARD_MIN = 0.16; // 碎块最小占原来那片面积的多少（再小的不切）
  // 碎块散开：带着原来那片在它那儿的速度，再按撞击速度加一点往外散 SH_H、往上跳 SH_V、转起来 SH_W（弧度/秒 ÷ 每体素/秒）
  let SH_H = 0.07, SH_V = 0.05, SH_W = 0.03;
  // 碎块（gen > 0）便宜一点：只和体素、木头、不动的瓦碰（醒着的瓦、碎块彼此不找），慢下来 SLEEP_TS 秒就睡
  let SLEEP_TS = 0.15;
  // 碎块贴着东西时转动耗得更快（小块、棱角多，滚不起来），角速度低于 SLEEP_WS 就算慢；扎在别的瓦里最多再等 OVL_MAXS 秒
  const CT_ANG_DS = 7, SLEEP_WS = 1.2, OVL_MAXS = 0.2;
  let SH_SEE = 2;
  // 碎块碎出来以后多少步内不再碎（同一下撞击）；一步最多碎几片（见 flushBreaks）
  let SH_AGAIN = 12, BRK_STEP = 60, SH_LIVE = 800;
  const born = new Int32Array(MAX);

  // ---------------- 每片一份 ----------------
  const V = new Float32Array(MAX * 3), WV = new Float32Array(MAX * 3); // 质心速度、角速度（世界）
  const XC = new Float32Array(MAX * 3); // 质心（世界）
  const CM = new Float32Array(MAX * 3); // 质心在瓦自己坐标里的位置
  const IL = new Float32Array(MAX * 9), RM = new Float32Array(MAX * 9), IW = new Float32Array(MAX * 9); // 惯量逆（自己坐标 / 世界）、旋转矩阵
  const ORM = new Float32Array(MAX * 9); // 原来铺的姿态（铺着的瓦的搁置点按它换算）
  const IN = new Float32Array(MAX * 9); // 惯量（自己坐标，算动能用）
  const HS = new Float32Array(MAX), SPH = new Float32Array(MAX), CPH = new Float32Array(MAX), YA = new Float32Array(MAX), RAD = new Float32Array(MAX);
  const NPV = new Uint8Array(MAX), NPT = new Uint8Array(MAX);
  const LP = new Float32Array(MAX * NPM * 3); // 碰撞点（相对质心，瓦自己的坐标轴）
  // 余量按"哪个点 × 碰着谁"各记一份（每个点最多 NE 份）：只按一个点记一份（取它挨着的所有东西里扎得最深的那个）的话，
  // 一个点离上面那片瓦近、离底下那片远，余量就按近的那个算，它就能往底下那片里沉那么深 —— 一整条醒着的瓦一层层往下沉
  // 碰着谁的编号：≥0 那片瓦，-1 体素，-2 地面，-100 - slot 木头刚体
  const NE = 6, SL_NONE = 0x7fffffff;
  const SLC = new Int32Array(MAX * NPM * NE).fill(SL_NONE), SLV = new Float32Array(MAX * NPM * NE);
  const SLK = new Float32Array(MAX * NPM); // 每个点所有余量里最负的那个（够得着的距离要放远多少）
  const SLIPF = new Uint8Array(MAX * NPM); // 每个点上一步的摩擦是不是顶到头了（在滑）
  const FRESH = new Uint8Array(MAX), sleepT = new Float32Array(MAX), depDone = new Uint8Array(MAX);
  const apos = new Int32Array(MAX).fill(-1);
  const hitV = new Float32Array(MAX); // 这一步挨的最重的一下（法向速度）和撞在什么上
  const hitK = new Uint8Array(MAX);
  const hitS = new Float32Array(MAX), hitSL = []; // 不动的瓦这一步被砸得多狠（醒着的瓦落在它上面）
  const rcBody = new Array(MAX).fill(null);
  const awake = [];
  const S = (T.phy = {
    peak: 0, cpeak: 0, qpeak: 0, steps: 0, ms: 0, msMax: 0, lastRest: -1, nsub: 1,
    // breaks 碎了几回，shards 多出来几块，capped 满了少碎 / 没碎的次数，buried 埋住过几回；bsrc 要碎的来源（驮着的放开时撞的、木头砸的、醒着的撞的、不动的被砸的），
    // brkSkip 超了每步 / 同时醒着的上限没碎的，tBreak 碎花的毫秒，brkMax 一次碎得最多的片数和那是第几步；noUpForced 没有朝上的接触也睡下的
    breaks: 0, shards: 0, capped: 0, lifted: 0, ovlForced: 0, noUpForced: 0, buried: 0, bsrc: [0, 0, 0, 0], brkSkip: 0, tBreak: 0, brkMax: 0, brkMaxAt: -1,
    prof: false, pg: [0, 0], pn: [0, 0], pc: [0, 0], // 调试：prof = true 时按整片 / 碎块分开记 gen 的毫秒、片步数、接触数
    V, WV, XC, awake,
  });
  T.wakes = new Uint16Array(MAX); // 每片叫醒过几次（醒了睡、睡了醒停不下来的看得出来）

  // ---------------- 小工具 ----------------
  function rotm(i) {
    const q = T.quat, o = i * 4, x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3], r = i * 9;
    RM[r] = 1 - 2 * (y * y + z * z); RM[r + 1] = 2 * (x * y - z * w); RM[r + 2] = 2 * (x * z + y * w);
    RM[r + 3] = 2 * (x * y + z * w); RM[r + 4] = 1 - 2 * (x * x + z * z); RM[r + 5] = 2 * (y * z - x * w);
    RM[r + 6] = 2 * (x * z - y * w); RM[r + 7] = 2 * (y * z + x * w); RM[r + 8] = 1 - 2 * (x * x + y * y);
  }
  // 质心（世界）← 瓦的原点 + R·CM
  function comW(i) {
    const r = i * 9, c = i * 3;
    for (let a = 0; a < 3; a++) XC[c + a] = T.pos[c + a] + RM[r + a * 3] * CM[c] + RM[r + a * 3 + 1] * CM[c + 1] + RM[r + a * 3 + 2] * CM[c + 2];
  }
  function posFromCom(i) {
    const r = i * 9, c = i * 3;
    for (let a = 0; a < 3; a++) T.pos[c + a] = XC[c + a] - (RM[r + a * 3] * CM[c] + RM[r + a * 3 + 1] * CM[c + 1] + RM[r + a * 3 + 2] * CM[c + 2]);
  }
  // 世界系的惯量逆 R·IL·Rᵀ
  function inertW(i) {
    const r = i * 9, R = RM, I = IL;
    for (let a = 0; a < 3; a++) {
      const t0 = R[r + a * 3] * I[r] + R[r + a * 3 + 1] * I[r + 3] + R[r + a * 3 + 2] * I[r + 6];
      const t1 = R[r + a * 3] * I[r + 1] + R[r + a * 3 + 1] * I[r + 4] + R[r + a * 3 + 2] * I[r + 7];
      const t2 = R[r + a * 3] * I[r + 2] + R[r + a * 3 + 1] * I[r + 5] + R[r + a * 3 + 2] * I[r + 8];
      for (let b = 0; b < 3; b++) IW[r + a * 3 + b] = t0 * R[r + b * 3] + t1 * R[r + b * 3 + 1] + t2 * R[r + b * 3 + 2];
    }
  }
  // 碎块的 (u, v) → (a, b)
  function bil(i, u, v, out) {
    const c = T.clip, d = T.clip2, o = i * 4;
    out[0] = (c[o] + (c[o + 1] - c[o]) * u) * (1 - v) + (c[o + 2] + (c[o + 3] - c[o + 2]) * u) * v;
    out[1] = (d[o] + (d[o + 1] - d[o]) * u) * (1 - v) + (d[o + 2] + (d[o + 3] - d[o + 2]) * u) * v;
  }
  // 瓦自己坐标里中面上的一点（a 横向 -1..1，b 顺长 0..1）
  function lpt(i, a, b, out) {
    const s = i * 5, L = T.shape[s], w = T.shape[s + 1] + (T.shape[s + 2] - T.shape[s + 1]) * b, phi = T.shape[s + 4];
    const Rr = w * HS[i], t = a * phi;
    out[0] = Rr * Math.sin(t); out[1] = YA[i] - Rr + Rr * Math.cos(t); out[2] = (b - 0.5) * L;
  }
  const _ab = [0, 0], _p = [0, 0, 0];
  // 质量分布（质心、惯量）和碰撞点：按这一片（碎块按它自己那一块）在 (u, v) 上的网格积出来
  function geom(i) {
    const s = i * 5, L = T.shape[s], w0 = T.shape[s + 1], w1 = T.shape[s + 2], th = T.shape[s + 3], phi = T.shape[s + 4];
    const sp = Math.sin(phi);
    HS[i] = 1 / (2 * sp); SPH[i] = sp; CPH[i] = Math.cos(phi); YA[i] = ((w0 + w1) / (4 * sp)) * (1 - sp / phi);
    const NS = T.gen[i] ? 4 : 8, pts = []; // 碎块一下子碎出几千块：网格粗一点
    let M = 0, cx = 0, cy = 0, cz = 0;
    const c = T.clip, d = T.clip2, o = i * 4;
    for (let a = 0; a < NS; a++)
      for (let b = 0; b < NS; b++) {
        const u = (a + 0.5) / NS, v = (b + 0.5) / NS;
        bil(i, u, v, _ab);
        // 面积元：(a, b) 上的雅可比 × 弧长、顺长的尺度
        const dau = (c[o + 1] - c[o]) * (1 - v) + (c[o + 3] - c[o + 2]) * v, dav = (c[o + 2] - c[o]) * (1 - u) + (c[o + 3] - c[o + 1]) * u;
        const dbu = (d[o + 1] - d[o]) * (1 - v) + (d[o + 3] - d[o + 2]) * v, dbv = (d[o + 2] - d[o]) * (1 - u) + (d[o + 3] - d[o + 1]) * u;
        const Rr = (w0 + (w1 - w0) * _ab[1]) * HS[i];
        const wgt = Math.abs(dau * dbv - dav * dbu) * Rr * phi * L;
        lpt(i, _ab[0], _ab[1], _p);
        pts.push(_p[0], _p[1], _p[2], wgt);
        M += wgt; cx += wgt * _p[0]; cy += wgt * _p[1]; cz += wgt * _p[2];
      }
    cx /= M; cy /= M; cz /= M;
    CM[i * 3] = cx; CM[i * 3 + 1] = cy; CM[i * 3 + 2] = cz;
    const m = T.m[i], k = m / M, t2 = (th * th) / 12;
    let ixx = 0, iyy = 0, izz = 0, ixy = 0, ixz = 0, iyz = 0;
    for (let q = 0; q < pts.length; q += 4) {
      const x = pts[q] - cx, y = pts[q + 1] - cy, z = pts[q + 2] - cz, w = pts[q + 3] * k;
      ixx += w * (y * y + z * z + t2); iyy += w * (x * x + z * z + t2); izz += w * (x * x + y * y + t2);
      ixy -= w * x * y; ixz -= w * x * z; iyz -= w * y * z;
    }
    const c00 = iyy * izz - iyz * iyz, c01 = ixz * iyz - ixy * izz, c02 = ixy * iyz - ixz * iyy;
    const id = 1 / (ixx * c00 + ixy * c01 + ixz * c02), r = i * 9;
    IN[r] = ixx; IN[r + 1] = IN[r + 3] = ixy; IN[r + 2] = IN[r + 6] = ixz; IN[r + 4] = iyy; IN[r + 5] = IN[r + 7] = iyz; IN[r + 8] = izz;
    IL[r] = c00 * id; IL[r + 1] = IL[r + 3] = c01 * id; IL[r + 2] = IL[r + 6] = c02 * id;
    IL[r + 4] = (ixx * izz - ixz * ixz) * id; IL[r + 5] = IL[r + 7] = (ixy * ixz - ixx * iyz) * id; IL[r + 8] = (ixx * iyy - ixy * ixy) * id;
    // 碰撞点：整片 = 3×3（横 -1 0 1 × 顺长 两头和中间，查瓦也查体素）+ 横向再加 4 列（只查体素：仰瓦搁在椽子棱上那一线在 a ≈ ±0.6）；
    // 碎块 = 四个角、四条边的中点、中心
    let n = 0, rad = 0;
    const put = (a, b) => {
      lpt(i, a, b, _p);
      const q = (i * NPM + n) * 3;
      LP[q] = _p[0] - cx; LP[q + 1] = _p[1] - cy; LP[q + 2] = _p[2] - cz;
      rad = Math.max(rad, Math.hypot(LP[q], LP[q + 1], LP[q + 2]));
      n++;
    };
    if (!T.gen[i]) {
      for (const b of [0.02, 0.5, 0.98]) for (const a of [-1, 0, 1]) put(a, b);
      NPT[i] = n;
      for (const b of [0.02, 0.5, 0.98]) for (const a of [-0.67, -0.33, 0.33, 0.67]) put(a, b);
    } else {
      // 碎块：四个角（三角形的碎块三个）往形心收一点，横向跨得宽的（弧拱得高，中间比四个角低 / 高出一截）再加形心一个点。
      // 每个点都查瓦也查体素
      const ca = [], cb = [];
      for (const uv of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        bil(i, uv[0], uv[1], _ab);
        let dup = false;
        for (let k = 0; k < ca.length; k++) if (Math.abs(ca[k] - _ab[0]) < 0.02 && Math.abs(cb[k] - _ab[1]) < 0.02) dup = true;
        if (!dup) { ca.push(_ab[0]); cb.push(_ab[1]); }
      }
      let ma = 0, mb = 0, amin = 9, amax = -9;
      for (let k = 0; k < ca.length; k++) { ma += ca[k] / ca.length; mb += cb[k] / ca.length; amin = Math.min(amin, ca[k]); amax = Math.max(amax, ca[k]); }
      for (let k = 0; k < ca.length; k++) put(ca[k] + (ma - ca[k]) * SH_IN, cb[k] + (mb - cb[k]) * SH_IN);
      if (amax - amin > 0.45) put(ma, mb);
      NPT[i] = n;
      // 包围球按真的四个角算（碰撞点收进去了一点）
      for (let k = 0; k < ca.length; k++) { lpt(i, ca[k], cb[k], _p); rad = Math.max(rad, Math.hypot(_p[0] - cx, _p[1] - cy, _p[2] - cz)); }
    }
    NPV[i] = n;
    RAD[i] = rad + 0.5 * th + 0.05;
  }
  const SH_IN = 0.1; // 碎块的碰撞点从角上往形心收多少

  // ---------------- 一点到第 j 片瓦（中面）的距离；法向（从瓦指向这一点）写进 out。远得够不着返回 1e9 ----------------
  const _q = [0, 0, 0];
  function sdTile(j, x, y, z, reach, out) {
    const r = j * 9, R = RM, c = j * 3;
    const dx = x - T.pos[c], dy = y - T.pos[c + 1], dz = z - T.pos[c + 2];
    const s = j * 5, L = T.shape[s], hl = 0.5 * L;
    const lz = R[r + 2] * dx + R[r + 5] * dy + R[r + 8] * dz;
    if (lz < -hl - reach || lz > hl + reach) return 1e9;
    const lx = R[r] * dx + R[r + 3] * dy + R[r + 6] * dz;
    const w0 = T.shape[s + 1], w1 = T.shape[s + 2];
    if (Math.abs(lx) > 0.5 * Math.max(w0, w1) + 0.3 + reach) return 1e9;
    const ly = R[r + 1] * dx + R[r + 4] * dy + R[r + 7] * dz;
    let b = lz / L + 0.5;
    if (b < 0) b = 0; else if (b > 1) b = 1;
    let Rr = (w0 + (w1 - w0) * b) * HS[j];
    let yc = ly - (YA[j] - Rr);
    let rl = Math.sqrt(lx * lx + yc * yc);
    if (rl > Rr + reach + 0.3) return 1e9;
    let qx, qy, qz;
    if (!T.gen[j]) {
      if (yc >= rl * CPH[j] && rl > 1e-6) { qx = (lx * Rr) / rl; qy = (yc * Rr) / rl; }
      else { qx = lx < 0 ? -Rr * SPH[j] : Rr * SPH[j]; qy = Rr * CPH[j]; }
      qz = (b - 0.5) * L;
    } else {
      // 碎块：(a, b) 落在它那个四边形里就是正上方那点，落在外面就找四边形边上最近的一点（按弧长、顺长的尺度量）
      const phi = T.shape[s + 4], Rm = 0.5 * (w0 + w1) * HS[j], ks = phi * Rm;
      const am = Math.atan2(lx, yc) / phi, bm = lz / L + 0.5;
      const cl = T.clip, c2 = T.clip2, o = j * 4;
      const PX = [cl[o] * ks, cl[o + 1] * ks, cl[o + 3] * ks, cl[o + 2] * ks], PY = [c2[o] * L, c2[o + 1] * L, c2[o + 3] * L, c2[o + 2] * L];
      const sx = am * ks, sy = bm * L;
      let inside = true, sg = 0;
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) & 3, cr = (PX[k2] - PX[k]) * (sy - PY[k]) - (PY[k2] - PY[k]) * (sx - PX[k]);
        if (cr !== 0) { if (!sg) sg = cr > 0 ? 1 : -1; else if ((cr > 0 ? 1 : -1) !== sg) { inside = false; break; } }
      }
      let ua = am, ub = bm;
      if (!inside) {
        let best = 1e18;
        for (let k = 0; k < 4; k++) {
          const k2 = (k + 1) & 3, ex = PX[k2] - PX[k], ey = PY[k2] - PY[k], l2 = ex * ex + ey * ey;
          let t = l2 > 1e-9 ? ((sx - PX[k]) * ex + (sy - PY[k]) * ey) / l2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const px = PX[k] + ex * t, py = PY[k] + ey * t, dd = (px - sx) * (px - sx) + (py - sy) * (py - sy);
          if (dd < best) { best = dd; ua = px / ks; ub = py / L; }
        }
      }
      if (ub < 0) ub = 0; else if (ub > 1) ub = 1;
      Rr = (w0 + (w1 - w0) * ub) * HS[j];
      yc = ly - (YA[j] - Rr);
      const t = ua * phi;
      qx = Rr * Math.sin(t); qy = Rr * Math.cos(t); qz = (ub - 0.5) * L;
    }
    let ex = lx - qx, ey = yc - qy, ez = lz - qz;
    let dl = Math.sqrt(ex * ex + ey * ey + ez * ez);
    let ret = dl;
    if (dl < 1e-5) { ex = qx; ey = qy; ez = 0; dl = Math.hypot(ex, ey) || 1; ret = 0; } // 正好在中面上：按半径方向
    const k = 1 / dl;
    ex *= k; ey *= k; ez *= k;
    out[0] = R[r] * ex + R[r + 1] * ey + R[r + 2] * ez;
    out[1] = R[r + 3] * ex + R[r + 4] * ey + R[r + 5] * ez;
    out[2] = R[r + 6] * ex + R[r + 7] * ey + R[r + 8] * ez;
    return ret;
  }
  T.sdTile = sdTile;

  // ---------------- 空间哈希（按质心，8 格一格） ----------------
  const HC = 8, HX = Math.ceil(NX / HC) + 1, HY = Math.ceil(NY / HC) + 2, HZ = Math.ceil(NZ / HC) + 1;
  const hHead = new Int32Array(HX * HY * HZ), hNext = new Int32Array(MAX);
  const hcell = (x, y, z) => {
    let cx = Math.floor(x / HC), cy = Math.floor(y / HC) + 1, cz = Math.floor(z / HC);
    cx = cx < 0 ? 0 : cx >= HX ? HX - 1 : cx; cy = cy < 0 ? 0 : cy >= HY ? HY - 1 : cy; cz = cz < 0 ? 0 : cz >= HZ ? HZ - 1 : cz;
    return cx + HX * (cy + HY * cz);
  };
  function hashBuild() {
    hHead.fill(-1);
    for (let i = 0; i < T.n; i++) {
      if (T.hidden[i] || T.state[i] === 3) continue;
      const k = hcell(XC[i * 3], XC[i * 3 + 1], XC[i * 3 + 2]);
      hNext[i] = hHead[k]; hHead[k] = i;
    }
  }
  const cand = new Int32Array(512);
  function query(i, extra) {
    const x = XC[i * 3], y = XC[i * 3 + 1], z = XC[i * 3 + 2];
    const cx = Math.floor(x / HC), cy = Math.floor(y / HC) + 1, cz = Math.floor(z / HC);
    let n = 0;
    for (let c = cz - 1; c <= cz + 1; c++) {
      if (c < 0 || c >= HZ) continue;
      for (let b = cy - 1; b <= cy + 1; b++) {
        if (b < 0 || b >= HY) continue;
        for (let a = cx - 1; a <= cx + 1; a++) {
          if (a < 0 || a >= HX) continue;
          for (let j = hHead[a + HX * (b + HY * c)]; j >= 0; j = hNext[j]) {
            if (j === i) continue;
            const ddx = XC[j * 3] - x, ddy = XC[j * 3 + 1] - y, ddz = XC[j * 3 + 2] - z, rr = RAD[i] + RAD[j] + extra;
            if (ddx * ddx + ddy * ddy + ddz * ddz < rr * rr && n < 512) cand[n++] = j;
          }
        }
      }
    }
    return n;
  }

  // ---------------- 接触 ----------------
  // 种类：0 体素 1 地面 / 场地边 2 铺着 / 睡着的瓦（不动）3 醒着的瓦 4 木头刚体 5 被木头驮着的瓦（跟着木头动，不受冲量）
  let CAP = 1 << 15;
  let cA = new Int32Array(CAP), cO = new Int32Array(CAP), cK = new Uint8Array(CAP), cPt = new Uint8Array(CAP), cCo = new Int32Array(CAP);
  const CF = 49;
  // 0..2 点 3..5 法向 6 有效深度 7..9 rA 10..12 rB 13 kn 14 jn 15（空）16 目标速度 17 法向相对速度（解之前）18..20 累计的切向冲量 21 μ
  // 22..24 切向 t1 25..27 切向 t2 28..36 A 这边 I⁻¹(rA×n)、I⁻¹(rA×t1)、I⁻¹(rA×t2) 37..45 B 那边同上 46 kt1 47 kt2（解之前算一次，迭代里不再乘矩阵）15 / 48 两边的 1/m
  let cF = new Float64Array(CAP * CF);
  let nc = 0;
  const cS = new Int32Array(MAX), cE = new Int32Array(MAX);
  function grow() {
    const n2 = CAP * 2;
    const a = new Int32Array(n2); a.set(cA); cA = a;
    const o = new Int32Array(n2); o.set(cO); cO = o;
    const k = new Uint8Array(n2); k.set(cK); cK = k;
    const p = new Uint8Array(n2); p.set(cPt); cPt = p;
    const co = new Int32Array(n2); co.set(cCo); cCo = co;
    const f = new Float64Array(n2 * CF); f.set(cF); cF = f;
    CAP = n2;
  }
  let bodies = [];
  function addC(i, kind, other, pt, x, y, z, nx, ny, nz, d) {
    if (nc >= CAP) grow();
    const c = nc++, f = c * CF;
    cA[c] = i; cK[c] = kind; cO[c] = other; cPt[c] = pt;
    // 碰着谁的编号（和余量那张表一样；地面、四边的挡板各一个）：上一步同一个点碰同一样东西的冲量拿来先垫上（见 solve）
    cCo[c] = kind === 2 || kind === 3 || kind === 5 ? other : kind === 0 ? -1 : kind === 4 ? -100 - bodies[other].slot : ny > 0.5 ? -2 : nx > 0.5 ? -3 : nx < -0.5 ? -4 : nz > 0.5 ? -5 : -6;
    cF[f] = x; cF[f + 1] = y; cF[f + 2] = z; cF[f + 3] = nx; cF[f + 4] = ny; cF[f + 5] = nz; cF[f + 6] = d;
    cF[f + 7] = x - XC[i * 3]; cF[f + 8] = y - XC[i * 3 + 1]; cF[f + 9] = z - XC[i * 3 + 2];
    if (kind === 3 || kind === 5) { cF[f + 10] = x - XC[other * 3]; cF[f + 11] = y - XC[other * 3 + 1]; cF[f + 12] = z - XC[other * 3 + 2]; }
    else if (kind === 4) { const B = bodies[other]; cF[f + 10] = x - B.pos[0]; cF[f + 11] = y - B.pos[1]; cF[f + 12] = z - B.pos[2]; }
    else { cF[f + 10] = cF[f + 11] = cF[f + 12] = 0; }
    cF[f + 14] = 0; cF[f + 15] = 0; cF[f + 18] = cF[f + 19] = cF[f + 20] = 0;
  }

  const g3 = [0, 0, 0], n3 = [0, 0, 0];
  const bod = new Int32Array(128);
  // 第 i 片瓦的接触。measure = true：只量每个点现在扎进去多深（刚醒的瓦定余量用），不记接触
  // 扫一段：这一点这一步要走 (pvx, pvy, pvz)·h（相对那样东西），走得超过 SWEEP_MIN 格的，沿途再取几个点（smp 取样），
  // 先碰到的那一处按"现在离它多远"记一个提前的接触 —— 一步只解一次，快的瓦也不会穿过椽子、木头
  const SWEEP_MIN = 0.6;
  const g4 = [0, 0, 0];
  function sweep(i, j, kind, other, x, y, z, pvx, pvy, pvz, h, rp, smp) {
    const vm = Math.sqrt(pvx * pvx + pvy * pvy + pvz * pvz) * h;
    if (vm < SWEEP_MIN) return;
    const nf = Math.min(5, Math.ceil(vm / 0.7));
    for (let f = 1; f <= nf; f++) {
      const t = (f / nf) * h, sx = x + pvx * t, sy = y + pvy * t, sz = z + pvz * t;
      if (sy < GY - 1 || sy > NY - 2 || sx < 1 || sx > NX - 2 || sz < 1 || sz > NZ - 2) return;
      const s = smp(other, sx, sy, sz, g4);
      if (s <= 0.01) continue;
      const gl = Math.hypot(g4[0], g4[1], g4[2]);
      let d, nx, ny, nz;
      if (gl > 0.05) { d = (s - 0.5) / gl; nx = -g4[0] / gl; ny = -g4[1] / gl; nz = -g4[2] / gl; }
      else { d = s > 0.5 ? 0.5 : -1; const l = Math.sqrt(pvx * pvx + pvy * pvy + pvz * pvz) || 1; nx = -pvx / l; ny = -pvy / l; nz = -pvz / l; }
      d = (d > 1 ? 1 : d < -1 ? -1 : d) + rp;
      const vn = pvx * nx + pvy * ny + pvz * nz;
      if (vn >= 0) continue;
      let dn = d + t * vn; // 现在离那张面多远（负的 = 还没挨上）
      if (dn > -0.01) dn = -0.01;
      addC(i, kind, kind === 4 ? other : -1, j, x, y, z, nx, ny, nz, dn);
      return;
    }
  }
  const smpVox = (o, x, y, z, g) => W.sampleGrad(x, y, z, g);
  const smpBody = (k, x, y, z, g) => { const B = bodies[k], bb = B.bb; return x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5] ? 0 : D.bodySample(B, x, y, z, g); };
  // 每片的候选瓦先筛一遍（每对只算一次）：种类、提前量、包围球够不够得着
  const cK2 = new Uint8Array(512), cMg = new Float32Array(512), cRo = new Float32Array(512);
  const cL = new Int32Array(512);
  function gen(i, h, measure) {
    const r = i * 9, R = RM, xc = XC[i * 3], yc = XC[i * 3 + 1], zc = XC[i * 3 + 2];
    const th = T.shape[i * 5 + 3], rp = 0.5 * th;
    const vx = V[i * 3], vy = V[i * 3 + 1], vz = V[i * 3 + 2], wx = WV[i * 3], wy = WV[i * 3 + 1], wz = WV[i * 3 + 2];
    const wl = Math.sqrt(wx * wx + wy * wy + wz * wz), vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const sp = vl + wl * RAD[i];
    // 提前量：体素、木头的密度场只在一格以内看得见，再远的靠扫（sweep）；地面是解析的，按这一步能走多远；
    // 别的瓦按相对速度（一起往下掉的两片彼此不用放远）
    const mg = MARGIN + Math.min(sp * h, 1.5), mgG = MARGIN + sp * h;
    const nq = query(i, MARGIN + Math.min(sp * h, 3.2) + 0.6);
    const shard = T.gen[i] > 0;
    let nCand = 0;
    for (let q = 0; q < nq; q++) {
      const o = cand[q], so = T.state[o];
      let kind = 2, mgo;
      if (so === 1 || so === 4) {
        // 碎块找醒着的瓦看 SH_SEE：0 不找（整片的醒着的瓦照样从它自己的点上找到碎块），1 只找醒着的碎块，2 都找
        if (shard && (so === 4 || SH_SEE === 0 || (SH_SEE === 1 && !T.gen[o]))) continue;
        if (so === 1) {
          // 两片醒着的：两边都从自己的点上找（合瓦扣在仰瓦沿上、合瓦的边又落在仰瓦槽里，各有一处只有一边的点挨得着；
          // 试过只从高的那片上找：整条带叫醒以后最多挪 0.07～0.3，两边找是 0.04）
          kind = 3;
        } else kind = 5;
        // 按相对速度放远
        const ux = vx - V[o * 3], uy = vy - V[o * 3 + 1], uz = vz - V[o * 3 + 2], wo = WV[o * 3], wo1 = WV[o * 3 + 1], wo2 = WV[o * 3 + 2];
        const rv = Math.sqrt(ux * ux + uy * uy + uz * uz) + wl * RAD[i] + Math.sqrt(wo * wo + wo1 * wo1 + wo2 * wo2) * RAD[o];
        mgo = MARGIN + Math.min(rv * h, 3.2);
      } else mgo = MARGIN + Math.min(sp * h, 3.2);
      const ro = 0.5 * T.shape[o * 5 + 3];
      // 两片的包围球（带上提前量、铺的时候的缝）碰不着就整片跳过
      const ex = xc - XC[o * 3], ey = yc - XC[o * 3 + 1], ez = zc - XC[o * 3 + 2], rr = RAD[i] + RAD[o] + mgo - SLK_GAP;
      if (ex * ex + ey * ey + ez * ez > rr * rr) continue;
      cL[nCand] = o; cK2[nCand] = kind; cMg[nCand] = mgo; cRo[nCand] = ro; nCand++;
    }
    // 包围盒碰得着的木头刚体（快的瓦按这一步走得到的范围）
    let nb = 0;
    const rad = RAD[i] + mgG;
    for (let k = 0; k < bodies.length && nb < 128; k++) {
      const bb = bodies[k].bb;
      if (xc + rad < bb[0] || xc - rad > bb[3] || yc + rad < bb[1] || yc - rad > bb[4] || zc + rad < bb[2] || zc - rad > bb[5]) continue;
      bod[nb++] = k;
    }
    if (!measure) cS[i] = nc;
    const npt = NPT[i], npv = NPV[i], fresh = FRESH[i];
    const swp = !measure && sp * h > SWEEP_MIN;
    for (let j = 0; j < npv; j++) {
      const lo = (i * NPM + j) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
      const ax = R[r] * lx + R[r + 1] * ly + R[r + 2] * lz, ay = R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz, az = R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz;
      const x = xc + ax, y = yc + ay, z = zc + az;
      // 这一点的速度（扫的时候用）
      const pvx = vx + wy * az - wz * ay, pvy = vy + wz * ax - wx * az, pvz = vz + wx * ay - wy * ax;
      const sk = i * NPM + j, eb = sk * NE;
      if (measure) { for (let e = 0; e < NE; e++) SLC[eb + e] = SL_NONE; SLK[sk] = 0; }
      curSk = sk; curFresh = fresh;
      // 地面（y < GY 全是实的）和场地边上的挡板
      {
        const d = GY - (y - rp);
        if (measure) slSet(eb, -2, d);
        else { const sl = slGet(eb, -2, d); if (d - sl > -mgG) addC(i, 1, -1, j, x, y, z, 0, 1, 0, d - sl); }
        if (!measure) {
          if (x < 3) addC(i, 1, -1, j, x, y, z, 1, 0, 0, 3 - x);
          else if (x > NX - 3) addC(i, 1, -1, j, x, y, z, -1, 0, 0, x - (NX - 3));
          if (z < 3) addC(i, 1, -1, j, x, y, z, 0, 0, 1, 3 - z);
          else if (z > NZ - 3) addC(i, 1, -1, j, x, y, z, 0, 0, -1, z - (NZ - 3));
        }
      }
      // 体素（墙、木头、土堆；浮土也垫得住）：密度场 0.5 的等值面，梯度当法向
      if (y > GY + 0.6 - mgG && y < NY - 2 && x > 1 && x < NX - 2 && z > 1 && z < NZ - 2) {
        const s = W.sampleGrad(x, y, z, g3);
        if (s > 0.01) {
          const gl = Math.hypot(g3[0], g3[1], g3[2]);
          let d, nx = 0, ny = 1, nz = 0;
          if (gl > 0.05) { d = (s - 0.5) / gl; nx = -g3[0] / gl; ny = -g3[1] / gl; nz = -g3[2] / gl; }
          else d = s > 0.5 ? 0.5 : -1;
          d = (d > 1 ? 1 : d < -1 ? -1 : d) + rp;
          if (measure) slSet(eb, -1, d);
          else { const sl = slGet(eb, -1, d); if (d - sl > -mg) addC(i, 0, -1, j, x, y, z, nx, ny, nz, d - sl); }
        } else if (swp) sweep(i, j, 0, 0, x, y, z, pvx, pvy, pvz, h, rp, smpVox);
      }
      if (j >= npt) continue; // 后面那几个点只查体素（仰瓦搁在椽子棱上的那一线）
      // 木头刚体
      for (let q = 0; q < nb; q++) {
        const B = bodies[bod[q]], bb = B.bb;
        const s = x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5] ? 0 : D.bodySample(B, x, y, z, g3);
        if (s <= 0.01) {
          if (swp) {
            // 相对这根木头的速度
            const rx = x - B.pos[0], ry = y - B.pos[1], rz = z - B.pos[2], bv = B.v, bw = B.w;
            sweep(i, j, 4, bod[q], x, y, z, pvx - (bv[0] + bw[1] * rz - bw[2] * ry), pvy - (bv[1] + bw[2] * rx - bw[0] * rz), pvz - (bv[2] + bw[0] * ry - bw[1] * rx), h, rp, smpBody);
          }
          continue;
        }
        const gl = Math.hypot(g3[0], g3[1], g3[2]);
        let d, nx = 0, ny = 1, nz = 0;
        if (gl > 0.05) { d = (s - 0.5) / gl; nx = -g3[0] / gl; ny = -g3[1] / gl; nz = -g3[2] / gl; }
        else d = s > 0.5 ? 0.5 : -1;
        d = (d > 1 ? 1 : d < -1 ? -1 : d) + rp;
        const code = -100 - B.slot;
        if (measure) slSet(eb, code, d);
        else { const sl = slGet(eb, code, d); if (d - sl > -mg) addC(i, 4, bod[q], j, x, y, z, nx, ny, nz, d - sl); }
      }
      // 别的瓦（真实形状）
      const ext = measure ? -SLK_GAP : -SLK[sk]; // 有负的余量（铺的时候的缝）：够得着的距离也放远这么多
      for (let q = 0; q < nCand; q++) {
        const o = cL[q], ro = cRo[q], mgo = cMg[q], reach = rp + ro + mgo + ext;
        // 先按包围球筛：点离那片的质心比它的半径加够得着的距离还远，就不用细算
        const ex = x - XC[o * 3], ey = y - XC[o * 3 + 1], ez = z - XC[o * 3 + 2], rr = RAD[o] + reach;
        if (ex * ex + ey * ey + ez * ez > rr * rr) continue;
        const dl = sdTile(o, x, y, z, reach, n3);
        if (dl > 1e8) continue;
        const d = rp + ro - dl;
        if (measure) slSet(eb, o, d);
        else { const sl = slGet(eb, o, d); if (d - sl > -mgo) addC(i, cK2[q], o, j, x, y, z, n3[0], n3[1], n3[2], d - sl); }
      }
    }
    if (!measure) cE[i] = nc;
  }
  // 余量：刚醒那一刻，这个点扎进那样东西多深就记多少；离得很近（铺的时候留的那一点缝，CLEAR 和铺法的误差）也算挨着，记成负的 ——
  // 醒过来的瓦就停在原处，不往缝里沉、也不被那点重叠弹开
  let curSk = 0, curFresh = 0;
  function slSet(eb, code, d) {
    // FRESH = 2（被木头驮着撞了一下才放开的、摔碎的碎块）：已经不是铺着的样子了，铺的时候的缝不再算挨着，只记真扎进去的；
    // FRESH = 3（被木头砸碎的碎块）：同上，扎进木头里的不算余量（要让木头把它推开）
    if (!(d > (curFresh >= 2 ? 0 : SLK_GAP))) return;
    if (curFresh === 3 && code <= -100) return;
    for (let e = 0; e < NE; e++)
      if (SLC[eb + e] === SL_NONE) {
        SLC[eb + e] = code; SLV[eb + e] = d + 0.005;
        if (d + 0.005 < SLK[curSk]) SLK[curSk] = d + 0.005;
        return;
      }
  }
  // 取这个点对 code 的余量；分开了就跟着变小（扎进去的余量跟着变浅，算挨着的缝真分开了就不再算）
  function slGet(eb, code, d) {
    for (let e = 0; e < NE; e++) {
      if (SLC[eb + e] !== code) continue;
      const s0 = SLV[eb + e];
      if (!curFresh && (s0 > 0 ? d < s0 : d < s0 - SLK_SEP)) {
        if (d > 0) { SLV[eb + e] = d; return d; }
        SLC[eb + e] = SL_NONE;
        return 0;
      }
      return s0;
    }
    return 0;
  }

  // ---------------- 解接触（顺序冲量，摩擦按库仑） ----------------
  function velAt(i, rx, ry, rz, out) {
    const o = i * 3;
    out[0] = V[o] + WV[o + 1] * rz - WV[o + 2] * ry;
    out[1] = V[o + 1] + WV[o + 2] * rx - WV[o] * rz;
    out[2] = V[o + 2] + WV[o] * ry - WV[o + 1] * rx;
  }
  const va = [0, 0, 0], vb = [0, 0, 0];
  function relVel(c, f) {
    const o = cA[c] * 3, k = cK[c], rx = cF[f + 7], ry = cF[f + 8], rz = cF[f + 9];
    va[0] = V[o] + WV[o + 1] * rz - WV[o + 2] * ry;
    va[1] = V[o + 1] + WV[o + 2] * rx - WV[o] * rz;
    va[2] = V[o + 2] + WV[o] * ry - WV[o + 1] * rx;
    if (k === 3 || k === 5) {
      const b = cO[c] * 3, qx = cF[f + 10], qy = cF[f + 11], qz = cF[f + 12];
      va[0] -= V[b] + WV[b + 1] * qz - WV[b + 2] * qy; va[1] -= V[b + 1] + WV[b + 2] * qx - WV[b] * qz; va[2] -= V[b + 2] + WV[b] * qy - WV[b + 1] * qx;
    }
    else if (k === 4) {
      const B = bodies[cO[c]], rx = cF[f + 10], ry = cF[f + 11], rz = cF[f + 12];
      va[0] -= B.v[0] + B.w[1] * rz - B.w[2] * ry; va[1] -= B.v[1] + B.w[2] * rx - B.w[0] * rz; va[2] -= B.v[2] + B.w[0] * ry - B.w[1] * rx;
    }
  }
  const hits = [];
  // 冲量的"先垫上"（warm start）：每个点对每样东西记下上一（小）步最后的法向、切向冲量（按每秒算，小步长短不一），
  // 这一步先整个加上，再迭代修正。一摞叠着的瓦靠 6 轮迭代传不到底（每步差一点点，整摞一直往下沉），垫上以后几步就稳住
  const NW = 4, WS_K = 0.9;
  const WC = new Int32Array(MAX * NPM * NW).fill(SL_NONE), WT = new Uint32Array(MAX * NPM * NW), WJ = new Float32Array(MAX * NPM * NW * 4);
  let wsStamp = 1;
  // I⁻¹·(r×u) 写进 cF[o..o+2]，返回 (r×u)·I⁻¹(r×u)
  function angJ(I, b9, rx, ry, rz, ux, uy, uz, o) {
    const tx = ry * uz - rz * uy, ty = rz * ux - rx * uz, tz = rx * uy - ry * ux;
    const ax = I[b9] * tx + I[b9 + 1] * ty + I[b9 + 2] * tz, ay = I[b9 + 3] * tx + I[b9 + 4] * ty + I[b9 + 5] * tz, az = I[b9 + 6] * tx + I[b9 + 7] * ty + I[b9 + 8] * tz;
    cF[o] = ax; cF[o + 1] = ay; cF[o + 2] = az;
    return tx * ax + ty * ay + tz * az;
  }
  // 沿 (ux, uy, uz) 的冲量 j 加到接触 c 的两边（A 这边 +，B 那边 -）；ao = 这个方向在 cF 里存的 I⁻¹(r×u) 的偏移（28 / 31 / 34）
  function applyJ(c, f, k, j, ux, uy, uz, ao) {
    const o3 = cA[c] * 3, ja = j * cF[f + 15];
    V[o3] += ux * ja; V[o3 + 1] += uy * ja; V[o3 + 2] += uz * ja;
    WV[o3] += cF[f + ao] * j; WV[o3 + 1] += cF[f + ao + 1] * j; WV[o3 + 2] += cF[f + ao + 2] * j;
    if (k === 3) {
      const b3 = cO[c] * 3, jb = j * cF[f + 48], bo = f + ao + 9;
      V[b3] -= ux * jb; V[b3 + 1] -= uy * jb; V[b3 + 2] -= uz * jb;
      WV[b3] -= cF[bo] * j; WV[b3 + 1] -= cF[bo + 1] * j; WV[b3 + 2] -= cF[bo + 2] * j;
    } else if (k === 4) {
      const B = bodies[cO[c]], v = B.v, w = B.w, jb = j * B.im, bo = f + ao + 9;
      v[0] -= ux * jb; v[1] -= uy * jb; v[2] -= uz * jb;
      w[0] -= cF[bo] * j; w[1] -= cF[bo + 1] * j; w[2] -= cF[bo + 2] * j;
    }
  }
  function solve(h) {
    wsStamp++;
    // 先算每个接触的常量（解之前的相对速度、目标速度、该用静摩擦还是动摩擦、两个切向、每个方向上的 I⁻¹(r×u)），再垫上上一步的冲量
    for (let c = 0; c < nc; c++) {
      const f = c * CF, a = cA[c], k = cK[c], nx = cF[f + 3], ny = cF[f + 4], nz = cF[f + 5];
      relVel(c, f);
      const vn = va[0] * nx + va[1] * ny + va[2] * nz;
      // 切向：t1 ⟂ n（避开和 n 几乎平行的那根轴），t2 = n × t1
      let t1x, t1y, t1z;
      if (Math.abs(nx) < 0.8) { t1x = 0; t1y = nz; t1z = -ny; } else { t1x = -nz; t1y = 0; t1z = nx; }
      const tl = 1 / Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z);
      t1x *= tl; t1y *= tl; t1z *= tl;
      const t2x = ny * t1z - nz * t1y, t2y = nz * t1x - nx * t1z, t2z = nx * t1y - ny * t1x;
      cF[f + 22] = t1x; cF[f + 23] = t1y; cF[f + 24] = t1z; cF[f + 25] = t2x; cF[f + 26] = t2y; cF[f + 27] = t2z;
      const ima = 1 / T.m[a], rx = cF[f + 7], ry = cF[f + 8], rz = cF[f + 9];
      cF[f + 15] = ima;
      let kn = ima + angJ(IW, a * 9, rx, ry, rz, nx, ny, nz, f + 28);
      let k1 = ima + angJ(IW, a * 9, rx, ry, rz, t1x, t1y, t1z, f + 31);
      let k2 = ima + angJ(IW, a * 9, rx, ry, rz, t2x, t2y, t2z, f + 34);
      if (k === 3 || k === 4) {
        const qx = cF[f + 10], qy = cF[f + 11], qz = cF[f + 12];
        let I, b9, imb;
        if (k === 3) { I = IW; b9 = cO[c] * 9; imb = 1 / T.m[cO[c]]; } else { const B = bodies[cO[c]]; I = B.Iw; b9 = 0; imb = B.im; }
        cF[f + 48] = imb;
        kn += imb + angJ(I, b9, qx, qy, qz, nx, ny, nz, f + 37);
        k1 += imb + angJ(I, b9, qx, qy, qz, t1x, t1y, t1z, f + 40);
        k2 += imb + angJ(I, b9, qx, qy, qz, t2x, t2y, t2z, f + 43);
      }
      cF[f + 13] = kn; cF[f + 46] = k1; cF[f + 47] = k2;
      const d = cF[f + 6];
      // 还没挨上（提前看见的）：这一步最多走到挨上为止；已经挨上：撞得快的弹一点，不靠速度往外顶（扎进去的另外按位置推）
      cF[f + 16] = d < 0 ? d / h : vn < -REST_V ? -REST_E * vn : 0;
      cF[f + 17] = vn;
      // 撞得多快：已经挨上的，或者提前看见、这一步之内就要挨上的（快的瓦落地前那一步先被提前的接触刹到"正好挨上"，
      // 等真挨上时只剩一点点速度 —— 按挨上那一步量的话，从檐口掉下来的瓦落地只量得到二三十）
      const closing = d > -0.02 || vn * h <= d;
      if (closing && -vn > hitV[a]) { hitV[a] = -vn; hitK[a] = k; }
      if ((k === 2 || k === 5) && vn < -HIT_V && d > -0.02) hits.push(cO[c], a);
      if (k === 3 && closing) { const o = cO[c]; if (-vn > hitV[o]) { hitV[o] = -vn; hitK[o] = 3; } }
      // 被砸的那片不动的瓦（铺着 / 睡着）也记一笔：砸得够狠它也碎
      if (k === 2 && closing && -vn > hitS[cO[c]]) { const o = cO[c]; if (!hitS[o]) hitSL.push(o); hitS[o] = -vn; }
      // 静摩擦兜得住就粘住；只有上一步这个点的摩擦顶到头了（真在滑）才按动摩擦。不按速度分：从上面落下来的瓦落地那一下切向很快，也照样能粘住
      cF[f + 21] = SLIPF[a * NPM + cPt[c]] ? MU_K : MU_S;
      cF[f + 14] = 0; cF[f + 18] = 0; cF[f + 19] = 0;
    }
    for (let c = 0; c < nc; c++) {
      const f = c * CF, a = cA[c], k = cK[c], wb = (a * NPM + cPt[c]) * NW, code = cCo[c];
      let w = -1;
      for (let e = 0; e < NW; e++) if (WC[wb + e] === code) { if (WT[wb + e] === wsStamp - 1) w = wb + e; break; }
      if (w < 0) continue;
      // 还没挨上（提前看见的）不垫：它这一步不一定真挨上
      if (cF[f + 6] < 0) continue;
      const jn = WJ[w * 4] * h * WS_K;
      const tx = WJ[w * 4 + 1] * h * WS_K, ty = WJ[w * 4 + 2] * h * WS_K, tz = WJ[w * 4 + 3] * h * WS_K;
      let j1 = tx * cF[f + 22] + ty * cF[f + 23] + tz * cF[f + 24], j2 = tx * cF[f + 25] + ty * cF[f + 26] + tz * cF[f + 27];
      const tl = Math.sqrt(j1 * j1 + j2 * j2), lim = cF[f + 21] * jn;
      if (tl > lim) { const s = lim / tl; j1 *= s; j2 *= s; }
      cF[f + 14] = jn; cF[f + 18] = j1; cF[f + 19] = j2;
      applyJ(c, f, k, jn, cF[f + 3], cF[f + 4], cF[f + 5], 28);
      applyJ(c, f, k, j1, cF[f + 22], cF[f + 23], cF[f + 24], 31);
      applyJ(c, f, k, j2, cF[f + 25], cF[f + 26], cF[f + 27], 34);
    }
    const itMax = Math.max(ITER, ITER_L);
    for (let it = 0; it < itMax; it++) {
      for (let c = 0; c < nc; c++) {
        const a = cA[c], itN = LOOSE[a] ? ITER_L : ITER;
        if (it >= itN) continue;
        const f = c * CF, k = cK[c], nx = cF[f + 3], ny = cF[f + 4], nz = cF[f + 5];
        relVel(c, f);
        const vn = va[0] * nx + va[1] * ny + va[2] * nz;
        const j0 = cF[f + 14];
        let jn = j0 + (cF[f + 16] - vn) / cF[f + 13];
        if (jn < 0) jn = 0;
        const dj = jn - j0;
        cF[f + 14] = jn;
        if (dj !== 0) { applyJ(c, f, k, dj, nx, ny, nz, 28); relVel(c, f); }
        // 摩擦：两个切向上各自把相对速度消掉，再一起夹到 μ × 正压力的圆里（这一步开始时滑得慢的按静摩擦）
        const t1x = cF[f + 22], t1y = cF[f + 23], t1z = cF[f + 24], t2x = cF[f + 25], t2y = cF[f + 26], t2z = cF[f + 27];
        const o1 = cF[f + 18], o2 = cF[f + 19];
        let j1 = o1 - (va[0] * t1x + va[1] * t1y + va[2] * t1z) / cF[f + 46];
        let j2 = o2 - (va[0] * t2x + va[1] * t2y + va[2] * t2z) / cF[f + 47];
        const lim = cF[f + 21] * jn, l2 = Math.sqrt(j1 * j1 + j2 * j2);
        const sat = l2 > lim;
        if (sat) { const s = l2 > 1e-12 ? lim / l2 : 0; j1 *= s; j2 *= s; }
        if (it === itN - 1) SLIPF[a * NPM + cPt[c]] = sat && jn > 0 ? 1 : 0;
        const d1 = j1 - o1, d2 = j2 - o2;
        if (d1 !== 0) applyJ(c, f, k, d1, t1x, t1y, t1z, 31);
        if (d2 !== 0) applyJ(c, f, k, d2, t2x, t2y, t2z, 34);
        cF[f + 18] = j1; cF[f + 19] = j2;
      }
    }
    // 记下这一步的冲量（下一步先垫上）：同一个点同一样东西占原来那一格，没有就占一格过时的。切向存成矢量（下一步的切向轴不一定一样）
    const ih = 1 / h;
    for (let c = 0; c < nc; c++) {
      const f = c * CF, jn = cF[f + 14], j1 = cF[f + 18], j2 = cF[f + 19];
      const tx = j1 * cF[f + 22] + j2 * cF[f + 25], ty = j1 * cF[f + 23] + j2 * cF[f + 26], tz = j1 * cF[f + 24] + j2 * cF[f + 27];
      cF[f + 18] = tx; cF[f + 19] = ty; cF[f + 20] = tz;
      const wb = (cA[c] * NPM + cPt[c]) * NW, code = cCo[c];
      let w = -1;
      for (let e = 0; e < NW; e++) if (WC[wb + e] === code) { w = wb + e; break; }
      if (w < 0) for (let e = 0; e < NW; e++) if (WT[wb + e] < wsStamp - 1 || WC[wb + e] === SL_NONE) { w = wb + e; break; }
      if (w < 0) continue;
      if (jn <= 0) { if (WC[w] === code) WC[w] = SL_NONE; continue; }
      WC[w] = code; WT[w] = wsStamp;
      WJ[w * 4] = jn * ih; WJ[w * 4 + 1] = tx * ih; WJ[w * 4 + 2] = ty * ih; WJ[w * 4 + 3] = tz * ih;
    }
  }
  // 扎进去（超过余量）的部分按位置往外推：每片取各接触推的平均，每步最多 POS_CAP，不改速度
  const PC = new Float32Array(MAX * 4);
  function posFix(h) {
    for (let c = 0; c < nc; c++) {
      const f = c * CF;
      let ex = cF[f + 6] - SLOP;
      if (ex <= 0) continue;
      relVel(c, f);
      const vn = va[0] * cF[f + 3] + va[1] * cF[f + 4] + va[2] * cF[f + 5];
      if (vn > 0) ex -= vn * h;
      if (ex <= 0) continue;
      let m = POS_K * ex;
      if (m > POS_CAP) m = POS_CAP;
      const a = cA[c], k = cK[c];
      const share = k === 3 ? 0.5 : 1;
      PC[a * 4] += cF[f + 3] * m * share; PC[a * 4 + 1] += cF[f + 4] * m * share; PC[a * 4 + 2] += cF[f + 5] * m * share; PC[a * 4 + 3]++;
      if (k === 3) { const o = cO[c]; PC[o * 4] -= cF[f + 3] * m * 0.5; PC[o * 4 + 1] -= cF[f + 4] * m * 0.5; PC[o * 4 + 2] -= cF[f + 5] * m * 0.5; PC[o * 4 + 3]++; }
    }
  }

  function spin(i, h) {
    const q = T.quat, o = i * 4, w = i * 3;
    const hx = 0.5 * h * WV[w], hy = 0.5 * h * WV[w + 1], hz = 0.5 * h * WV[w + 2];
    const qx = q[o], qy = q[o + 1], qz = q[o + 2], qw = q[o + 3];
    q[o] = qx + hx * qw + hy * qz - hz * qy;
    q[o + 1] = qy - hx * qz + hy * qw + hz * qx;
    q[o + 2] = qz + hx * qy - hy * qx + hz * qw;
    q[o + 3] = qw - hx * qx - hy * qy - hz * qz;
    const l = 1 / Math.hypot(q[o], q[o + 1], q[o + 2], q[o + 3]);
    q[o] *= l; q[o + 1] *= l; q[o + 2] *= l; q[o + 3] *= l;
  }

  // ---------------- 醒 / 睡 ----------------
  function awakeAdd(i) { if (apos[i] < 0) { apos[i] = awake.length; awake.push(i); } }
  function awakeDel(i) {
    const p = apos[i];
    if (p < 0) return;
    const last = awake.pop();
    if (last !== i) { awake[p] = last; apos[last] = p; }
    apos[i] = -1;
  }
  // 睡着的瓦起来：搁置点从体素分桶里拿掉
  function unrest(i) {
    const n = T.rcN[i];
    for (let k = 0; k < n; k++) {
      const t = T.rcT[i * RCS + k], o = (i * RCS + k) * 6;
      if (t === -1) T.binDel(i, Math.floor(T.rcP[o]), Math.floor(T.rcP[o + 2]));
    }
    T.rcN[i] = 0; rcBody[i] = null;
  }
  const FROM_CARRIER = { impact: 1, baked: 1, diverge: 1, overlap: 1 };
  // 叫醒第 i 片（v：初速度 [vx, vy, vz, wx, wy, wz]，没有就是静止；被木头驮着的，没给就带上木头在它那儿的速度）
  T.wake = function (i, why, v) {
    if (i < 0 || i >= T.n) return false;
    const s = T.state[i];
    if (s === 1 || s === 3 || T.hidden[i]) return false;
    if (s === 2 || s === 5) unrest(i);
    if (s === 4) { if (!v) v = [V[i * 3], V[i * 3 + 1], V[i * 3 + 2], WV[i * 3], WV[i * 3 + 1], WV[i * 3 + 2]]; uncarry(i); }
    T.coverSet(i, false);
    T.state[i] = 1; T.near[i] = 0;
    holdDirty = true;
    awakeAdd(i);
    const o = i * 3;
    if (v) { V[o] = v[0]; V[o + 1] = v[1]; V[o + 2] = v[2]; WV[o] = v[3] || 0; WV[o + 1] = v[4] || 0; WV[o + 2] = v[5] || 0; }
    else { V[o] = V[o + 1] = V[o + 2] = 0; WV[o] = WV[o + 1] = WV[o + 2] = 0; }
    // 从木头上放下来的、不在屋面上的：散落的瓦（见 LOOSE）
    LOOSE[i] = FROM_CARRIER[why] || T.gen[i] || !nearRoof(i) ? 1 : 0;
    // 从落定的木头上放下来的：本来就搁着不动，只要落稳了几步就睡（不用等满 SLEEP_T）
    // 托不住被叫醒的（holdCheck）：多给一会儿再睡 —— 重心刚出棱一点的，头几步转得很慢，按平常的睡法一叫醒马上又睡回原处
    sleepT[i] = why === 'baked' ? Math.max(0, (LOOSE[i] ? SLEEP_TL : SLEEP_T) - 0.1) : why === 'hold' ? -S.holdGrace : 0; FRESH[i] = why === 'impact' && IMPACT_FRESH ? 2 : 1; depDone[i] = 0; SLIPF.fill(0, i * NPM, i * NPM + NPM);
    T.stats.released++;
    if (T.wakes[i] < 65535) T.wakes[i]++;
    const w = why || '?';
    T.stats.why[w] = (T.stats.why[w] || 0) + 1;
    T.markLoads(); T.touch(i);
    if (T.onRelease) T.onRelease(i, why);
    if (awake.length > S.peak) S.peak = awake.length;
    return true;
  };
  // ---------------- 同时醒着的片数有上限 ----------------
  // 刚体（瓦）总数上限 BODY_CAP，瓦最多占 TILE_CAP，剩下的留给以后碎片。满了以后要醒的先排队：
  // 还铺着 / 睡着的照旧待着（底下没了的排最前），被木头驮着的继续跟着木头走（木头没了的就在原地等）。
  // 每步有空位就按先后放：0 底下没了、埋进土里、驮着它的木头落定了、跟着木头扎进别的东西（这几样都不是真托着）→ 1 底下那片挪了、被砸
  // → 2 木头撞了一下、和另一根木头分开（还在木头上跟着走，晚一点放不要紧）；
  // 同一档里按每片自己的种子排，不按编号（不然留在后面的是成行成列的一片）
  // 现在先不开（TILE_CAP 比瓦的总数大）：试过 280，整个屋顶塌下来时排队的瓦跟着木头扎进地里、被后落定的木头压在里面，
  // 醒了睡、睡了醒停不下来，最后 100 来片埋在土里。要开得先解决"排队时还跟着木头走"这一条
  let BODY_CAP = 1 << 30, TILE_CAP = 1 << 30;
  const PRI = { support: 0, hold: 0, buried: 0, unburied: 0, baked: 0, overlap: 0, moved: 1, hit: 1, recheck: 1, impact: 2, diverge: 2 };
  const dq = [], inQ = new Uint8Array(MAX), DQV = new Float32Array(MAX * 6), DQW = [];
  function wantWake(i, why, v) {
    if (awake.length < TILE_CAP && !dq.length) return T.wake(i, why, v);
    const p = PRI[why] !== undefined ? PRI[why] : 2;
    if (inQ[i]) { if (p + 1 < inQ[i]) { inQ[i] = p + 1; DQW[i] = why; } return false; }
    inQ[i] = p + 1; DQW[i] = why;
    if (v) for (let k = 0; k < 6; k++) DQV[i * 6 + k] = v[k] || 0; else DQV.fill(0, i * 6, i * 6 + 6);
    dq.push(i);
    if (dq.length > S.qpeak) S.qpeak = dq.length;
    return false;
  }
  const qkey = (i) => (inQ[i] - 1) * 4294967296 + (T.seed[i] >>> 0);
  function drainQ() {
    if (!dq.length) return;
    let w = 0;
    for (let k = 0; k < dq.length; k++) { const i = dq[k], s = T.state[i]; if (s === 1 || s === 3 || T.hidden[i]) inQ[i] = 0; else dq[w++] = i; }
    dq.length = w;
    let free = TILE_CAP - awake.length;
    if (free <= 0 || !w) return;
    dq.sort((a, b) => qkey(a) - qkey(b));
    const n = Math.min(free, w);
    for (let k = 0; k < n; k++) {
      const i = dq[k], why = DQW[i];
      inQ[i] = 0;
      // 驮着的：放开时带木头这会儿在这一点的速度（木头没了就不带）
      if (T.state[i] === 4) T.wake(i, why, bodyAlive(CB[i]) ? null : [0, 0, 0, 0, 0, 0]);
      else T.wake(i, why, Array.from(DQV.subarray(i * 6, i * 6 + 6)));
    }
    dq.splice(0, n);
  }
  T.queued = () => dq.length;

  // 屋面挡东西的那张面（W.roof 的 mid）附近（沿法向 2 格以内、在屋面范围里）：睡在这里的瓦算盖着屋面
  function nearRoof(i) {
    const R = W.roof;
    if (!R) return false;
    const x = XC[i * 3], y = XC[i * 3 + 1], z = XC[i * 3 + 2];
    if (x < R.gables.left - 1 || x > R.gables.right + 1 || z < R.eaves.back.z - 2.5 || z > R.eaves.front.z + 2.5) return false;
    const n = (y - (R.ridge.y + R.midN / R.cos - R.slope * Math.abs(z - R.ridge.z))) * R.cos;
    return Math.abs(n) < 2;
  }
  // 散落的瓦睡下之前：每个点查一遍附近铺着 / 睡着的瓦（包括这一步刚睡下的），扎进去比 OVL_T 还深（减掉醒的时候记的余量）的就先不睡，
  // 留着醒着让接触把它推出来。推了 OVL_MAX 秒还推不出来（卡死在两片中间）的照样睡下，记一笔
  const OVL_MAX = 0.5;
  const ovlT = new Float32Array(MAX);
  const noUpT = new Float32Array(MAX), UP_MAX = 1;
  function restOverlap(i) {
    const r = i * 9, R = RM, xc = XC[i * 3], yc = XC[i * 3 + 1], zc = XC[i * 3 + 2], rp = 0.5 * T.shape[i * 5 + 3];
    const n = query(i, 0.6);
    for (let j = 0; j < NPT[i]; j++) {
      const lo = (i * NPM + j) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
      const x = xc + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz, y = yc + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz, z = zc + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz;
      const eb = (i * NPM + j) * NE;
      for (let q = 0; q < n; q++) {
        const o = cand[q], so = T.state[o];
        if ((so !== 0 && so !== 2) || T.hidden[o]) continue;
        const ro = 0.5 * T.shape[o * 5 + 3], reach = rp + ro;
        const ex = x - XC[o * 3], ey = y - XC[o * 3 + 1], ez = z - XC[o * 3 + 2], rr = RAD[o] + reach;
        if (ex * ex + ey * ey + ez * ez > rr * rr) continue;
        const dl = sdTile(o, x, y, z, reach, n3);
        if (dl > 1e8) continue;
        let sl = 0;
        for (let e = 0; e < NE; e++) if (SLC[eb + e] === o) { sl = Math.max(0, SLV[eb + e]); break; }
        if (rp + ro - dl - sl > OVL_T) return true;
      }
    }
    return false;
  }
  // 这一步挨着的接触点合起来罩不住重心（离开 holdTip 以上），或者碎块从下面托着的点全在重心一格以上（钩在棱上）：和 rest 里的 hBadR 同一个判据
  const tipT = new Float32Array(MAX);
  function tipBad(i) {
    _hx.length = 0; _hz.length = 0;
    let low = false, anyUp = false;
    const cy = XC[i * 3 + 1];
    for (let c = cS[i]; c < cE[i]; c++) {
      const f = c * CF;
      if (cF[f + 6] < -0.08) continue;
      _hx.push(cF[f]); _hz.push(cF[f + 2]);
      if (cF[f + 4] > 0.3) { anyUp = true; if (cF[f + 1] - 0.5 <= cy + 1) low = true; }
    }
    if (!_hx.length) return false;
    if (!nearHull(_hx, _hz, XC[i * 3], XC[i * 3 + 2], S.holdTip)) return true;
    return !!T.gen[i] && anyUp && !low;
  }
  function rest(i, dt) {
    if (LOOSE[i] && dt) {
      const om = T.gen[i] ? OVL_MAXS : OVL_MAX;
      if (restOverlap(i) && ovlT[i] < om) { ovlT[i] += sleepT[i]; sleepT[i] = 0; return; }
      if (ovlT[i] >= om) S.ovlForced++;
    }
    // 没有一个从下面托着的接触（法向朝上）：卡在悬着的木头、墙皮底下，或者两面竖墙中间 —— 先不睡，让它掉下去；
    // 真卡住了（UP_MAX 秒还是这样）照样睡
    if (dt) {
      let up = false;
      for (let c = cS[i]; c < cE[i] && !up; c++) { const f = c * CF; if (cF[f + 6] >= -0.08 && cF[f + 4] > 0.3) up = true; }
      if (!up && noUpT[i] < UP_MAX) { noUpT[i] += sleepT[i]; sleepT[i] = 0; return; }
      if (!up) S.noUpForced++;
      // 停在棱上、重心看着出了接触点围成的范围（holdCheck 的 hBad）：以前睡下去，等 holdCheck 叫醒一回，
      // 醒了多半原地又睡（堆里互相卡着、靠摩擦停住的）。现在睡之前先多等 HOLD_GRACE 秒：真要翻的这会儿就翻了；
      // 等够了还在原处的，按"叫醒过又在原处睡下"记下（holdW、HP3），holdCheck 当它托得住
      if (tipBad(i)) {
        if (tipT[i] < S.holdGrace) {
          if (!tipT[i]) { HP3[i * 3] = XC[i * 3]; HP3[i * 3 + 1] = XC[i * 3 + 1]; HP3[i * 3 + 2] = XC[i * 3 + 2]; }
          tipT[i] += sleepT[i] + 1e-6; sleepT[i] = 0; S.hold.tipWait++; return;
        }
        if ((XC[i * 3] - HP3[i * 3]) ** 2 + (XC[i * 3 + 1] - HP3[i * 3 + 1]) ** 2 + (XC[i * 3 + 2] - HP3[i * 3 + 2]) ** 2 <= HOLD_BACK * HOLD_BACK) { if (!holdW[i]) holdW[i] = 1; }
        else { HP3[i * 3] = XC[i * 3]; HP3[i * 3 + 1] = XC[i * 3 + 1]; HP3[i * 3 + 2] = XC[i * 3 + 2]; tipT[i] = 1e-6; sleepT[i] = 0; return; }
      }
    }
    noUpT[i] = 0; tipT[i] = 0;
    ovlT[i] = 0; LOOSE[i] = 0;
    awakeDel(i);
    T.state[i] = 2;
    holdDirty = true; hLost[i] = 0;
    const o = i * 3;
    V[o] = V[o + 1] = V[o + 2] = 0; WV[o] = WV[o + 1] = WV[o + 2] = 0;
    sleepT[i] = 0;
    // 搁置点：这一步碰着的东西（先要从下面托着的：法向朝上的）
    let n = 0;
    const rp = 0.5 * T.shape[i * 5 + 3];
    // 叫醒过（holdCheck）以后挪到了别处才睡下的：重新算次数
    if (holdW[i] && (XC[i * 3] - HP3[i * 3]) ** 2 + (XC[i * 3 + 1] - HP3[i * 3 + 1]) ** 2 + (XC[i * 3 + 2] - HP3[i * 3 + 2]) ** 2 > 4) holdW[i] = 0;
    for (let pass = 0; pass < 2 && n < RCS; pass++, RC0[i] = pass === 1 ? n : RC0[i])
      for (let c = cS[i]; c < cE[i] && n < RCS; c++) {
        const f = c * CF;
        if (cF[f + 6] < -0.08) continue;
        if ((cF[f + 4] > 0.3) !== (pass === 0)) continue;
        const k = cK[c], s = i * RCS + n, q = s * 6;
        let x = cF[f], y = cF[f + 1], z = cF[f + 2];
        if (k === 0) {
          // 贴着表面往里一点的那一格（和铺着的瓦的搁置点一样：实土 > 0.5）
          // 浮土薄、或者点正好落在两格之间的：再往里 / 往外半格各找一下，找到实土（-1）或够厚的浮土（-4）为止 ——
          // 不然记下的点一睡下就算"没了"，轮查一到就醒，醒了又原地睡下，停不下来
          const nx = cF[f + 3], ny = cF[f + 4], nz = cF[f + 5];
          let dd = rp + 0.3, tp = 0;
          for (let m = 0; m < 3 && !tp; m++) {
            const d = rp + (m === 0 ? 0.3 : m === 1 ? 0.8 : -0.1), xx = x - nx * d, yy = y - ny * d, zz = z - nz * d;
            if (T.solidAt(xx, yy, zz) > 0.45) { tp = -1; dd = d; } else if (W.sample(xx, yy, zz) >= 0.35) { tp = -4; dd = d; }
          }
          x -= nx * dd; y -= ny * dd; z -= nz * dd;
          T.rcT[s] = tp || -4;
        } else if (k === 1) T.rcT[s] = -2;
        else if (k === 4) {
          // 搁在木头刚体上：记下这一点在木头自己坐标里的位置（木头挪了就看得出来，见 restCheck）
          const B = bodies[cO[c]];
          T.rcT[s] = -3; rcBody[i] = B; rcBod[s] = B;
          bodyLocal(B, x, y, z, _l3);
          T.rcP[q + 3] = _l3[0]; T.rcP[q + 4] = _l3[1]; T.rcP[q + 5] = _l3[2];
        } else {
          const u = cO[c], r = u * 9, dx = x - T.pos[u * 3], dy = y - T.pos[u * 3 + 1], dz = z - T.pos[u * 3 + 2];
          T.rcT[s] = u;
          T.rcP[q + 3] = RM[r] * dx + RM[r + 3] * dy + RM[r + 6] * dz;
          T.rcP[q + 4] = RM[r + 1] * dx + RM[r + 4] * dy + RM[r + 7] * dz;
          T.rcP[q + 5] = RM[r + 2] * dx + RM[r + 5] * dy + RM[r + 8] * dz;
          const L = T.dep(u);
          if (L.indexOf(i) < 0) L.push(i);
        }
        T.rcP[q] = x; T.rcP[q + 1] = y; T.rcP[q + 2] = z;
        if (T.rcT[s] === -1) T.binAdd(i, x, y, z);
        n++;
      }
    T.rcN[i] = n;
    // 给 holdCheck 用：所有接触点合起来离重心太远（在棱上、斜面上慢下来、还没翻过去就睡了的）；从下面托着的点罩不罩得住重心
    // 用这一步所有挨着的接触点算（不只记下来的 RCS 个）：搁置点按接触的顺序记满 RCS 个就不记了，
    // 一片瓦躺在碎块堆上接触多的时候，记下的十几个常挤在瓦的一头，重心看着就"出了棱"，堆里稳稳躺着的也被当成要翻的
    _hx.length = 0; _hz.length = 0;
    for (let c = cS[i]; c < cE[i]; c++) { const f = c * CF; if (cF[f + 6] < -0.08) continue; _hx.push(cF[f]); _hz.push(cF[f + 2]); }
    if (!_hx.length) for (let k = 0; k < n; k++) { const q = (i * RCS + k) * 6; _hx.push(T.rcP[q]); _hz.push(T.rcP[q + 2]); }
    hBadR[i] = nearHull(_hx, _hz, XC[o], XC[o + 2], S.holdTip) ? 0 : 1;
    // 从下面托着的点全在重心上面（弧形的碎片钩在墙顶的棱上、挂在别的东西底下）：解算器一时托得住，一碰就掉，也不算托住
    // 只看碎片（整片瓦搭在檐口、别的瓦上，接触点本来就可能比重心高一点）；高出一格以上才算
    if (RC0[i] && T.gen[i]) {
      let low = false;
      for (let k = 0; k < RC0[i] && !low; k++) if (T.rcP[(i * RCS + k) * 6 + 1] <= XC[o + 1] + 1) low = true;
      if (!low) hBadR[i] = 1;
    }
    _hx.length = RC0[i]; _hz.length = RC0[i];
    hAllR[i] = hullHolds(_hx, _hz, XC[o], XC[o + 2], 0.05) ? 1 : 0;
    // 停下的地方只有还在动的东西托着（木头刚体、被木头驮着的瓦），没有一样不动的：不睡，跟着那根木头走
    const cb = restCarrier(i);
    if (cb) { carry(i, cb, 'settle'); return; }
    if (rcBody[i]) onBody.add(i);
    // 落回屋面上的：照样挡雨挡光；就在原来铺的地方附近的，描边照原位的算
    // 碎块不算挡雨：盖瓦图按整片瓦的范围记，碎块盖不满那一格，雨从缝里照样漏下去
    if (nearRoof(i) && !T.gen[i]) { T.quadOf(i); T.coverSet(i, true); }
    const dp = Math.hypot(T.pos[o] - T.opos[o], T.pos[o + 1] - T.opos[o + 1], T.pos[o + 2] - T.opos[o + 2]);
    let qd = 0;
    for (let k = 0; k < 4; k++) qd += T.quat[i * 4 + k] * T.oquat[i * 4 + k];
    T.near[i] = !T.gen[i] && dp < 0.35 && Math.abs(qd) > 0.9996 ? 1 : 0;
    T.rebin(i);
    T.markLoads(); T.touch(i);
    S.lastRest = S.steps;
  }

  // ======================================================================================================
  // 被木头驮着（状态 4）：托着它的东西全都跟着一根（或几根）木头刚体走了，这片瓦就整个粘在其中一根上（位姿 = 木头位姿 × 交接那一刻的相对位姿），
  // 不生成接触、不进解算。下面几样里出了一样就放开，变成普通醒着的瓦（带上它自己的速度）：
  //   木头狠狠撞了一下（这一点上的速度一步里变了 IMPACT_DV 以上，重力那一份不算）—— 瓦不是钉在上面的，带的是撞之前的速度；
  //   木头落定写回体素了；它另外搁着的那根木头（一片仰瓦跨两根椽子，两根各自掉）和这根分开了 DIV_T 以上；
  //   瓦身扎进了实土或者别的木头里。合瓦、脊瓦从不直接搁在体素上：底下的瓦被驮走了，它们按搁置关系跟着被驮走
  // ======================================================================================================
  const IMPACT_DV = 8, DIV_T = 0.3;
  const carried = (S.carried = []), cpos = new Int32Array(MAX).fill(-1);
  const CB = new Array(MAX).fill(null); // 驮着它的木头
  const COF = new Float32Array(MAX * 3), CQO = new Float32Array(MAX * 4); // 瓦的原点、朝向在木头坐标里（相对木头的 pos、q）
  const NAN2 = 2, CAN = new Uint8Array(MAX), CAB = new Array(MAX * NAN2).fill(null), CAQ = new Float32Array(MAX * NAN2 * 6); // 另一根木头上的搁置点：在那根、在这根木头坐标里各在哪
  const rcBod = new Array(MAX * RCS).fill(null);
  const _l3 = [0, 0, 0], _w3 = [0, 0, 0], _BM = new Float64Array(9);
  function bodyMat(B, M) {
    const q = B.q, x = q[0], y = q[1], z = q[2], w = q[3];
    M[0] = 1 - 2 * (y * y + z * z); M[1] = 2 * (x * y - z * w); M[2] = 2 * (x * z + y * w);
    M[3] = 2 * (x * y + z * w); M[4] = 1 - 2 * (x * x + z * z); M[5] = 2 * (y * z - x * w);
    M[6] = 2 * (x * z - y * w); M[7] = 2 * (y * z + x * w); M[8] = 1 - 2 * (x * x + y * y);
  }
  // 世界里一点 → 木头坐标（相对 B.pos，按 B.q 转回去）
  function bodyLocal(B, x, y, z, out) {
    bodyMat(B, _BM);
    const dx = x - B.pos[0], dy = y - B.pos[1], dz = z - B.pos[2], M = _BM;
    out[0] = M[0] * dx + M[3] * dy + M[6] * dz; out[1] = M[1] * dx + M[4] * dy + M[7] * dz; out[2] = M[2] * dx + M[5] * dy + M[8] * dz;
  }
  function bodyWorld(B, lx, ly, lz, out) {
    bodyMat(B, _BM);
    const M = _BM;
    out[0] = B.pos[0] + M[0] * lx + M[1] * ly + M[2] * lz; out[1] = B.pos[1] + M[3] * lx + M[4] * ly + M[5] * lz; out[2] = B.pos[2] + M[6] * lx + M[7] * ly + M[8] * lz;
  }
  // 木头刚体还在不在（落定了就从 D.bodies 里拿掉）：每个入口（physCut / physPre / phys）开头按 D.bodies 重建一次，
  // 不再每片瓦每步 indexOf 一遍（两千片驮着的瓦 × 几十根木头）
  const aliveSet = new Set();
  const bodyAlive = (B) => !!B && aliveSet.has(B);
  function refreshAlive() { aliveSet.clear(); for (const b of D.allB()) aliveSet.add(b); }
  // 世界里一点落在哪根木头刚体的体积里（没有给 null）
  function bodyAt(x, y, z) {
    const BS = D.allB();
    for (let q = 0; q < BS.length; q++) {
      const b = BS[q], bb = b.bb;
      if (!bb || x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5]) continue;
      if (D.bodySample(b, x, y, z, _ex) >= 0.2) return b;
    }
    return null;
  }
  // 一片瓦现在被谁托着：static = 有不动的东西托着（还实的体素、地面、浮土、铺着 / 睡着的瓦）；moving = 正醒着在动的瓦；
  // 其余每个搁置点按"跟着哪根木头走"计票（木头刚体本身、被木头驮着的瓦），得票最多的那根是 best，另外几根各留一个点（锚点）
  const _tb = [], _tn = [], _tp = [];
  function supportTally(i) {
    _tb.length = 0; _tn.length = 0; _tp.length = 0;
    let stat = 0, moving = 0;
    const vote = (B, x, y, z) => {
      const k = _tb.indexOf(B);
      if (k >= 0) _tn[k]++;
      else { _tb.push(B); _tn.push(1); _tp.push(x, y, z); }
    };
    const s = T.state[i];
    if (s === 0) {
      const C = T.ct;
      for (let k = C.start[i]; k < C.start[i + 1]; k++) {
        const u = C.t[k], x = C.p[k * 3], y = C.p[k * 3 + 1], z = C.p[k * 3 + 2];
        if (u < 0) {
          if (T.solidAt(x, y, z) > 0.45) stat++;
          else { const B = bodyAt(x, y, z); if (B) vote(B, x, y, z); }
        } else if (T.state[u] === 3 || T.hidden[u]) continue;
        else if (T.state[u] === 4) vote(CB[u], x, y, z);
        else if (T.state[u] === 1) moving++;
        else stat++;
      }
    } else if (s === 2) {
      for (let k = 0; k < T.rcN[i]; k++) {
        const t = T.rcT[i * RCS + k], q = (i * RCS + k) * 6, x = T.rcP[q], y = T.rcP[q + 1], z = T.rcP[q + 2];
        // 停着的砖团（bricks.js）不会再走：算不动的东西
        if (t === -3) { const B = rcBod[i * RCS + k]; if (bodyAlive(B)) { if (B.st > 1) stat++; else vote(B, x, y, z); } }
        else if (t === -1) { if (T.solidAt(x, y, z) > 0.45) stat++; else { const B = bodyAt(x, y, z); if (B) { if (B.st > 1) stat++; else vote(B, x, y, z); } } }
        else if (t < 0) stat++;
        else if (T.state[t] === 3 || T.hidden[t]) continue;
        else if (T.state[t] === 4) vote(CB[t], x, y, z);
        else if (T.state[t] === 1) moving++;
        else stat++;
      }
    }
    let best = -1;
    for (let k = 0; k < _tb.length; k++) if (best < 0 || _tn[k] > _tn[best]) best = k;
    return { stat, moving, best };
  }
  // 睡下的那一刻：只有木头（或被木头驮着的瓦）托着，就跟着那根木头走
  function restCarrier(i) {
    const r = supportTally(i);
    return !r.stat && !r.moving && r.best >= 0 && bodyAlive(_tb[r.best]) ? _tb[r.best] : null;
  }
  // 铺着 / 睡着的瓦试着交给木头驮：没有一样不动的东西托着它、也没有正在动的瓦搁在底下，才行
  function tryCarry(i, why) {
    const s = T.state[i];
    if ((s !== 0 && s !== 2) || T.hidden[i]) return false;
    const r = supportTally(i);
    if (r.stat || r.moving || r.best < 0 || !bodyAlive(_tb[r.best])) return false;
    carry(i, _tb[r.best], why);
    return true;
  }
  function carry(i, B, why) {
    const s = T.state[i];
    if (s === 2) unrest(i);
    if (s === 1) awakeDel(i);
    // 锚点：另外几根木头上各取一个搁置点（supportTally 刚算过的）
    let na = 0;
    for (let k = 0; k < _tb.length && na < NAN2; k++) {
      const B2 = _tb[k];
      if (B2 === B || !bodyAlive(B2)) continue;
      const x = _tp[k * 3], y = _tp[k * 3 + 1], z = _tp[k * 3 + 2], o = (i * NAN2 + na) * 6;
      bodyLocal(B2, x, y, z, _l3); CAQ[o] = _l3[0]; CAQ[o + 1] = _l3[1]; CAQ[o + 2] = _l3[2];
      bodyLocal(B, x, y, z, _l3); CAQ[o + 3] = _l3[0]; CAQ[o + 4] = _l3[1]; CAQ[o + 5] = _l3[2];
      CAB[i * NAN2 + na] = B2;
      na++;
    }
    CAN[i] = na;
    T.coverSet(i, false);
    T.state[i] = 4; T.near[i] = 0;
    CB[i] = B;
    bodyLocal(B, T.pos[i * 3], T.pos[i * 3 + 1], T.pos[i * 3 + 2], _l3);
    COF[i * 3] = _l3[0]; COF[i * 3 + 1] = _l3[1]; COF[i * 3 + 2] = _l3[2];
    // qoff = conj(qB) ⊗ q
    const bq = B.q, q = T.quat, o = i * 4;
    const ax = -bq[0], ay = -bq[1], az = -bq[2], aw = bq[3], bx = q[o], by = q[o + 1], bz = q[o + 2], bw = q[o + 3];
    CQO[o] = aw * bx + ax * bw + ay * bz - az * by;
    CQO[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
    CQO[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
    CQO[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
    carryVel(i);
    if (cpos[i] < 0) { cpos[i] = carried.length; carried.push(i); }
    depDone[i] = 0;
    T.stats.carried = (T.stats.carried || 0) + 1;
    const w = 'carry:' + (why || '?');
    T.stats.why[w] = (T.stats.why[w] || 0) + 1;
    T.markLoads(); T.touch(i);
    if (carried.length > S.cpeak) S.cpeak = carried.length;
    // 搁在它上面的瓦：底下全跟着木头走了的，也一起驮走
    const L = T.dep(i);
    for (let k = 0; k < L.length; k++) { const d = L[k]; if (T.state[d] === 0 || T.state[d] === 2) tryCarry(d, 'dep'); }
  }
  function uncarry(i) {
    const p = cpos[i];
    if (p < 0) return;
    const last = carried.pop();
    if (last !== i) { carried[p] = last; cpos[last] = p; }
    cpos[i] = -1; CB[i] = null; CAN[i] = 0;
    for (let k = 0; k < NAN2; k++) CAB[i * NAN2 + k] = null;
  }
  // 瓦的速度 = 木头在瓦质心那一点的速度（醒着的瓦撞上它、放开时都用这个）
  function carryVel(i) {
    const B = CB[i], o = i * 3, rx = XC[o] - B.pos[0], ry = XC[o + 1] - B.pos[1], rz = XC[o + 2] - B.pos[2], v = B.v, w = B.w;
    V[o] = v[0] + w[1] * rz - w[2] * ry; V[o + 1] = v[1] + w[2] * rx - w[0] * rz; V[o + 2] = v[2] + w[0] * ry - w[1] * rx;
    WV[o] = w[0]; WV[o + 1] = w[1]; WV[o + 2] = w[2];
  }
  // 瓦身上几个点（四角、中间）有几个扎进实土 / 别的木头里
  const OV_AB = [[-0.9, 0.08], [0.9, 0.08], [-0.9, 0.92], [0.9, 0.92], [0, 0.5]];
  const _op = [0, 0, 0];
  function carryOverlap(i, B) {
    let n = 0;
    const r = i * 9, c = i * 3;
    for (const ab of OV_AB) {
      if (T.gen[i]) { bil(i, 0.5 + 0.5 * ab[0], ab[1], _ab); lpt(i, _ab[0], _ab[1], _op); } // 碎块：按它自己那一块取点
      else lpt(i, ab[0], ab[1], _op);
      const px = T.pos[c] + RM[r] * _op[0] + RM[r + 1] * _op[1] + RM[r + 2] * _op[2];
      const py = T.pos[c + 1] + RM[r + 3] * _op[0] + RM[r + 4] * _op[1] + RM[r + 5] * _op[2];
      const pz = T.pos[c + 2] + RM[r + 6] * _op[0] + RM[r + 7] * _op[1] + RM[r + 8] * _op[2];
      if (py < GY || T.solidAt(px, py, pz) > 0.5) { n++; continue; }
      const BS = D.allB();
      for (let q = 0; q < BS.length; q++) {
        const b = BS[q];
        if (b === B) continue;
        const bb = b.bb;
        if (!bb || px < bb[0] || px > bb[3] || py < bb[1] || py > bb[4] || pz < bb[2] || pz > bb[5]) continue;
        if (D.bodySample(b, px, py, pz, _ex) > 0.5) { n++; break; }
      }
    }
    return n;
  }
  // 木头狠狠撞了一下放开的瓦：瓦还按撞之前的速度往前冲（v0），一头撞在停下来的木头（或者它底下那片）上 ——
  // 相对木头弹回 SC_E，再按这一下有多猛（相对速度 dv）加一点乱：平着飞、往上跳、转起来，大小、方向每片按自己的种子。
  // 一整片屋面落地时瓦就这样四下散开（不然每片都正好落在它铺着时的那个位置上，一行行还看得出来）。
  // 撞的那一下多快记在 IMPV，碎不碎按它算（见 breakTile）
  const IMPV = new Float32Array(MAX);
  function impactVel(i, v0x, v0y, v0z, dt) {
    const o = i * 3, rx = v0x - V[o], ry = v0y - V[o + 1], rz = v0z - V[o + 2];
    const dv = Math.sqrt(rx * rx + ry * ry + rz * rz);
    IMPV[i] = dv;
    const sd = T.seed[i] >>> 0, rn = (k) => A.ihash(sd & 0xffff, (sd >>> 16) + k * 977, 4241 + S.steps) * 2 - 1;
    const ang = Math.PI * rn(1), hs = SC_H * dv * (0.35 + 0.65 * Math.abs(rn(2)));
    const ws = (SC_W * dv) / Math.max(1, RAD[i] * 0.5);
    return [
      V[o] - SC_E * rx + hs * Math.cos(ang),
      V[o + 1] - SC_E * ry + SC_V * dv * (0.3 + 0.7 * Math.abs(rn(3))),
      V[o + 2] - SC_E * rz + hs * Math.sin(ang),
      WV[o] + ws * rn(4), WV[o + 1] + ws * rn(5), WV[o + 2] + ws * rn(6),
    ];
  }
  // 每一步（木头这一步已经走完）：驮着的瓦跟上木头，该放开的放开
  const relQ = [];
  let cstep = 0;
  function carryStep(dt) {
    relQ.length = 0;
    for (let q = carried.length - 1; q >= 0; q--) {
      const i = carried[q], B = CB[i], o = i * 3;
      const dead = !bodyAlive(B) || B.st > 1; // 木头落定了 / 驮着它的砖团停下了
      const pv = B._tpv;
      // 撞之前的速度（上一步木头在这一点的速度）
      const v0x = V[o], v0y = V[o + 1], v0z = V[o + 2];
      // 新位姿
      const bq = B.q, a = CQO, k = i * 4, Q = T.quat;
      const ax = bq[0], ay = bq[1], az = bq[2], aw = bq[3], bx = a[k], by = a[k + 1], bz = a[k + 2], bw = a[k + 3];
      Q[k] = aw * bx + ax * bw + ay * bz - az * by;
      Q[k + 1] = aw * by - ax * bz + ay * bw + az * bx;
      Q[k + 2] = aw * bz + ax * by - ay * bx + az * bw;
      Q[k + 3] = aw * bw - ax * bx - ay * by - az * bz;
      bodyWorld(B, COF[o], COF[o + 1], COF[o + 2], _w3);
      T.pos[o] = _w3[0]; T.pos[o + 1] = _w3[1]; T.pos[o + 2] = _w3[2];
      rotm(i); comW(i);
      T.touch(i);
      // 木头落定了（或者没了）：落定时木头可能往下挪了一两格，上面已经跟着挪到它最后的位置；在原地放开，不带速度
      if (dead) { V[o] = V[o + 1] = V[o + 2] = 0; WV[o] = WV[o + 1] = WV[o + 2] = 0; relQ.push(i, 0); continue; }
      carryVel(i);
      // 撞了一下：这一点的速度一步里变得比重力能给的多 IMPACT_DV 以上
      if (pv) {
        const ex = V[o] - v0x, ey = V[o + 1] - v0y + G * dt, ez = V[o + 2] - v0z;
        if (ex * ex + ey * ey + ez * ez > IMPACT_DV * IMPACT_DV) { relQ.push(i, 1, v0x, v0y, v0z); continue; }
      }
      // 另一根木头上的搁置点和这根分开了
      let div = false;
      for (let m = 0; m < CAN[i] && !div; m++) {
        const B2 = CAB[i * NAN2 + m], c = (i * NAN2 + m) * 6;
        if (!bodyAlive(B2)) { div = true; break; }
        bodyWorld(B2, CAQ[c], CAQ[c + 1], CAQ[c + 2], _w3);
        const x2 = _w3[0], y2 = _w3[1], z2 = _w3[2];
        bodyWorld(B, CAQ[c + 3], CAQ[c + 4], CAQ[c + 5], _w3);
        if ((x2 - _w3[0]) ** 2 + (y2 - _w3[1]) ** 2 + (z2 - _w3[2]) ** 2 > DIV_T * DIV_T) div = true;
      }
      if (div) { relQ.push(i, 2); continue; }
      // 扎没扎进别的东西：每片隔两步查一次（错开），驮着两千片的时候这一项占了大头
      if ((i + cstep) % 3 === 0 && carryOverlap(i, B) >= 2) relQ.push(i, 3);
    }
    cstep++;
    for (const b of D.allB()) { const p = b._tpv || (b._tpv = new Float64Array(6)); p[0] = b.v[0]; p[1] = b.v[1]; p[2] = b.v[2]; p[3] = b.w[0]; p[4] = b.w[1]; p[5] = b.w[2]; }
    for (let k = 0; k < relQ.length; ) {
      const i = relQ[k], why = relQ[k + 1];
      if (why === 1) {
        wantWake(i, 'impact', impactVel(i, relQ[k + 2], relQ[k + 3], relQ[k + 4], dt));
        // 跟着木头狠狠撞了那一下：按那一下的速度看碎不碎（碎块带着放开时的速度散开）
        if (T.state[i] === 1 && wantBreak(i, IMPV[i], -1e9, 0, 0, 2)) S.bsrc[0]++;
        k += 5; continue;
      }
      if (why === 0) wantWake(i, 'baked', [0, 0, 0, 0, 0, 0]);
      else wantWake(i, why === 2 ? 'diverge' : 'overlap');
      k += 2;
    }
  }

  // 第 d 片搁在第 u 片上的那几个点，被 u 挪开了多远（u 原来的位姿按 d 记下这些点时的算）
  function dispOn(u, d) {
    let mx = 0;
    const r = u * 9, px = T.pos[u * 3], py = T.pos[u * 3 + 1], pz = T.pos[u * 3 + 2];
    if (T.state[d] === 0) {
      const C = T.ct, o = u * 9, ox = T.opos[u * 3], oy = T.opos[u * 3 + 1], oz = T.opos[u * 3 + 2];
      for (let k = C.start[d]; k < C.start[d + 1]; k++) {
        if (C.t[k] !== u) continue;
        const x = C.p[k * 3], y = C.p[k * 3 + 1], z = C.p[k * 3 + 2], dx = x - ox, dy = y - oy, dz = z - oz;
        const lx = ORM[o] * dx + ORM[o + 3] * dy + ORM[o + 6] * dz, ly = ORM[o + 1] * dx + ORM[o + 4] * dy + ORM[o + 7] * dz, lz = ORM[o + 2] * dx + ORM[o + 5] * dy + ORM[o + 8] * dz;
        const ex = px + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz - x, ey = py + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz - y, ez = pz + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz - z;
        mx = Math.max(mx, ex * ex + ey * ey + ez * ez);
      }
    } else if (T.state[d] === 2) {
      for (let k = 0; k < T.rcN[d]; k++) {
        if (T.rcT[d * RCS + k] !== u) continue;
        const q = (d * RCS + k) * 6, lx = T.rcP[q + 3], ly = T.rcP[q + 4], lz = T.rcP[q + 5];
        const ex = px + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz - T.rcP[q], ey = py + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz - T.rcP[q + 1], ez = pz + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz - T.rcP[q + 2];
        mx = Math.max(mx, ex * ex + ey * ey + ez * ez);
      }
    }
    return Math.sqrt(mx);
  }
  const wq = [];
  // 醒着的 u 挪动了：搁在它上面、被挪开 MOVE_T 以上的那几片也醒（带上 u 在它那儿的速度）
  function depCheck(u) {
    const L = T.dep(u);
    let pending = 0;
    for (let q = 0; q < L.length; q++) {
      const d = L[q], s = T.state[d];
      if ((s !== 0 && s !== 2) || T.hidden[d]) continue;
      pending++;
      if (T.state[u] === 3 || dispOn(u, d) > MOVE_T) wq.push(d, u);
    }
    if (!pending) depDone[u] = 1;
  }
  function wakeFrom(d, u) {
    if (T.state[d] !== 0 && T.state[d] !== 2) return;
    if (tryCarry(d, 'dep')) return;
    const v = [0, 0, 0, 0, 0, 0];
    const rx = XC[d * 3] - XC[u * 3], ry = XC[d * 3 + 1] - XC[u * 3 + 1], rz = XC[d * 3 + 2] - XC[u * 3 + 2];
    // 只在两片还挨着的时候带上 u 在它那儿的速度（u 已经走远了、或者碎了飞出去了，按刚体外推出来的速度没有意义）
    if (u >= 0 && (T.state[u] === 1 || T.state[u] === 4) && rx * rx + ry * ry + rz * rz < (RAD[u] + RAD[d] + 1) ** 2) {
      velAt(u, rx, ry, rz, va);
      v[0] = va[0]; v[1] = va[1]; v[2] = va[2];
    }
    wantWake(d, 'moved', v);
  }

  // ---------------- 体素少了（tiles.js 的 onCut 转过来）：搁置点上的实土没了的瓦醒，带上把那块体素带走的刚体的速度 ----------------
  const _ex = [0, 0, 0];
  function handoff(pts) {
    // pts：丢了的那几个点 [x, y, z, ...]；找正占着这些点的木头刚体，取它在那一点的速度
    let n = 0, vx = 0, vy = 0, vz = 0;
    const B = D.allB();
    for (let k = 0; k < pts.length; k += 3) {
      const x = pts[k], y = pts[k + 1], z = pts[k + 2];
      for (let q = 0; q < B.length; q++) {
        const b = B[q], bb = b.bb;
        if (!bb || x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5]) continue;
        if (D.bodySample(b, x, y, z, _ex) < 0.2) continue;
        const rx = x - b.pos[0], ry = y - b.pos[1], rz = z - b.pos[2];
        vx += b.v[0] + b.w[1] * rz - b.w[2] * ry; vy += b.v[1] + b.w[2] * rx - b.w[0] * rz; vz += b.v[2] + b.w[0] * ry - b.w[1] * rx;
        n++;
        break;
      }
    }
    return n ? [vx / n, vy / n, vz / n, 0, 0, 0] : null;
  }
  // 铺着的瓦搁在体素上的点：开局（重置、W.captureRest 那一刻）还实不实。铺法探的点是在补连檐、受力分析掉渣之前探的，
  // 有几个点开局就已经不实了（瓦照样搁得住）—— 那样的点不算"丢了"，只看开局还实、后来没了的
  let ctAlive = new Uint8Array(0);
  function snapCt() {
    const C = T.ct;
    if (!C.n) { ctAlive = new Uint8Array(0); return; }
    if (ctAlive.length !== C.n) ctAlive = new Uint8Array(C.n);
    for (let k = 0; k < C.n; k++) ctAlive[k] = C.t[k] === -1 && T.solidAt(C.p[k * 3], C.p[k * 3 + 1], C.p[k * 3 + 2]) > 0.45 ? 1 : 0;
  }
  const capRest = W.captureRest;
  W.captureRest = function () { const r = capRest.apply(W, arguments); if (T.n) snapCt(); return r; };
  // 体素少了：先把这一批里每片丢了哪些点都记下来，再挨个看剩下的点还托不托得住（重心落在剩下那些点围成的范围里），
  // 托不住的才醒。墙顶被雨冲掉一层、瓦照样搁在椽子和别的瓦上的，不动（荷载照样重算：丢了的点不再传力）
  const cutL = [], cutP = [];
  T.physCut = function (set) {
    refreshAlive();
    cutL.length = 0; cutP.length = 0;
    holdDirty = true;
    for (const i of set) {
      const s = T.state[i];
      // 埋着的：附近少了实土，不再算埋住就叫醒（还算埋住的，搁置点重新记一遍）
      if (s === 5 && !T.hidden[i]) { if (!entombed(i)) wantWake(i, 'unburied'); else { unrest(i); bury(i); S.buried--; } continue; }
      if ((s !== 0 && s !== 2) || T.hidden[i]) continue;
      const lost = [];
      if (s === 0) {
        const C = T.ct;
        for (let k = C.start[i]; k < C.start[i + 1]; k++) {
          if (!ctAlive[k]) continue;
          const x = C.p[k * 3], y = C.p[k * 3 + 1], z = C.p[k * 3 + 2];
          if (T.solidAt(x, y, z) <= 0.45) { lost.push(x, y, z); ctAlive[k] = 0; }
        }
      } else {
        for (let k = 0; k < T.rcN[i]; k++) {
          if (T.rcT[i * RCS + k] !== -1) continue;
          const q = (i * RCS + k) * 6;
          if (T.solidAt(T.rcP[q], T.rcP[q + 1], T.rcP[q + 2]) <= 0.45) lost.push(T.rcP[q], T.rcP[q + 1], T.rcP[q + 2]);
        }
      }
      if (lost.length) { cutL.push(i); cutP.push(lost); }
    }
    if (!cutL.length) return;
    T.markLoads();
    // 托着它的全跟着木头刚体走了（体素那头的点被一整块木头带走、搁着的瓦也被驮走了）：交给木头驮着。
    // 这一批里谁先谁后不一定（搁着它的那片可能排在后面），所以一遍遍过，直到没有新驮走的
    if (D.allB().length)
      for (let pass = 0, more = true; more && pass < 8; pass++) {
        more = false;
        for (let q = 0; q < cutL.length; q++) if ((T.state[cutL[q]] === 0 || T.state[cutL[q]] === 2) && tryCarry(cutL[q], 'support')) more = true;
      }
    const go = [];
    for (let q = 0; q < cutL.length; q++) {
      const i = cutL[q], s = T.state[i];
      if (s !== 0 && s !== 2) continue;
      if (s === 0 ? !T.holdsNow(i) : !restHolds(i)) go.push(q);
    }
    for (const q of go) wakeLost(cutL[q], cutP[q]);
  };
  // 睡着的瓦（停在哪儿都行）还托得住吗：还在的搁置点投到水平面上，重心（竖直往下）要落在它们围成的凸包里，离每条边至少 RH_MARG
  const RH_MARG = 0.1, _hx = [], _hz = [];
  function restHolds(i) {
    _hx.length = 0; _hz.length = 0;
    for (let k = 0; k < T.rcN[i]; k++) {
      const t = T.rcT[i * RCS + k], q = (i * RCS + k) * 6;
      let live;
      if (t === -1) live = T.solidAt(T.rcP[q], T.rcP[q + 1], T.rcP[q + 2]) > 0.45;
      else if (t === -4) live = W.sample(T.rcP[q], T.rcP[q + 1], T.rcP[q + 2]) >= 0.35;
      else if (t === -3) {
        const B = rcBod[i * RCS + k];
        live = bodyAlive(B);
        if (live) { bodyWorld(B, T.rcP[q + 3], T.rcP[q + 4], T.rcP[q + 5], _w3); live = (_w3[0] - T.rcP[q]) ** 2 + (_w3[1] - T.rcP[q + 1]) ** 2 + (_w3[2] - T.rcP[q + 2]) ** 2 <= MOVE_T * MOVE_T; }
      }
      else if (t >= 0) live = T.state[t] !== 3 && !T.hidden[t];
      else live = true;
      if (live) { _hx.push(T.rcP[q]); _hz.push(T.rcP[q + 2]); }
    }
    return hullHolds(_hx, _hz, XC[i * 3], XC[i * 3 + 2], RH_MARG);
  }  // 平面上一组点的凸包把 (cx, cz) 包在里面、离每条边至少 m 吗
  const _ord = [];
  function hullHolds(xs, zs, cx, cz, m) {
    const n = xs.length;
    if (n < 3) return false;
    _ord.length = 0;
    for (let k = 0; k < n; k++) _ord.push(k);
    _ord.sort((a, b) => xs[a] - xs[b] || zs[a] - zs[b]);
    const cr = (o, a, b) => (xs[a] - xs[o]) * (zs[b] - zs[o]) - (zs[a] - zs[o]) * (xs[b] - xs[o]);
    const lo = [], hi = [];
    for (const p of _ord) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let k = n - 1; k >= 0; k--) { const p = _ord[k]; while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    const h = lo.slice(0, -1).concat(hi.slice(0, -1));
    if (h.length < 3) return false;
    for (let k = 0; k < h.length; k++) {
      const a = h[k], b = h[(k + 1) % h.length], ex = xs[b] - xs[a], ez = zs[b] - zs[a], l = Math.hypot(ex, ez);
      if (l < 1e-6) continue;
      if ((ex * (cz - zs[a]) - ez * (cx - xs[a])) / l < m) return false;
    }
    return true;
  }
  function wakeLost(i, lost) { wantWake(i, 'support', handoff(lost)); }

  // ---------------- 被埋进实土里的瓦（木头落定写回去、泥壳）：挪到最近的空处，叫醒 ----------------
  function solidCount(i, ox, oy, oz) {
    const r = i * 9, xc = XC[i * 3] + ox, yc = XC[i * 3 + 1] + oy, zc = XC[i * 3 + 2] + oz;
    let n = T.solidAt(xc, yc, zc) > 0.5 ? 2 : 0;
    for (let j = 0; j < NPV[i]; j++) {
      const lo = (i * NPM + j) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
      const x = xc + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz, y = yc + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz, z = zc + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz;
      if (y < GY + 0.2 || T.solidAt(x, y, z) > 0.5) n++;
    }
    return n;
  }
  const DIRS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];
  function pushOut(i) {
    for (let d = 0.5; d <= 10; d += 0.5)
      for (const e of DIRS) {
        if (solidCount(i, e[0] * d, e[1] * d, e[2] * d) === 0) {
          XC[i * 3] += e[0] * d; XC[i * 3 + 1] += e[1] * d; XC[i * 3 + 2] += e[2] * d;
          posFromCom(i); T.touch(i);
          return true;
        }
      }
    return false;
  }
  const entombed = (i) => solidCount(i, 0, 0, 0) >= 3 || T.solidAt(XC[i * 3], XC[i * 3 + 1], XC[i * 3 + 2]) > 0.5;
  // 实土落到瓦上（木头落定写回去、浮土堆上来）把瓦埋住了：不往外挪，就地埋着（状态 5）—— 不动、不算醒着、照样挡别的瓦；
  // 埋着它的实土里的点记成搁置点（-1，进体素分桶），荷载落到那几格上；那附近的体素一少就重新看一眼（physCut），不再算埋住就叫醒。
  // 撞得狠的（快的木头砸下来）在木头还是刚体的时候已经由 bodyHits 砸碎了，埋住的是碎块
  function bury(i) {
    const s = T.state[i];
    if (s === 2) unrest(i);
    else if (s === 1) awakeDel(i);
    if (s === 0 || s === 2) T.coverSet(i, false);
    T.state[i] = 5; T.near[i] = 0; LOOSE[i] = 0; ovlT[i] = 0; sleepT[i] = 0; holdDirty = true;
    V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; WV[i * 3] = WV[i * 3 + 1] = WV[i * 3 + 2] = 0;
    const r = i * 9, xc = XC[i * 3], yc = XC[i * 3 + 1], zc = XC[i * 3 + 2];
    let n = 0;
    const add = (x, y, z) => {
      if (n >= RCS || T.solidAt(x, y, z) <= 0.45) return;
      const q = (i * RCS + n) * 6;
      T.rcT[i * RCS + n] = -1; T.rcP[q] = x; T.rcP[q + 1] = y; T.rcP[q + 2] = z;
      T.binAdd(i, x, y, z); n++;
    };
    add(xc, yc, zc);
    for (let j = 0; j < NPV[i] && n < RCS; j++) {
      const lo = (i * NPM + j) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
      add(xc + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz, yc + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz, zc + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz);
    }
    T.rcN[i] = n;
    S.buried++;
    T.markLoads(); T.touch(i);
  }
  function unburyBox(b) {
    for (let i = 0; i < T.n; i++) {
      const s = T.state[i];
      if (s === 3 || s === 5 || T.hidden[i]) continue;
      const x = XC[i * 3], y = XC[i * 3 + 1], z = XC[i * 3 + 2];
      if (x < b.x0 - 4 || x > b.x1 + 5 || y < b.y0 - 4 || y > b.y1 + 5 || z < b.z0 - 4 || z > b.z1 + 5) continue;
      if (entombed(i)) {
        if (s === 4) { pushOut(i); wantWake(i, 'buried'); } // 被木头驮着的（木头还在走）：照旧挪出来
        else if (inQ[i]) { /* 已经在排队要醒：醒的时候再看 */ }
        else bury(i);
      } else if (s === 2 && rcBody[i] && !bodyAlive(rcBody[i])) wantWake(i, 'baked'); // 搁在刚落定的木头上：木头写回去时可能挪了一点，重新落一下
    }
  }

  // ---------------- 睡着的瓦轮着查一遍：搁着的浮土流走了、木头刚体落定了、搁着的那片被拿走了 ----------------
  // 搁在木头刚体上睡着的（还有别的东西一起托着，不然就被驮走了）每一步都查：木头一挪，它就悬空了
  let rr = 0;
  const onBody = new Set();
  function restCheck() {
    const n = T.n;
    if (!n) return;
    for (const i of onBody) { if (T.state[i] !== 2 || T.hidden[i]) onBody.delete(i); else restOne(i); }
    const K = Math.max(8, Math.ceil(n / 60));
    for (let q = 0; q < K; q++) {
      const i = rr;
      rr = rr + 1 >= n ? 0 : rr + 1;
      if (T.state[i] !== 2 || T.hidden[i]) continue;
      restOne(i);
    }
  }
  function restOne(i) {
    {
      let bad = !T.rcN[i];
      for (let k = 0; k < T.rcN[i] && !bad; k++) {
        const t = T.rcT[i * RCS + k], o = (i * RCS + k) * 6;
        if (t === -1) bad = T.solidAt(T.rcP[o], T.rcP[o + 1], T.rcP[o + 2]) <= 0.45;
        else if (t === -4) bad = W.sample(T.rcP[o], T.rcP[o + 1], T.rcP[o + 2]) < 0.35;
        else if (t === -3) {
          // 搁着的木头没了，或者在这一点上挪开了 MOVE_T 以上
          const B = rcBod[i * RCS + k];
          bad = !bodyAlive(B);
          if (!bad) { bodyWorld(B, T.rcP[o + 3], T.rcP[o + 4], T.rcP[o + 5], _w3); bad = (_w3[0] - T.rcP[o]) ** 2 + (_w3[1] - T.rcP[o + 1]) ** 2 + (_w3[2] - T.rcP[o + 2]) ** 2 > MOVE_T * MOVE_T; }
        }
        else if (t >= 0) bad = T.state[t] === 3;
      }
      // 少了一个点不一定就搁不住：剩下的还托得住重心就不动；托不住的先看能不能整个交给木头驮着
      // 记下来：叫醒过又原地睡下的（heldAt 当它托得住），自己的搁置点没了就不再算托得住（见 holdCheck）
      if (bad) { holdDirty = true; hLost[i] = 1; } // 丢了点、剩下的还托得住：整串还落不落到实处交给 holdCheck
      if (bad && !restHolds(i) && !tryCarry(i, 'recheck')) wantWake(i, 'recheck');
    }
  }

  // ---------------- 托着它的那一串还落不落到实处 ----------------
  // restOne 只看每个搁置点自己还在不在：搁在别的瓦、碎块、砖团上的，那一片还在就算托着。可几片睡着的东西互相搁着、
  // 底下托着这一堆的东西（檐口的连檐、椽头）烧没了，每一片都还"搁着"别的，整堆就挂在半空。
  // 所以有东西醒了、睡了、体素少了以后（最多每 HOLD_N 步一回），把所有睡着的瓦（碎块）和停着的砖团连成一张图：
  //   每个搁置点要么直接落到实处（实土、浮土、地面、铺着 / 埋着 / 被驮着的瓦、木头刚体、埋着的砖团），要么连到它搁着的那一片 / 那一团
  //   （那一片还在那一点上：按它现在的姿态把记下的点换算回来，挪开超过 HOLD_MOVE 就算断了）。
  // 从落到实处的那些往上传，传不到的叫醒（让它自己掉下去，落到哪儿再睡）。同一片这样叫醒最多 HOLD_MAX 回（防止醒了原地又睡、停不下来）
  const HOLD_N = 30, HOLD_MOVE = 1, HOLD_MAX = 3, HOLD_TIP = 1.2, HOLD_GRACE = 0.5;
  const hLost = new Uint8Array(MAX), hGone = new Uint8Array(MAX); // 睡下以后 restOne 查到过自己的搁置点没了；holdCheck 里由它往上传
  const holdW = new Uint8Array(MAX), HP3 = new Float32Array(MAX * 3), RC0 = new Uint8Array(MAX), hOk = new Uint8Array(MAX), hAll = new Uint8Array(MAX), hBad = new Uint8Array(MAX), hBadR = new Uint8Array(MAX), hAllR = new Uint8Array(MAX), hNeed = new Int32Array(MAX), hS = new Int32Array(MAX), hE = new Int32Array(MAX), gHead = new Int32Array(MAX), gNext = [], gTo = [], hX = [], hZ = [], hT = [];
  let holdDirty = false, holdTick = 0, holdSig = -1;
  S.hold = { runs: 0, woke: 0, wokeC: 0, stuck: 0, held: 0, tipWait: 0, ms: 0, msMax: 0, wokeL: [] };
  T.holdDirty = () => { holdDirty = true; };
  S.holdTip = HOLD_TIP; S.holdGrace = HOLD_GRACE; S.RC0 = RC0; S.holdW = holdW; S.hLost = hLost; S.hBadR = hBadR; S.hAllR = hAllR; // 调试用
  // 第 i 片第 k 个搁置点（搁在瓦 u 上）：u 还在那一点上吗
  function onTileStill(i, k, u) {
    const q = (i * RCS + k) * 6, r = u * 9, lx = T.rcP[q + 3], ly = T.rcP[q + 4], lz = T.rcP[q + 5];
    const ex = T.pos[u * 3] + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz - T.rcP[q], ey = T.pos[u * 3 + 1] + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz - T.rcP[q + 1], ez = T.pos[u * 3 + 2] + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz - T.rcP[q + 2];
    return ex * ex + ey * ey + ez * ez <= HOLD_MOVE * HOLD_MOVE;
  }
  // 重心离这些点围成的范围（凸包；点都在一条线上时是那条线段，只有一个点时是那个点）不超过 tol：
  // 弧形的瓦仰面躺着只有瓦脊那一线挨着，凸包是一条线，重心在它正上方，照样算搁得住
  function nearHull(xs, zs, cx, cz, tol) {
    const n = xs.length;
    if (!n) return false;
    if (hullHolds(xs, zs, cx, cz, -tol)) return true;
    // 退化的情形：到每一对点连成的线段的最近距离
    let best = 1e9;
    for (let a = 0; a < n; a++)
      for (let b = a; b < n; b++) {
        const ex = xs[b] - xs[a], ez = zs[b] - zs[a], l2 = ex * ex + ez * ez;
        const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((cx - xs[a]) * ex + (cz - zs[a]) * ez) / l2)) : 0;
        const d = Math.hypot(xs[a] + ex * t - cx, zs[a] + ez * t - cz);
        if (d < best) best = d;
      }
    return best <= tol;
  }
  // 第 a 个（瓦 a < n，砖团 a - n）被 holdCheck 叫醒过、现在又睡在叫醒时那一点的 HOLD_BACK 格以内
  // （原来是 1 格：叫醒以后慢慢往下滑着、不到 1 格又被判成睡着的碎块也算"托得住"，夹在两片瓦中间、底下空着两格多；
  //   0.3 格以内才算原地没动，滑着的下一回照样叫醒，最多 HOLD_MAX 回）
  const HOLD_BACK = 0.3;
  function heldAt(a, n, CL) {
    if (a < n) return holdW[a] > 0 && (XC[a * 3] - HP3[a * 3]) ** 2 + (XC[a * 3 + 1] - HP3[a * 3 + 1]) ** 2 + (XC[a * 3 + 2] - HP3[a * 3 + 2]) ** 2 <= HOLD_BACK * HOLD_BACK;
    const K = CL[a - n];
    return !!(K.holdW && K.holdP) && Math.hypot(K.pos[0] - K.holdP[0], K.pos[1] - K.holdP[1], K.pos[2] - K.holdP[2]) <= HOLD_BACK;
  }
  function holdCheck() {
    const BK = A.bricks, CL = BK ? BK.list : [];
    // 砖团有动静（醒、睡、分开）也要重查：拿醒着的团数、叫醒次数、团数凑一个记号
    let sig = CL.length * 7919;
    if (BK) { sig += BK.stats.wakes * 31 + BK.stats.splits; for (const K of CL) if (K.st === 1) sig += 1; }
    if (sig !== holdSig) { holdSig = sig; holdDirty = true; }
    if (!holdDirty || ++holdTick < HOLD_N || S.holdOff) return; // S.holdOff：测试时关掉对比
    holdTick = 0; holdDirty = false;
    const t0 = performance.now();
    S.hold.runs++; S.hold.stuckL = [];
    // 图：瓦 0..n-1，砖团 n + 序号。每个睡着的东西记下它从下面托着的那几个点（平面上的 x、z）和每个点落在什么上：
    // -1 实处，≥ 0 另一片 / 另一团（那一片自己要先落到实处才算）。边 a → b 表示"a 有点搁在 b 上"，反着存
    const n = T.n, NC = CL.length;
    if (hOk.length < n + NC) return; // 砖团多得放不下（不会发生：MAX 远大于瓦数 + 团数）
    hOk.fill(0, 0, n + NC); hBad.fill(0, 0, n + NC); gHead.fill(-1, 0, n + NC); gNext.length = 0; gTo.length = 0;
    hX.length = 0; hZ.length = 0; hT.length = 0;
    const cIdx = new Map();
    for (let c = 0; c < NC; c++) cIdx.set(CL[c], n + c);
    const edge = (from, to) => { gTo.push(from); gNext.push(gHead[to]); gHead[to] = gTo.length - 1; };
    const pt = (x, z, t) => { hX.push(x); hZ.push(z); hT.push(t); };
    const list = [];
    let nodes = 0;
    for (let i = 0; i < n; i++) {
      if (T.state[i] !== 2 || T.hidden[i]) continue;
      nodes++;
      list.push(i); hS[i] = hX.length;
      // 只看从下面托着的那几个点（RC0：睡下时法向朝上的接触；靠着竖墙、被上面那片压着的不算托着）
      for (let k = 0; k < RC0[i]; k++) {
        const t = T.rcT[i * RCS + k], q = (i * RCS + k) * 6, x = T.rcP[q], z = T.rcP[q + 2];
        if (t === -1) { if (T.solidAt(x, T.rcP[q + 1], z) > 0.45) pt(x, z, -1); }
        else if (t === -4) { if (W.sample(x, T.rcP[q + 1], z) >= 0.35) pt(x, z, -1); }
        else if (t === -3) {
          const B = rcBod[i * RCS + k];
          if (!bodyAlive(B)) continue;
          const c = B.chunk && B.st === 2 ? cIdx.get(B) : undefined;
          if (c !== undefined) { pt(x, z, c); edge(i, c); }
          else pt(x, z, -1); // 木头刚体（还在走，挪开了 restOne 会管）、醒着 / 埋着的砖团
        } else if (t >= 0) {
          const s = T.state[t];
          if (s === 3 || T.hidden[t]) continue;
          if (s === 4) { pt(x, z, -1); continue; } // 被木头驮着走的：挪开了 depCheck 管
          if (!onTileStill(i, k, t)) continue;
          if (s === 2) { pt(x, z, t); edge(i, t); } else pt(x, z, -1); // 铺着、埋着、醒着还在原处的
        } else pt(x, z, -1); // 地面、场地边
      }
      hE[i] = hX.length;
      hBad[i] = hBadR[i]; hAll[i] = hAllR[i]; // 睡下那一刻算好的（见 rest）
    }
    const DB = D.bodies;
    for (let c = 0; c < NC; c++) {
      const K = CL[c], a = n + c;
      if (K.st === 3) { hOk[a] = 1; continue; }
      if (K.st !== 2) continue;
      nodes++;
      list.push(a); hS[a] = hX.length;
      // 贴着地面的那几个点（睡下时地面上的接触不记进 sup）
      for (let j = 0; j < K.np; j++) if (K.wp[j * 3 + 1] < GY + 0.1) pt(K.wp[j * 3], K.wp[j * 3 + 2], -1);
      const s = K.sup || [];
      for (let k = 0; k < s.length; k += 8) {
        const tp = s[k], x = s[k + 1], y = s[k + 2], z = s[k + 3], O = s[k + 4];
        if (tp === 0) { if (y < GY + 0.05 || W.sample(x, y, z) >= 0.25) pt(x, z, -1); }
        else if (tp === 1) {
          if (O.dead) continue;
          const o = O.st === 2 ? cIdx.get(O) : undefined;
          if (o !== undefined) { pt(x, z, o); edge(a, o); } else pt(x, z, -1);
        } else if (DB.indexOf(O) >= 0 || W.sample(x, y, z) >= 0.2) pt(x, z, -1);
      }
      hE[a] = hX.length;
    }
    // 托不托得住：落到实处的那几个点围成的范围（平面上的凸包）要罩住重心。
    // 睡下时所有点合起来就罩不住的（解算器靠摩擦、卡着让它停住的）不按这一条，只要有一个点落到实处就行
    const cen = (a) => (a < n ? [XC[a * 3], XC[a * 3 + 2]] : CL[a - n].pos.length ? [CL[a - n].pos[0], CL[a - n].pos[2]] : [0, 0]);
    const xs = [], zs = [];
    const holds = (a, all) => {
      xs.length = 0; zs.length = 0;
      for (let p = hS[a]; p < hE[a]; p++) { const t = hT[p]; if (all || t < 0 || hOk[t]) { xs.push(hX[p]); zs.push(hZ[p]); } }
      if (!xs.length) return false;
      const c = cen(a);
      return hullHolds(xs, zs, c[0], c[1], 0.05);
    };
    // 一：每个点都落到实处（或落在已经托住了的那一片上）的直接算托住，往上传（只数数，不算凸包）
    const stack = [];
    const ground = (a) => { if (!hOk[a] && !hBad[a]) { hOk[a] = 1; stack.push(a); } };
    // 叫醒过、又在原处（一格以内）睡下的：它自己证明了托得住，算落到实处，不再在这里叫醒它、也不再数它
    // （搁在它上面的也跟着算托住）。挪开了再睡下的照常查（rest 里 holdW 清零）
    // 例外：睡下以后自己的搁置点没了的（restOne 记下的 hLost），和一路搁在这样的瓦上的，不再算托得住
    // （底下的浮土堆塌下去了，几片互相搁着的瓦各自都"原地睡下过"，互相当成托着的，整堆就挂在半空）
    S.hold.held = 0;
    hGone.fill(0, 0, n + NC);
    // （只顺着"原地睡下过"的瓦往上传：没叫醒过的照常按搁置点查）
    for (const a of list) if (a < n && hLost[a] && holdW[a]) { hGone[a] = 1; stack.push(a); }
    while (stack.length) { const b = stack.pop(); for (let e = gHead[b]; e >= 0; e = gNext[e]) { const a = gTo[e]; if (!hGone[a] && a < n && holdW[a]) { hGone[a] = 1; stack.push(a); } } }
    for (const a of list) if (!hGone[a] && heldAt(a, n, CL)) { hOk[a] = 1; stack.push(a); S.hold.held++; }
    for (const a of list) {
      if (a >= n) hAll[a] = holds(a, true) ? 1 : 0;
      let m = 0;
      for (let p = hS[a]; p < hE[a]; p++) if (hT[p] >= 0) m++;
      hNeed[a] = m;
      if (!m && hE[a] > hS[a]) ground(a);
    }
    const spread = () => {
      while (stack.length) {
        const b = stack.pop();
        for (let e = gHead[b]; e >= 0; e = gNext[e]) { const a = gTo[e]; if (--hNeed[a] <= 0) ground(a); }
      }
    };
    spread();
    // 二：只有一部分点落到实处的：那几个点围成的范围罩得住重心就算托住（睡下时所有点合起来都罩不住的，只要有一个点落到实处就行）
    for (let pass = 0, more = true; more && pass < 4; pass++) {
      more = false;
      for (const a of list) {
        if (hOk[a] || hBad[a]) continue;
        let any = false;
        for (let p = hS[a]; p < hE[a] && !any; p++) { const t = hT[p]; if (t < 0 || hOk[t]) any = true; }
        if (any && (!hAll[a] || holds(a, false))) { ground(a); more = true; }
      }
      spread();
    }
    // 三：剩下的是互相搁着的一堆（碎块堆里一块压着一块、又都有一角落在地上）：合起来看，
    // 这一堆所有落到实处的点围成的范围罩得住这一堆的重心，整堆算托住。罩不住的整堆叫醒
    const mass = (a) => (a < n ? T.m[a] : CL[a - n].mass || 1);
    for (let pass = 0, more = true; more && pass < 3; pass++) {
      more = false;
      const seen = new Set();
      for (const a0 of list) {
        if (hOk[a0] || seen.has(a0) || hBad[a0]) continue;
        const grp = [a0];
        seen.add(a0);
        for (let g = 0; g < grp.length; g++) {
          const a = grp[g];
          for (let p = hS[a]; p < hE[a]; p++) { const t = hT[p]; if (t >= 0 && !hOk[t] && !hBad[t] && !seen.has(t)) { seen.add(t); grp.push(t); } }
          for (let e = gHead[a]; e >= 0; e = gNext[e]) { const t = gTo[e]; if (!hOk[t] && !hBad[t] && !seen.has(t)) { seen.add(t); grp.push(t); } }
        }
        xs.length = 0; zs.length = 0;
        let M = 0, cx = 0, cz = 0;
        for (const a of grp) {
          const m = mass(a), c = cen(a);
          M += m; cx += m * c[0]; cz += m * c[1];
          for (let p = hS[a]; p < hE[a]; p++) { const t = hT[p]; if (t < 0 || hOk[t]) { xs.push(hX[p]); zs.push(hZ[p]); } }
        }
        if (!xs.length || !(M > 0)) continue;
        if (hullHolds(xs, zs, cx / M, cz / M, 0.05)) { for (const a of grp) ground(a); more = true; }
      }
      spread();
    }
    for (let i = 0; i < n; i++) {
      if (T.state[i] !== 2 || T.hidden[i] || hOk[i]) continue;
      if (holdW[i] >= HOLD_MAX) { S.hold.stuck++; if (S.hold.stuckL.length < 40) S.hold.stuckL.push(i); continue; }
      holdW[i]++; S.hold.woke++; if (S.hold.wokeL.length < 40) S.hold.wokeL.push([i, hBad[i], hAll[i], hE[i] - hS[i]]);
      HP3[i * 3] = XC[i * 3]; HP3[i * 3 + 1] = XC[i * 3 + 1]; HP3[i * 3 + 2] = XC[i * 3 + 2];
      if (!tryCarry(i, 'hold')) wantWake(i, 'hold');
    }
    for (let c = 0; c < NC; c++) {
      const K = CL[c];
      if (K.st !== 2 || hOk[n + c]) continue;
      if ((K.holdW || 0) >= HOLD_MAX && !(K.holdP && Math.hypot(K.pos[0] - K.holdP[0], K.pos[1] - K.holdP[1], K.pos[2] - K.holdP[2]) > 2)) { S.hold.stuck++; continue; }
      // 团：挪开了 2 格以上再睡下的重新算次数
      if (K.holdP && Math.hypot(K.pos[0] - K.holdP[0], K.pos[1] - K.holdP[1], K.pos[2] - K.holdP[2]) > 2) K.holdW = 0;
      K.holdW = (K.holdW || 0) + 1; S.hold.wokeC++; K.holdP = K.pos.slice();
      BK.wake(K, 'hold');
    }
    const ms = performance.now() - t0;
    S.hold.ms += ms; if (ms > S.hold.msMax) S.hold.msMax = ms;
    S.hold.nodes = nodes;
  }

  // tiles.js 的 step 里调（scanChanges 之后、受力分析之前）：埋进实土的挪出来，睡着的轮查
  T.physPre = function () {
    refreshAlive();
    const b = W.grew;
    if (b && b.x1 >= b.x0) { unburyBox(b); W.resetBox(b); }
    restCheck();
    if (T.n) holdCheck();
  };

  // ======================================================================================================
  // 摔碎：撞得够狠（法向撞击速度过了这一片自己的门槛）就碎成 2–4 块，碎块还能再碎一次。
  //   碎块 = 原来那片瓦上的一个凸四边形（tiles.js 的 clip / clip2：四个角的 a、b；三角形的碎块是有两个角重合的四边形）。
  //   位姿还是原来那片的（T.pos / T.quat 是整片瓦的坐标架，不动），质心 XC、惯量、碰撞点按它自己那一块算，质量按面积分。
  //   第一块留在原来那一格，其余的往 T.n 后面加；满了（MAX）就少碎几块，一块都加不了就不碎（S.capped 记一笔）。
  //   切法：在度量空间（横向按中间那截的弧长、顺长按长）里拿一条直线切最大的那一块，位置、角度每片按自己的种子乱取；
  //   只要切出来的两块都还是凸四边形（或三角形）、都不太小不太细的切法
  // ======================================================================================================
  const brkQ = []; // 每条 6 个数：片号, 撞击速度, 底速度 vx vy vz（< -1e8 = 用它自己的速度）, 碎块的 FRESH
  const brkSeen = new Int32Array(MAX);
  let brkStamp = 1;
  // 这一片的门槛：BREAK_V × (1 ± BREAK_R)，按种子；碎块再碎 × BREAK_V2
  function brkThr(i) {
    const sd = T.seed[i] >>> 0, r = A.ihash(sd & 0xffff, (sd >>> 16) + 31 * T.gen[i] + 7, 9157 + i * T.gen[i]) * 2 - 1;
    return BREAK_V * (1 + BREAK_R * r) * (T.gen[i] ? BREAK_V2 : 1);
  }
  function wantBreak(i, v, bx, by, bz, fr) {
    if (!BREAK || T.gen[i] >= 2 || T.hidden[i] || T.state[i] === 3 || T.state[i] === 4 || T.state[i] === 5) return false;
    // 刚碎出来的碎块：同一下撞击里不再碎（要等 SH_AGAIN 步以后再挨一下狠的）
    if (T.gen[i] && S.steps - born[i] < SH_AGAIN) return false;
    if (!(v >= brkThr(i))) return false;
    if (brkSeen[i] === brkStamp) return true;
    brkSeen[i] = brkStamp;
    brkQ.push(i, v, bx, by, bz, fr || 2);
    return true;
  }
  // 烤裂（tilemarks.js：正对着火烤得太久）：不看撞击门槛，整片的、不动的瓦就地裂成 2–3 块，不往外崩（撞击速度记 -1，见 breakTile）
  T.heatCrack = function (i) {
    if (!BREAK || T.gen[i] || T.hidden[i] || (T.state[i] !== 0 && T.state[i] !== 2)) return false;
    if (brkSeen[i] === brkStamp) return false;
    brkSeen[i] = brkStamp;
    brkQ.push(i, -1, 0, 0, 0, 2);
    return true;
  };
  // 碎得太多算不动：一步最多碎 BRK_STEP 片，同时醒着的碎块最多 SH_LIVE 块（整个屋面一起拍到地上那一步，两千片一起碎、
  // 一下多出六千个刚体，那一步和后面几十步都扛不住）。超过的按"超过自己门槛多少"排，超得多的先碎，剩下的这一下不碎
  // （门槛每片自己乱取，所以留下的整片不成片、不成行）
  const brkOrd = [];
  let brkStepN = 0, liveSh = 0;
  function flushBreaks() {
    const tq = performance.now();
    const n0 = brkQ.length / 6;
    liveSh = 0;
    for (const i of awake) if (T.gen[i]) liveSh++;
    brkOrd.length = 0;
    for (let k = 0; k < n0; k++) brkOrd.push(k);
    if (n0 > 1 && (n0 > BRK_STEP - brkStepN || liveSh + 3 * n0 > SH_LIVE)) {
      const ex = (k) => brkQ[k * 6 + 1] / brkThr(brkQ[k * 6]);
      brkOrd.sort((a, b) => ex(b) - ex(a));
    }
    let n = 0;
    for (const k of brkOrd) {
      if (brkStepN >= BRK_STEP || liveSh >= SH_LIVE) { S.brkSkip++; continue; }
      const n1 = T.n;
      if (breakTile(brkQ[k * 6], brkQ[k * 6 + 1], brkQ[k * 6 + 2], brkQ[k * 6 + 3], brkQ[k * 6 + 4], brkQ[k * 6 + 5])) { n++; brkStepN++; liveSh += T.n - n1 + (T.gen[brkQ[k * 6]] === 1 ? 1 : 0); }
    }
    brkQ.length = 0; brkStamp++;
    S.tBreak += performance.now() - tq;
    if (n > S.brkMax) { S.brkMax = n; S.brkMaxAt = S.steps; }
  }
  // 多边形都是扁平数组 [x0, y0, x1, y1, ...]（度量空间）
  function pArea(p) {
    let s = 0;
    const n = p.length >> 1;
    for (let k = 0; k < n; k++) { const k2 = (k + 1) % n; s += p[2 * k] * p[2 * k2 + 1] - p[2 * k2] * p[2 * k + 1]; }
    return 0.5 * s;
  }
  function pCen(p) {
    let s = 0, cx = 0, cy = 0;
    const n = p.length >> 1;
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n, cr = p[2 * k] * p[2 * k2 + 1] - p[2 * k2] * p[2 * k + 1];
      s += cr; cx += (p[2 * k] + p[2 * k2]) * cr; cy += (p[2 * k + 1] + p[2 * k2 + 1]) * cr;
    }
    if (Math.abs(s) < 1e-9) { cx = cy = 0; for (let k = 0; k < n; k++) { cx += p[2 * k] / n; cy += p[2 * k + 1] / n; } return [cx, cy]; }
    return [cx / (3 * s), cy / (3 * s)];
  }
  // 挨得太近的相邻两个角并成一个
  function pClean(p) {
    const o = [];
    const n = p.length >> 1;
    for (let k = 0; k < n; k++) {
      const x = p[2 * k], y = p[2 * k + 1], m = o.length;
      if (m && Math.hypot(x - o[m - 2], y - o[m - 1]) < 0.05) continue;
      o.push(x, y);
    }
    while (o.length > 4 && Math.hypot(o[0] - o[o.length - 2], o[1] - o[o.length - 1]) < 0.05) o.length -= 2;
    return o;
  }
  // 过 (px, py)、方向 (dx, dy) 的直线把多边形切成两半
  function pCut(p, px, py, dx, dy) {
    const L = [], R = [], n = p.length >> 1;
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n, x = p[2 * k], y = p[2 * k + 1], x2 = p[2 * k2], y2 = p[2 * k2 + 1];
      const s = (x - px) * dy - (y - py) * dx, s2 = (x2 - px) * dy - (y2 - py) * dx;
      if (s >= 0) L.push(x, y);
      if (s <= 0) R.push(x, y);
      if ((s > 0 && s2 < 0) || (s < 0 && s2 > 0)) { const t = s / (s - s2), ix = x + (x2 - x) * t, iy = y + (y2 - y) * t; L.push(ix, iy); R.push(ix, iy); }
    }
    return [pClean(L), pClean(R)];
  }
  // 一块能不能要：三个或四个角、不太小、不太细（面积 / 最长的那条对角线或边）
  function pOk(p, minA) {
    const n = p.length >> 1;
    if (n < 3 || n > 4) return false;
    const a = Math.abs(pArea(p));
    if (a < minA) return false;
    let dm = 0;
    for (let k = 0; k < n; k++) for (let m = k + 1; m < n; m++) dm = Math.max(dm, Math.hypot(p[2 * k] - p[2 * m], p[2 * k + 1] - p[2 * m + 1]));
    return a / dm > 0.75;
  }
  // 新的一格：照第 i 片抄一份（形状、坐标架、种子、色差、湿、烟熏、铺法上的位置都一样）
  function cloneTile(i, j) {
    for (let k = 0; k < 3; k++) { T.pos[j * 3 + k] = T.pos[i * 3 + k]; T.opos[j * 3 + k] = T.opos[i * 3 + k]; }
    for (let k = 0; k < 4; k++) { T.quat[j * 4 + k] = T.quat[i * 4 + k]; T.oquat[j * 4 + k] = T.oquat[i * 4 + k]; T.env[j * 4 + k] = T.env[i * 4 + k]; }
    for (let k = 0; k < 5; k++) T.shape[j * 5 + k] = T.shape[i * 5 + k];
    for (let k = 0; k < 9; k++) ORM[j * 9 + k] = ORM[i * 9 + k];
    T.kind[j] = T.kind[i]; T.parent[j] = T.parent[i]; T.seed[j] = T.seed[i]; T.tone[j] = T.tone[i]; T.wet[j] = T.wet[i]; T.soot[j] = T.soot[i];
    T.slope[j] = T.slope[i]; T.row[j] = T.row[i]; T.course[j] = T.course[i];
    T.state[j] = 1; T.hidden[j] = 0; T.near[j] = 0; T.rcN[j] = 0; T.wakes[j] = T.wakes[i];
    if (T.wetTrack) T.wetTrack(j);
    if (T.marksClone) T.marksClone(i, j); // 火烧的痕迹（tilemarks.js）跟着碎块走
    // 这一格的物理量全部从头来（上一回用过这一格留下的不算）
    apos[j] = -1; cpos[j] = -1; CB[j] = null; CAN[j] = 0; rcBody[j] = null; inQ[j] = 0;
    hitV[j] = 0; hitK[j] = 0; hitS[j] = 0; IMPV[j] = 0; ovlT[j] = 0; sleepT[j] = 0; depDone[j] = 0; cS[j] = cE[j] = 0;
    SLIPF.fill(0, j * NPM, j * NPM + NPM);
    WC.fill(SL_NONE, j * NPM * NW, (j + 1) * NPM * NW);
    SLC.fill(SL_NONE, j * NPM * NE, (j + 1) * NPM * NE); SLK.fill(0, j * NPM, j * NPM + NPM);
    const L = T.dep(j); L.length = 0;
  }
  const _sv = [0, 0, 0];
  function breakTile(i, vimp, bx, by, bz, fr) {
    const s0 = T.state[i], g = T.gen[i];
    if (s0 === 3 || s0 === 4 || s0 === 5 || T.hidden[i] || g >= 2) return false;
    const heatC = vimp < 0; // 烤裂：碎 2–3 块、不崩开
    if (heatC) vimp = 0;
    const s5 = i * 5, L = T.shape[s5], w0 = T.shape[s5 + 1], w1 = T.shape[s5 + 2], phi = T.shape[s5 + 4];
    const wm = 0.5 * (w0 + w1), ks = phi * wm * HS[i]; // a 每变 1 横向走多远（中间那截的弧长）
    const sd = T.seed[i] >>> 0;
    let rs = (A.ihash(sd & 0xffff, (sd >>> 16) + 101 * g + 7, i * 13 + 5) * 4294967296) >>> 0;
    const rnd = () => (rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0) / 4294967296;
    const c = T.clip, d = T.clip2, o = i * 4;
    const poly = pClean([c[o] * ks, d[o] * L, c[o + 1] * ks, d[o + 1] * L, c[o + 3] * ks, d[o + 3] * L, c[o + 2] * ks, d[o + 2] * L]);
    const minA = SHARD_MIN * 2 * ks * L;
    // 碎几块：整片 2–4（撞得越狠越多），碎块 2
    let want = 2;
    if (!g) { const r = rnd(); want = r < 0.3 ? 2 : r < 0.75 ? 3 : 4; if (vimp > 1.6 * brkThr(i)) want = Math.min(4, want + 1); }
    if (heatC) want = Math.min(want, 3);
    const free = MAX - T.n;
    if (want - 1 > free) { want = free + 1; S.capped++; }
    if (want < 2) return false;
    const pcs = [poly];
    for (let guard = 0; pcs.length < want && guard < 3 * want; guard++) {
      let bi = 0, ba = -1;
      for (let k = 0; k < pcs.length; k++) { const a = Math.abs(pArea(pcs[k])); if (a > ba) { ba = a; bi = k; } }
      if (ba < 2 * minA) break;
      const P0 = pcs[bi], cen = pCen(P0);
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (let k = 0; k < P0.length; k += 2) { x0 = Math.min(x0, P0[k]); x1 = Math.max(x1, P0[k]); y0 = Math.min(y0, P0[k + 1]); y1 = Math.max(y1, P0[k + 1]); }
      let done = false;
      for (let t = 0; t < 24 && !done; t++) {
        // 大致横着切这一块的长向（宽的竖着切、长的横着切），再歪一个随机的角度，切口离形心一段随机的距离
        const ang = (x1 - x0 >= y1 - y0 ? Math.PI / 2 : 0) + (rnd() * 2 - 1) * 0.95;
        const dx = Math.cos(ang), dy = Math.sin(ang), nx = -dy, ny = dx;
        const span = Math.abs((x1 - x0) * nx) + Math.abs((y1 - y0) * ny), off = (rnd() * 2 - 1) * 0.3 * span;
        const r2 = pCut(P0, cen[0] + nx * off, cen[1] + ny * off, dx, dy);
        if (!pOk(r2[0], minA) || !pOk(r2[1], minA)) continue;
        pcs.splice(bi, 1, r2[0], r2[1]);
        done = true;
      }
      if (!done) break;
    }
    if (pcs.length < 2) return false;
    // 质量按面积分（瓦大小头：面积元按这一截的宽加权），最后一块拿剩下的，加起来正好是原来那片
    const c0 = w0 / wm, c1 = (w1 - w0) / (wm * L), wa = [];
    let wsum = 0;
    for (const p of pcs) { const a = Math.abs(pArea(p)), cy = pCen(p)[1]; wa.push(a * (c0 + c1 * cy)); wsum += a * (c0 + c1 * cy); }
    const m0 = T.m[i], ms = [];
    let mrest = m0;
    for (let k = 1; k < pcs.length; k++) { ms[k] = (m0 * wa[k]) / wsum; mrest -= ms[k]; }
    ms[0] = mrest;
    // 碎之前的速度、质心
    const o3 = i * 3, X0 = XC[o3], Y0 = XC[o3 + 1], Z0 = XC[o3 + 2];
    let vx = V[o3], vy = V[o3 + 1], vz = V[o3 + 2], wx = WV[o3], wy = WV[o3 + 1], wz = WV[o3 + 2];
    if (bx > -1e8) { vx = bx; vy = by; vz = bz; wx = wy = wz = 0; }
    if (s0 !== 1) { if (bx <= -1e8) { vx = vy = vz = 0; wx = wy = wz = 0; } }
    // 铺着 / 睡着的：先照"叫醒"走一遍（盖瓦图、荷载、搁置点）；搁在它上面的那几片照"底下那片拿走了"重新看（同 T.remove）
    // 搁在它上面的（醒着的那片原来睡着 / 铺着时登记的也算）：碎了就不再托着，按"底下那片拿走了"叫醒；这一格往后重新登记
    const deps = T.dep(i).slice();
    T.dep(i).length = 0;
    if (s0 !== 1) T.wake(i, 'broken', [0, 0, 0, 0, 0, 0]);
    const slots = [i];
    for (let k = 1; k < pcs.length; k++) { const j = T.n++; cloneTile(i, j); slots.push(j); }
    // 第一块留在原来那一格：碰撞点换了、质量小了，上一步按整片记下的冲量（先垫上用的）、余量、滑没滑都作废
    WC.fill(SL_NONE, i * NPM * NW, (i + 1) * NPM * NW);
    SLC.fill(SL_NONE, i * NPM * NE, (i + 1) * NPM * NE); SLK.fill(0, i * NPM, i * NPM + NPM); SLIPF.fill(0, i * NPM, i * NPM + NPM);
    for (let k = 0; k < pcs.length; k++) {
      const j = slots[k], p = pcs[k], q = j * 4;
      // 四个角：(u, v) = (0,0) (1,0) (1,1) (0,1) 依次是多边形的第 0 1 2 3 个角；三角形第 3 个角和第 2 个重合
      const n = p.length >> 1, ax = (m) => A.clamp(p[2 * Math.min(m, n - 1)] / ks, -1, 1), bx2 = (m) => A.clamp(p[2 * Math.min(m, n - 1) + 1] / L, 0, 1);
      T.clip[q] = ax(0); T.clip[q + 1] = ax(1); T.clip[q + 2] = ax(3); T.clip[q + 3] = ax(2);
      T.clip2[q] = bx2(0); T.clip2[q + 1] = bx2(1); T.clip2[q + 2] = bx2(3); T.clip2[q + 3] = bx2(2);
      T.m[j] = ms[k]; T.gen[j] = g + 1; born[j] = S.steps;
      geom(j); rotm(j); comW(j);
      // 速度：原来那片在这一块质心处的速度，加上往外散的一点（顺着离开原来质心的方向，水平）、往上跳一点、转起来
      const j3 = j * 3, rx = XC[j3] - X0, ry = XC[j3 + 1] - Y0, rz = XC[j3 + 2] - Z0;
      let hx = rx, hz = rz, hl = Math.hypot(hx, hz);
      if (hl < 0.05) { const a0 = rnd() * 2 * Math.PI; hx = Math.cos(a0); hz = Math.sin(a0); hl = 1; }
      const ja = (rnd() * 2 - 1) * 0.6, cj = Math.cos(ja), sj = Math.sin(ja), ex = (hx * cj - hz * sj) / hl, ez = (hx * sj + hz * cj) / hl;
      const hs = SH_H * vimp * (0.4 + 0.6 * rnd()), up = SH_V * vimp * (0.3 + 0.7 * rnd()), ws = SH_W * vimp;
      V[j3] = vx + wy * rz - wz * ry + ex * hs; V[j3 + 1] = vy + wz * rx - wx * rz + up; V[j3 + 2] = vz + wx * ry - wy * rx + ez * hs;
      WV[j3] = wx + ws * (rnd() * 2 - 1); WV[j3 + 1] = wy + ws * (rnd() * 2 - 1); WV[j3 + 2] = wz + ws * (rnd() * 2 - 1);
      T.state[j] = 1; LOOSE[j] = 1; FRESH[j] = fr || 2; sleepT[j] = 0; depDone[j] = 0; noUpT[j] = 0;
      if (j !== i) { awakeAdd(j); hitV[j] = 0; }
      T.touch(j);
    }
    for (const dd of deps) if ((T.state[dd] === 0 || T.state[dd] === 2) && !T.hidden[dd]) wantWake(dd, 'moved');
    T.markLoads();
    S.breaks++; S.shards += pcs.length - 1;
    if (awake.length > S.peak) S.peak = awake.length;
    if (P && vimp > 0) P.dust(X0, Y0 + 0.3, Z0, 2, 1.6, 4 + 0.03 * vimp, 1.3);
    return true;
  }
  T.breakTile = (i, v) => { const r = breakTile(i, v === undefined ? BREAK_V * 2 : v, -1e9, 0, 0, 2); return r; };
  // 木头刚体砸在铺着 / 睡着的瓦上：木头不和不动的瓦相碰（只有醒着的瓦在自己的 gen 里找木头），这里单查一遍 ——
  // 走得够快的木头（这一步最快的那一点过了门槛最低的那片）包围盒里的瓦，碰撞点落在木头里的，按木头在那一点朝外的速度算撞击速度
  let bhN = 0;
  function bodyHits() {
    const BS = D.allB();
    if (!BREAK || !BS.length) return;
    const vmin = BREAK_V * (1 - BREAK_R);
    let built = false;
    for (const B of BS) {
      const bb = B.bb;
      if (!bb) continue;
      const hd = 0.5 * Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]);
      if (Math.hypot(B.v[0], B.v[1], B.v[2]) + Math.hypot(B.w[0], B.w[1], B.w[2]) * hd < vmin) continue;
      D.prepBody(B);
      if (!built) { hashBuild(); built = true; }
      const cx0 = Math.max(0, Math.floor((bb[0] - 4) / HC)), cx1 = Math.min(HX - 1, Math.floor((bb[3] + 4) / HC));
      const cy0 = Math.max(0, Math.floor((bb[1] - 4) / HC) + 1), cy1 = Math.min(HY - 1, Math.floor((bb[4] + 4) / HC) + 1);
      const cz0 = Math.max(0, Math.floor((bb[2] - 4) / HC)), cz1 = Math.min(HZ - 1, Math.floor((bb[5] + 4) / HC));
      for (let cz = cz0; cz <= cz1; cz++)
        for (let cy = cy0; cy <= cy1; cy++)
          for (let cx = cx0; cx <= cx1; cx++)
            for (let j = hHead[cx + HX * (cy + HY * cz)]; j >= 0; j = hNext[j]) {
              const s = T.state[j];
              if (s !== 0 && s !== 2) continue;
              const xc = XC[j * 3], yc = XC[j * 3 + 1], zc = XC[j * 3 + 2], rj = RAD[j];
              if (xc + rj < bb[0] || xc - rj > bb[3] || yc + rj < bb[1] || yc - rj > bb[4] || zc + rj < bb[2] || zc - rj > bb[5]) continue;
              bhN++;
              const r = j * 9;
              let best = 0, bvx = 0, bvy = 0, bvz = 0;
              for (let k = 0; k < NPT[j]; k++) {
                const lo = (j * NPM + k) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
                const x = xc + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz, y = yc + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz, z = zc + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz;
                if (x < bb[0] || x > bb[3] || y < bb[1] || y > bb[4] || z < bb[2] || z > bb[5]) continue;
                if (D.bodySample(B, x, y, z, g3) < 0.5) continue;
                const gl = Math.hypot(g3[0], g3[1], g3[2]);
                if (gl < 0.05) continue;
                const px = x - B.pos[0], py = y - B.pos[1], pz = z - B.pos[2], v = B.v, w = B.w;
                _sv[0] = v[0] + w[1] * pz - w[2] * py; _sv[1] = v[1] + w[2] * px - w[0] * pz; _sv[2] = v[2] + w[0] * py - w[1] * px;
                const vn = -(_sv[0] * g3[0] + _sv[1] * g3[1] + _sv[2] * g3[2]) / gl; // 木头在这一点朝外（朝着瓦）的速度
                if (vn > best) { best = vn; bvx = _sv[0]; bvy = _sv[1]; bvz = _sv[2]; }
              }
              if (best > 0 && wantBreak(j, best, 0.5 * bvx, 0.5 * bvy, 0.5 * bvz, 3)) S.bsrc[1]++;
            }
    }
  }

  // ---------------- 一步 ----------------
  T.phys = function (dt) {
    if (!T.n || (!awake.length && !carried.length && !dq.length && !brkQ.length && !D.allB().length)) return;
    const t0 = performance.now();
    brkStepN = 0;
    bodies = D.allB();
    refreshAlive();
    if (carried.length) {
      carryStep(dt);
      // 驮着的瓦挪动了：搁在它上面、还铺着 / 睡着的那几片（底下另有不动的东西托着，没跟着被驮走）挪开 MOVE_T 以上就醒
      wq.length = 0;
      for (let q = carried.length - 1; q >= 0; q--) { const i = carried[q]; if (!depDone[i]) depCheck(i); }
      for (let k = 0; k < wq.length; k += 2) wakeFrom(wq[k], wq[k + 1]);
    }
    drainQ();
    if (bodies.length) bodyHits();
    if (brkQ.length) flushBreaks();
    if (!awake.length) { S.ms = performance.now() - t0; return; }
    S.steps++;
    for (const b of bodies) D.prepBody(b);
    // 一步只解一次（快的瓦靠 gen 里的扫：沿这一步要走的路多取几个点，不穿过椽子、墙皮）。
    // 以前按最快的那片分小步，几片从檐口掉下去的瓦就让屋面上几百片慢的一起多算两三遍
    const nsub = 1;
    S.nsub = nsub;
    const h = dt / nsub;
    for (const i of awake) { hitV[i] = 0; hitK[i] = 0; }
    hits.length = 0;
    for (let sub = 0; sub < nsub; sub++) {
      for (const i of awake) { V[i * 3 + 1] -= G * h; inertW(i); }
      hashBuild();
      nc = 0;
      // 刚醒的：先量一下每个点扎进去多深，当余量
      const ta = performance.now();
      for (const i of awake) if (FRESH[i]) { gen(i, h, true); FRESH[i] = 0; }
      if (S.prof) { for (const i of awake) { const tq = performance.now(), n0 = nc; gen(i, h, false); const g = T.gen[i] ? 1 : 0; S.pg[g] += performance.now() - tq; S.pn[g]++; S.pc[g] += nc - n0; } }
      else for (const i of awake) gen(i, h, false);
      const tb = performance.now();
      solve(h);
      for (const i of awake) { PC[i * 4] = PC[i * 4 + 1] = PC[i * 4 + 2] = PC[i * 4 + 3] = 0; }
      posFix(h);
      S.tGen += tb - ta; S.tSolve += performance.now() - tb; S.nc = nc;
      for (const i of awake) {
        const o = i * 3, touching = cE[i] > cS[i];
        const kv = 1 - LIN_D * h, kw = 1 - (touching ? (T.gen[i] ? CT_ANG_DS : CT_ANG_D) : ANG_D) * h;
        V[o] *= kv; V[o + 1] *= kv; V[o + 2] *= kv; WV[o] *= kw; WV[o + 1] *= kw; WV[o + 2] *= kw;
        const wl = Math.hypot(WV[o], WV[o + 1], WV[o + 2]);
        if (wl > 40) { const k = 40 / wl; WV[o] *= k; WV[o + 1] *= k; WV[o + 2] *= k; }
        XC[o] += V[o] * h; XC[o + 1] += V[o + 1] * h; XC[o + 2] += V[o + 2] * h;
        if (PC[i * 4 + 3] > 0) { const k = 1 / PC[i * 4 + 3]; XC[o] += PC[i * 4] * k; XC[o + 1] += PC[i * 4 + 1] * k; XC[o + 2] += PC[i * 4 + 2] * k; }
        spin(i, h);
        rotm(i);
        // 场地里、地面以上
        if (XC[o + 1] < GY + 0.2) { XC[o + 1] = GY + 0.2; if (V[o + 1] < 0) V[o + 1] = 0; }
        if (XC[o] < 3) { XC[o] = 3; V[o] = Math.max(V[o], 0); } else if (XC[o] > NX - 3) { XC[o] = NX - 3; V[o] = Math.min(V[o], 0); }
        if (XC[o + 2] < 3) { XC[o + 2] = 3; V[o + 2] = Math.max(V[o + 2], 0); } else if (XC[o + 2] > NZ - 3) { XC[o + 2] = NZ - 3; V[o + 2] = Math.min(V[o + 2], 0); }
        posFromCom(i);
      }
    }
    // 穿进实土里的（太快、太薄）挪出来
    for (const i of awake) if (T.solidAt(XC[i * 3], XC[i * 3 + 1], XC[i * 3 + 2]) > 0.6) { pushOut(i); V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; FRESH[i] = 1; }
    // 撞得够狠的碎（醒着的按它自己这一步挨的最重的一下，不动的按被砸的那一下）
    if (BREAK) {
      for (const i of awake) if (hitV[i] > 0 && wantBreak(i, hitV[i], -1e9, 0, 0, 2)) S.bsrc[2]++;
      for (const o of hitSL) if (wantBreak(o, hitS[o], -1e9, 0, 0, 2)) S.bsrc[3]++;
      if (brkQ.length) flushBreaks();
    }
    for (const o of hitSL) hitS[o] = 0;
    hitSL.length = 0;
    // 撞醒的
    for (let k = 0; k < hits.length; k += 2) {
      const j = hits[k];
      if (T.state[j] === 0 || T.state[j] === 2 || T.state[j] === 4) wantWake(j, 'hit');
    }
    // 动了的瓦把搁在它上面的叫醒；慢下来的睡下
    wq.length = 0;
    for (let q = awake.length - 1; q >= 0; q--) {
      const i = awake[q];
      if (!depDone[i]) depCheck(i);
    }
    for (let k = 0; k < wq.length; k += 2) wakeFrom(wq[k], wq[k + 1]);
    if (T.onImpact) for (const i of awake) if (hitV[i] > 0) T.onImpact(i, hitV[i], hitK[i]);
    for (let q = awake.length - 1; q >= 0; q--) {
      const i = awake[q], o = i * 3;
      T.touch(i);
      // 离开了屋面的：散落的瓦
      if (!LOOSE[i] && !nearRoof(i)) LOOSE[i] = 1;
      let vx = V[o], vy = V[o + 1], vz = V[o + 2], wx = WV[o], wy = WV[o + 1], wz = WV[o + 2];
      // 散落的瓦只搁在还在动的木头上（没有不动的东西托着）：按相对那根木头的速度算慢不慢 —— 慢下来就睡，睡下那一刻交给木头驮着（见 rest）。
      // 不然木头落地以后还要晃好一阵，搁在上面的上千片瓦一直醒着
      if (LOOSE[i]) {
        let Bs = null;
        for (let c = cS[i]; c < cE[i]; c++) {
          const f = c * CF;
          if (cF[f + 6] < -0.1) continue;
          const k = cK[c];
          if (k === 4) { if (!Bs) Bs = bodies[cO[c]]; } else if (k !== 5 || T.state[cO[c]] !== 4) { Bs = null; break; }
        }
        if (Bs) {
          const rx = XC[o] - Bs.pos[0], ry = XC[o + 1] - Bs.pos[1], rz = XC[o + 2] - Bs.pos[2], bv = Bs.v, bw = Bs.w;
          vx -= bv[0] + bw[1] * rz - bw[2] * ry; vy -= bv[1] + bw[2] * rx - bw[0] * rz; vz -= bv[2] + bw[0] * ry - bw[1] * rx;
          wx -= bw[0]; wy -= bw[1]; wz -= bw[2];
        }
      }
      const sw = T.gen[i] ? SLEEP_WS : SLEEP_W;
      const slow = vx * vx + vy * vy + vz * vz < SLEEP_V * SLEEP_V && wx * wx + wy * wy + wz * wz < sw * sw;
      if (slow && cE[i] > cS[i]) { sleepT[i] += dt; if (sleepT[i] >= (T.gen[i] ? SLEEP_TS : LOOSE[i] ? SLEEP_TL : SLEEP_T)) rest(i, dt); }
      else sleepT[i] = 0;
    }
    const ms = performance.now() - t0;
    S.ms = ms; if (ms > S.msMax) S.msMax = ms;
    if (awake.length > S.peak) S.peak = awake.length;
  };

  // ---------------- 重铺以后（tiles.js 的 settle 调）：每片的形状量、姿态，全部清零 ----------------
  T.physReset = function () {
    for (const i of awake) apos[i] = -1;
    awake.length = 0;
    for (const i of carried) cpos[i] = -1;
    carried.length = 0;
    CB.fill(null); CAB.fill(null); CAN.fill(0); rcBod.fill(null); onBody.clear();
    nc = 0;
    rcBody.fill(null);
    for (const i of dq) inQ[i] = 0;
    dq.length = 0;
    S.cpeak = 0; S.qpeak = 0;
    S.peak = 0; S.steps = 0; S.ms = 0; S.msMax = 0; S.tGen = 0; S.tSolve = 0; S.lastRest = -1; S.breaks = 0; S.shards = 0; S.capped = 0; S.lifted = 0; S.ovlForced = 0; S.noUpForced = 0; S.buried = 0; S.bsrc = [0, 0, 0, 0]; S.brkSkip = 0;
    S.tBreak = 0; S.brkMax = 0; S.brkMaxAt = -1; S.pg = [0, 0]; S.pn = [0, 0]; S.pc = [0, 0];
    T.near.fill(0); LOOSE.fill(0); ovlT.fill(0); noUpT.fill(0); IMPV.fill(0); aliveSet.clear(); cstep = 0;
    brkQ.length = 0; brkStamp++; hitS.fill(0); hitSL.length = 0; hitV.fill(0); bhN = 0;
    T.wakes.fill(0);
    // 上一局留下的：每个点的余量表（SLC / SLV / SLK：铺的时候量的缝，醒过的瓦在走的时候改过它）、上一步滑没滑（SLIPF）、
    // 垫冲量的表（WC / WT / WJ）、睡下时记的搁置点（rcT / rcP / RC0 / hBadR / hAllR）、碎块出生的步数（born）。
    // 瓦的格子下一局接着用，铺瓦时只重量了一部分点，不清的话同一个配方第二局和第一局不一样（第一局醒的瓦够得着的距离照上一局的算）
    SLC.fill(SL_NONE); SLV.fill(0); SLK.fill(0); SLIPF.fill(0); WC.fill(SL_NONE); WT.fill(0); WJ.fill(0); wsStamp = 1;
    T.rcT.fill(0); T.rcP.fill(0); RC0.fill(0); hBadR.fill(0); hAllR.fill(0); born.fill(0); HP3.fill(0);
    // 睡着的轮查（restCheck）的游标、每步碎瓦的计数：从头轮
    rr = 0; brkStepN = 0; liveSh = 0;
    // 每片这一步的接触在表里的起止（cS / cE）。一片在这一步里半路被叫醒时还没生成接触，步末判"慢下来了没有"读的是它上一回的起止：
    // 开局是 0（算没接触，不攒睡意），上一局留下的不是 0（照有接触攒）—— 同一个配方第一局和第二局差在这里（eaveRaf 睡下差 8 步）
    cS.fill(0); cE.fill(0);
    holdW.fill(0); hLost.fill(0); tipT.fill(0); holdDirty = false; holdTick = 0; holdSig = -1; S.hold = { runs: 0, woke: 0, wokeC: 0, stuck: 0, held: 0, tipWait: 0, ms: 0, msMax: 0, wokeL: [] };
    for (let i = 0; i < T.n; i++) {
      geom(i); rotm(i); comW(i);
      for (let k = 0; k < 9; k++) ORM[i * 9 + k] = RM[i * 9 + k];
      V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; WV[i * 3] = WV[i * 3 + 1] = WV[i * 3 + 2] = 0;
      sleepT[i] = 0; FRESH[i] = 0; depDone[i] = 0;
    }
  };

  // ---------------- 测试用 ----------------
  // 直接拿走几片（游戏里瓦不会凭空没了，只给测试用：比如在屋面上开一个洞）。搁在它们上面的瓦照"底下那片动了"醒
  T.remove = function (list) {
    for (const i of list) {
      if (i < 0 || i >= T.n || T.state[i] === 3) continue;
      if (T.state[i] === 1) awakeDel(i);
      if (T.state[i] === 2) unrest(i);
      if (T.state[i] === 4) uncarry(i);
      T.coverSet(i, false);
      T.state[i] = 3; T.hidden[i] = 1;
      T.touch(i); T.markLoads();
    }
    for (const i of list) for (const d of T.dep(i)) if ((T.state[d] === 0 || T.state[d] === 2) && !T.hidden[d]) T.wake(d, 'moved');
  };
  // 第 i 片的动能 + 势能（体素质量 × 体素/秒²）
  T.energy = function (i) {
    const o = i * 3, m = T.m[i];
    let ke = 0.5 * m * (V[o] * V[o] + V[o + 1] * V[o + 1] + V[o + 2] * V[o + 2]);
    const r = i * 9, w = [WV[o], WV[o + 1], WV[o + 2]];
    // 转动：½ ωᵀ I ω（ω 换到瓦自己的坐标里）
    const lw = [RM[r] * w[0] + RM[r + 3] * w[1] + RM[r + 6] * w[2], RM[r + 1] * w[0] + RM[r + 4] * w[1] + RM[r + 7] * w[2], RM[r + 2] * w[0] + RM[r + 5] * w[1] + RM[r + 8] * w[2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) ke += 0.5 * lw[a] * IN[r + a * 3 + b] * lw[b];
    return { ke, pe: m * G * XC[o + 1], m };
  };
  T.points = function (i) {
    const out = [], r = i * 9;
    for (let j = 0; j < NPV[i]; j++) {
      const lo = (i * NPM + j) * 3, lx = LP[lo], ly = LP[lo + 1], lz = LP[lo + 2];
      out.push([XC[i * 3] + RM[r] * lx + RM[r + 1] * ly + RM[r + 2] * lz, XC[i * 3 + 1] + RM[r + 3] * lx + RM[r + 4] * ly + RM[r + 5] * lz, XC[i * 3 + 2] + RM[r + 6] * lx + RM[r + 7] * ly + RM[r + 8] * lz]);
    }
    return out;
  };
  T.isAwake = (i) => apos[i] >= 0;
  T.touching = (i) => cE[i] > cS[i]; // 醒着的这片上一步碰着东西没有（风的拖曳用：贴着东西时小得多）
  // 调参用（测试脚本里扫摩擦等）：T.physSet({ MU_K: 0.6 })，返回现在的值
  T.physSet = function (o) {
    if (o) {
      if (o.MU_S !== undefined) MU_S = o.MU_S;
      if (o.MU_K !== undefined) MU_K = o.MU_K;
      if (o.SLEEP_V !== undefined) SLEEP_V = o.SLEEP_V;
      if (o.SLEEP_W !== undefined) SLEEP_W = o.SLEEP_W;
      if (o.SLEEP_T !== undefined) SLEEP_T = o.SLEEP_T;
      if (o.MOVE_T !== undefined) MOVE_T = o.MOVE_T;
      if (o.ITER !== undefined) ITER = o.ITER;
      if (o.REST_E !== undefined) REST_E = o.REST_E;
      if (o.IMPACT_FRESH !== undefined) IMPACT_FRESH = o.IMPACT_FRESH;
      if (o.TILE_CAP !== undefined) TILE_CAP = o.TILE_CAP;
      if (o.BODY_CAP !== undefined) BODY_CAP = o.BODY_CAP;
      if (o.ITER_L !== undefined) ITER_L = o.ITER_L;
      if (o.SLEEP_TL !== undefined) SLEEP_TL = o.SLEEP_TL;
      if (o.SC_E !== undefined) SC_E = o.SC_E;
      if (o.SC_H !== undefined) SC_H = o.SC_H;
      if (o.SC_V !== undefined) SC_V = o.SC_V;
      if (o.SC_W !== undefined) SC_W = o.SC_W;
      if (o.BREAK !== undefined) BREAK = o.BREAK;
      if (o.BREAK_V !== undefined) BREAK_V = o.BREAK_V;
      if (o.BREAK_R !== undefined) BREAK_R = o.BREAK_R;
      if (o.SH_H !== undefined) SH_H = o.SH_H;
      if (o.SH_V !== undefined) SH_V = o.SH_V;
      if (o.SH_W !== undefined) SH_W = o.SH_W;
      if (o.SLEEP_TS !== undefined) SLEEP_TS = o.SLEEP_TS;
      if (o.SH_SEE !== undefined) SH_SEE = o.SH_SEE;
      if (o.SH_AGAIN !== undefined) SH_AGAIN = o.SH_AGAIN;
      if (o.BRK_STEP !== undefined) BRK_STEP = o.BRK_STEP;
      if (o.SH_LIVE !== undefined) SH_LIVE = o.SH_LIVE;
    }
    return { MU_S, MU_K, SLEEP_V, SLEEP_W, SLEEP_T, MOVE_T, ITER, REST_E, IMPACT_FRESH, TILE_CAP, BODY_CAP, ITER_L, SLEEP_TL, SC_E, SC_H, SC_V, SC_W, BREAK, BREAK_V, BREAK_R, SH_H, SH_V, SH_W, SLEEP_TS, SH_SEE, SH_AGAIN, BRK_STEP, SH_LIVE };
  };
  // 调试：第 i 片上一步的接触
  T.contactsOf = function (i) {
    const o = [];
    for (let c = cS[i]; c < cE[i]; c++) { const f = c * CF; o.push([cPt[c], cK[c], cO[c], cF[f + 3].toFixed(2), cF[f + 4].toFixed(2), cF[f + 5].toFixed(2), cF[f + 6].toFixed(3), cF[f + 14].toFixed(2), Math.hypot(cF[f + 18], cF[f + 19], cF[f + 20]).toFixed(2)].join(',')); }
    return o;
  };
  T.physDbg = { gen, solve, posFix, rest, sdTile, geom, rotm, comW, entombed, pushOut, nearRoof, restOverlap, NPV, NPT, SLK, SLC, SLV, NE, LP, RM, CM, IL, RAD, LOOSE, IMPV, brkThr, bhN: () => bhN, pCut, pArea };
})(window.A);
