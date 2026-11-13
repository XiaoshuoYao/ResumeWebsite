/** Tiny seeded helpers for drawing shapes the way a hand would — slightly off. */

function rng(seed: number) {
  let s = (seed * 9301 + 49297) % 233280;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280 - 0.5;
  };
}

const f = (n: number) => n.toFixed(1);

/** One continuous, slightly bowed outline that overshoots where it closes. */
export function roughRect(x: number, y: number, w: number, h: number, seed = 1, wobble = 2.4): string {
  const r = rng(seed);
  const j = () => r() * 2 * wobble;
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ].map(([cx, cy]) => [cx + j(), cy + j()]);

  // start a little way in from the top-left, end past it
  const start = [corners[0][0] + 6 + j(), corners[0][1] + j() * 0.5];
  let d = `M${f(start[0])} ${f(start[1])}`;
  const order = [1, 2, 3, 0];
  let prev = start;
  for (const i of order) {
    const to = corners[i];
    const mx = (prev[0] + to[0]) / 2 + j() * 1.4;
    const my = (prev[1] + to[1]) / 2 + j() * 1.4;
    d += `Q${f(mx)} ${f(my)} ${f(to[0])} ${f(to[1])}`;
    prev = to;
  }
  const over = [start[0] + 22 + j() * 3, start[1] - 1.5 + j()];
  d += `Q${f((prev[0] + over[0]) / 2)} ${f(prev[1] + j())} ${f(over[0])} ${f(over[1])}`;
  return d;
}

/** A pencil underline: a long shallow wave. */
export function roughLine(w: number, seed = 1, amp = 2.2): string {
  const r = rng(seed);
  const n = Math.max(2, Math.round(w / 90));
  let d = `M2 ${f(4 + r() * amp)}`;
  for (let i = 1; i <= n; i++) {
    const x = 2 + ((w - 4) * i) / n;
    const cx = 2 + ((w - 4) * (i - 0.5)) / n;
    d += `Q${f(cx)} ${f(4 + r() * amp * 2.2)} ${f(x)} ${f(4 + r() * amp)}`;
  }
  return d;
}
