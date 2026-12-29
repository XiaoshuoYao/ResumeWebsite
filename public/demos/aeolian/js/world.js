// 体素世界：密度 / 湿度 / 灼烧 / 温度场，墙体生成，松散土（散体）堆积
(function (A) {
  'use strict';
  const C = A.cfg;
  const NX = C.NX, NY = C.NY, NZ = C.NZ, GY = C.GY;
  const SY = NX, SZ = NX * NY, N = NX * NY * NZ;
  const CS = C.CELL, CNX = NX / CS, CNY = NY / CS, CNZ = NZ / CS;
  const W = (A.world = { NX, NY, NZ, GY, SY, SZ, N, CNX, CNY, CNZ });
  // 木头标记（timber 这个字节）= 255 − 木纹方向（0 = x，1 = y，2 = z）− 4 × 类别：
  //   类别 0（255..253）墙里的木头（过梁），跟着墙一起算；
  //   类别 1（251..249）木构架（柱、梁、椽），不算在墙里；
  //   类别 2（247..245）塌下来、已经躺在地上的木料
  W.FRAME = 251; W.FALLEN = 247;
  // 梁、檩沿 x（251），柱、瓜柱竖着（250），椽、五架梁沿 z（249）
  W.TIMBER = { lintel: 255, beam: 251, post: 250, rafter: 249, purlin: 251, tie: 249, strut: 250 };
  // 民居的尺寸（体素，1 格 = 4cm）：两开间 × 一进深，前墙朝 +z。硬山顶：屋脊沿 x，前后两坡，两头山墙砌到屋面底下
  const HS = (W.house = {
    X0: 60, X1: 188, Z0: 60, Z1: 140, // 外墙脚
    WH: 60, TH: 14, BAT: 2, // 檐墙高（外皮处）、墙脚厚、外侧收分（到 WH 高共收进去这么多，再往上的山尖不再收）
    DX0: 84, DX1: 108, DH: 46, // 门洞（左间）
    VX0: 144, VX1: 168, VY0: 22, VY1: 42, // 窗洞（右间）
    LR: 2.2, LBEAR: 8, // 过梁：三根并排的原木
    // 屋面：坡度 RS（高 / 水平，0.45 ≈ 24°），屋脊在 z = ZR。屋面底（椽子顶面、草泥底面）的高度见 W.roof.under：
    // 外墙皮处是 GY + WH，往屋脊每走一格升 RS
    RS: 0.45, ZR: 100,
    // 抬梁式屋架，三榀（x = PX）：前后两根柱 → 五架梁（沿 z）→ 梁头上搁前后檐檩，梁上三根瓜柱托两根金檩和脊檩
    PR: 2.5, PX: [80, 124, 168], PZ: [80, 120], // 柱（离墙里皮留一条缝：柱、梁和墙是各自独立的构件）
    TBR: 3, TBZ0: 76, TBZ1: 124, // 五架梁：半径、两头（比柱子各多出一点，檐檩搁在梁头上）
    LZ: [80, 90, 100, 110, 120], LRR: 2.5, LX0: 66, LX1: 182, // 檩：五根，沿 x，两头插进山墙（不露出山墙外皮）
    SR: 2, // 瓜柱半径（立在五架梁上，托金檩、脊檩）
    // 椽（桷子）：方椽，RW 宽、RD 深（沿坡面法向），沿坡（沿 z）每 RDX 一根，压在檩上，顶面就是屋面底（瓦直接搁在上面，冷摊瓦）。
    // 每根椽子正上方是一垄合瓦（盖瓦），两根椽子之间的空当里是一垄仰瓦（底瓦），仰瓦两条长边搁在两边的椽子顶上。
    // 最外两根（RX0 和最后一根）压在山墙顶上（埋进墙顶）。前后坡的椽子在屋脊处断开（各退 RGAP，不长在一起）；前檐挑出到 RZ1，后檐挑出到 RZ0
    // 椽头比檐线（SZ0、SZ1）多挑出一格：檐口第一行瓦整片平躺在椽子上，大半片要压在椽子上才搁得稳
    RW: 3, RD: 3, RX0: 64, RDX: 6, RN: 21, RZ0: 53, RZ1: 149, RGAP: 1,
    // 墙顶（檐墙、山墙）在两根椽子之间按仰瓦的底面往下让：比仰瓦外弧低 SEAT_CLR（沿法向），瓦搁在椽子上，不扎进墙里。
    // SEAT_W / SEAT_R：照着这个弧让的那片仰瓦（大头宽、弧高，和 tiles.js 的 W_WIDE、RISE 一致），SEAT_CLEAR：瓦和椽子之间留的那点空（= tiles.js 的 CLEAR）
    SEAT_CLR: 0.3, SEAT_W: 5.0, SEAT_R: 1.0, SEAT_TH: 0.4, SEAT_CLEAR: 0.1,
    // 屋面（瓦）的范围：两山和山墙外皮齐平（SX0、SX1），前后檐线在 SZ0、SZ1（瓦再往外伸出一点，见 tiles.js 的 EAVE_PROJ）
    SX0: 61.5, SX1: 186.5, SZ0: 54, SZ1: 148,
    // 瓦层（沿法向，从椽子顶面量）：TILE_MID 是"挡东西"的那张面（雨、风、光、鼠标都按它和盖瓦图判断，见 tiles.js 的 cover），
    // TILE_TOP 是瓦顶的包络（合瓦拱顶），TILE_BOT 是仰瓦最低的地方。都是铺完量出来的（tiles.js 的 build 会核对，差太多就报）
    TILE_BOT: -0.3, TILE_MID: 1.1, TILE_TOP: 2.6,
    SY0: 60, SY1: 63.5, // 旧平顶的泥面高度：现在只有（关着的）瓦层还用它定高度，坡顶还没铺瓦
    // 青砖：四面墙脚砌一圈砖基（plinth 格高，满墙厚），门窗两边各一砖长的砖垛（jamb 格宽，满墙厚）。填 0 就不砌
    brick: { plinth: 10, jamb: 6 },
    // 小青瓦：铺在屋面草泥上面的一层（1 格厚，顶替草泥最上面那半格），盖住 [x0, x1) × [z0, z1) 里底下有泥的地方。
    // 瓦垄顺着 z（前后）走，雨水往 drain 那边（前檐）排；一块 = 一垄里的一段，w 格宽（一垄）× l 格长（一行瓦），
    // 从前檐往后排，最后不满 3 格的那点并进前一块。on = false 就不铺；只铺檐口一圈之类的，改这个矩形就行
    tile: { on: false, x0: 62, x1: 186, z0: 62, z1: 148, w: 6, l: 5, drain: [0, 1] },
  });
  // 结构分析的单元清单（见 structure.js）。各单元的原点都落在 4 格的网格上
  // wind：这个场景常年的主风向（水平，(x, z)，指向风吹去的方向），风蚀和斜雨都只按它来。
  //   民居：从开镜头这一侧（+x、+z 方向）吹过来，前墙和右山墙是迎风面，正对前墙偏 30°
  const SCENES = {
    house: {
      lazy: true,
      wind: [-0.5, -0.866],
      cam: { yaw: 0.62, pitch: 0.3, dist: 330, target: [124, GY + 36, 100] },
      // 墙单元只到屋面底：W.roof.floor 以上的（椽子、山墙顶上的压边泥）不算墙，见 structure.js 的 gather。屋顶单元管屋架、山尖和墙顶以上的一切；
      // 瓦不是体素，它们的重量按"搁在哪几格上"加到屋顶单元里（tiles.js 的 loads，见 statics.js 的 scan）。
      // 冷摊瓦没有草泥，所以不给 bed（statics.js 里那一套泥层的特殊处理 BED / hold / cant / ride / tearField 在这里都不起作用）
      units: [
        { name: 'all', kind: 'conn', x0: 52, y0: 4, z0: 52, w: 144, h: 92, d: 100, roofY: 52 },
        { name: 'front', kind: 'wall', x0: 56, y0: 4, z0: 124, w: 136, h: 68, d: 20 },
        { name: 'back', kind: 'wall', x0: 56, y0: 4, z0: 56, w: 136, h: 68, d: 20 },
        { name: 'left', kind: 'wall', swap: true, x0: 56, y0: 4, z0: 56, w: 20, h: 80, d: 88 },
        { name: 'right', kind: 'wall', swap: true, x0: 172, y0: 4, z0: 56, w: 20, h: 80, d: 88 },
        { name: 'roof', kind: 'roof', x0: 52, y0: 52, z0: 52, w: 144, h: 40, d: 100, timberK: { fc: 60, ft: 600, co: 300, ks: 12, kj: 0.1, fj: 15, cj: 15 }, tileLoad: true },
      ],
    },
    wall: {
      ceil: 80,
      wind: [0.62, -0.78],
      cam: { yaw: -0.52, pitch: 0.15, dist: 228, target: [96, GY + 26, 64] },
      units: [
        { name: 'all', kind: 'conn', x0: 22, y0: 4, z0: 51, w: 148, h: 66, d: 26 },
        { name: 'wall', kind: 'wall', x0: 22, y0: 4, z0: 51, w: 148, h: 66, d: 26 },
      ],
    },
    wallT: {
      ceil: 80,
      wind: [-0.78, 0.62],
      cam: { yaw: -1.05, pitch: 0.15, dist: 228, target: [64, GY + 26, 96] },
      units: [
        { name: 'all', kind: 'conn', x0: 51, y0: 4, z0: 22, w: 26, h: 66, d: 148 },
        { name: 'wall', kind: 'wall', swap: true, x0: 51, y0: 4, z0: 22, w: 26, h: 66, d: 148 },
      ],
    },
  };
  W.scene = SCENES[C.SCENE] || SCENES.house;
  W.scene.name = SCENES[C.SCENE] ? C.SCENE : 'house';
  // 散土最多往上堆到哪一格（不含）：一列堆满了，多出来的那点土就没了（W.deposit）。
  // 单墙场景的回归基线是网格还只有 80 格高的时候录的（塌下来的大块会在一列里一下子堆到顶），所以它们照旧按 80 算；
  // 民居用整个网格
  W.CEIL = Math.min(NY, W.scene.ceil || NY);

  // ---------- 屋面（硬山顶）的几何：只有民居有，单墙场景是 null ----------
  // 冷摊瓦：瓦直接搁在椽子上，底下没有草泥。这里是整个屋面几何的唯一出处：
  //   under(z)：屋面底 = 椽子顶面（一张两坡的折面）的世界高度；
  //   rafters：椽子的 x、截面（宽 w、深 d，沿法向）、前后坡各从哪到哪（z）；rafterAt(x, z)：(x, z) 正上方压着哪根椽子（-1 = 没有）；
  //   seat(x, z) / seatN(x)：墙顶（檐墙、山墙）的高度：椽子底下是椽子顶面那一层（椽子埋在墙顶里），两根椽子之间按仰瓦的弧往下让（见 HS.SEAT_*）；
  //   top / mid / bot(x, z)：瓦层的瓦顶包络 / 挡东西的那张面 / 仰瓦最低处（都是 under 往上沿法向的一个定值：thick / midN / botN）；
  //   floor(x, z)：这一列从哪一格往上算"屋面"（不在屋面上的列给 1e4）：这格以上的东西（椽子、山墙顶上抹的那条压边泥）墙单元不要；
  //   inside(x, z)：(x, z) 在不在屋面的平面范围里（两山外皮之间、前后檐线之间）
  W.roof = null;
  if (W.scene.name === 'house') {
    const H = HS, s = H.RS, c = 1 / Math.hypot(1, s), hd = 0.5 * (H.Z1 - H.Z0), y0 = GY + H.WH;
    const under = (z) => y0 + s * (hd - Math.abs(z - H.ZR));
    const side = (z) => (z > H.ZR ? 1 : z < H.ZR ? -1 : 0); // 1 = 前坡（朝 +z），-1 = 后坡
    const inside = (x, z) => x >= H.SX0 && x <= H.SX1 && z >= H.SZ0 && z <= H.SZ1;
    // 椽子
    const xs = [], hw = 0.5 * H.RW, rz = { front: [H.ZR + H.RGAP, H.RZ1], back: [H.RZ0, H.ZR - H.RGAP] };
    for (let k = 0; k < H.RN; k++) xs.push(H.RX0 + k * H.RDX);
    const rafK = (x) => A.clamp(Math.round((x - H.RX0) / H.RDX), 0, H.RN - 1);
    // 最外两根椽子埋在山墙顶里的那一段（前后檐墙外皮之间）只留里半边：外半边离山墙外皮不到一格，
    // 留着的话木头会从墙皮底下透出来（山墙上沿着坡一条木头色的带子）。挑出檐墙外的椽头还是整根
    const edgeCut = (k, x, z) => z > H.Z0 && z < H.Z1 && ((k === 0 && x < xs[0]) || (k === H.RN - 1 && x > xs[k]));
    const rafterAt = (x, z) => {
      const k = rafK(x);
      if (Math.abs(x - xs[k]) > hw || edgeCut(k, x, z)) return -1;
      return (z >= rz.front[0] && z <= rz.front[1]) || (z >= rz.back[0] && z <= rz.back[1]) ? k : -1;
    };
    // 墙顶：两根椽子之间照着一片平放在椽子上的仰瓦（大头）的外弧往下让 SEAT_CLR
    const sag = (r, d) => r - Math.sqrt(Math.max(r * r - d * d, 0));
    const PHI = 2 * Math.atan((2 * H.SEAT_R) / H.SEAT_W), ro = H.SEAT_W / (2 * Math.sin(PHI)) + 0.5 * H.SEAT_TH;
    const nb = H.SEAT_CLEAR - sag(ro, hw); // 仰瓦外弧最低处（沿法向，从椽子顶面量）
    const seatN = (x) => {
      const k = rafK(x), d = Math.abs(x - xs[k]);
      if (d <= hw || x < xs[0] || x > xs[H.RN - 1]) return 0;
      return Math.min(0, nb + sag(ro, Math.max(0, 0.5 * H.RDX - d)) - H.SEAT_CLR);
    };
    const FL = new Int16Array(NX * NZ).fill(10000);
    for (let z = 0; z < NZ; z++)
      for (let x = 0; x < NX; x++) if (inside(x + 0.5, z + 0.5)) FL[x + NX * z] = Math.ceil(under(z + 0.5) - 0.5);
    W.roof = {
      slope: s, cos: c, pitch: Math.atan(s), pitchDeg: (Math.atan(s) * 180) / Math.PI,
      thick: H.TILE_TOP, midN: H.TILE_MID, botN: H.TILE_BOT,
      ridge: { z: H.ZR, y: under(H.ZR), x0: H.SX0, x1: H.SX1 },
      eaves: { front: { z: H.SZ1, y: under(H.SZ1) }, back: { z: H.SZ0, y: under(H.SZ0) } },
      gables: { left: H.SX0, right: H.SX1, y: y0 }, // 山墙外皮（屋面两头和它齐平），山尖从 y 升到屋脊
      rafters: { xs, w: H.RW, d: H.RD, front: rz.front, back: rz.back, edgeCut },
      under, side, inside, rafterAt, seatN,
      seat: (x, z) => under(z) + seatN(x) / c,
      top: (x, z) => under(z) + W.roof.thick / c,
      mid: (x, z) => under(z) + W.roof.midN / c,
      bot: (x, z) => under(z) + W.roof.botN / c,
      // 屋面朝外的单位法向（屋脊上取两坡的平均，就是朝上）
      normal: (x, z) => { const d = side(z); return d ? [0, c, d * s * c] : [0, 1, 0]; },
      floor: (x, z) => (x < 0 || x >= NX || z < 0 || z >= NZ ? 10000 : FL[(x | 0) + NX * (z | 0)]),
      FL,
    };
  }
  {
    const w = W.scene.wind, l = 1 / Math.hypot(w[0], w[1]);
    W.scene.wind = [w[0] * l, w[1] * l];
  }

  const den = (W.den = new Float32Array(N)); // 0..1 体素填充率
  const wet = (W.wet = new Float32Array(N)); // 0..1 含水
  const burn = (W.burn = new Float32Array(N)); // 0..1 熏黑 → 烧结
  const temp = (W.temp = new Float32Array(N)); // 0..1 ≈ 0..1000°C
  const loose = (W.loose = new Uint8Array(N)); // 松散土占比 0..255
  const timber = (W.timber = new Uint8Array(N)); // 木材标记
  const hard = (W.hard = new Uint8Array(N)); // 硬度 ×128
  // 塌下来又落定的木构件各有一个编号（同一根木头的体素编号相同），两根木头叠在一起再掉也还分得开。原装的木构件是 0
  const tid = (W.tid = new Uint8Array(N));
  let tidN = 0;
  W.newTid = () => (tidN = (tidN % 254) + 1); // 1..254；255 留给土壳
  // tid 在土体素上 = CRUST：这是盖在落地木头上的土壳（塌下来的屋面泥），墙单元不把它算作墙体
  W.CRUST = 255; W.crustAny = false;
  // 落了地的砖、瓦（成块的材料）另用一套编号，和木头的分开转：一场塌顶摔出几百片碎瓦，和木头共用的话编号很快就绕回来撞上
  let uidN = 0;
  W.newUid = () => (uidN = (uidN % 254) + 1);
  W.fallenAny = false; // 场上有没有落定的木头（有的话要定期查它们还托不托得住）
  const coarse = (W.coarse = new Uint8Array(CNX * CNY * CNZ));
  W.coarseDirty = true;

  // ---------- 脏区 ----------
  function mkBox() { return { x0: 1e9, y0: 1e9, z0: 1e9, x1: -1, y1: -1, z1: -1 }; }
  function resetBox(b) { b.x0 = b.y0 = b.z0 = 1e9; b.x1 = b.y1 = b.z1 = -1; }
  function growBox(b, x0, y0, z0, x1, y1, z1) {
    if (x0 < b.x0) b.x0 = x0 < 0 ? 0 : x0;
    if (y0 < b.y0) b.y0 = y0 < 0 ? 0 : y0;
    if (z0 < b.z0) b.z0 = z0 < 0 ? 0 : z0;
    if (x1 > b.x1) b.x1 = x1 >= NX ? NX - 1 : x1;
    if (y1 > b.y1) b.y1 = y1 >= NY ? NY - 1 : y1;
    if (z1 > b.z1) b.z1 = z1 >= NZ ? NZ - 1 : z1;
  }
  W.mkBox = mkBox; W.resetBox = resetBox; W.growBox = growBox;
  const D0 = (W.dirty = mkBox()); // 主纹理（密度/湿/灼/松散）
  const D1 = (W.dirtyT = mkBox()); // 温度/木材纹理
  // 同一片范围另记一份（DS）：渲染把 D0 传给显卡之后就清了，而"哪里的土少了"要另外查（见 scanChanges）
  const DS = mkBox();
  W.edits = 0; // 世界被改过多少回（只用来判断"有没有变过"）
  W.mark = (x0, y0, z0, x1, y1, z1) => { W.edits++; growBox(D0, x0, y0, z0, x1, y1, z1); growBox(DS, x0, y0, z0, x1, y1, z1); };
  W.markT = (x0, y0, z0, x1, y1, z1) => growBox(D1, x0, y0, z0, x1, y1, z1);
  function touch(x, y, z) {
    W.edits++;
    if (x < D0.x0) D0.x0 = x;
    if (y < D0.y0) D0.y0 = y;
    if (z < D0.z0) D0.z0 = z;
    if (x > D0.x1) D0.x1 = x;
    if (y > D0.y1) D0.y1 = y;
    if (z > D0.z1) D0.z1 = z;
    if (x < DS.x0) DS.x0 = x;
    if (y < DS.y0) DS.y0 = y;
    if (z < DS.z0) DS.z0 = z;
    if (x > DS.x1) DS.x1 = x;
    if (y > DS.y1) DS.y1 = y;
    if (z > DS.z1) DS.z1 = z;
  }
  W.touch = touch;

  // ---------- 新露出来的土 ----------
  // fresh：这个体素的表面刚露出来不久（还带着潮气，颜色深一点），放一会儿就褪回墙皮的颜色。只管画，不参与模拟。
  // 怎么知道哪里"刚露出来"：记一份每个体素的实土含量（ref），把动过的范围和它比一比 ——
  // 一下子少掉一大块的地方（崩落、塌掉、调试时挖掉：墙芯里带潮气的土突然见了天），它和它周围一圈就算新露出来的。
  // 风磨、水冲、火烤是一点一点掉的：露出来的那一层早就和外面一样干了（水冲的另有"湿"管着），不算，不然风一吹墙面立刻变色。
  // 顺带得到两片范围给结构分析用：changed = 动过的，cut = 实土变少了的（只有后者会让东西悬空）
  const fresh = (W.fresh = new Uint8Array(N));
  // 烟熏（0..255）：烧着的木头把旁边、上方的土面熏黑（见 tools.js 的 sootFrom）。和 fresh 一样只管显示 ——
  // "灼"（burn）是算进强度的，烟熏不该让墙变弱
  const soot = (W.soot = new Uint8Array(N));
  // 给掉下来的块用的"灼"字节：把烟熏折进去（块上没有单独的烟熏通道），刻度和着色器里的 sootBurn 一致
  W.burnByte = function (i) {
    const b = burn[i] * 255, s = soot[i] * 0.3;
    return b > s ? (b > 255 ? 255 : b) : s;
  };
  // 显示出来的湿度（0..255）：水一沾上，wet 在零点几秒里就到顶了（那是算冲刷、算强度用的，不动它），
  // 但看上去不该"啪"地整片变色 —— 画面上的湿慢慢跟上去（tools.js 的 stepWet），先是落点一小块，一秒左右洇开。
  // 只管往上的那一段：传给显卡的是 min(wet, wetShow)，干了、挖掉了立刻就是干的
  const wetShow = (W.wetShow = new Uint8Array(N));
  // 材料（见下面的 W.MAT）：0 = 土（夯土、草泥、散土）或空，1 = 砖，2 = 瓦
  const mat = (W.mat = new Uint8Array(N));
  // 木头的风化（0..255，只管显示，传给显卡的 vol4.b）：日晒风吹发灰发白、木纹起棱、细裂，雨水泡过的地方发暗。
  // 只记在木头体素上（传给显卡时不是木头的一律当 0，见 renderer.js），算强度、算冲刷的地方都不读它。
  // 开局按露天的程度给一个底子（tools.js 的 seedAge），之后风吹、雨打、干湿交替慢慢往上加（tools.js 的 ageAdd）；
  // 掉下来的木头带着它走（坠落块、刚体的第二张体积的 a 通道），落定时写回来
  const age = (W.age = new Uint8Array(N));
  // 一下子露出来的木头断面（折断、旁边的东西整块掉走）：表面那一格和它后面一格的风化清掉 —— 断口是新木头的颜色
  const AGE_D = [1, -1, SY, -SY, SZ, -SZ];
  function freshWood(i) {
    for (let k = 0; k < 6; k++) {
      const o = AGE_D[k], j = i + o;
      if (j < 0 || j >= N || !timber[j]) continue;
      age[j] = 0;
      if (j + o >= 0 && j + o < N && timber[j + o]) age[j + o] = 0;
    }
  }
  // 灰缝掉了多少（0..255）：砖缝里的泥被风、雨掏进去的程度（vol4.a）。砖会不会松脱按它算（见 tools.js）。
  // 落在地上的散砖没有灰缝，记 255（着色器据此不画缝）
  const mort = (W.mort = new Uint8Array(N));
  W.MORT_LOOSE = 255;
  // 砖格子清掉那一刻它的灰缝掉了多少：脱落的砖按缝分团时查它（见 bricks.js 的 group；格子已经空了，W.mort 也清了）
  const mortWas = (W.mortWas = new Uint8Array(N));
  const ref = new Uint8Array(N);
  const DA = (W.changed = mkBox()), DC = (W.cut = mkBox());
  // 实土多出来的地方（木头落定写回去、泥壳、落地的砖；浮土不算）：瓦那边看看有没有瓦被埋在里面（见 tilephys.js 的 unbury），看完自己清
  const DG = (W.grew = mkBox());
  const FRESH_SECS = 12; // 褪色要多久（模拟时间）
  const SUDDEN = 128; // 两次比对之间少掉半格以上才算"突然露出来"（风、水每一步只带走几个单位）
  let fl = new Int32Array(1 << 15), fn = 0, fAcc = 0;
  function mkFresh(i) {
    if (mat[i]) return; // 砖、瓦没有"潮的生土"那一说
    if (!fresh[i]) {
      if (fn === fl.length) { const g = new Int32Array(fn * 2); g.set(fl); fl = g; }
      fl[fn++] = i;
    }
    fresh[i] = 255;
  }
  W.syncRef = function () {
    for (let i = 0; i < N; i++) ref[i] = den[i] * (255 - loose[i]);
    fresh.fill(0); fn = 0; fAcc = 0;
    soot.fill(0); wetShow.fill(0);
    resetBox(DS); resetBox(DA); resetBox(DC);
    growBox(D1, 0, 0, 0, NX - 1, NY - 1, NZ - 1);
  };
  W.scanChanges = function () {
    if (DS.x1 < DS.x0) return;
    const x0 = Math.max(DS.x0, 1), x1 = Math.min(DS.x1, NX - 2), y0 = Math.max(DS.y0, GY), y1 = Math.min(DS.y1, NY - 2);
    const z0 = Math.max(DS.z0, 1), z1 = Math.min(DS.z1, NZ - 2);
    growBox(DA, DS.x0, DS.y0, DS.z0, DS.x1, DS.y1, DS.z1);
    resetBox(DS);
    let cx0 = 1e9, cy0 = 1e9, cz0 = 1e9, cx1 = -1, cy1 = -1, cz1 = -1;
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++) {
        let i = x0 + NX * (y + NY * z);
        for (let x = x0; x <= x1; x++, i++) {
          const c = (den[i] * (255 - loose[i])) | 0, r = ref[i];
          if (c === r) continue;
          if (c > r) { ref[i] = c; if (c - r >= 64) growBox(DG, x, y, z, x, y, z); continue; } // 落土、回填：只记账
          if (c > r - 2) continue; // 少了不到一档的先攒着（慢慢冲刷时每次只掉一点点）
          ref[i] = c;
          if (mat[i + SY] === 2) W.tileCand.add(i + SY); // 上面搁着瓦
          if (W.tileSup && W.tileSup[i]) W.tileCut.push(i); // 有瓦（tiles.js 的实体瓦）搁在这一格上
          if (r - c >= SUDDEN) { mkFresh(i); mkFresh(i - 1); mkFresh(i + 1); mkFresh(i - SY); mkFresh(i + SY); mkFresh(i - SZ); mkFresh(i + SZ); freshWood(i); }
          if (x < cx0) cx0 = x; if (x > cx1) cx1 = x;
          if (y < cy0) cy0 = y; if (y > cy1) cy1 = y;
          if (z < cz0) cz0 = z; if (z > cz1) cz1 = z;
        }
      }
    if (cx1 >= cx0) {
      growBox(DC, cx0, cy0, cz0, cx1, cy1, cz1);
      growBox(D1, cx0 - 2, cy0 - 2, cz0 - 2, cx1 + 2, cy1 + 2, cz1 + 2); // 木头断面清风化清到第二格
    }
    // 搁着瓦的格子少了：让 tiles.js 回头查那几片瓦还搁不搁得住（搁不住的放掉，见 A.tiles.release）
    if (W.tileCut && W.tileCut.length && W.onTileCut) W.onTileCut(W.tileCut);
  };
  // 新土慢慢褪色。每半秒走一步，走到 0 的从名单里划掉
  W.stepFresh = function (dt) {
    fAcc += dt;
    if (fAcc < 0.5 || !fn) { if (!fn) fAcc = 0; return; }
    const dec = Math.max(1, Math.round((255 * fAcc) / FRESH_SECS));
    fAcc = 0;
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1, y1 = -1, z1 = -1;
    for (let k = 0; k < fn; k++) {
      const i = fl[k], v = fresh[i] - dec;
      const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
      if (v > 0) fresh[i] = v;
      else { fresh[i] = 0; fl[k--] = fl[--fn]; }
    }
    if (x1 >= x0) growBox(D1, x0, y0, z0, x1, y1, z1);
  };
  W.freshCount = () => fn;

  // ---------- 墙体生成 ----------
  function sdRoundBox(dx, dy, dz, r) {
    const qx = dx + r, qy = dy + r, qz = dz + r;
    const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
    const m = Math.max(qx, qy, qz);
    return Math.hypot(ox, oy, oz) + (m < 0 ? m : 0) - r;
  }

  function buildWall() {
    const vn = A.vnoise;
    const R = C.LINTEL_R, lx0 = C.WIN_X0 - C.LINTEL_BEAR, lx1 = C.WIN_X1 + C.LINTEL_BEAR;
    const lyc = C.WIN_Y1 + R;
    const z0 = Math.floor(C.ZC - C.HALF_BASE - 4), z1 = Math.ceil(C.ZC + C.HALF_BASE + 4);
    for (let z = z0; z < z1; z++) {
      for (let y = GY; y < GY + C.WH + 6; y++) {
        for (let x = C.WX0 - 4; x < C.WX1 + 4; x++) {
          const px = x + 0.5, py = y + 0.5, pz = z + 0.5;
          const yr = py - GY, hrel = A.clamp(yr / C.WH, 0, 1);
          const side = pz > C.ZC ? 1 : 0;
          const lf = (yr / 3) % 1;
          // 版筑面的起伏：大尺度鼓胀 + 细碎不平 + 每一夯层中部略鼓
          let half = C.HALF_BASE + (C.HALF_TOP - C.HALF_BASE) * hrel;
          half += (vn(px * 0.045, py * 0.07, side * 10.3) - 0.5) * 1.3;
          half += (vn(px * 0.23, py * 0.31, side * 3.7 + 5) - 0.5) * 0.55;
          half += 0.1 * (1 - Math.abs(lf - 0.5) * 2);
          // 墙脚多年溅蚀留下的浅凹
          half -= 1.1 * A.smooth(11, 1, yr) * (0.35 + vn(px * 0.07, 2.2, side * 6.1));
          // 墙顶不平，两端塌落
          const endd = Math.min(px - C.WX0, C.WX1 - px);
          const e = A.clamp(1 - endd / 16, 0, 1);
          let top = GY + C.WH + (vn(px * 0.05, 3.3, pz * 0.12) - 0.5) * 3.2;
          top -= e * e * 9 * (0.5 + vn(px * 0.13, 9.1, pz * 0.1));
          const xa = C.WX0 + (vn(3.1, py * 0.12, pz * 0.22) - 0.5) * 4;
          const xb = C.WX1 + (vn(7.9, py * 0.12, pz * 0.22) - 0.5) * 4;
          const dx = Math.max(xa - px, px - xb);
          const dy = py - top;
          const dz = Math.abs(pz - C.ZC) - half;
          let sd = sdRoundBox(dx, dy, dz, 1.7);
          // 窗洞
          const sw = Math.max(C.WIN_X0 - px, px - C.WIN_X1, C.WIN_Y0 - py, py - C.WIN_Y1);
          sd = Math.max(sd, -sw);
          // 栓孔（版筑时穿墙木杆留下的孔）
          const hx = Math.round((px - 14) / 22) * 22 + 14;
          for (let r = 0; r < 2; r++) {
            const hy = GY + 19.5 + r * 18;
            if (Math.abs(pz - C.ZC) > half - 5.5 && Math.abs(hx - 117) > 24) {
              sd = Math.max(sd, -(Math.hypot(px - hx, py - hy) - 1.15));
            }
          }
          const dE = A.clamp(0.5 - sd, 0, 1);
          // 木过梁：三根并排的原木
          let sdl = 1e9;
          for (let j = -1; j <= 1; j++) {
            const ax = A.clamp(px, lx0, lx1);
            const d = Math.hypot(px - ax, py - lyc, pz - (C.ZC + j * 5.7)) - R; // 外侧两根略微露出墙面
            if (d < sdl) sdl = d;
          }
          const dL = A.clamp(0.5 - sdl, 0, 1);
          const i = x + NX * (y + NY * z);
          den[i] = dE > dL ? dE : dL;
          if (sdl < 0.3 && dL > 0) timber[i] = 255;
          // 硬度：夯层上实下虚 + 每层随机 + 团块
          const li = Math.floor(yr / 3);
          let h = (0.82 + 0.42 * A.ihash(li, 7, 13)) * (0.7 + 0.6 * lf);
          h *= 0.72 + 0.56 * vn(px * 0.17, py * 0.17, pz * 0.17);
          hard[i] = A.clamp(Math.round(h * 128), 24, 255);
        }
      }
    }
  }

  // 把那段单墙转 90°（x、z 对调），用来核对山墙那套"对调坐标"的算法：结果应当和不转的时候一样
  function transposeWall() {
    const bx = 22, bz = 51, w = 148, d = 26, h = 66, n = w * d * h;
    const td = new Float32Array(n), tt = new Uint8Array(n), th = new Uint8Array(n);
    for (let z = 0; z < d; z++)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = bx + x + NX * (GY + y + NY * (bz + z)), k = x + w * (y + h * z);
          td[k] = den[i]; tt[k] = timber[i]; th[k] = hard[i];
          den[i] = 0; timber[i] = 0; hard[i] = 128;
        }
    for (let z = 0; z < d; z++)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = bz + z + NX * (GY + y + NY * (bx + x)), k = x + w * (y + h * z);
          den[i] = td[k]; timber[i] = tt[k] ? 253 : 0; hard[i] = th[k];
        }
  }

  // ---------- 材料表 ----------
  // 每种成块的材料（砖、瓦）一条，各处的算法只查这张表：
  //   water / wind：雨水、风沙掏灰缝的快慢（相对一般的夯土；砖本身几乎不掉，掉的是缝里的泥）
  //   fc / ft / co：两格同种材料之间的接触，抗压 / 抗拉 / 黏聚力是夯土的几倍（摩擦不变）。
  //                泥浆砌的砖：压得住，拉和剪全靠灰缝，和夯土差不多
  //   burns：火能不能把它烧黑烧结、烤裂剥落（不能的只会被烟熏）
  //   crumbles：塌下来摔不摔成散土（砖不会：落地还是一块块的砖）
  //   mortar：块与块之间有没有灰缝（有的话风雨掏的是缝，掏空了会松脱，见 tools.js 的 wearJoint）
  //   rides：是不是"搁"在别的东西上的（瓦搁在草泥上）：屋面塌下来时跟着底下的木头、泥一起走（见 debris.js 的 stickSoil）
  //   brittle：脆不脆（落地时摔得快的会碎成几片，碎片还是这种材料）
  //   box(x, y, z, o)：这一格属于哪一块（盒子写进 o = [x0, y0, z0, x1, y1, z1]，上界不含），返回编号，不在排布里返回 -1
  //   col：颜色（sRGB 十六进制）：t* 卡通，r* 写实；A / B 是砖面的两档，M 是灰缝
  W.MAT = [null, null, null];
  W.matFC = new Float32Array(256).fill(1); W.matFT = new Float32Array(256).fill(1); W.matCO = new Float32Array(256).fill(1);
  W.matWater = new Float32Array(256).fill(1); W.matWind = new Float32Array(256).fill(1);
  W.matBurns = new Uint8Array(256).fill(1); W.matCrumbles = new Uint8Array(256).fill(1);
  W.matMortar = new Uint8Array(256); W.matRides = new Uint8Array(256); W.matBrittle = new Uint8Array(256);
  W.setMat = function (id, m) {
    W.MAT[id] = m;
    W.matFC[id] = m.fc; W.matFT[id] = m.ft; W.matCO[id] = m.co;
    W.matWater[id] = m.water; W.matWind[id] = m.wind;
    W.matBurns[id] = m.burns ? 1 : 0; W.matCrumbles[id] = m.crumbles ? 1 : 0;
    W.matMortar[id] = m.mortar ? 1 : 0; W.matRides[id] = m.rides ? 1 : 0; W.matBrittle[id] = m.brittle ? 1 : 0;
  };

  // ---------- 砖的排布 ----------
  // 一块砖 6 × 2 × 3 格（24 × 12 × 8 cm：长 × 高 × 宽），平着砌；灰缝不占格子，落在格子的分界面上。
  // 每一皮（2 格高）上下错缝：墙角处偶数皮是前后墙的砖穿过去，奇数皮是山墙的砖穿过去；
  // 一段砖从墙角（或砖垛）起整砖往外排，凑不满一整块的"找补砖"放在段的另一头（两头都是墙角的放在中间）。
  // 沿墙厚从外皮往里一排排（每排 3 格宽），里皮那一排不满。
  // 门窗两边的砖垛：偶数皮一块顺砖（沿墙长 6 格），奇数皮两块丁砖（沿墙长 3 格、沿墙厚 6 格）。
  // 每块砖一个盒子，盒子互不重叠，所以盒子的最小角就是这块砖的编号。着色器里有一份一模一样的（见 W.brickWGSL）
  function bseg(u, L, nl, o, k) {
    const n = (L / 6) | 0, rem = L - 6 * n, c0 = 6 * (nl < n ? nl : n);
    let s, e;
    if (u < c0) { s = 6 * ((u / 6) | 0); e = s + 6; }
    else if (u < c0 + rem) { s = c0; e = c0 + rem; }
    else { s = c0 + rem + 6 * (((u - c0 - rem) / 6) | 0); e = s + 6; }
    o[k] = s; o[k + 3] = e;
  }
  // 沿墙厚分排：从 hi 往下（外皮在 hi 一侧）或从 lo 往上，每排 w 格，裁到 [lo, hi)
  function rowHi(v, lo, hi, w, o, k) { const r = ((hi - 1 - v) / w) | 0; o[k + 3] = hi - w * r; o[k] = Math.max(lo, hi - w * r - w); }
  function rowLo(v, lo, hi, w, o, k) { const r = ((v - lo) / w) | 0; o[k] = lo + w * r; o[k + 3] = Math.min(hi, lo + w * r + w); }
  function brickBox(x, y, z, o) {
    const H = HS, B = H.brick, T = H.TH, J = B.jamb, yr = y - GY;
    if (yr < 0 || x < H.X0 || x >= H.X1 || z < H.Z0 || z >= H.Z1) return -1;
    const F = z >= H.Z1 - T, Bk = z < H.Z0 + T, Lf = x < H.X0 + T, Rt = x >= H.X1 - T;
    if (!(F || Bk || Lf || Rt)) return -1;
    const c = yr >> 1, par = c & 1;
    o[1] = GY + 2 * c; o[4] = o[1] + 2;
    if (J && F) {
      // 砖垛
      let a = -1;
      if (yr < H.DH) { if (x >= H.DX0 - J && x < H.DX0) a = H.DX0 - J; else if (x >= H.DX1 && x < H.DX1 + J) a = H.DX1; }
      if (yr >= H.VY0 && yr < H.VY1) { if (x >= H.VX0 - J && x < H.VX0) a = H.VX0 - J; else if (x >= H.VX1 && x < H.VX1 + J) a = H.VX1; }
      if (a >= 0) {
        if (!par) { o[0] = a; o[3] = a + J; rowHi(z, H.Z1 - T, H.Z1, 3, o, 2); }
        else { const h = (J >> 1), s = x - a < h ? a : a + h; o[0] = s; o[3] = s === a ? a + h : a + J; rowHi(z, H.Z1 - T, H.Z1, 6, o, 2); }
        return o[0] + NX * (o[1] + NY * o[2]);
      }
    }
    if (yr >= B.plinth) return -1;
    const dl = H.DX0 - J, dr = H.DX1 + J;
    if (F && x >= dl && x < dr) return -1; // 门洞（砖垛关掉时连门洞两边一起空着）
    if ((F || Bk) && !(par && (Lf || Rt))) {
      // 前后墙：沿 x 排
      let a = par ? H.X0 + T : H.X0, b = par ? H.X1 - T : H.X1, nl;
      if (F) { if (x < dl) { b = dl; nl = 1e9; } else { a = dr; nl = 0; } } else nl = (((b - a) / 6) | 0) >> 1;
      bseg(x - a, b - a, nl, o, 0);
      o[0] += a; o[3] += a;
      if (F) rowHi(z, H.Z1 - T, H.Z1, 3, o, 2); else rowLo(z, H.Z0, H.Z0 + T, 3, o, 2);
    } else {
      // 山墙：沿 z 排
      const a = par ? H.Z0 : H.Z0 + T, b = par ? H.Z1 : H.Z1 - T;
      bseg(z - a, b - a, (((b - a) / 6) | 0) >> 1, o, 2);
      o[2] += a; o[5] += a;
      if (Lf) rowLo(x, H.X0, H.X0 + T, 3, o, 0); else rowHi(x, H.X1 - T, H.X1, 3, o, 0);
    }
    return o[0] + NX * (o[1] + NY * o[2]);
  }
  // 砖垛外皮跟着夯土墙的收分往里退（按整格退）
  const jambFace = (yr) => HS.Z1 - Math.round((HS.BAT * yr) / HS.WH);
  const BRICK_ON = W.scene.name === 'house' && (HS.brick.plinth > 0 || HS.brick.jamb > 0);
  W.brickOn = BRICK_ON;
  // 着色器里的同一份排布（WGSL）：给一个格子，返回它所在那块砖的盒子；ok = false 表示不在排布里
  W.brickWGSL = function () {
    const H = HS, B = H.brick, i = (v) => String(v | 0);
    return `
const BK_ON = ${BRICK_ON ? 'true' : 'false'};
struct BkBox { lo: vec3i, hi: vec3i, ok: bool };
fn bkSeg(u: i32, L: i32, nl: i32) -> vec2i {
  let n = L / 6;
  let rem = L - 6 * n;
  let c0 = 6 * min(nl, n);
  if (u < c0) { let s = (u / 6) * 6; return vec2i(s, s + 6); }
  if (u < c0 + rem) { return vec2i(c0, c0 + rem); }
  let s = c0 + rem + ((u - c0 - rem) / 6) * 6;
  return vec2i(s, s + 6);
}
fn bkRowHi(v: i32, lo: i32, hi: i32, w: i32) -> vec2i { let r = (hi - 1 - v) / w; return vec2i(max(lo, hi - w * r - w), hi - w * r); }
fn bkRowLo(v: i32, lo: i32, hi: i32, w: i32) -> vec2i { let r = (v - lo) / w; return vec2i(lo + w * r, min(hi, lo + w * r + w)); }
fn brickBox(c: vec3i) -> BkBox {
  var o: BkBox;
  o.ok = false;
  if (!BK_ON) { return o; }
  let X0 = ${i(H.X0)}; let X1 = ${i(H.X1)}; let Z0 = ${i(H.Z0)}; let Z1 = ${i(H.Z1)}; let T = ${i(H.TH)}; let J = ${i(B.jamb)};
  let x = c.x; let z = c.z; let yr = c.y - ${i(GY)};
  if (yr < 0 || x < X0 || x >= X1 || z < Z0 || z >= Z1) { return o; }
  let F = z >= Z1 - T; let Bk = z < Z0 + T; let Lf = x < X0 + T; let Rt = x >= X1 - T;
  if (!(F || Bk || Lf || Rt)) { return o; }
  let cc = yr / 2;
  let par = (cc & 1) == 1;
  o.lo.y = ${i(GY)} + 2 * cc; o.hi.y = o.lo.y + 2;
  if (J > 0 && F) {
    var a = -1;
    if (yr < ${i(H.DH)}) { if (x >= ${i(H.DX0)} - J && x < ${i(H.DX0)}) { a = ${i(H.DX0)} - J; } else if (x >= ${i(H.DX1)} && x < ${i(H.DX1)} + J) { a = ${i(H.DX1)}; } }
    if (yr >= ${i(H.VY0)} && yr < ${i(H.VY1)}) { if (x >= ${i(H.VX0)} - J && x < ${i(H.VX0)}) { a = ${i(H.VX0)} - J; } else if (x >= ${i(H.VX1)} && x < ${i(H.VX1)} + J) { a = ${i(H.VX1)}; } }
    if (a >= 0) {
      if (!par) {
        o.lo.x = a; o.hi.x = a + J;
        let r = bkRowHi(z, Z1 - T, Z1, 3); o.lo.z = r.x; o.hi.z = r.y;
      } else {
        let h = J / 2;
        if (x - a < h) { o.lo.x = a; o.hi.x = a + h; } else { o.lo.x = a + h; o.hi.x = a + J; }
        let r = bkRowHi(z, Z1 - T, Z1, 6); o.lo.z = r.x; o.hi.z = r.y;
      }
      o.ok = true;
      return o;
    }
  }
  if (yr >= ${i(B.plinth)}) { return o; }
  let dl = ${i(H.DX0)} - J; let dr = ${i(H.DX1)} + J;
  if (F && x >= dl && x < dr) { return o; }
  if ((F || Bk) && !(par && (Lf || Rt))) {
    var a = select(X0, X0 + T, par);
    var b = select(X1, X1 - T, par);
    var nl = ((b - a) / 6) / 2;
    if (F) { if (x < dl) { b = dl; nl = 100000; } else { a = dr; nl = 0; } }
    let s = bkSeg(x - a, b - a, nl);
    o.lo.x = a + s.x; o.hi.x = a + s.y;
    var r: vec2i;
    if (F) { r = bkRowHi(z, Z1 - T, Z1, 3); } else { r = bkRowLo(z, Z0, Z0 + T, 3); }
    o.lo.z = r.x; o.hi.z = r.y;
  } else {
    let a = select(Z0 + T, Z0, par);
    let b = select(Z1 - T, Z1, par);
    let s = bkSeg(z - a, b - a, ((b - a) / 6) / 2);
    o.lo.z = a + s.x; o.hi.z = a + s.y;
    var r: vec2i;
    if (Lf) { r = bkRowLo(x, X0, X0 + T, 3); } else { r = bkRowHi(x, X1 - T, X1, 3); }
    o.lo.x = r.x; o.hi.x = r.y;
  }
  o.ok = true;
  return o;
}
`;
  };

  W.setMat(1, {
    name: 'brick', water: 0.8, wind: 0.6, burns: false, crumbles: false, mortar: true, fc: 3.5, ft: 1, co: 1, box: brickBox,
    col: { tA: '#7E8B92', tB: '#6F7C85', tM: '#D8CFBD', rA: '#7F898F', rB: '#6E787F', rM: '#C2B9A6' },
  });

  // ---------- 瓦的排布 ----------
  // 瓦只有一层，在 TY 这一格高度上。一垄（w 格宽）沿 z 从前檐往后，每 l 格一行瓦，一行就是一块；
  // 垄从 x0 往右排。最后凑不满 3 格的那点并进前一块，够 3 格的自成一块（窄一点）。
  // 仰瓦、合瓦隔垄相间（垄号的奇偶），弧面、搭接只在着色器里画（W.tileWGSL）
  const TL = HS.tile, TY = GY + Math.floor(HS.SY1 - 0.5);
  const TILE_ON = W.scene.name === 'house' && !!TL.on;
  W.tileOn = TILE_ON; W.TILE_Y = TY;
  // u 落在长 L 的一段里的哪一块，[s, e) 写进 o[k]、o[k + 3]
  function tseg(u, L, w, o, k) {
    const n = (L / w) | 0, rem = L - n * w;
    let s = w * ((u / w) | 0), e = s + w;
    if (rem < 3 && n > 0 && s >= w * (n - 1)) { s = w * (n - 1); e = L; }
    o[k] = s; o[k + 3] = e < L ? e : L;
  }
  function tileBox(x, y, z, o) {
    if (!TILE_ON || y !== TY || x < TL.x0 || x >= TL.x1 || z < TL.z0 || z >= TL.z1) return -1;
    tseg(x - TL.x0, TL.x1 - TL.x0, TL.w, o, 0);
    o[0] += TL.x0; o[3] += TL.x0;
    tseg(TL.z1 - 1 - z, TL.z1 - TL.z0, TL.l, o, 2);
    const a = TL.z1 - o[5], b = TL.z1 - o[2];
    o[2] = a; o[5] = b;
    o[1] = TY; o[4] = TY + 1;
    return o[0] + NX * (TY + NY * o[2]);
  }
  // 着色器里的同一份排布。row = 第几垄（奇偶分仰瓦、合瓦），crs = 从前檐数第几行
  W.tileWGSL = function () {
    const i = (v) => String(v | 0);
    return `
const TL_ON = ${TILE_ON ? 'true' : 'false'};
const TL_Y = ${i(TY)};
const TL_X0 = ${i(TL.x0)}; const TL_X1 = ${i(TL.x1)}; const TL_Z0 = ${i(TL.z0)}; const TL_Z1 = ${i(TL.z1)};
const TL_W = ${i(TL.w)}; const TL_L = ${i(TL.l)};
struct TlBox { lo: vec3i, hi: vec3i, row: i32, crs: i32, ok: bool };
fn tlSeg(u: i32, L: i32, w: i32) -> vec2i {
  let n = L / w;
  let rem = L - n * w;
  var s = (u / w) * w;
  var e = s + w;
  if (rem < 3 && n > 0 && s >= w * (n - 1)) { s = w * (n - 1); e = L; }
  return vec2i(s, min(e, L));
}
fn tileBox(c: vec3i) -> TlBox {
  var o: TlBox;
  o.ok = false;
  if (!TL_ON || c.y != TL_Y || c.x < TL_X0 || c.x >= TL_X1 || c.z < TL_Z0 || c.z >= TL_Z1) { return o; }
  let sx = tlSeg(c.x - TL_X0, TL_X1 - TL_X0, TL_W);
  let sz = tlSeg(TL_Z1 - 1 - c.z, TL_Z1 - TL_Z0, TL_L);
  o.lo = vec3i(TL_X0 + sx.x, TL_Y, TL_Z1 - sz.y);
  o.hi = vec3i(TL_X0 + sx.y, TL_Y + 1, TL_Z1 - sz.x);
  o.row = sx.x / TL_W;
  o.crs = sz.x / TL_L;
  o.ok = true;
  return o;
}
`;
  };

  // 小青瓦：烧过的黏土，灰蓝偏暗。松铺在泥上，自己没有强度（和泥之间的接触按泥算，瓦片之间不连），
  // 风雨磨不动（风是整块掀走，见 tools.js），火烧不坏只会熏黑，落地摔得快的会碎
  W.setMat(2, {
    name: 'tile', water: 0, wind: 0, burns: false, crumbles: false, mortar: false, rides: true, brittle: true, fc: 1, ft: 1, co: 1, box: tileBox,
    col: { tA: '#5D6873', tB: '#4C5661', tM: '#2E353D', rA: '#4E575F', rB: '#424A52', rM: '#262B31' },
  });

  // ---------- 成块的材料：按块认、按块搬 ----------
  // 原位的砖按排布认（W.MAT[m].box）；落了地的散砖不在排布里，同一块的几格记着同一个 tid（和落地的木头一样），按 tid 连通认
  const _bo = [0, 0, 0, 0, 0, 0];
  W.unitKey = function (i) {
    if (tid[i]) return -tid[i];
    const M = W.MAT[mat[i]];
    if (!M) return -1;
    return M.box(i % NX, ((i / NX) | 0) % NY, (i / SZ) | 0, _bo);
  };
  // 和 i 同一块的所有格子（只算还有实心东西的），写进 out，返回个数
  W.unitVox = function (i, out) {
    const m = mat[i];
    let n = 0;
    if (!m) return 0;
    if (tid[i]) {
      const t = tid[i];
      out[n++] = i;
      mkq.push(i); mkv[i] = 1;
      for (let h = 0; h < n && n < out.length; h++) {
        const a = out[h];
        for (const o of NB6) {
          const b = a + o;
          if (b < 0 || b >= N || mkv[b] || mat[b] !== m || tid[b] !== t || den[b] < 0.02) continue;
          mkv[b] = 1; mkq.push(b); out[n++] = b;
          if (n >= out.length) break;
        }
      }
      for (const b of mkq) mkv[b] = 0;
      mkq.length = 0;
      return n;
    }
    const M = W.MAT[m];
    if (!M || M.box(i % NX, ((i / NX) | 0) % NY, (i / SZ) | 0, _bo) < 0) { out[n++] = i; return n; }
    for (let z = _bo[2]; z < _bo[5]; z++)
      for (let y = _bo[1]; y < _bo[4]; y++)
        for (let x = _bo[0]; x < _bo[3]; x++) {
          const j = x + NX * (y + NY * z);
          if (mat[j] === m && !tid[j] && den[j] * (255 - loose[j]) > 5 && n < out.length) out[n++] = j;
        }
    return n;
  };
  const NB6 = [1, -1, SY, -SY, SZ, -SZ], mkv = new Uint8Array(N), mkq = [];
  // 落地的散砖：tid 不为 0 的砖（原位的砖 tid = 0）。连通检查、受力分析把它当作碎料，不当作墙
  W.isRubble = (i) => mat[i] !== 0 && tid[i] !== 0 && tid[i] !== W.CRUST;
  // 要整块敲下来的砖（结构分析里本该"散成浮土"的那些砖格子先记在这里，debris.js 每一步按块取走）
  W.popQ = [];
  // 瓦：底下的泥少了一块的那几格瓦（scanChanges 记下，tools.js 隔一阵看它还托不托得住）；被风掀起来的瓦（[格子, vx, vy, vz]，debris.js 取走）
  W.tileCand = new Set();
  W.stripQ = [];

  // 一次要从网格里抠走的格子（结构分析切下来的一块）：lb 单元里的下标，wis 世界下标，fr 切走的比例（0..1），共 n 个。
  // 砖按整块定：一块砖被切走的部分过半，整块拿走（fr 改成 1，没在名单里的格子补到后面：lb 用 toL 换算，单元外面是 -1，
  // part 记和它同一块的、原来名单里那一格的 lb）；不过半就整块留在原处（从名单里去掉）。
  // 名单里没有砖就什么都不动，原样返回 n
  const sMark = new Uint8Array(N), sBuf = new Int32Array(512), sAdd = [];
  W.snapUnits = function (lb, wis, fr, n, toL, part) {
    let any = false;
    for (let k = 0; k < n; k++) if (mat[wis[k]]) { any = true; break; }
    if (!any) return n;
    const g = new Map();
    for (let k = 0; k < n; k++) {
      const i = wis[k];
      if (!mat[i]) continue;
      sMark[i] = 1;
      const key = W.unitKey(i);
      let e = g.get(key);
      if (!e) g.set(key, (e = { s: 0, k0: k, take: false }));
      e.s += fr[k];
    }
    sAdd.length = 0;
    for (const e of g.values()) {
      const tot = W.unitVox(wis[e.k0], sBuf);
      e.take = e.s >= 0.5 * Math.max(tot, 1);
      if (e.take) for (let q = 0; q < tot; q++) { const j = sBuf[q]; if (!sMark[j]) { sMark[j] = 1; sAdd.push(j, lb[e.k0]); } }
    }
    let m = 0;
    for (let k = 0; k < n; k++) {
      const i = wis[k];
      if (mat[i]) {
        sMark[i] = 0;
        if (!g.get(W.unitKey(i)).take) continue;
        fr[k] = 1;
      }
      lb[m] = lb[k]; wis[m] = i; fr[m] = fr[k];
      if (part) part[m] = -1;
      m++;
    }
    for (let q = 0; q < sAdd.length; q += 2) {
      const j = sAdd[q];
      sMark[j] = 0;
      if (m >= lb.length) continue;
      lb[m] = toL(j); wis[m] = j; fr[m] = 1;
      if (part) part[m] = sAdd[q + 1];
      m++;
    }
    W.snapped = (W.snapped || 0) + 1;
    return m;
  };

  // 把一块砖按给定的形状（各格的绝对坐标）放进网格：先找一处不和东西重叠的位置（往上抬一点、往旁边挪一点），
  // 再往下落到有东西托着为止（实心的、或者一堆散土都算托着）。原来在那几格里的散土撒回它上面，总量不变。
  // 落定的砖记一个新的 tid，灰缝记 255（散砖没有缝）
  const PC = [];
  for (let dy = 0; dy <= 4; dy++)
    for (let dz = -4; dz <= 4; dz++)
      for (let dx = -4; dx <= 4; dx++) if (dx * dx + dz * dz <= 16) PC.push([dx, dy, dz, dx * dx + dz * dz + 0.6 * dy * dy]);
  PC.sort((a, b) => a[3] - b[3]);
  const pspill = [];
  let pbot = new Uint8Array(64);
  const SLIDE = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [2, -2], [-2, 2], [-2, -2]];
  W.placeUnit = function (px, py, pz, dd, wt, bn, n, m) {
    if (!n) return 0;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let k = 0; k < n; k++) {
      if (px[k] < x0) x0 = px[k]; if (px[k] > x1) x1 = px[k];
      if (pz[k] < z0) z0 = pz[k]; if (pz[k] > z1) z1 = pz[k];
      if (py[k] < y0) y0 = py[k]; if (py[k] > y1) y1 = py[k];
    }
    // 挪进场地里
    let sx = x0 < 2 ? 2 - x0 : x1 > NX - 3 ? NX - 3 - x1 : 0, sz = z0 < 2 ? 2 - z0 : z1 > NZ - 3 ? NZ - 3 - z1 : 0, sy = y0 < GY ? GY - y0 : 0;
    if (y1 + sy > NY - 3) sy = NY - 3 - y1;
    const busy = (ox, oy, oz) => {
      for (let k = 0; k < n; k++) {
        const x = px[k] + ox, y = py[k] + oy, z = pz[k] + oz;
        if (x < 1 || x > NX - 2 || z < 1 || z > NZ - 2 || y < GY || y > NY - 2) return true;
        if (den[x + NX * (y + NY * z)] >= 0.5) return true;
      }
      return false;
    };
    let fx = 0, fy = 0, fz = 0, ok = false;
    for (const c of PC) if (!busy(sx + c[0], sy + c[1], sz + c[2])) { fx = sx + c[0]; fy = sy + c[1]; fz = sz + c[2]; ok = true; break; }
    if (!ok) {
      fx = sx; fz = sz;
      for (fy = sy + 5; fy < NY; fy++) if (!busy(fx, fy, fz)) { ok = true; break; }
      if (!ok) return 0;
    }
    // 往下落：每一列最底下那一格的下面都空着才落
    if (pbot.length < n) pbot = new Uint8Array(n * 2);
    for (let k = 0; k < n; k++) {
      pbot[k] = 1;
      for (let q = 0; q < n; q++) if (px[q] === px[k] && pz[q] === pz[k] && py[q] === py[k] - 1) { pbot[k] = 0; break; }
    }
    const drop = (ox, oy, oz) => {
      for (let it = 0; it < NY; it++) {
        let free = true;
        for (let k = 0; k < n; k++) {
          if (!pbot[k]) continue;
          const y = py[k] + oy - 1;
          if (y < GY || den[px[k] + ox + NX * (y + NY * (pz[k] + oz))] >= 0.5) { free = false; break; }
        }
        if (!free) break;
        oy--;
      }
      return oy;
    };
    fy = drop(fx, fy, fz);
    // 落在别的散砖上的：往旁边滑下去（砖堆摊开，不会一块摞一块垒成柱子）
    for (let it = 0; it < 6; it++) {
      let onRub = false;
      for (let k = 0; k < n && !onRub; k++) {
        if (!pbot[k]) continue;
        const j = px[k] + fx + NX * (py[k] + fy - 1 + NY * (pz[k] + fz));
        if (py[k] + fy - 1 >= GY && mat[j] && tid[j]) onRub = true;
      }
      if (!onRub) break;
      let best = 0, bx = 0, bz = 0, by = fy;
      for (const d of SLIDE) {
        const nx = fx + d[0], nz = fz + d[1];
        if (busy(nx, fy, nz)) continue;
        const ny = drop(nx, fy, nz);
        if (fy - ny > best) { best = fy - ny; bx = nx; bz = nz; by = ny; }
      }
      if (best < 1) break;
      fx = bx; fz = bz; fy = by;
    }
    const id = W.newUid();
    pspill.length = 0;
    let bx0 = 1e9, by0 = 1e9, bz0 = 1e9, bx1 = -1, by1 = -1, bz1 = -1, put = 0;
    for (let k = 0; k < n; k++) {
      const x = px[k] + fx, y = py[k] + fy, z = pz[k] + fz, i = x + NX * (y + NY * z);
      if (den[i] > 0.002) pspill.push(x, y, z, den[i], wet[i], burn[i]);
      den[i] = dd[k]; loose[i] = 0; mat[i] = m; tid[i] = id; mort[i] = W.MORT_LOOSE; age[i] = 0;
      wet[i] = wt[k] / 255; wetShow[i] = wt[k]; burn[i] = bn[k] / 255; timber[i] = 0; soot[i] = 0; fresh[i] = 0; temp[i] = 0;
      touch(x, y, z);
      put += dd[k];
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
      if (z < bz0) bz0 = z; if (z > bz1) bz1 = z;
    }
    growBox(D1, bx0, by0, bz0, bx1, by1, bz1);
    for (let k = 0; k < pspill.length; k += 6) W.deposit(pspill[k] + 0.5, pspill[k + 1] + 1.5, pspill[k + 2] + 0.5, pspill[k + 3], pspill[k + 4], pspill[k + 5], 0);
    W.fallenAny = true;
    if (A.structure && A.structure.conn) A.structure.conn.dirty = true;
    return put;
  };

  // ---------- 民居：四面夯土墙（两山砌到屋面底），抬梁式木构架，椽子上直接铺瓦（硬山顶，冷摊瓦；瓦是 tiles.js 里的实体，不在体素里） ----------
  function buildHouse() {
    const vn = A.vnoise, TB = W.TIMBER, H = HS, RF = W.roof, under = RF.under, cs = RF.cos;
    const cx = 0.5 * (H.X0 + H.X1), cz = 0.5 * (H.Z0 + H.Z1), hxo = 0.5 * (H.X1 - H.X0), hzo = 0.5 * (H.Z1 - H.Z0);
    const zin = cz + hzo - H.TH; // 前墙里皮
    const dcx = 0.5 * (H.DX0 + H.DX1), vcx = 0.5 * (H.VX0 + H.VX1);
    // 屋架各构件的高度（世界 y）：椽子底面在屋面底下 RD/cos；檩顶咬进椽底 0.6 格；五架梁顶咬进檐檩底 0.6 格；柱顶、瓜柱两头同样咬进 0.6 格
    const rafB = (z) => under(z) - H.RD / cs;
    const lyc = H.LZ.map((z) => rafB(z) + 0.6 - H.LRR); // 各檩中心
    const tby = lyc[0] - H.LRR + 0.6 - H.TBR; // 五架梁中心（梁头托着前后檐檩）
    const ptop = tby - H.TBR + 0.6; // 柱顶
    const sy0 = tby + H.TBR - 0.6; // 瓜柱脚
    const ytop = Math.ceil(RF.ridge.y + 3);
    const rhw = 0.5 * H.RW;
    for (let z = Math.min(H.Z0, H.SZ0) - 6; z < H.SZ1 + 2; z++) {
      for (let y = GY; y < ytop; y++) {
        for (let x = H.X0 - 6; x < H.X1 + 6; x++) {
          const px = x + 0.5, py = y + 0.5, pz = z + 0.5;
          const yr = py - GY, hrel = A.clamp(yr / H.WH, 0, 1);
          const ax = px - cx, az = pz - cz, aax = Math.abs(ax), aaz = Math.abs(az);
          const fx = ax > 0 ? 1 : 0, fz = az > 0 ? 3 : 2; // 四个墙面各有各的起伏
          const lf = (yr / 3) % 1;
          // ---- 夯土墙：外皮有收分、起伏和墙脚的溅蚀；里皮比较平
          const com = 0.1 * (1 - Math.abs(lf - 0.5) * 2) - H.BAT * hrel;
          const splash = 1.1 * A.smooth(11, 1, yr);
          const ox = hxo + com + (vn(pz * 0.045, py * 0.07, fx * 10.3 + 1.7) - 0.5) * 1.3 + (vn(pz * 0.23, py * 0.31, fx * 3.7 + 5) - 0.5) * 0.55 -
            splash * (0.35 + vn(pz * 0.07, 2.2, fx * 6.1 + 0.4));
          const oz = hzo + com + (vn(px * 0.045, py * 0.07, fz * 10.3 + 1.7) - 0.5) * 1.3 + (vn(px * 0.23, py * 0.31, fz * 3.7 + 5) - 0.5) * 0.55 -
            splash * (0.35 + vn(px * 0.07, 2.2, fz * 6.1 + 0.4));
          const ix = hxo - H.TH + (vn(pz * 0.06, py * 0.08, fx * 7.7 + 20) - 0.5) * 0.7;
          const iz = hzo - H.TH + (vn(px * 0.06, py * 0.08, fz * 7.7 + 20) - 0.5) * 0.7;
          const ux = aax - ox + 2.2, uz = aaz - oz + 2.2; // 外轮廓的四个墙角抹圆
          const dO = Math.hypot(ux > 0 ? ux : 0, uz > 0 ? uz : 0) + Math.min(Math.max(ux, uz), 0) - 2.2;
          const dI = Math.max(aax - ix, aaz - iz);
          // 墙顶：檐墙顶顺着坡，山墙砌成山尖；两根椽子之间按仰瓦的弧往下让一点（W.roof.seat），瓦搁在椽子上，不扎进墙里
          let sd = Math.max(dO, -dI, py - RF.seat(px, pz));
          if (az > 0 && pz > zin - 3) {
            // 门洞、窗洞（都在前墙上）
            sd = Math.max(sd, -Math.max(H.DX0 - px, px - H.DX1, py - (GY + H.DH)));
            sd = Math.max(sd, -Math.max(H.VX0 - px, px - H.VX1, GY + H.VY0 - py, py - (GY + H.VY1)));
          }
          // 栓孔（版筑时穿墙木杆留下的孔），只在外皮上看得见
          for (let r = 0; r < 2; r++) {
            const hy = GY + 19.5 + r * 18;
            if (aaz > oz - 5.5 && aax < hxo - 10) {
              const hx = Math.round((px - 14) / 22) * 22 + 14;
              if (!(az > 0 && (Math.abs(hx - dcx) < 21 || Math.abs(hx - vcx) < 21))) sd = Math.max(sd, -(Math.hypot(px - hx, py - hy) - 1.15));
            }
            if (aax > ox - 5.5 && aaz < hzo - 10) {
              const hz = Math.round((pz - 12) / 22) * 22 + 12;
              sd = Math.max(sd, -(Math.hypot(pz - hz, py - hy) - 1.15));
            }
          }
          const dE = A.clamp(0.5 - sd, 0, 1);
          // ---- 木头：过梁、柱、五架梁、瓜柱、檩、椽
          let dT = 0, tb = 0, tc = 0;
          const wood = (d, code) => { const v = A.clamp(0.5 - d, 0, 1); if (v > dT) { dT = v; tc = code; if (d < 0.3) tb = code; } };
          if (az > 0) {
            // 过梁：门、窗上各三根并排的原木，外侧两根略微露出墙面
            const zc = zin + 0.5 * (H.TH - H.BAT * hrel);
            for (let o = 0; o < 2; o++) {
              const l0 = (o ? H.VX0 : H.DX0) - H.LBEAR, l1 = (o ? H.VX1 : H.DX1) + H.LBEAR, lyc = GY + (o ? H.VY1 : H.DH) + H.LR;
              if (px < l0 - 1 || px > l1 + 1 || Math.abs(py - lyc) > H.LR + 1) continue;
              for (let j = -1; j <= 1; j++) wood(Math.hypot(px - A.clamp(px, l0, l1), py - lyc, pz - (zc + j * 4.2)) - H.LR, TB.lintel);
            }
          }
          // 屋架三榀：柱、五架梁（沿 z）、瓜柱（立在梁上，托两根金檩和脊檩）
          if (py < sy0 + 20) {
            for (let a = 0; a < 3; a++) {
              const dxp = px - H.PX[a];
              if (Math.abs(dxp) > H.TBR + 1) continue;
              if (py < ptop + 1) for (let b = 0; b < 2; b++) wood(Math.max(Math.hypot(dxp, pz - H.PZ[b]) - H.PR, py - ptop), TB.post);
              wood(Math.max(Math.hypot(dxp, py - tby) - H.TBR, H.TBZ0 - pz, pz - H.TBZ1), TB.tie);
              for (let b = 1; b < 4; b++) wood(Math.max(Math.hypot(dxp, pz - H.LZ[b]) - H.SR, sy0 - py, py - (lyc[b] - H.LRR + 0.6)), TB.strut);
            }
          }
          // 檩：沿 x，两头插进山墙
          for (let b = 0; b < 5; b++) wood(Math.max(Math.hypot(py - lyc[b], pz - H.LZ[b]) - H.LRR, H.LX0 - px, px - H.LX1), TB.purlin);
          {
            // 椽：方椽，前坡的从屋脊往前到前檐头，后坡的往后到后檐头；在屋脊处各退 RGAP，两坡的椽子不碰在一起
            const rk = A.clamp(Math.round((px - H.RX0) / H.RDX), 0, H.RN - 1), rx = rk * H.RDX + H.RX0;
            const ry = (py - under(pz)) * cs; // 离椽子顶面的法向距离（竖直距离乘 cos），椽子占 [-RD, 0]
            let dr = Math.max(Math.abs(px - rx) - rhw, ry, -H.RD - ry);
            // 最外两根埋在山墙顶里的那一段只留里半边（见 W.roof 的 edgeCut）
            if (pz > H.Z0 && pz < H.Z1) { if (rk === 0) dr = Math.max(dr, rx - px); else if (rk === H.RN - 1) dr = Math.max(dr, px - rx); }
            wood(Math.max(dr, H.ZR + H.RGAP - pz, pz - H.RZ1), TB.rafter);
            wood(Math.max(dr, H.RZ0 - pz, pz - (H.ZR - H.RGAP)), TB.rafter);
          }
          const i = x + NX * (y + NY * z);
          den[i] = dE > dT ? dE : dT;
          if (dT > 0 && (tb || dT > dE)) timber[i] = tb || tc; // 露在外面的木头，连边上那圈半透明的体素也算木头
          // 硬度：夯层上实下虚 + 每层随机 + 团块
          const li = Math.floor(yr / 3);
          let h = (0.82 + 0.42 * A.ihash(li, 7, 13)) * (0.7 + 0.6 * lf);
          h *= 0.72 + 0.56 * vn(px * 0.17, py * 0.17, pz * 0.17);
          hard[i] = A.clamp(Math.round(h * 128), 24, 255);
        }
      }
    }
    // 墙顶（檐口那一圈以上）外皮起伏留下的那层半透明的边：周围 26 格里没有一格实心的土，就是悬着的一片薄皮。
    // 以前上面有草泥连着，现在瓦直接搁在椽子上，这片薄皮一开局就会被当成"脱开了"掉下来，干脆不留
    for (let z = Math.min(H.Z0, H.SZ0) - 6; z < H.SZ1 + 2; z++)
      for (let y = Math.max(GY + 1, GY + H.WH - 4); y < ytop - 1; y++)
        for (let x = H.X0 - 6; x < H.X1 + 6; x++) {
          const i = x + NX * (y + NY * z);
          if (timber[i] || den[i] <= 0 || den[i] >= 0.5) continue;
          let solid = false;
          for (let dz = -1; dz <= 1 && !solid; dz++)
            for (let dy = -1; dy <= 1 && !solid; dy++)
              for (let dx = -1; dx <= 1; dx++) { const j = i + dx + NX * (dy + NY * dz); if (!timber[j] && den[j] >= 0.5) { solid = true; break; } }
          if (!solid) den[i] = 0;
        }
    if (BRICK_ON) layBricks();
    if (TILE_ON) layTiles();
  }

  // 铺瓦：瓦铺的范围里、底下那一格是实心草泥的，把屋面最上面那半格泥换成一整格瓦（瓦面比泥面高出小半格）
  function layTiles() {
    for (let z = TL.z0; z < TL.z1; z++)
      for (let x = TL.x0; x < TL.x1; x++) {
        const i = x + NX * (TY + NY * z), b = i - SY;
        if (den[b] < 0.5 || timber[b] || timber[i] || mat[b]) continue;
        den[i] = 1; mat[i] = 2; loose[i] = 0; hard[i] = 128; tid[i] = 0;
      }
  }

  // 砌砖：砖基、砖垛的范围里整格换成砖（面是平的，没有夯土墙皮的起伏、收分和墙脚的溅蚀凹），
  // 夯土墙皮鼓出砖面的那一点、墙里皮鼓进屋里的那一点削掉
  function layBricks() {
    const H = HS, B = H.brick, o = _bo, J = B.jamb;
    const ytop = GY + Math.max(B.plinth, J ? H.DH : 0, J ? H.VY1 : 0);
    const inJambX = (x, yr) => J && ((yr < H.DH && ((x >= H.DX0 - J && x < H.DX0) || (x >= H.DX1 && x < H.DX1 + J))) ||
      (yr >= H.VY0 && yr < H.VY1 && ((x >= H.VX0 - J && x < H.VX0) || (x >= H.VX1 && x < H.VX1 + J))));
    for (let z = H.Z0 - 6; z < H.Z1 + 6; z++)
      for (let y = GY; y < ytop; y++)
        for (let x = H.X0 - 6; x < H.X1 + 6; x++) {
          const i = x + NX * (y + NY * z), yr = y - GY;
          if (timber[i]) continue;
          if (brickBox(x, y, z, o) >= 0 && z < jambFace(yr)) {
            den[i] = 1; mat[i] = 1; loose[i] = 0; hard[i] = 128; tid[i] = 0;
          } else if (yr < B.plinth || (inJambX(x, yr) && z > H.Z1 - H.TH - 3 && z < H.Z1 + 4)) den[i] = 0;
        }
  }

  W.reset = function () {
    den.fill(0); wet.fill(0); burn.fill(0); temp.fill(0);
    loose.fill(0); timber.fill(0); hard.fill(128); tid.fill(0);
    mat.fill(0); age.fill(0); mort.fill(0); mortWas.fill(0); W.popQ.length = 0; W.stripQ.length = 0;
    tidN = 0; uidN = 0; W.fallenAny = false; W.crustAny = false; W.tileCand.clear();
    for (let z = 0; z < NZ; z++)
      for (let y = 0; y < GY; y++) den.fill(1, NX * (y + NY * z), NX * (y + NY * z) + NX);
    if (W.scene.name === 'house') buildHouse();
    else { buildWall(); if (W.scene.name === 'wallT') transposeWall(); }
    qh = qt = qn = 0;
    inQ.fill(0);
    for (let cz = 0; cz < CNZ; cz++)
      for (let cy = 0; cy < CNY; cy++)
        for (let cx = 0; cx < CNX; cx++) coarse[cx + CNX * (cy + CNY * cz)] = calcCoarse(cx, cy, cz);
    W.coarseDirty = true;
    growBox(D0, 0, 0, 0, NX - 1, NY - 1, NZ - 1);
    growBox(D1, 0, 0, 0, NX - 1, NY - 1, NZ - 1);
    W.syncRef();
  };

  // ---------- 原始墙面快照 ----------
  // 卡通画风靠它判断"这里被蚀掉了多少"：
  //   r = 开局时的密度（和 vol0 走同样的 8 位量化，没动过的表面两者逐位相同，所以不到 0.1 体素的擦伤也分得出来）
  //   g = 到原始表面的深度 / 16 体素（只在深处用）
  const rest = (W.rest = new Uint8ClampedArray(N * 2));
  let restDepth = null;
  W.restDirty = false;
  W.captureRest = function () {
    if (!restDepth) {
      const d = (restDepth = new Float32Array(N));
      for (let i = 0; i < N; i++) d[i] = den[i] > 0.999 ? 1e3 : den[i] - 0.5;
      const off = [], wt = [];
      for (let dz = -1; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const o = dx + SY * dy + SZ * dz;
            if (o < 0) { off.push(o); wt.push(Math.hypot(dx, dy, dz)); }
          }
      // 两遍 chamfer：实心体素的深度从表层那一圈往里传
      for (let pass = 0; pass < 2; pass++) {
        const sg = pass ? -1 : 1;
        for (let n = 0; n < N; n++) {
          const i = pass ? N - 1 - n : n;
          if (d[i] < 0.75) continue;
          const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
          if (x === 0 || x === NX - 1 || y === 0 || y === NY - 1 || z === 0 || z === NZ - 1) continue;
          let m = d[i];
          for (let k = 0; k < 13; k++) { const v = d[i + sg * off[k]] + wt[k]; if (v < m) m = v; }
          d[i] = m;
        }
      }
    }
    W.syncRef(); // 开场那点零碎的落土不算"新露出来的"
    const d = restDepth;
    for (let i = 0, o = 0; i < N; i++, o += 2) {
      rest[o] = den[i] * 255;
      rest[o + 1] = d[i] > 0 ? d[i] * (255 / 16) : 0;
    }
    W.restDirty = true;
  };

  // ---------- 粗网格（空域跳过） ----------
  function calcCoarse(cx, cy, cz) {
    const x0 = Math.max(cx * CS - 1, 0), x1 = Math.min(cx * CS + CS, NX - 1);
    const y0 = Math.max(cy * CS - 1, GY), y1 = Math.min(cy * CS + CS, NY - 1);
    const z0 = Math.max(cz * CS - 1, 0), z1 = Math.min(cz * CS + CS, NZ - 1);
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++) {
        let i = x0 + NX * (y + NY * z);
        for (let x = x0; x <= x1; x++, i++) if (den[i] > 0.02) return 255;
      }
    return 0;
  }
  W.updateCoarse = function (b) {
    if (b.x1 < b.x0) return;
    const cx0 = Math.max(((b.x0 - 1) / CS) | 0, 0), cx1 = Math.min(((b.x1 + 1) / CS) | 0, CNX - 1);
    const cy0 = Math.max(((b.y0 - 1) / CS) | 0, 0), cy1 = Math.min(((b.y1 + 1) / CS) | 0, CNY - 1);
    const cz0 = Math.max(((b.z0 - 1) / CS) | 0, 0), cz1 = Math.min(((b.z1 + 1) / CS) | 0, CNZ - 1);
    for (let cz = cz0; cz <= cz1; cz++)
      for (let cy = cy0; cy <= cy1; cy++)
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cx + CNX * (cy + CNY * cz), v = calcCoarse(cx, cy, cz);
          if (coarse[k] !== v) { coarse[k] = v; W.coarseDirty = true; }
        }
  };

  // ---------- 采样 ----------
  W.sample = function (x, y, z) {
    let fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
    if (fx < 0) fx = 0; else if (fx > NX - 1.001) fx = NX - 1.001;
    if (fy < 0) fy = 0; else if (fy > NY - 1.001) fy = NY - 1.001;
    if (fz < 0) fz = 0; else if (fz > NZ - 1.001) fz = NZ - 1.001;
    const x0 = fx | 0, y0 = fy | 0, z0 = fz | 0;
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const i = x0 + NX * (y0 + NY * z0);
    const a = den[i] + (den[i + 1] - den[i]) * tx;
    const b = den[i + SY] + (den[i + SY + 1] - den[i + SY]) * tx;
    const c = den[i + SZ] + (den[i + SZ + 1] - den[i + SZ]) * tx;
    const d = den[i + SZ + SY] + (den[i + SZ + SY + 1] - den[i + SZ + SY]) * tx;
    const ab = a + (b - a) * ty, cd = c + (d - c) * ty;
    return ab + (cd - ab) * tz;
  };

  // 返回密度，梯度写入 g[0..2]
  W.sampleGrad = function (x, y, z, g) {
    let fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
    if (fx < 0) fx = 0; else if (fx > NX - 1.001) fx = NX - 1.001;
    if (fy < 0) fy = 0; else if (fy > NY - 1.001) fy = NY - 1.001;
    if (fz < 0) fz = 0; else if (fz > NZ - 1.001) fz = NZ - 1.001;
    const x0 = fx | 0, y0 = fy | 0, z0 = fz | 0;
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const i = x0 + NX * (y0 + NY * z0);
    const v000 = den[i], v100 = den[i + 1], v010 = den[i + SY], v110 = den[i + SY + 1];
    const v001 = den[i + SZ], v101 = den[i + SZ + 1], v011 = den[i + SZ + SY], v111 = den[i + SZ + SY + 1];
    const a = v000 + (v100 - v000) * tx, b = v010 + (v110 - v010) * tx;
    const c = v001 + (v101 - v001) * tx, d = v011 + (v111 - v011) * tx;
    const ab = a + (b - a) * ty, cd = c + (d - c) * ty;
    const uy = 1 - ty, uz = 1 - tz;
    g[0] = (v100 - v000) * uy * uz + (v110 - v010) * ty * uz + (v101 - v001) * uy * tz + (v111 - v011) * ty * tz;
    g[1] = (b - a) * uz + (d - c) * tz;
    g[2] = cd - ab;
    return ab + (cd - ab) * tz;
  };

  // 射线求交（与着色器同一套等值面），out = {x,y,z,nx,ny,nz,t,ground}
  const _g = [0, 0, 0];
  W.raycast = function (ox, oy, oz, dx, dy, dz, tmax, out) {
    const ix = 1 / (Math.abs(dx) < 1e-6 ? 1e-6 : dx);
    const iy = 1 / (Math.abs(dy) < 1e-6 ? 1e-6 : dy);
    const iz = 1 / (Math.abs(dz) < 1e-6 ? 1e-6 : dz);
    let ta = (0 - ox) * ix, tb = (NX - ox) * ix;
    let t0 = Math.min(ta, tb), t1 = Math.max(ta, tb);
    ta = (GY - oy) * iy; tb = (NY - oy) * iy;
    t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
    ta = (0 - oz) * iz; tb = (NZ - oz) * iz;
    t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
    t0 = Math.max(t0, 0); t1 = Math.min(t1, tmax);
    if (t1 > t0) {
      let t = t0 + 0.01, prev = t;
      for (let it = 0; it < 3000 && t < t1; it++) {
        const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
        let cx = (px / CS) | 0, cy = (py / CS) | 0, cz = (pz / CS) | 0;
        if (cx < 0) cx = 0; else if (cx >= CNX) cx = CNX - 1;
        if (cy < 0) cy = 0; else if (cy >= CNY) cy = CNY - 1;
        if (cz < 0) cz = 0; else if (cz >= CNZ) cz = CNZ - 1;
        if (!coarse[cx + CNX * (cy + CNY * cz)]) {
          const bx = ((dx > 0 ? cx + 1 : cx) * CS - px) * ix;
          const by = ((dy > 0 ? cy + 1 : cy) * CS - py) * iy;
          const bz = ((dz > 0 ? cz + 1 : cz) * CS - pz) * iz;
          t += Math.max(Math.min(bx, by, bz), 0) + 0.02;
          prev = t;
          continue;
        }
        const d = W.sample(px, py, pz);
        if (d > 0.5) {
          let a = prev, b = t;
          for (let k = 0; k < 6; k++) {
            const m = 0.5 * (a + b);
            if (W.sample(ox + dx * m, oy + dy * m, oz + dz * m) > 0.5) b = m; else a = m;
          }
          out.t = b;
          out.x = ox + dx * b; out.y = oy + dy * b; out.z = oz + dz * b;
          W.sampleGrad(out.x, out.y, out.z, _g);
          const l = Math.hypot(_g[0], _g[1], _g[2]);
          if (l > 1e-5) { out.nx = -_g[0] / l; out.ny = -_g[1] / l; out.nz = -_g[2] / l; }
          else { out.nx = -dx; out.ny = -dy; out.nz = -dz; }
          out.ground = out.y < GY + 0.3 && out.ny > 0.9;
          return true;
        }
        prev = t;
        t += d > 0.08 ? 0.3 : 0.6;
      }
    }
    if (dy < -1e-5) {
      const tg = (GY - oy) / dy;
      if (tg > 0 && tg < tmax) {
        const gx = ox + dx * tg, gz = oz + dz * tg;
        if (gx > 1 && gx < NX - 1 && gz > 1 && gz < NZ - 1) {
          out.t = tg; out.x = gx; out.y = GY; out.z = gz;
          out.nx = 0; out.ny = 1; out.nz = 0; out.ground = true;
          return true;
        }
      }
    }
    return false;
  };

  // ---------- 松散土：堆积与休止角 ----------
  const QCAP = 1 << 21, QM = QCAP - 1;
  const q = new Int32Array(QCAP);
  const inQ = new Uint8Array(N);
  let qh = 0, qt = 0, qn = 0;
  function activate(i) {
    if (inQ[i] || loose[i] === 0 || den[i] < 0.004 || qn >= QCAP - 1) return;
    inQ[i] = 1;
    q[qt] = i;
    qt = (qt + 1) & QM;
    qn++;
  }
  W.activate = activate;
  W.looseActive = () => qn;

  function moveLoose(src, dst, m) {
    const dd = den[dst], nd = dd + m;
    const la = (dd * loose[dst]) / 255 + m;
    wet[dst] = (wet[dst] * dd + wet[src] * m) / nd;
    wetShow[dst] = wet[dst] * 255; // 流过来的泥本来就是湿的
    burn[dst] = (burn[dst] * dd + burn[src] * m) / nd;
    if (soot[dst]) soot[dst] = (soot[dst] * dd) / nd; // 烟熏不跟着散土走：盖上来的是干净土
    den[dst] = nd;
    loose[dst] = Math.min(255, Math.round((255 * la) / nd));
    if (loose[dst] > 127) { timber[dst] = 0; if (mat[dst]) { mat[dst] = 0; mort[dst] = 0; } } // 大半是散土了，就不再算木头、砖
    const ds = den[src], ns = ds - m;
    if (ns < 0.004) {
      den[src] = 0; loose[src] = 0; wet[src] = 0; burn[src] = 0; timber[src] = 0; soot[src] = 0;
      if (mat[src]) { mat[src] = 0; mort[src] = 0; }
    } else {
      const ls = (ds * loose[src]) / 255 - m;
      den[src] = ns;
      loose[src] = ls <= 0 ? 0 : Math.min(255, Math.round((255 * ls) / ns));
    }
  }

  const DXo = [1, -1, 0, 0], DZo = [0, 0, 1, -1];
  function relax(i) {
    let la = (den[i] * loose[i]) / 255;
    if (la < 0.004) return;
    const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
    // 最顶上那一格（W.CEIL 往下一格）的土不往旁边摊，也不叫醒上面：网格只有 80 格高时就是这样
    // （当时越界读到了下一片的地面），单墙基线靠它
    const flat = y + 1 < W.CEIL;
    let moved = false;
    if (y > GY) {
      const b = i - SY, room = 1 - den[b];
      if (room > 0.004) {
        const m = la < room ? la : room;
        moveLoose(i, b, m);
        la -= m;
        moved = true;
        touch(x, y - 1, z);
        activate(b);
      }
    }
    if (la > 0.004) {
      const rep = wet[i] > 0.55 ? 0.1 : 0.62; // 泥浆摊得开，干土堆得陡
      const topAir = !flat || den[i + SY] < 0.05;
      const r0 = (Math.random() * 4) | 0;
      for (let k = 0; k < 4 && la > 0.004; k++) {
        const dir = (r0 + k) & 3;
        const nx = x + DXo[dir], nz = z + DZo[dir];
        if (nx < 1 || nx >= NX - 1 || nz < 1 || nz >= NZ - 1) continue;
        const l = i + DXo[dir] + DZo[dir] * SZ;
        const dl = den[l];
        if (y > GY && dl < 0.25) {
          const ld = l - SY, room = 1 - den[ld];
          if (room > 0.25) {
            const m = Math.min(la, room) * 0.8;
            moveLoose(i, ld, m);
            la -= m;
            moved = true;
            touch(nx, y - 1, nz);
            activate(ld);
            continue;
          }
        }
        if (topAir && flat && den[l + SY] < 0.05) {
          const sup = y === GY || den[l - SY] > 0.75;
          const diff = den[i] - dl - rep;
          if (sup && diff > 0.03) {
            const m = Math.min(la, diff * 0.5, 1 - dl);
            if (m > 0.004) {
              moveLoose(i, l, m);
              la -= m;
              moved = true;
              touch(nx, y, nz);
              activate(l);
            }
          }
        }
      }
    }
    if (moved) {
      touch(x, y, z);
      activate(i);
      if (flat) {
        const u = i + SY;
        activate(u);
        if (x > 0) activate(u - 1);
        if (x < NX - 1) activate(u + 1);
        if (z > 0) activate(u - SZ);
        if (z < NZ - 1) activate(u + SZ);
      }
      if (x > 0) activate(i - 1);
      if (x < NX - 1) activate(i + 1);
      if (z > 0) activate(i - SZ);
      if (z < NZ - 1) activate(i + SZ);
    }
  }

  W.stepLoose = function (budget) {
    let n = qn < budget ? qn : budget;
    while (n-- > 0) {
      const i = q[qh];
      qh = (qh + 1) & QM;
      qn--;
      inQ[i] = 0;
      relax(i);
    }
  };

  // 在 (x,y,z) 处撒下一份松散土：先落到下方支撑面，再向上填
  // （木头的标记不带进松散土：烧过的木头掉下来就当作一撮焦土）
  W.deposit = function (x, y, z, amt, wv, bv, tflag) {
    x |= 0; y |= 0; z |= 0;
    if (x < 1 || x >= NX - 1 || z < 1 || z >= NZ - 1) return;
    const CE = W.CEIL;
    if (y >= CE) y = CE - 1;
    if (y < GY) y = GY;
    let i = x + NX * (y + NY * z);
    while (y < CE - 1 && den[i] > 0.996) { y++; i += SY; }
    while (y > GY && den[i - SY] < 0.5) { y--; i -= SY; }
    while (amt > 0.002 && y < CE) {
      const d = den[i], room = 1 - d;
      if (room > 0.002) {
        const m = amt < room ? amt : room, nd = d + m;
        const la = (d * loose[i]) / 255 + m;
        wet[i] = (wet[i] * d + wv * m) / nd;
        wetShow[i] = wet[i] * 255;
        burn[i] = (burn[i] * d + bv * m) / nd;
        if (soot[i]) soot[i] = (soot[i] * d) / nd;
        den[i] = nd;
        loose[i] = Math.min(255, Math.round((255 * la) / nd));
        if (loose[i] > 127) { timber[i] = 0; if (mat[i]) { mat[i] = 0; mort[i] = 0; } }
        amt -= m;
        touch(x, y, z);
        activate(i);
      }
      y++;
      i += SY;
    }
  };

  // 清空一个体素
  W.clearVox = function (i) {
    den[i] = 0; loose[i] = 0; wet[i] = 0; burn[i] = 0; timber[i] = 0; soot[i] = 0;
    if (mat[i] || mort[i] || age[i]) {
      if (mat[i] === 1) mortWas[i] = mort[i];
      mat[i] = 0; mort[i] = 0; age[i] = 0;
      const x = i % NX, y = ((i / NX) | 0) % NY, z = (i / SZ) | 0;
      growBox(D1, x, y, z, x, y, z);
    }
  };

  // 挖掉之后，把周围可能失去支撑的松散土叫醒
  W.wakeAround = function (x, y, z) {
    if (y + 1 < W.CEIL) {
      const u = x + NX * (y + 1 + NY * z);
      activate(u);
      if (x > 0) activate(u - 1);
      if (x < NX - 1) activate(u + 1);
      if (z > 0) activate(u - SZ);
      if (z < NZ - 1) activate(u + SZ);
    }
  };

  W.totals = function () {
    let intact = 0, ls = 0;
    for (let z = 0; z < NZ; z++)
      for (let y = GY; y < NY; y++) {
        let i = NX * (y + NY * z);
        for (let x = 0; x < NX; x++, i++) {
          const d = den[i];
          if (d > 0) { const l = (d * loose[i]) / 255; ls += l; intact += d - l; }
        }
      }
    return { intact, loose: ls };
  };
})(window.A);
