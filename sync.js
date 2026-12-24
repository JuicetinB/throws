// Time mapping and series handling, the same rules as compare_gui.py (App.frame_of, _knots, _values). No page access here.
export const ABSOLUTE = new Set(["hip_facing", "shoulder_facing", "r_foot", "l_foot"]);   // measured from the sector

function knots(A, B, events) {
  const ka = [], kb = [];
  for (const e of [...events].sort((a, b) => (A.events[a] ?? 0) - (A.events[b] ?? 0))) {      // in a glide L_off comes before R_off
    if (e === "R_lift" || !(e in A.events) || !(e in B.events)) continue;   // R_lift has no fixed order against release
    const ta = A.events[e] / A.fps, tb = B.events[e] / B.fps;
    if (!ka.length || (ta > ka.at(-1) && tb > kb.at(-1))) { ka.push(ta); kb.push(tb); }
  }
  return [ka, kb];
}

// piecewise-linear through the knots, slope 1 outside them
function pw(x, xs, ys) {
  const n = xs.length;
  if (!n) return x;
  if (n === 1 || x < xs[0]) return x - xs[0] + ys[0];
  if (x > xs[n - 1]) return x - xs[n - 1] + ys[n - 1];
  let i = 1;
  while (i < n - 1 && x > xs[i]) i++;
  return ys[i - 1] + (x - xs[i - 1]) * (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]);
}

export class Sync {
  // mode: "phase" | "event" | "start"; off: extra frames for B
  constructor(A, B, events, mode, anchor, off) {
    Object.assign(this, { c: { A, B }, mode, off });
    [this.ka, this.kb] = knots(A, B, events);
    this.zero = {};
    for (const s of "AB") this.zero[s] = mode === "start" ? 0 : (this.c[s].events[anchor] ?? 0) / this.c[s].fps;
  }
  frame(s, m) {
    const c = this.c[s];
    if (s === "A") return (m + this.zero.A) * c.fps;
    const t = this.mode === "phase" ? pw(m + this.zero.A, this.ka, this.kb) : m + this.zero.B;
    return t * c.fps + this.off;
  }
  master(s, f) {
    const c = this.c[s];
    if (s === "A") return f / c.fps - this.zero.A;
    const t = (f - this.off) / c.fps;
    return this.mode === "phase" ? pw(t, this.kb, this.ka) - this.zero.A : t - this.zero.B;
  }
  // how fast clip s runs against the master clock at m (video seconds per second)
  rate(s, m) { return (this.frame(s, m + 0.005) - this.frame(s, m - 0.005)) / 0.01 / this.c[s].fps; }

  range(what) {
    const all = ["A", "B"].flatMap(s => [this.master(s, 0), this.master(s, this.c[s].n - 1)]);
    let lo = Math.min(...all), hi = Math.max(...all);
    const ev = ["A", "B"].flatMap(s => Object.values(this.c[s].events).map(f => this.master(s, f)));
    if (what === "throw" && ev.length) {
      lo = Math.max(lo, Math.min(...ev) - 0.5);
      hi = Math.min(hi, Math.max(...ev) + 0.4);
    }
    return [lo, hi];
  }
}

const mod = (a, n) => ((a % n) + n) % n;
export const wrap180 = a => mod(a + 180, 360) - 180;

// {v: numbers or null, unit}, or null when the source doesn't have it for this clip
export function values(clip, metric, source, { smooth, thr, mod360, raw = false }) {
  const e = clip.series[metric]?.[source];
  if (!e) return null;
  let v = e.v;
  if (smooth) {
    const at = i => e.v[Math.min(Math.max(i, 0), e.v.length - 1)];
    v = e.v.map((_, i) => {
      const w = [at(i - 1), at(i), at(i + 1)].filter(x => x !== null).sort((a, b) => a - b);
      return !w.length ? null : w.length === 2 ? (w[0] + w[1]) / 2 : w[w.length >> 1];
    });
  }
  const wrap = mod360 && ABSOLUTE.has(metric), shift = raw ? 0 : e.shift ?? 0;    // weight throw: shown from the back of the ring, drawn from the sector
  v = v.map((x, i) => x === null || !(e.c[i] >= thr) ? null : wrap ? mod(x + shift, 360) : x + shift);
  return { v, unit: e.unit };
}
