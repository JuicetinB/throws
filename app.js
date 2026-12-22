import { openSource } from "./data.js";
import { Sync, values, wrap180, ABSOLUTE } from "./sync.js";

const $ = q => document.querySelector(q);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

const EVENT = { R_off: ["R off", "Right foot leaves"], L_off: ["L off", "Left foot leaves"], R_TD: ["R down", "Right foot lands"],
  L_TD: ["L down", "Left foot lands"], R_lift: ["R lift", "Right foot lifts"], release: ["release", "Release"], R_rev: ["reverse", "Reverse lands"] };
const TYPE = { half: "half turn", standing: "standing throw", unclear: "type unclear" };
const GROUP = { mine: "My throws", reference: "Other athletes", session: "Session test" };
const BONES = [[5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [15, 19], [15, 17], [16, 22], [16, 20], [0, 5], [0, 6]];
const LEFT = new Set([5, 7, 9, 11, 13, 15, 17, 18, 19]);
const RING_R = 2.135 / 2, J = 23;

// ---------------------------------------------------------------- settings, remembered in this browser
const KEY = "throw-comparison";
const S = { a: null, b: null, metric: "separation", source: "SAM", mode: "phase", anchor: "release", range: "throw", speed: "0.25", thr: 3,
  skel: true, follow: true, smooth: true, mod: false, feet: true, hips: true, shoulders: true, trail: true, theme: null };
try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* start fresh */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* private window */ } };
const say = t => { $("#status").textContent = t; };

let src, index, sync = null, lo = 0, hi = 1, master = 0, off = 0, playing = false, last = 0;

// ---------------------------------------------------------------- a video pane
class Pane {
  constructor(side) {
    this.side = side;
    this.root = $(`.clip[data-side="${side}"]`);
    const q = s => this.root.querySelector(s);
    [this.select, this.box, this.video, this.canvas, this.info] = [q("select"), q(".pane"), q("video"), q("canvas"), q(".info")];
    [this.tagEv, this.offMsg] = [q(".ev"), q(".off")];
    this.clip = null; this.shown = 0; this.want = 0; this.view = [1, 0, 0]; this.load_no = 0;
    this.video.addEventListener("seeked", () => { this.asked = null; if (!this.video.requestVideoFrameCallback) this.shown = this.want; this.pump(); draw(); });
    this.watch();
    this.gestures();
    for (const b of this.root.querySelectorAll("[data-z]"))
      b.onclick = () => this.zoomAt(this.box.clientWidth / 2, this.box.clientHeight / 2, +b.dataset.z);
  }

  // The frame really on screen, so the skeleton never runs ahead of the picture.
  watch() {
    if (!this.video.requestVideoFrameCallback) return;
    const cb = (_, meta) => {
      if (this.clip) { this.shown = clamp(Math.round(meta.mediaTime * this.clip.fps), 0, this.clip.n - 1); draw(); }
      this.video.requestVideoFrameCallback(cb);
    };
    this.video.requestVideoFrameCallback(cb);
  }

  async load(id) {
    const no = ++this.load_no;
    say(`Loading ${id}…`);
    try {
      const [clip, blob] = await Promise.all([src.clip(id), src.video(id)]);
      if (no !== this.load_no) return false;                    // another clip was picked meanwhile
      const url = URL.createObjectURL(blob), old = this.url;
      const ready = new Promise((ok, bad) => { this.video.onloadeddata = ok; this.video.onerror = () => bad(new Error("the video can't be played here")); });
      this.video.src = this.url = url;
      if (old) URL.revokeObjectURL(old);
      this.video.load();
      await ready;
      if (no !== this.load_no) return false;
      clip.samAt = new Map(clip.sam ? clip.sam.frames.map((f, i) => [f, i]) : []);
      this.clip = clip; this.shown = 0; this.asked = null; this.view = [1, 0, 0];
      this.box.style.aspectRatio = `${clip.size[0]} / ${clip.size[1]}`;
      this.box.style.setProperty("--ar", clip.size[0] / clip.size[1]);
      this.video.play().then(() => { if (!playing) this.video.pause(); }).catch(() => {});   // iPhones show no frame before a first play
      say("");
      return true;
    } catch (e) {
      if (e.code === "signin") gate(e);
      else if (no === this.load_no) say(`Couldn't load ${id}: ${e.message}`);
      return false;
    }
  }

