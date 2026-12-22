import { openSource } from "./data.js";
import { Sync, values, wrap180, ABSOLUTE } from "./sync.js";
import { Fix, outline, RING_R } from "./ring.js";

const $ = q => document.querySelector(q);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

const EVENT = { R_off: ["R off", "Right foot leaves"], L_off: ["L off", "Left foot leaves"], R_TD: ["R down", "Right foot lands"],
  L_TD: ["L down", "Left foot lands"], R_lift: ["R lift", "Right foot lifts"], release: ["release", "Release"], R_rev: ["reverse", "Reverse lands"] };
const TYPE = { half: "half turn", glide: "glide", standing: "standing throw", south_african: "South African drill", unclear: "type unclear" };
const KINDS = { full: "Full throw", half: "Half turn", glide: "Glide", standing: "Standing throw", south_african: "South African drill" };      // what can be chosen by hand
const GROUP = { mine: "My throws" }, REF = "Reference", UNNAMED = new Set(["reference", "session", "No name", "Other athletes"]);   // throws without a name
const BONES = [[5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [15, 19], [15, 17], [16, 22], [16, 20], [0, 5], [0, 6]];
const LEFT = new Set([5, 7, 9, 11, 13, 15, 17, 18, 19]);
const J = 23;

// ---------------------------------------------------------------- settings, remembered in this browser
const KEY = "throw-comparison";
const S = { a: null, b: null, whoA: "", whoB: "", metric: "separation", source: "SAM", mode: "phase", anchor: "release", range: "throw", speed: "0.25", thr: 3,
  skel: true, rim: false, follow: true, smooth: true, mod: false, feet: true, hips: true, shoulders: true, trail: true, theme: null };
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
    [this.choose, this.box, this.video, this.canvas, this.info] = [q(".choose"), q(".pane"), q("video"), q("canvas"), q(".info")];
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
    this.name(id);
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
      this.clip = clip; this.id = id; this.shown = 0; this.asked = null; this.view = [1, 0, 0];
      this.box.style.aspectRatio = `${clip.size[0]} / ${clip.size[1]}`;
      this.box.style.setProperty("--ar", clip.size[0] / clip.size[1]);
      this.video.play().then(() => { if (!playing) this.video.pause(); }).catch(() => {});   // iPhones show no frame before a first play
      say("");
      return true;
    } catch (e) {
      if (e.code === "signin") gate(e);
      else if (no === this.load_no) { say(`Couldn't load ${id}: ${e.message}`); if (this.id) this.name(this.id); }
      return false;
    }
  }

  name(id) { const c = index.clips.find(c => c.id === id); const [first, ...rest] = label(c); this.choose.title = [first, ...rest].join(" \u00b7 "); this.choose.firstChild.replaceChildren(el("span", { textContent: first }), el("small", { textContent: rest.join(" \u00b7 ") })); }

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
    const by = this.source(f), H = S.rim && !out && c.ring?.H?.slice(9 * f, 9 * f + 9);
    if (H?.length === 9 && H[0] !== null) {
      g.strokeStyle = "#ffd83c"; g.lineWidth = 2; g.beginPath();
      for (const [x, y] of outline(H)) g.lineTo((x - x0) * k, (y - y0) * k);
      g.closePath(); g.stroke();
    }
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
const day = d => new Date(`${d}T12:00`);
const plain = c => (c.name ?? c.id).replace(/^test_t0?(\d+)_back$/, "Throw $1").replace(/^ref_/, "").replace(/20\d\d-\d\d-\d\d/, "").replace(/^[\s_-]+/, "");
const extra = c => [/^\d*$/.test(plain(c)) && (c.no || c.date) ? "" : plain(c), TYPE[c.type], c.warning && `\u26a0 ${c.warning}`];
const label = c => [c.date && day(c.date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }), c.no && `Throw ${c.no}`, ...extra(c)].filter(Boolean);

// You first, then by name, the unnamed ones last.
const people = clips => { const has = new Set(clips.map(c => c.group)), mid = [...has].filter(g => g !== "mine" && g !== REF).sort((p, q) => p.localeCompare(q)); return ["mine", ...mid, REF].filter(g => has.has(g)); };

