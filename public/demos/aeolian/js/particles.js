// 视觉粒子：雨丝、水花、扬尘、烟、火焰、火星、碎屑、蒸汽、风沙
(function (A) {
  'use strict';
  const W = A.world, GY = W.GY, G = A.cfg.G, TL = A.tiles;
  const MAXP = 18000;
  const P = (A.particles = { MAXP, count: 0 });
  const K = (P.K = { RAIN: 0, SPLASH: 1, DUST: 2, SMOKE: 3, FLAME: 4, EMBER: 5, CHIP: 6, STEAM: 7, WIND: 8, BCHIP: 9 }); // BCHIP：砖摔断崩出来的青灰碎屑

  const px = new Float32Array(MAXP), py = new Float32Array(MAXP), pz = new Float32Array(MAXP);
  const vx = new Float32Array(MAXP), vy = new Float32Array(MAXP), vz = new Float32Array(MAXP);
  const life = new Float32Array(MAXP), maxLife = new Float32Array(MAXP);
  const size = new Float32Array(MAXP), grow = new Float32Array(MAXP), seed = new Float32Array(MAXP);
  const kind = new Uint8Array(MAXP);
  P.buf = new Float32Array(MAXP * 12);

  P.spawn = function (k, x, y, z, ax, ay, az, lifeT, sz, gr) {
    let i;
    if (P.count >= MAXP) i = (Math.random() * MAXP) | 0; else i = P.count++;
    kind[i] = k;
    px[i] = x; py[i] = y; pz[i] = z;
    vx[i] = ax; vy[i] = ay; vz[i] = az;
    life[i] = 0; maxLife[i] = lifeT;
    size[i] = sz; grow[i] = gr || 0;
    seed[i] = Math.random();
  };

  const rnd = () => Math.random() - 0.5;
  P.dust = function (x, y, z, n, spread, speed, sz) {
    for (let k = 0; k < n; k++) {
      P.spawn(K.DUST, x + rnd() * spread, y + rnd() * spread * 0.6, z + rnd() * spread,
        rnd() * speed, Math.random() * speed * 0.6, rnd() * speed, 1.6 + Math.random() * 2.6, sz * (0.6 + Math.random() * 0.8), sz * 0.9);
    }
  };
  P.chips = function (x, y, z, n, bx, by, bz, speed) {
    for (let k = 0; k < n; k++) {
      P.spawn(K.CHIP, x + rnd(), y + rnd(), z + rnd(), bx + rnd() * speed, by + Math.random() * speed * 0.7, bz + rnd() * speed,
        1.2 + Math.random() * 1.6, 0.28 + Math.random() * 0.5, 0);
    }
  };
  // 砖断开时崩出来的小碎屑：比土块小、青灰色，(bx, by, bz) 是那一点的速度
  P.bchips = function (x, y, z, n, bx, by, bz, speed) {
    for (let k = 0; k < n; k++) {
      P.spawn(K.BCHIP, x + rnd() * 0.8, y + rnd() * 0.5, z + rnd() * 0.8, bx + rnd() * speed, by + Math.random() * speed * 0.6, bz + rnd() * speed,
        1.0 + Math.random() * 1.2, 0.14 + Math.random() * 0.22, 0);
    }
  };

  P.step = function (dt) {
    let n = P.count;
    for (let i = 0; i < n; ) {
      const l = (life[i] += dt);
      if (l >= maxLife[i]) {
        n--;
        if (i !== n) {
          kind[i] = kind[n]; px[i] = px[n]; py[i] = py[n]; pz[i] = pz[n];
          vx[i] = vx[n]; vy[i] = vy[n]; vz[i] = vz[n];
          life[i] = life[n]; maxLife[i] = maxLife[n]; size[i] = size[n]; grow[i] = grow[n]; seed[i] = seed[n];
        }
        continue;
      }
      switch (kind[i]) {
        case K.SPLASH:
          vy[i] -= G * dt;
          break;
        case K.DUST: {
          const d = 1 - Math.min(1, 1.6 * dt);
          vx[i] *= d; vy[i] = vy[i] * d + 1.5 * dt; vz[i] *= d;
          break;
        }
        case K.SMOKE: {
          const d = 1 - Math.min(1, 0.9 * dt);
          vx[i] = vx[i] * d + rnd() * 30 * dt; vz[i] = vz[i] * d + rnd() * 30 * dt;
          vy[i] += (34 - vy[i]) * Math.min(1, 1.5 * dt);
          break;
        }
        case K.FLAME:
          vx[i] += rnd() * 120 * dt; vz[i] += rnd() * 120 * dt;
          vx[i] *= 1 - Math.min(1, 3 * dt); vz[i] *= 1 - Math.min(1, 3 * dt);
          vy[i] += 34 * dt;
          break;
        case K.EMBER:
          vx[i] += rnd() * 220 * dt; vz[i] += rnd() * 220 * dt;
          vy[i] += (rnd() * 200 - 30) * dt;
          break;
        case K.CHIP:
        case K.BCHIP:
          vy[i] -= G * dt;
          if (py[i] < GY + 0.4 && vy[i] < 0) {
            py[i] = GY + 0.4;
            vy[i] = -vy[i] * 0.28; vx[i] *= 0.55; vz[i] *= 0.55;
            if (vy[i] < 10) { vy[i] = 0; vx[i] = 0; vz[i] = 0; if (maxLife[i] - l > 0.5) maxLife[i] = l + 0.5; }
          }
          break;
        case K.STEAM: {
          const d = 1 - Math.min(1, 1.4 * dt);
          vx[i] *= d; vz[i] *= d;
          vy[i] += (26 - vy[i]) * Math.min(1, 2 * dt);
          break;
        }
        case K.WIND:
          if (W.sample(px[i], py[i], pz[i]) > 0.4) maxLife[i] = l; // 撞上墙就没了，不穿墙
          break;
      }
      // 风线、溅起的水珠碰上铺着的瓦（实体瓦，不在体素里）也就没了，不穿过屋面
      if ((kind[i] === K.WIND || kind[i] === K.SPLASH) && TL.n && TL.segCover(px[i], py[i], pz[i], px[i] + vx[i] * dt, py[i] + vy[i] * dt, pz[i] + vz[i] * dt)) maxLife[i] = l;
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      size[i] += grow[i] * dt;
      i++;
    }
    P.count = n;
  };

  function fade(t, a, b) {
    const fi = t < a ? t / a : 1;
    const fo = t > b ? 1 - (t - b) / (1 - b) : 1;
    return fi * fo;
  }

  // 写入实例缓冲：pos+size | 预乘颜色 | 拉伸向量 + 形状
  P.fill = function () {
    const b = P.buf, n = P.count;
    for (let i = 0, o = 0; i < n; i++, o += 12) {
      const t = life[i] / maxLife[i], s = seed[i];
      let r = 0, g = 0, bl = 0, a = 0, sx = 0, sy = 0, sz = 0, shape = 0;
      switch (kind[i]) {
        case K.RAIN:
          a = 0.32; r = 0.8; g = 0.9; bl = 1.05; shape = 1;
          sx = vx[i] * 0.03; sy = vy[i] * 0.03; sz = vz[i] * 0.03;
          break;
        case K.SPLASH:
          a = 0.42 * (1 - t); r = 0.95; g = 1.0; bl = 1.1;
          break;
        case K.DUST:
          a = 0.085 * fade(t, 0.1, 0.45) * (0.6 + 0.8 * s); r = 1.22; g = 0.98; bl = 0.72;
          break;
        case K.SMOKE:
          a = 0.2 * fade(t, 0.15, 0.4); r = 0.09; g = 0.085; bl = 0.08;
          break;
        case K.FLAME: {
          // 叠加混合：重叠处烧成黄白的焰心，边缘和尾巴是橙红
          const f = fade(t, 0.1, 0.35) * (0.55 + 0.7 * s);
          r = 2.6 * f; g = (1.25 - 1.02 * t) * f; bl = (0.3 - 0.3 * Math.min(1, t * 2.5)) * f;
          a = 0;
          const vl = size[i] * 3.4 / (Math.hypot(vx[i], vy[i], vz[i]) + 1e-3);
          sx = vx[i] * vl; sy = vy[i] * vl; sz = vz[i] * vl;
          break;
        }
        case K.EMBER: {
          const f = 1 - t;
          r = 9 * f; g = 3 * f; bl = 0.4 * f; a = 0;
          break;
        }
        case K.CHIP:
          a = fade(t, 0.01, 0.8); r = 0.62 + 0.5 * s; g = 0.45 + 0.36 * s; bl = 0.27 + 0.2 * s; shape = 2;
          break;
        case K.BCHIP:
          a = fade(t, 0.01, 0.8); r = 0.33 + 0.25 * s; g = 0.37 + 0.27 * s; bl = 0.4 + 0.29 * s; shape = 2;
          break;
        case K.STEAM:
          a = 0.085 * fade(t, 0.15, 0.4); r = 1.7; g = 1.7; bl = 1.75;
          break;
        case K.WIND:
          a = 0.11 * fade(t, 0.2, 0.6); r = 1.35; g = 1.12; bl = 0.82; shape = 1;
          sx = vx[i] * 0.05; sy = vy[i] * 0.05; sz = vz[i] * 0.05;
          break;
      }
      b[o] = px[i]; b[o + 1] = py[i]; b[o + 2] = pz[i]; b[o + 3] = size[i];
      if (a > 0) { b[o + 4] = r * a; b[o + 5] = g * a; b[o + 6] = bl * a; b[o + 7] = a; }
      else { b[o + 4] = r; b[o + 5] = g; b[o + 6] = bl; b[o + 7] = 0; }
      b[o + 8] = sx; b[o + 9] = sy; b[o + 10] = sz; b[o + 11] = shape + 4 * kind[i];
    }
    return n;
  };

  P.clear = function () { P.count = 0; };
})(window.A);