  // --- stepping: one seek at a time, always towards the newest wanted frame
  seek(f) { this.want = clamp(Math.round(f), 0, this.clip.n - 1); this.pump(); }
  pump() {
    if (!this.clip || playing || this.asked != null) return;
    const t = (Math.min(this.want, this.clip.n_video - 1) + 0.5) / this.clip.fps;
    if (Math.abs(this.video.currentTime - t) < 0.25 / this.clip.fps) return;
    this.asked = this.want;
    this.video.currentTime = t;
  }

  // --- playing: the video runs by itself, its speed nudged so it stays on the master clock
  follow(m, speed) {
    const c = this.clip, v = this.video, f = sync.frame(this.side, m);
    if (f < 0 || f >= c.n_video - 1) { if (!v.paused) v.pause(); return; }
    const err = f / c.fps - v.currentTime, base = sync.rate(this.side, m) * speed;
    if (Math.abs(err) > 0.2) { if (!v.seeking) v.currentTime = (f + 0.5) / c.fps; }
    v.playbackRate = clamp(base * (1 + clamp(err * 6, -0.4, 0.4)), 0.0625, 4);
    if (v.paused) v.play().catch(() => {});
  }

  // --- zoom: [factor, shift from the anchor in source px]; the anchor is the athlete or the middle of the frame
  anchor() {
    const c = this.clip;
    return S.follow && c.center ? [c.center[2 * this.shown], c.center[2 * this.shown + 1]] : [c.size[0] / 2, c.size[1] / 2];
  }
  corner() {
    const [z, ox, oy] = this.view, [W, H] = this.clip.size;
    if (z <= 1) return [0, 0];
    const a = this.anchor();
    return [clamp(a[0] + ox - W / z / 2, 0, W - W / z), clamp(a[1] + oy - H / z / 2, 0, H - H / z)];
  }
  zoomAt(mx, my, k) {
    if (!this.clip) return;
    const z = this.view[0], z2 = clamp(z * k, 1, 8), px = this.clip.size[0] / this.box.clientWidth, [x0, y0] = this.corner(), a = this.anchor();
    const x = x0 + mx * px / z, y = y0 + my * px / z;            // the source point under the pointer stays there
    this.view = z2 <= 1.001 ? [1, 0, 0] : [z2, x + (this.clip.size[0] / 2 - mx * px) / z2 - a[0], y + (this.clip.size[1] / 2 - my * px) / z2 - a[1]];
    draw();
  }
  pan(dx, dy) {
    const px = this.clip.size[0] / this.box.clientWidth / this.view[0], a = this.anchor(), [W, H] = this.clip.size, [x0, y0] = this.corner();
    // from the clamped position, so a drag past the edge doesn't have to be undone first
    this.view[1] = x0 + W / this.view[0] / 2 - a[0] - dx * px;
    this.view[2] = y0 + H / this.view[0] / 2 - a[1] - dy * px;
    draw();
  }
  gestures() {
    const b = this.box, pts = new Map();
    const at = e => { const r = b.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    b.addEventListener("wheel", e => { if (!this.clip) return; e.preventDefault(); this.zoomAt(...at(e), Math.exp(-clamp(e.deltaY, -200, 200) / 400)); }, { passive: false });
    b.addEventListener("touchmove", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
    b.addEventListener("pointerdown", e => { if (e.target.closest("button")) return; pts.set(e.pointerId, at(e)); b.setPointerCapture(e.pointerId); });
    b.addEventListener("pointermove", e => {
      if (!pts.has(e.pointerId) || !this.clip) return;
      const p = at(e), was = pts.get(e.pointerId);
      if (pts.size === 2) {
        const other = [...pts].find(([id]) => id !== e.pointerId)[1], d = q => Math.hypot(q[0] - other[0], q[1] - other[1]);
        const mid = q => [(q[0] + other[0]) / 2, (q[1] + other[1]) / 2], m0 = mid(was), m1 = mid(p);
        this.zoomAt(...m1, d(p) / Math.max(d(was), 1));
        if (this.view[0] > 1) this.pan(m1[0] - m0[0], m1[1] - m0[1]);
      } else if (this.view[0] > 1) this.pan(p[0] - was[0], p[1] - was[1]);
      pts.set(e.pointerId, p);
    });
    for (const n of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(n, e => pts.delete(e.pointerId));
    b.addEventListener("dblclick", e => { if (!e.target.closest("button")) { this.view = [1, 0, 0]; draw(); } });
  }

  source(f) { return S.source === "SAM" && this.clip.samAt.has(f) ? "SAM" : "RTM"; }

  draw() {
    const c = this.clip;
    if (!c || !sync) return;
    const w = this.box.clientWidth, h = this.box.clientHeight, f = this.shown, z = this.view[0], k = w / c.size[0] * z, [x0, y0] = this.corner();
    this.video.style.transform = z > 1 ? `translate(${-x0 * k}px, ${-y0 * k}px) scale(${z})` : "";
    this.box.classList.toggle("zoomed", z > 1);
    const g = fit(this.canvas, w, h), goal = sync.frame(this.side, master), out = goal < -0.5 ? "Before the clip starts" : goal > c.n - 0.5 ? "After the clip ends" : "";
    this.offMsg.textContent = out;
    const by = this.source(f);

    if (S.skel && !out) {
      const i = by === "SAM" ? c.samAt.get(f) : f, kp = by === "SAM" ? c.sam.kp : c.kp;
      const ok = j => by === "SAM" ? kp[(i * J + j) * 2] !== null : c.sc[f * J + j] >= S.thr;
      const p = j => [(kp[(i * J + j) * 2] - x0) * k, (kp[(i * J + j) * 2 + 1] - y0) * k];
      g.lineWidth = 2; g.lineCap = "round";
      for (const [a, b] of BONES) {
        if (!ok(a) || !ok(b)) continue;
        g.strokeStyle = LEFT.has(a) && LEFT.has(b) ? "#4fd1ff" : !LEFT.has(a) && !LEFT.has(b) && a > 0 ? "#ff5a5a" : "#ffffff";
        g.beginPath(); g.moveTo(...p(a)); g.lineTo(...p(b)); g.stroke();
      }
    }
    const here = Object.entries(c.events).filter(([, ef]) => ef === f).map(([e]) => EVENT[e][1]);
    this.tagEv.textContent = out ? "" : here.join(", ");
    const ms = Math.round((f - (c.events[S.anchor] ?? 0)) / c.fps * 1000);
    this.info.textContent = `frame ${f} / ${c.n - 1} · ${ms > 0 ? "+" : ""}${ms} ms`;
  }
}

function fit(canvas, w, h) {
  const r = window.devicePixelRatio || 1, W = Math.round(w * r), H = Math.round(h * r);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const g = canvas.getContext("2d");
  g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
  return g;
}

const P = { A: new Pane("A"), B: new Pane("B") };
const both = () => P.A.clip && P.B.clip && sync;

// ---------------------------------------------------------------- drawing, at most once per screen refresh
let queued = false;
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!both()) return;
    P.A.draw(); P.B.draw(); drawRing(); moveCursor();
  });
}