// Newest day first, each day in the order it was thrown, and c.no = 1, 2, ... where an athlete has several that day.
// The order is the filming time if every video of that day has one, else the file name (phones count upwards).
function order(clips) {
  const days = new Map();
  for (const c of clips) c.raw = c.group;
  for (const c of clips) if (!c.group || UNNAMED.has(c.group)) c.group = REF;
  for (const c of clips) { const k = `${c.date || ""}|${c.group}`; days.set(k, [...(days.get(k) ?? []), c]); }
  for (const list of days.values()) {
    const timed = list.every(c => c.time), text = (p, q) => p.localeCompare(q, undefined, { numeric: true });
    list.sort((p, q) => (timed ? p.time.localeCompare(q.time) : 0) || text(plain(p), plain(q)) || (p.throw ?? 0) - (q.throw ?? 0) || text(p.id, q.id));
    if (list[0].date && list.length > 1) list.forEach((c, i) => { c.no = i + 1; });
  }
  const names = people(clips);
  return [...days.values()].sort((p, q) => (q[0].date || "").localeCompare(p[0].date || "") || names.indexOf(p[0].group) - names.indexOf(q[0].group)).flat();
}

// ---------------------------------------------------------------- the calendar: pick a day, then a throw of that day
const Cal = {
  open(side) {
    this.side = side;
    const names = people(index.clips), key = `who${side}`, who = $("#who");
    if (!names.includes(S[key])) S[key] = "";
    who.replaceChildren(new Option("Everyone", ""), ...names.map(g => new Option(GROUP[g] ?? g, g)));
    who.value = S[key];
    who.onchange = () => { S[key] = who.value; save(); this.filter(); };
    $("#cal").dataset.side = side;
    $("#caltitle").textContent = `Clip ${side}`;
    this.filter();
    $("#cal").showModal();
  },
  // the chosen person's throws only; starts at the clip that is open, else at their newest day
  filter() {
    const who = S[`who${this.side}`];
    this.clips = index.clips.filter(c => !who || c.group === who);
    this.months = [...new Set(this.clips.filter(c => c.date).map(c => c.date.slice(0, 7)))].sort();
    const c = this.clips.find(c => c.id === P[this.side].id) ?? this.clips.find(c => c.date);
    this.date = c?.date || null; this.month = this.date?.slice(0, 7) ?? this.months.at(-1);
    this.draw();
  },
  go(k) { this.month = this.months[this.months.indexOf(this.month) + k]; this.date = this.clips.filter(c => c.date?.startsWith(this.month)).map(c => c.date).sort().at(-1); this.draw(); },
  draw() {
    const at = this.months.indexOf(this.month), has = new Map(), grid = $("#days");
    for (const c of this.clips) if (c.date) has.set(c.date, (has.get(c.date) ?? 0) + 1);
    $("#calprev").disabled = at <= 0; $("#calnext").disabled = at < 0 || at >= this.months.length - 1;
    $("#calhead").hidden = grid.hidden = !this.month;
    if (this.month) {
      const [y, m] = this.month.split("-").map(Number), first = new Date(y, m - 1, 1, 12), n = new Date(y, m, 0).getDate();
      $("#calmonth").textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
      const week = [...Array(7)].map((_, i) => el("span", { className: "wd", textContent: new Date(2023, 0, 1 + i, 12).toLocaleDateString(undefined, { weekday: "narrow" }) }));
      const cells = [...Array(first.getDay())].map(() => el("span"));
      for (let d = 1; d <= n; d++) {
        const date = `${this.month}-${String(d).padStart(2, "0")}`, k = has.get(date);
        if (!k) { cells.push(el("span", { className: "day", textContent: d })); continue; }
        const b = el("button", { className: "day", textContent: d, onclick: () => { this.date = date; this.draw(); $("#days [aria-pressed=true]").focus(); } });
        b.setAttribute("aria-pressed", date === this.date);
        b.setAttribute("aria-label", `${day(date).toLocaleDateString(undefined, { day: "numeric", month: "long" })}, ${k} throw${k > 1 ? "s" : ""}`);
        cells.push(b);
      }
      while (cells.length < 42) cells.push(el("span", { className: "day" }));           // always six weeks, so nothing below jumps
      grid.replaceChildren(...week, ...cells);
    }
    const undated = this.clips.filter(c => !c.date).length;
    $("#nodate").hidden = !undated; $("#nodate").textContent = `Without a date (${undated})`; $("#nodate").setAttribute("aria-pressed", !this.date);
    $("#nodate").onclick = () => { this.date = null; this.draw(); };
    const list = this.clips.filter(c => (c.date || null) === this.date), out = [];
    out.push(el("h3", { textContent: this.date ? day(this.date).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : "Without a date" }));
    for (const g of new Set(list.map(c => c.group))) {
      if (!S[`who${this.side}`]) out.push(el("p", { className: "note", textContent: GROUP[g] ?? g }));
      for (const c of list.filter(c => c.group === g)) {
        const b = el("button", { className: "throw", onclick: () => { $("#cal").close(); pick(this.side, c.id); } },
          el("b", { textContent: c.no ? `Throw ${c.no}` : c.date ? "Throw" : plain(c) }), el("span", { textContent: [c.time?.slice(0, 5), ...(c.date ? extra(c) : extra(c).slice(1))].filter(Boolean).join(" \u00b7 ") }));
        if (c.id === P[this.side].id) b.setAttribute("aria-current", "true");
        if (!src.remote || !index.watched) { out.push(b); continue; }
        const r = el("button", { className: "round", textContent: "\u270e", title: "Change the athlete or the throw type", onclick: () => Ren.open(c) });
        r.setAttribute("aria-label", `Edit ${b.firstChild.textContent}`);
        out.push(el("div", { className: "line" }, b, r));
      }
    }
    $("#throws").replaceChildren(...out);
  },
};
async function pick(side, id) {
  stop();
  if (!await P[side].load(id)) return;
  S[side.toLowerCase()] = id; save();
  off = 0;
  resync(false);
}
function bind() {
  for (const s of "AB") {
    P[s].choose.onclick = () => Cal.open(s);
  }
  $("#ren").onclick = e => { if (e.target === $("#ren")) $("#ren").close(); };
  $("#renclose").onclick = () => $("#ren").close(); $("#renback").onclick = () => Ren.panel(false);
  $("#renname").oninput = $("#rentype").onchange = () => Ren.mark();
  $("#renform").onsubmit = e => { e.preventDefault(); if (!$("#renok").disabled) Ren.send(); };
  $("#calprev").onclick = () => Cal.go(-1); $("#calnext").onclick = () => Cal.go(1);
  $("#calclose").onclick = () => $("#cal").close();
  $("#cal").onclick = e => { if (e.target === $("#cal")) $("#cal").close(); };          // a tap beside it
  $("#metric").append(...Object.entries(index.metrics).map(([k, v]) => new Option(v, k)));
  $("#anchor").append(...index.events.map(e => new Option(EVENT[e][1], e)));
  const change = { metric: drawGraph, anchor: resync, mode: resync, range: resync, speed: () => {} };
  for (const id in change) { const e = $(`#${id}`); e.value = S[id]; e.onchange = () => { S[id] = e.value; save(); marksSource(); change[id](); draw(); }; }
  for (const id of ["skel", "rim", "follow", "smooth", "mod"]) { const e = $(`#${id}`); e.checked = S[id]; e.onchange = () => { S[id] = e.checked; save(); drawGraph(); draw(); }; }
  const thr = $("#thr"); thr.value = S.thr; $("#thrv").textContent = S.thr.toFixed(1);
  thr.oninput = () => { S.thr = +thr.value; $("#thrv").textContent = S.thr.toFixed(1); save(); drawGraph(); draw(); };

  $("#source").append(...Object.entries(index.sources).map(([k, v]) => { const b = el("button", { textContent: k, title: v }); b.dataset.k = k; b.setAttribute("role", "radio"); b.onclick = () => { S.source = k; save(); marksSource(); drawGraph(); draw(); }; return b; }));
  marksSource();
  $("#layers").append(...[["feet", "Feet"], ["hips", "Hips"], ["shoulders", "Shoulders"], ["trail", "Footprints"]].map(([k, v]) => { const b = el("button", { textContent: v }); b.setAttribute("aria-pressed", S[k]); b.onclick = () => { S[k] = !S[k]; b.setAttribute("aria-pressed", S[k]); save(); draw(); }; return b; }));

  for (const s of "AB") {
    for (const [b, board] of [[$(`#fix${s}`), false], [$(`#sec${s}`), true]]) {
    b.hidden = !(src.remote && index.watched);
    b.onclick = () => { if (!P[s].clip) return; stop(); if (board && !P[s].clip.ring) return flash(`Clip ${s} has no ring. Fix its ring first, then center the sector.`); Fix.open({ board, id: P[s].id, name: label(index.clips.find(c => c.id === P[s].id)).join(" \u00b7 "), clip: P[s].clip, url: P[s].url, frame: P[s].shown, send: r => sendFix(board ? "sectors" : "ring_fixes", r) }); };
    }
  }
  $("#play").onclick = () => playing ? stop() : play();
  $("#prev").onclick = () => step(-1); $("#next").onclick = () => step(1);
  $("#scrub").oninput = e => { stop(); if (both()) setMaster(+e.target.value); };
  $("#offm").onclick = () => { off--; resync(); }; $("#offp").onclick = () => { off++; resync(); };
  $("#resetz").onclick = () => { for (const s of "AB") P[s].view = [1, 0, 0]; draw(); };
  $("#theme").onclick = () => { const dark = getComputedStyle(document.documentElement).colorScheme === "dark"; S.theme = dark ? "light" : "dark"; document.documentElement.dataset.theme = S.theme; save(); draw(); };

  addEventListener("keydown", e => {
    if ($("#cal").open || e.target.matches("select, input[type=range]") || e.ctrlKey || e.metaKey || e.altKey) return;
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

const SENT = { sectors: "Toe board sent. The angles are turned to it in about a minute if the desktop is on.", ring_fixes: "Ring sent. The clip is redone in about a minute if the desktop is on.", names: "Name sent. It changes in about a minute if the desktop is on.",
  types: "Throw type sent. The clip is redone in about a minute if the desktop is on.", both: "Name and throw type sent. They change in about a minute if the desktop is on." };
const sentText = dirs => SENT[dirs.length > 1 ? "both" : dirs[0]];
// a marked ring goes to Dropbox; the first time, Dropbox has to be asked for permission to save
async function sendFix(dir, fix) {
  if (!src.canSave) {
    Fix.panel(true);
    $("#fixback").onclick = () => Fix.panel(false);
    $("#fixgo").onclick = () => src.askToSave([[dir, fix]]);
    return;
  }
  await src.saveRequest(dir, fix);
  Fix.close();
  flash(SENT[dir]);
  queue(true);
}
// giving a throw to another athlete, or another type, the same way
const Ren = {
  open(c) {
    this.clip = c;
    const names = people(index.clips).filter(g => g !== REF).map(g => GROUP[g] ?? g), now = c.group === REF ? "" : GROUP[c.group] ?? c.group;
    $("#renwhat").textContent = label(c).join(" \u00b7 ");
    $("#renname").value = now;
    $("#rennames").replaceChildren(...[...names, ""].map(n => {
      const b = el("button", { type: "button", textContent: n || "No name", onclick: () => { $("#renname").value = n; this.mark(); } }); b.dataset.n = n; return b; }));
    $("#rentype").replaceChildren(new Option(c.type_set || !c.type ? "Detect it" : `Detected: ${c.type === "unclear" ? "unclear" : KINDS[c.type].toLowerCase()}`, ""), ...Object.entries(KINDS).map(([k, t]) => new Option(t, k)));
    $("#rentype").value = this.kind = c.type_set ? c.type : "";
    $("#renmsg").textContent = "";
    this.was = now; this.panel(false); this.mark();
    $("#ren").showModal();
  },
  value: () => $("#renname").value.trim().replace(/\s+/g, " "),
  mark() {
    const v = this.value();
    for (const b of $("#rennames").children) b.setAttribute("aria-pressed", b.dataset.n.toLowerCase() === v.toLowerCase());
    $("#renok").disabled = v === this.was && $("#rentype").value === this.kind;
  },
  panel(ask) { $("#renform").hidden = ask; $("#renask").hidden = !ask; },
  async send() {
    const v = this.value();
    if (v && (!/^[\p{L}\p{N}]/u.test(v) || /[\\/:*?"<>|]/.test(v))) { $("#renmsg").textContent = "Use letters, digits and spaces."; return; }
    const base = { version: 1, clip: this.clip.id, made: new Date().toISOString() }, kind = $("#rentype").value, todo = [];
    if (kind !== this.kind) todo.push(["types", { ...base, type: kind || null }]);
    if (v !== this.was) todo.push(["names", { ...base, athlete: v || null }]);
    if (!src.canSave) { this.panel(true); $("#rengo").onclick = () => src.askToSave(todo); return; }
    $("#renok").disabled = true; $("#renmsg").textContent = "Sending\u2026";
    try { for (const r of todo) await src.saveRequest(...r); } catch (e) { $("#renmsg").textContent = e.message; $("#renok").disabled = false; return; }
    $("#ren").close(); $("#cal").close();
    flash(sentText(todo.map(r => r[0])));
    queue(true);
  },
};
let flashed = 0;
function flash(t) { say(t); clearTimeout(flashed); flashed = setTimeout(() => { if ($("#status").textContent === t) say(""); }, 12000); }

// what the desktop is doing with the uploads, and whether there are new throws to load
let polling = 0;
async function queue(soon = false) {
  clearTimeout(polling);
  try {
    const { videos, fixes = [], sectors = [], types = [], names = [] } = await src.status(), n = s => videos.filter(v => v.state === s).length, busy = videos.find(v => v.state === "processing");
    const now = (await src.index()).clips, moved = new Map(names.filter(x => x.state === "done" && x.now !== x.clip).map(x => [x.clip, x.now])),
      gone = index.clips.filter(o => !now.some(c => c.id === o.id)).length,           // renamed: back under a new id
      named = gone > 0 || now.some(c => index.clips.some(o => o.id === c.id && o.raw !== c.group)),
      fresh = Math.max(0, now.filter(c => !index.clips.some(o => o.id === c.id)).length - gone), redone = now.filter(c => index.clips.some(o => o.id === c.id && o.version !== c.version)).length;
    const name = id => { const c = index.clips.find(c => c.id === id); return c ? label(c).join(" \u00b7 ") : id; }, recent = f => f.message && f.finished && Date.now() - new Date(f.finished.replace(" ", "T")) < 864e5, bad = fixes.filter(recent), wrong = names.filter(recent), work = fixes.find(f => f.state === "processing"), retype = types.find(f => f.state === "processing"), odd = types.filter(recent), boards = sectors.filter(f => f.state === "waiting" || f.state === "processing").length, lost = sectors.filter(recent), kinds = types.filter(f => f.state === "waiting").length, ring = fixes.filter(f => f.state === "waiting").length;
    const parts = [work && `Redoing the ring of ${name(work.clip)}`, ring && `${ring} ring fix${ring > 1 ? "es" : ""} waiting`, boards && "Centering a sector", lost.length && `Sector of ${name(lost[0].clip)}: ${lost[0].message}`, retype && `Redoing ${name(retype.clip)} with its new type`, kinds && `${kinds} type change${kinds > 1 ? "s" : ""} waiting`, odd.length && `Type of ${name(odd[0].clip)}: ${odd[0].message}`, bad.length && `Ring fix of ${name(bad[0].clip)}: ${bad[0].message}`, wrong.length && `Name of ${name(wrong[0].now)}: ${wrong[0].message}`, busy && `Processing ${busy.file.split("/").at(-1)}`, n("waiting") && `${n("waiting")} waiting`, n("failed") && `${n("failed")} failed`].filter(Boolean);
    $("#queue").replaceChildren(parts.join(" · "));
    $("#queue").title = videos.filter(v => v.state === "failed").map(v => `${v.file}: ${v.message}`).join("\n");
    // a renamed clip has a new id: stay on it
    const reload = () => { for (const s of ["a", "b"]) S[s] = moved.get(S[s]) ?? S[s]; save(); location.reload(); };
    if (fresh) $("#queue").append(" ", el("button", { className: "pill", textContent: `Show ${fresh} new throw${fresh > 1 ? "s" : ""}`, onclick: reload }));
    else if (redone) $("#queue").append(" ", el("button", { className: "pill", textContent: "Show the updated throw", onclick: reload }));
    else if (named) $("#queue").append(" ", el("button", { className: "pill", textContent: "Show the new name", onclick: reload }));
    if (work || ring || retype || kinds || boards) soon = true;
  } catch { /* offline for a moment: try again next time */ }
  polling = setTimeout(queue, soon === true ? 8000 : 30000);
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
  let news = "";
  try {
    src = await openSource();
    if (src.remote) {
      let refused = "";
      try { await src.finish(); } catch (e) { if (!src.token) throw e; refused = e.message; }
      const todo = src.takeRequests().filter(r => r[0] in SENT), what = todo.map(r => ({ names: "name", types: "throw type", ring_fixes: "ring", sectors: "toe board" })[r[0]]).join(" and ");
      if (todo.length && src.token) {
        if (src.canSave) try { for (const r of todo) await src.saveRequest(...r); news = sentText(todo.map(r => r[0])); } catch (e) { news = `The ${what} wasn't sent: ${e.message}`; }
        else news = `The ${what} wasn't sent: ${refused || "the Dropbox app isn't allowed to save yet. Its owner has to turn on files.content.write in its Permissions tab."}`;
      }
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
  if (index.me) GROUP.mine = index.me;
  index.clips = order(index.clips);
  bind();
  const ids = index.clips.map(c => c.id), mine = index.clips.filter(c => c.group === "mine" || index.watched).map(c => c.id);
  const a = ids.includes(S.a) ? S.a : mine[0] ?? ids[0], b = ids.includes(S.b) ? S.b : mine[1] ?? ids[1] ?? ids[0];
  const ok = await Promise.all([P.A.load(a), P.B.load(b)]);
  if (ok.every(Boolean)) { S.a = a; S.b = b; resync(false); }
  if (news) flash(news);
}
start();