// ---------------------------------------------------------------- graph
let G = null;                                                    // {x, y, data, unit...} of the last full draw
const opts = () => ({ smooth: S.smooth, thr: S.thr, mod360: S.mod });
const show = (v, unit) => v === null || v === undefined ? "–" : unit === "deg" ? `${v.toFixed(1)}°` : unit === "m" ? `${v.toFixed(2)} m` : `${v.toFixed(2)} torso`;
const svg = (tag, at, text) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in at) e.setAttribute(k, at[k]); if (text !== undefined) e.textContent = text; return e; };

function ticks(a, b, n) {
  const raw = (b - a) / n, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * p).find(k => k >= raw), out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return [out, step];
}

function drawGraph() {
  if (!both() || $("main").hidden) return;
  const box = $("#plot"), W = box.clientWidth, H = box.clientHeight, L = 46, R = W - 10, T = 20, B = H - 34;
  const data = {}, seen = [];
  for (const s of "AB") {
    data[s] = values(P[s].clip, S.metric, S.source, opts());
    if (!data[s]) continue;
    data[s].m = data[s].v.map((_, f) => sync.master(s, f));
    data[s].v.forEach((v, f) => { if (v !== null && data[s].m[f] >= lo && data[s].m[f] <= hi) seen.push(v); });
  }
  const unit = (data.A || data.B)?.unit ?? "deg", facing = S.mod && ABSOLUTE.has(S.metric);
  seen.sort((a, b) => a - b);
  const pc = q => seen[Math.round((seen.length - 1) * q)] ?? 0;
  let y0 = pc(0.005), y1 = pc(0.995);
  const pad = Math.max((y1 - y0) * 0.08, unit === "deg" ? 2 : 0.05);
  y0 -= pad; y1 += pad;
  if (facing) [y0, y1] = [-10, 370];
  const x = m => L + (m - lo) / (hi - lo) * (R - L), y = v => B - (v - y0) / (y1 - y0) * (B - T);
  G = { x, L, R, T, B, data, unit };
  $("#gname").textContent = `${index.metrics[S.metric]} (${S.source})`;
  box.replaceChildren(svg("title", {}, `${index.metrics[S.metric]}, ${index.sources[S.source]}`));
  const clip = svg("clipPath", { id: "in" }); clip.append(svg("rect", { x: L, y: T, width: R - L, height: B - T })); box.append(clip);

  const [ys, ystep] = facing ? [[0, 90, 180, 270, 360], 90] : ticks(y0, y1, 5);
  for (const v of ys) {
    box.append(svg("line", { x1: L, x2: R, y1: y(v), y2: y(v), stroke: v === 0 ? "var(--axis)" : "var(--line)" }));
    box.append(svg("text", { x: L - 7, y: y(v) + 4, "text-anchor": "end" }, unit === "deg" ? `${v}°` : v.toFixed(ystep < 0.1 ? 2 : 1)));
  }
  const [xs, xstep] = ticks(lo, hi, W < 500 ? 4 : 8);
  for (const m of xs) box.append(svg("text", { x: x(m), y: B + 15, "text-anchor": "middle" }, m.toFixed(xstep < 0.1 ? 2 : 1)));
  box.append(svg("text", { x: (L + R) / 2, y: H - 4, "text-anchor": "middle" },
    S.mode === "start" ? "seconds from clip start" : `seconds from ${EVENT[S.anchor][1].toLowerCase()}${S.mode === "phase" ? ", in A's timing" : ""}`));

  // events: one neutral line where both clips agree, else one per clip in its colour
  const marks = [];
  for (const e of index.events) {
    const at = {};
    for (const s of "AB") if (e in P[s].clip.events) at[s] = sync.master(s, P[s].clip.events[e]);
    if ("A" in at && "B" in at && Math.abs(at.A - at.B) < 0.004) marks.push([at.A, "var(--axis)", e, ""]);
    else for (const s in at) marks.push([at[s], `var(--${s.toLowerCase()})`, e, s]);
  }
  let free = -Infinity;
  for (const [m, col, e, s] of marks.sort((p, q) => p[0] - q[0])) {
    if (m < lo || m > hi) continue;
    box.append(svg("line", { x1: x(m), x2: x(m), y1: T, y2: B, stroke: col, "stroke-dasharray": "2 4" }));
    const label = EVENT[e][0] + (s ? ` ${s}` : ""), w = label.length * 5.7;
    if (x(m) - w / 2 > free && x(m) + w / 2 < W) { box.append(svg("text", { x: x(m), y: T - 7, "text-anchor": "middle" }, label)); free = x(m) + w / 2 + 5; }
  }

  for (const s of "BA") {                                        // A on top
    if (!data[s]) continue;
    let d = "", prev = null;
    data[s].v.forEach((v, f) => {
      if (v === null) { prev = null; return; }
      const gap = prev === null || (unit === "deg" && Math.abs(v - prev) > 180);        // don't draw a jump across 0/360
      d += `${gap ? "M" : "L"}${x(data[s].m[f]).toFixed(1)} ${y(v).toFixed(1)}`;
      if (gap && (data[s].v[f + 1] ?? null) === null) d += "h0.01";                     // a lone frame shows as a dot
      prev = v;
    });
    box.append(svg("path", { d, fill: "none", stroke: `var(--${s.toLowerCase()})`, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round", "clip-path": "url(#in)" }));
  }
  G.hover = svg("line", { y1: T, y2: B, stroke: "var(--axis)", visibility: "hidden" });
  G.cursor = svg("line", { y1: T, y2: B, stroke: "var(--ink)", "stroke-width": 2 });
  box.append(G.hover, G.cursor);

  const notes = [];
  const names = Object.entries(index.has).filter(([, h]) => h.includes(S.source)).length;
  if (!index.has[S.metric].includes(S.source)) notes.push(`${S.source} doesn't have this graph (it has ${names} of ${Object.keys(index.metrics).length}).`);
  else for (const s of "AB") if (!data[s]) notes.push(`${s}: not available${P[s].clip.ring ? "" : ", this clip has no ring"}.`);
  if (data.A && data.B && data.A.unit !== data.B.unit) notes.push("Not comparable: one clip is in metres and the other, without a ring, in torso lengths.");
  if (S.source === "SAM" && data.A) notes.push("SAM covers the turn only.");
  $("#gnote").textContent = notes.join(" ");
  drawTable();
}

const read = (s, m) => {                                         // value of clip s at master time m
  const d = G?.data[s], f = Math.round(sync.frame(s, m));
  return d && f >= 0 && f < d.v.length ? d.v[f] : null;
};

function reading(m, tag) {
  return ["A", "B"].map(s => {
    const k = el("i", { className: "stroke" }); k.style.background = `var(--${s.toLowerCase()})`;
    return el(tag, {}, k, el("b", { textContent: show(read(s, m), G.data[s]?.unit) }), s);
  });
}

function moveCursor() {
  if (!G) return;
  const X = G.x(clamp(master, lo, hi));
  G.cursor.setAttribute("x1", X); G.cursor.setAttribute("x2", X);
  $("#now").replaceChildren(...reading(master, "span"), el("span", { textContent: `${master >= 0 ? "+" : ""}${master.toFixed(2)} s` }));
  $("#scrub").value = master;
}

function drawTable() {
  $("#tname").textContent = `${index.metrics[S.metric]} (${index.sources[S.source]})`;
  const cell = (s, e) => { const f = P[s].clip.events[e]; return f === undefined ? null : G.data[s]?.v[f] ?? null; };
  $("#rows").replaceChildren(...index.events.filter(e => e in P.A.clip.events || e in P.B.clip.events).map(e => {
    const a = cell("A", e), b = cell("B", e), ua = G.data.A?.unit, ub = G.data.B?.unit;
    let d = a !== null && b !== null && ua === ub ? b - a : null;
    if (d !== null && ua === "deg") d = wrap180(d);
    return el("tr", {}, el("th", { textContent: EVENT[e][1], scope: "row" }), el("td", { textContent: show(a, ua) }), el("td", { textContent: show(b, ub) }),
      el("td", { textContent: d === null ? "–" : (d > 0 ? "+" : "") + show(d, ua) }));
  }));
}

// ---------------------------------------------------------------- ring from above: sector up, thrower's left on the left
function drawRing() {
  const cv = $("#ring"), W = cv.clientWidth, g = fit(cv, W, W), css = getComputedStyle(document.documentElement), col = n => css.getPropertyValue(n).trim();
  const k = W / 2 / 1.25, cx = W / 2, cy = W / 2 + 0.08 * k, at = (x, y) => [cx - y * k, cy - x * k];
  const line = (p, q, c, w, dash = []) => { g.strokeStyle = c; g.lineWidth = w; g.setLineDash(dash); g.lineCap = dash.length ? "butt" : "round"; g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke(); g.setLineDash([]); };
  const head = (p, a, c, r) => { const u = [-Math.sin(a), -Math.cos(a)]; g.fillStyle = c; g.beginPath(); g.moveTo(p[0] + u[0] * r, p[1] + u[1] * r); g.lineTo(p[0] - u[1] * r * .6, p[1] + u[0] * r * .6); g.lineTo(p[0] + u[1] * r * .6, p[1] - u[0] * r * .6); g.fill(); };
  const pol = (r, a) => at(r * Math.cos(a), r * Math.sin(a));
  g.fillStyle = col("--ringfill"); g.beginPath(); g.arc(cx, cy, RING_R * k, 0, 7); g.fill(); g.strokeStyle = col("--axis"); g.lineWidth = 2; g.stroke();
  for (const s of [1, -1]) { const a = s * 34.92 / 2 * Math.PI / 180; line(pol(RING_R, a), pol(2, a), col("--axis"), 1); }
  const span = 1.21 / RING_R / 2, r = (RING_R + 0.055) * k;
  g.strokeStyle = col("--axis"); g.lineWidth = Math.max(3, 0.11 * k); g.lineCap = "butt"; g.beginPath(); g.arc(cx, cy, r, -Math.PI / 2 - span, -Math.PI / 2 + span); g.stroke();
  g.font = "12px system-ui"; g.fillStyle = col("--ink2"); g.textAlign = "center"; g.fillText("back", cx, Math.min(W - 4, cy + RING_R * k + 14));
  g.textAlign = "left";
  let row = 14;
  for (const s of "AB") {
    const c = P[s].clip, f = P[s].shown, c1 = col(`--${s.toLowerCase()}`);
    const note = !c.ring ? "no ring" : [c.sector_deg ? `sector ${c.sector_deg > 0 ? "+" : ""}${Math.round(c.sector_deg)}°` : "", S.source === "SAM" && P[s].source(f) !== "SAM" ? "RTM here" : ""].filter(Boolean).join(", ");
    if (note) { g.fillStyle = col("--ink2"); g.fillText(`${s}: ${note}`, 4, row); row += 16; }
    if (!c.ring) continue;
    const xy = (F, t) => F.xy[2 * t] === null ? null : [F.xy[2 * t], F.xy[2 * t + 1]];
    if (S.trail) for (const side of "RL") {
      const F = c.ring.feet[side]; g.fillStyle = g.strokeStyle = c1; g.lineWidth = 1;
      for (let t = 0; t <= f; t++) { const p = F.down[t] && F.conf[t] >= S.thr && xy(F, t); if (p) { g.beginPath(); g.arc(...at(...p), 2, 0, 7); side === "R" ? g.fill() : g.stroke(); } }
    }
    const from = m => { const q = S.source === "SAM" ? P[s].source(f) : S.source; return c.series[m]?.[q] ? q : "RTM"; };
    if (S.feet) for (const side of "RL") {
      const F = c.ring.feet[side], m = `${side.toLowerCase()}_foot`, yaw = from(m) === "SAM" ? c.series[m].SAM.v[f] : F.yaw[f], toe = xy(F, f);
      if (!toe || yaw === null || !(F.conf[f] >= S.thr)) continue;
      const a = yaw * Math.PI / 180, heel = [toe[0] - 0.25 * Math.cos(a), toe[1] - 0.25 * Math.sin(a)];
      line(at(...heel), at(...toe), c1, F.down[f] ? 5 : 2, F.down[f] ? [] : [4, 4]); head(at(...toe), a, c1, 8);
      g.fillStyle = col("--ink"); g.font = "600 12px system-ui"; g.textAlign = "center"; const h = at(...heel); g.fillText(side, h[0], h[1] + 4); g.textAlign = "left"; g.font = "12px system-ui";
    }
    for (const [part, metric, half, w] of [["hips", "hip_facing", 0.17, 7], ["shoulders", "shoulder_facing", 0.22, 3]]) {
      const b = c.ring.body;
      if (!S[part] || !b || b[2 * f] === null) continue;
      const v = values(c, metric, from(metric), { ...opts(), mod360: false })?.v[f];
      if (v === null || v === undefined) continue;
      const a = v * Math.PI / 180, p = [b[2 * f], b[2 * f + 1]], l = [-Math.sin(a) * half, Math.cos(a) * half], tip = [p[0] + 0.15 * Math.cos(a), p[1] + 0.15 * Math.sin(a)];
      line(at(p[0] + l[0], p[1] + l[1]), at(p[0] - l[0], p[1] - l[1]), c1, w);
      if (part === "hips") { line(at(...p), at(...tip), c1, 2); head(at(...tip), a, c1, 7); }
    }
  }
}

// ---------------------------------------------------------------- moving through the throw
function setMaster(m) {
  master = clamp(m, lo, hi);
  if (!playing) for (const s of "AB") P[s].seek(sync.frame(s, master));
  draw();
}
function stop() {
  if (!playing) return;
  playing = false;
  $("#play").textContent = "▶"; $("#play").setAttribute("aria-label", "Play");
  for (const s of "AB") P[s].video.pause();
  setMaster(master);
}
function play() {
  if (!both() || playing) return;
  if (master >= hi - 0.01) setMaster(lo);
  playing = true; last = performance.now();
  $("#play").textContent = "❚❚"; $("#play").setAttribute("aria-label", "Pause");
  requestAnimationFrame(tick);
}
function tick(now) {
  if (!playing) return;
  const speed = +S.speed;
  master += Math.min(Math.max(now - last, 0), 100) / 1000 * speed; last = now;
  if (master >= hi) { master = hi; return stop(); }
  for (const s of "AB") P[s].follow(master, speed);
  draw();
  requestAnimationFrame(tick);
}
const step = k => { if (!both()) return; stop(); setMaster(sync.master("A", Math.round(sync.frame("A", master)) + k)); };

function resync(keep = true) {
  if (!P.A.clip || !P.B.clip) return;
  stop();
  sync = new Sync(P.A.clip, P.B.clip, index.events, S.mode, S.anchor, off);
  [lo, hi] = sync.range(S.range);
  Object.assign($("#scrub"), { min: lo, max: hi });
  $("#off").textContent = `${off > 0 ? "+" : ""}${off} frame${Math.abs(off) === 1 ? "" : "s"}`;
  drawGraph();
  setMaster(keep ? master : 0);
}

// ---------------------------------------------------------------- controls
function label(c) {
  const d = c.date ? new Date(c.date + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
  const name = c.name ?? (c.group === "session" ? c.id.replace(/^test_t0?(\d+)_back$/, "Throw $1") : c.group === "reference" ? c.id.replace(/^ref_[\d-]+_?/, "") : c.id);
  return [c.throw && `Throw ${c.throw}`, d, name, TYPE[c.type], c.warning && `⚠ ${c.warning}`].filter(Boolean).join(" · ");
}
async function pick(side, id) {
  stop();
  if (!await P[side].load(id)) return;
  S[side.toLowerCase()] = id; save();
  off = 0;
  resync(false);
}
function bind() {
  for (const s of "AB") {
    const names = [...new Set([...Object.keys(GROUP), ...index.clips.map(c => c.group).sort()])];
    const groups = names.map(g => { const o = el("optgroup", { label: GROUP[g] ?? g }); o.append(...index.clips.filter(c => c.group === g).sort((p, q) => (q.date || "").localeCompare(p.date || "")).map(c => new Option(label(c), c.id))); return o; });
    P[s].select.append(...groups.filter(o => o.children.length));
    P[s].select.onchange = e => pick(s, e.target.value);
  }
  $("#metric").append(...Object.entries(index.metrics).map(([k, v]) => new Option(v, k)));
  $("#anchor").append(...index.events.map(e => new Option(EVENT[e][1], e)));
  const change = { metric: drawGraph, anchor: resync, mode: resync, range: resync, speed: () => {} };
  for (const id in change) { const e = $(`#${id}`); e.value = S[id]; e.onchange = () => { S[id] = e.value; save(); marksSource(); change[id](); draw(); }; }
  for (const id of ["skel", "follow", "smooth", "mod"]) { const e = $(`#${id}`); e.checked = S[id]; e.onchange = () => { S[id] = e.checked; save(); drawGraph(); draw(); }; }
  const thr = $("#thr"); thr.value = S.thr; $("#thrv").textContent = S.thr.toFixed(1);
  thr.oninput = () => { S.thr = +thr.value; $("#thrv").textContent = S.thr.toFixed(1); save(); drawGraph(); draw(); };

  $("#source").append(...Object.entries(index.sources).map(([k, v]) => { const b = el("button", { textContent: k, title: v }); b.dataset.k = k; b.setAttribute("role", "radio"); b.onclick = () => { S.source = k; save(); marksSource(); drawGraph(); draw(); }; return b; }));
  marksSource();
  $("#layers").append(...[["feet", "Feet"], ["hips", "Hips"], ["shoulders", "Shoulders"], ["trail", "Footprints"]].map(([k, v]) => { const b = el("button", { textContent: v }); b.setAttribute("aria-pressed", S[k]); b.onclick = () => { S[k] = !S[k]; b.setAttribute("aria-pressed", S[k]); save(); draw(); }; return b; }));

  $("#play").onclick = () => playing ? stop() : play();
  $("#prev").onclick = () => step(-1); $("#next").onclick = () => step(1);
  $("#scrub").oninput = e => { stop(); if (both()) setMaster(+e.target.value); };
  $("#offm").onclick = () => { off--; resync(); }; $("#offp").onclick = () => { off++; resync(); };
  $("#resetz").onclick = () => { for (const s of "AB") P[s].view = [1, 0, 0]; draw(); };
  $("#theme").onclick = () => { const dark = getComputedStyle(document.documentElement).colorScheme === "dark"; S.theme = dark ? "light" : "dark"; document.documentElement.dataset.theme = S.theme; save(); draw(); };

  addEventListener("keydown", e => {
    if (e.target.matches("select, input[type=range]") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && !e.target.matches("button, input")) { e.preventDefault(); playing ? stop() : play(); }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { const k = e.key === "ArrowLeft" ? -1 : 1; e.preventDefault(); if (e.shiftKey) { off += k; resync(); } else step(k); }
  });

  // graph: hover reads values, click or drag moves the throw
  const plot = $(".plot"), tip = $("#tip"), when = e => { const r = plot.getBoundingClientRect(); return lo + (clamp(e.clientX - r.left, G.L, G.R) - G.L) / (G.R - G.L) * (hi - lo); };
  let drag = false;
  plot.addEventListener("pointerdown", e => { if (!G) return; drag = true; plot.setPointerCapture(e.pointerId); stop(); setMaster(when(e)); });
  plot.addEventListener("pointermove", e => {
    if (!G) return;
    const m = when(e);
    if (drag) setMaster(m);
    const X = G.x(m); G.hover.setAttribute("x1", X); G.hover.setAttribute("x2", X); G.hover.setAttribute("visibility", drag ? "hidden" : "visible");
    tip.hidden = drag; tip.replaceChildren(...reading(m, "div"), el("div", { textContent: `${m >= 0 ? "+" : ""}${m.toFixed(2)} s` }));
    tip.style.left = `${X + 12 + tip.offsetWidth > plot.clientWidth ? X - 12 - tip.offsetWidth : X + 12}px`;
  });
  const leave = () => { drag = false; tip.hidden = true; G?.hover.setAttribute("visibility", "hidden"); };
  for (const n of ["pointerup", "pointercancel", "pointerleave"]) plot.addEventListener(n, leave);
  const ro = new ResizeObserver(() => { drawGraph(); draw(); });
  ro.observe($("main")); ro.observe(plot);

  // small landscape screens: the pickers move below the videos and the graph (same condition as in style.css)
  const small = matchMedia("(orientation: landscape) and (max-height: 850px)"), picks = $(".picks"), ghead = $(".ghead");
  const labels = [...document.querySelectorAll(".pick")];
  const place = () => {
    picks.hidden = !small.matches;
    if (small.matches) picks.append(...labels, ghead);
    else { $("#gname").before(ghead); labels.forEach((l, i) => P["AB"[i]].root.prepend(l)); }
  };
  small.addEventListener("change", place); place();
}
function marksSource() {
  for (const b of $("#source").children) { b.setAttribute("aria-checked", b.dataset.k === S.source); b.classList.toggle("none", !index.has[S.metric].includes(b.dataset.k)); }
}

// what the desktop is doing with the uploads, and whether there are new throws to load
async function queue() {
  try {
    const { videos } = await src.status(), n = s => videos.filter(v => v.state === s).length, busy = videos.find(v => v.state === "processing");
    const fresh = (await src.index()).clips.filter(c => !index.clips.some(o => o.id === c.id)).length;
    const parts = [busy && `Processing ${busy.file.split("/").at(-1)}`, n("waiting") && `${n("waiting")} waiting`, n("failed") && `${n("failed")} failed`].filter(Boolean);
    $("#queue").replaceChildren(parts.join(" · "));
    $("#queue").title = videos.filter(v => v.state === "failed").map(v => `${v.file}: ${v.message}`).join("\n");
    if (fresh) $("#queue").append(" ", el("button", { className: "pill", textContent: `Show ${fresh} new throw${fresh > 1 ? "s" : ""}`, onclick: () => location.reload() }));
  } catch { /* offline for a moment: try again next time */ }
  setTimeout(queue, 30000);
}

// the card shown instead of the throws: sign in, choose the folder, or what is wrong
function gate(e) {
  if (playing) stop();
  say("");
  $("main").hidden = true; $("#gate").hidden = false;
  $("#gtitle").textContent = { signin: "Sign in to see the throws", folder: "Where are the results?", setup: "Not set up yet" }[e.code] ?? "Something went wrong";
  $("#gtext").textContent = e.message;
  $("#gsign").hidden = $("#gnotes").hidden = e.code !== "signin";
  $("#gform").hidden = e.code !== "folder";
  if (e.code === "folder") $("#gpath").value = src.folder;
  $("#gsign").onclick = () => src.signIn();
  $("#gform").onsubmit = ev => { ev.preventDefault(); src.setFolder($("#gpath").value); location.reload(); };
}

async function start() {
  if (S.theme) document.documentElement.dataset.theme = S.theme;
  say("Loading…");
  try {
    src = await openSource();
    if (src.remote) {
      await src.finish();
      if (!src.token) return gate({ code: "signin", message: "The videos and results are in a shared Dropbox folder. Sign in with the Dropbox account it is shared with." });
      $("#signout").hidden = false;
      $("#signout").onclick = async () => { await src.signOut(); location.reload(); };
    }
    index = await src.index();
  } catch (e) {
    return src && !src.remote ? say(`No data yet (${e.message}). Run web_export.py first.`) : gate(e);
  }
  if (index.watched) queue();
  if (!index.clips.length) return say("No clips yet.");
  if (!(S.metric in index.metrics)) S.metric = Object.keys(index.metrics)[0];
  if (!(S.source in index.sources)) S.source = Object.keys(index.sources)[0];
  bind();
  const ids = index.clips.map(c => c.id), mine = index.clips.filter(c => c.group === "mine" || index.watched).sort((p, q) => (q.date || "").localeCompare(p.date || "")).map(c => c.id);
  const a = ids.includes(S.a) ? S.a : mine[0] ?? ids[0], b = ids.includes(S.b) ? S.b : mine[1] ?? ids[1] ?? ids[0];
  P.A.select.value = a; P.B.select.value = b;
  const ok = await Promise.all([P.A.load(a), P.B.load(b)]);
  if (ok.every(Boolean)) { S.a = a; S.b = b; resync(false); }
}
start();
