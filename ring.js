// The ring in the picture: its outline, the camera pose that fits marked rim points (as shotput/ring.py does it), and the
// screen for marking them.
export const RING_R = 2.135 / 2;
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi), rad = d => d * Math.PI / 180;

// ---------------------------------------------------------------- geometry; 3x3 matrices are flat, row by row
const mul = (a, b) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j]));
const flip = a => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
const inv = m => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
};
export const camera = ([w, h]) => { const f = 0.78 * Math.max(w, h); return [f, 0, w / 2, 0, f, h / 2, 0, 0, 1]; };

// pose [yaw, pitch, roll, distance, height] -> floor (m) to picture (px)
export function homography([yaw, pitch, roll, d, h], K) {
  const [cz, sz, cp, sp, cr, sr] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
  const R = mul(mul(mul([cr, -sr, 0, sr, cr, 0, 0, 0, 1], [1, 0, 0, 0, cp, -sp, 0, sp, cp]), [0, -1, 0, 0, 0, -1, 1, 0, 0]), [cz, sz, 0, -sz, cz, 0, 0, 0, 1]);
  const t = i => R[3 * i] * d - R[3 * i + 2] * h;
  return mul(K, [R[0], R[1], t(0), R[3], R[4], t(1), R[6], R[7], t(2)]);
}
export function outline(H, r = RING_R, x0 = 0, y0 = 0) {
  return [...Array(120)].map((_, i) => {
    const a = Math.PI * i / 60, x = x0 + r * Math.cos(a), y = y0 + r * Math.sin(a), w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  });
}

// The 2.135 m circle in the picture of a clip. For a throw from a larger one it lies inside that, backs together (as in the ring view).
// H has the marked circle scaled to 2.135 m, so everything here is smaller by big.
export function virtual(H, clip) {
  const big = (clip.ring_d ?? 2 * RING_R) / (2 * RING_R), back = RING_R * (1 - 1 / big), a = (clip.sector_deg || 0) * Math.PI / 180;
  return outline(H, RING_R / big, -back * Math.cos(a), -back * Math.sin(a));
}

// distance of each point to the projected ring, px (Sampson)
function residuals(p, pts, K) {
  const I = inv(homography(p, K)), C = mul(mul(flip(I), [1, 0, 0, 0, 1, 0, 0, 0, -RING_R * RING_R]), I);
  return pts.map(([x, y]) => {
    const a = x * C[0] + y * C[3] + C[6], b = x * C[1] + y * C[4] + C[7], c = x * C[2] + y * C[5] + C[8];
    return (a * x + b * y + c) / (2 * Math.hypot(a, b) + 1e-12);
  });
}
const cost = r => r.reduce((s, v) => s + Math.sqrt(1 + (v / 3) ** 2) - 1, 0);

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let k = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[k][i])) k = r;
    [M[i], M[k]] = [M[k], M[i]];
    if (Math.abs(M[i][i]) < 1e-14) return null;
    for (let r = 0; r < n; r++) if (r !== i) { const q = M[r][i] / M[i][i]; for (let c = i; c <= n; c++) M[r][c] -= q * M[i][c]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function descend(p, pts, K, lo, hi, steps) {
  p = p.map((v, i) => clamp(v, lo[i], hi[i]));
  let r = residuals(p, pts, K), c = cost(r), lam = 1e-2;
  for (let s = 0; s < steps && lam < 1e9; s++) {
    const J = p.map((v, i) => { const e = 1e-5, up = [...p], dn = [...p]; up[i] += e; dn[i] -= e; const a = residuals(up, pts, K), b = residuals(dn, pts, K); return a.map((x, k) => (x - b[k]) / (2 * e)); });
    const w = r.map(v => 1 / Math.sqrt(1 + (v / 3) ** 2)), dot = (a, b) => a.reduce((t, x, k) => t + w[k] * x * b[k], 0);
    const A = J.map(a => J.map(b => dot(a, b))), g = J.map(a => -dot(a, r));
    let better = false;
    while (!better && lam < 1e9) {
      const d = solve(A.map((row, i) => row.map((v, j) => i === j ? v * (1 + lam) + 1e-12 : v)), g);
      const q = d && p.map((v, i) => clamp(v + d[i], lo[i], hi[i])), rq = q && residuals(q, pts, K), cq = q ? cost(rq) : Infinity;
      if (cq < c) { better = true; if (c - cq < 1e-10 * c) lam = 1e9; p = q; r = rq; c = cq; lam = Math.max(lam / 5, 1e-9); } else lam *= 4;
    }
  }
  return [c, p];
}
export function fitRing(pts, size, height = null) {
  const K = camera(size), lo = [-Math.PI / 2, rad(-30), rad(-30), 1.5, 0.2], hi = [Math.PI / 2, rad(80), rad(30), 30, 6];
  if (height) { lo[4] = Math.max(0.05, height - 0.05); hi[4] = height + 0.05; }
  const u = Math.atan((pts.reduce((s, p) => s + p[0], 0) / pts.length - K[2]) / K[0]), all = [];
  for (const y of [-0.15, 0, 0.15]) for (const t of height ? [1, 3, 5, 10, 15, 30, 50] : [5, 15, 30, 50]) for (const d of [3, 5, 8]) for (const h of height ? [height] : [0.7, 1.5])
    all.push(descend([y - u, rad(t), 0, d, h], pts, K, lo, hi, 12));
  const rms = q => residuals(q, pts, K).reduce((s, v) => s + v * v, 0);
  const [, p] = all.sort((a, b) => a[0] - b[0]).slice(0, 4).map(([, q]) => descend(q, pts, K, lo, hi, 200)).sort((a, b) => rms(a[1]) - rms(b[1]))[0];
  return { pose: p, H: homography(p, K), err: residuals(p, pts, K).map(Math.abs) };
}

// ---------------------------------------------------------------- the toe board, as shotput/sector.py measures it
export const BOARD_SPAN = 1.21 / RING_R * 180 / Math.PI;           // it covers this much of the rim, seen from the ring's centre
// Directions (deg, positive = left of the camera's line) from the ring's centre to the rim behind each point. The board is upright on
// the rim, so only the ray's horizontal direction counts, not the height of the tap on the board. null: the ray misses the ring.
export function boardAngles(H, K, pts) {
  const M = mul(inv(K), H), s = 1 / Math.hypot(M[0], M[3], M[6]), [r1, r2, t] = [0, 1, 2].map(j => [M[j] * s, M[3 + j] * s, M[6 + j] * s]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], I = inv(K), cx = -dot(r1, t), cy = -dot(r2, t);        // the camera, on the floor
  return pts.map(([x, y]) => {
    const q = [0, 1, 2].map(i => I[3 * i] * x + I[3 * i + 1] * y + I[3 * i + 2]), vx = dot(r1, q), vy = dot(r2, q), n = Math.hypot(vx, vy);
    const b = (cx * vx + cy * vy) / n, disc = b * b - (cx * cx + cy * cy - RING_R * RING_R);
    if (!(disc >= 0)) return null;
    const k = (-b + Math.sqrt(disc)) / n;
    return Math.atan2(cy + k * vy, cx + k * vx) * 180 / Math.PI;
  });
}

// Weight throw: direction (deg) from the ring's centre to a point on the floor, as sector.measure_floor. null: above the horizon or too near the centre.
export function floorAngle(H, [x, y]) {
  const I = inv(H), w = I[6] * x + I[7] * y + I[8], X = (I[0] * x + I[1] * y + I[2]) / w, Y = (I[3] * x + I[4] * y + I[5]) / w;
  return (H[6] * X + H[7] * Y + H[8]) * H[8] <= 0 || Math.hypot(X, Y) < 0.5 * RING_R ? null : Math.atan2(Y, X) * 180 / Math.PI;
}

// ---------------------------------------------------------------- the marking screen
const $ = q => document.querySelector(q);
export const Fix = {
  // o: {board (mark the toe board, not the ring), circle (its diameter now, m), id, name, clip, url (of its video), frame, send(payload)}
  open(o) {
    Object.assign(this, o, { pts: [], sel: -1, fit: null, view: null, asked: null });
    if (!this.video) this.bind();
    this.video.src = o.url;
    this.video.onloadeddata = () => { this.video.play().then(() => this.video.pause()).catch(() => {}).then(() => this.seek()); };
    $("#fixname").textContent = o.name;
    $("#fixtitle").textContent = o.board ? "Center the sector" : "Mark the ring";
    $("#fixsend").textContent = o.board ? "Use this center" : "Use this ring";
    $("#fixtall").hidden = $("#fixround").hidden = $("#fixsize").hidden = o.board; $("#fixcircle").value = o.circle === 2.5 ? "2.5" : "2.135"; $("#fixnone").hidden = !(o.board && o.clip.sector_deg);
    $("#fixframe").max = o.clip.n - 1; $("#fixframe").value = o.frame;
    $("#fixheight").value = "";
    this.floor = !!(o.board && o.clip.weight);                      // no toe board: one point on the floor instead of its two ends
    this.panel(false);
    $("#fix").showModal();
    this.update();
  },
  close() { $("#fix").close(); },
  bind() {
    this.video = $("#fix video"); this.box = $("#fix .stage"); this.canvas = $("#fix canvas");
    this.video.onseeked = () => { const f = this.asked; this.asked = null; if (f !== this.frame) this.seek(); this.draw(); };
    $("#fix").addEventListener("close", () => { this.video.removeAttribute("src"); this.video.load(); });
    $("#fixclose").onclick = () => this.close();
    $("#fixframe").oninput = e => { this.frame = +e.target.value; this.seek(); this.board ? this.update() : this.draw(); };
    $("#fixdel").onclick = () => { this.pts.splice(this.sel, 1); this.sel = this.pts.length - 1; this.update(); };
    $("#fixclear").onclick = () => { this.pts = []; this.sel = -1; this.update(); };
    $("#fixheight").oninput = $("#fixcircle").onchange = () => this.update(); $("#fixsize").onclick = () => this.submit(false, true);
    $("#fixin").onclick = () => this.zoom(this.box.clientWidth / 2, this.box.clientHeight / 2, 1.6);
    $("#fixout").onclick = () => this.zoom(this.box.clientWidth / 2, this.box.clientHeight / 2, 1 / 1.6);
    $("#fixsend").onclick = () => this.submit(); $("#fixnone").onclick = () => this.submit(true);
    new ResizeObserver(() => { this.view = null; this.draw(); }).observe(this.box);
    this.gestures();
  },
  seek() {
    const t = (Math.min(this.frame, this.clip.n_video - 1) + 0.5) / this.clip.fps;
    if (this.asked !== null || !this.video.readyState || Math.abs(this.video.currentTime - t) < 0.25 / this.clip.fps) return;
    this.asked = this.frame; this.video.currentTime = t;
  },

  // --- picture <-> screen: view = [px per source px, left, top]
  least() { const [W, H] = this.clip.size; return Math.min(this.box.clientWidth / W, this.box.clientHeight / H); },
  settle([k, x, y]) {                                              // no gaps at the sides; centred when smaller than the screen
    const side = (v, len, room) => len <= room ? (room - len) / 2 : clamp(v, room - len, 0), [W, H] = this.clip.size;
    this.view = [k, side(x, W * k, this.box.clientWidth), side(y, H * k, this.box.clientHeight)];
    this.draw();
  },
  zoom(mx, my, q) { const [k, x, y] = this.view, k2 = clamp(k * q, this.least(), this.least() * 16); this.settle([k2, mx - (mx - x) * k2 / k, my - (my - y) * k2 / k]); },
  gestures() {
    const b = this.box, on = new Map(), at = e => { const r = b.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let start = null, grab = -1, moved = false;
    b.addEventListener("wheel", e => { e.preventDefault(); this.zoom(...at(e), Math.exp(-clamp(e.deltaY, -200, 200) / 300)); }, { passive: false });
    b.addEventListener("pointerdown", e => {
      if (e.target.closest("button")) return;
      const p = at(e); on.set(e.pointerId, p); b.setPointerCapture(e.pointerId);
      if (on.size > 1) { moved = true; grab = -1; return; }
      start = p; moved = false;
      const [k, x, y] = this.view, d = this.pts.map(q => Math.hypot(q[0] * k + x - p[0], q[1] * k + y - p[1])), near = Math.min(...d, Infinity);
      grab = near < (e.pointerType === "mouse" ? 12 : 26) ? d.indexOf(near) : -1;
      if (grab >= 0) { this.sel = grab; this.draw(); }
    });
    b.addEventListener("pointermove", e => {
      if (!on.has(e.pointerId)) return;
      const p = at(e), was = on.get(e.pointerId), [k, x, y] = this.view;
      if (on.size === 2) {
        const o = [...on].find(([id]) => id !== e.pointerId)[1], len = q => Math.hypot(q[0] - o[0], q[1] - o[1]);
        this.zoom((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, len(p) / Math.max(len(was), 1));
        this.settle([this.view[0], this.view[1] + (p[0] - was[0]) / 2, this.view[2] + (p[1] - was[1]) / 2]);
      } else {
        if (!moved && Math.hypot(p[0] - start[0], p[1] - start[1]) < 7) return;            // a shaky tap is still a tap
        const from = moved ? was : start; moved = true;
        // a point moves with the finger, not to it, so the finger can stay beside it
        if (grab >= 0) { const q = this.pts[grab]; q[0] += (p[0] - from[0]) / k; q[1] += (p[1] - from[1]) / k; this.update(); }
        else this.settle([k, x + p[0] - from[0], y + p[1] - from[1]]);
      }
      on.set(e.pointerId, p);
    });
    const up = e => {
      if (!on.delete(e.pointerId) || on.size || moved || grab >= 0 || this.still || e.type !== "pointerup") return;
      const [k, x, y] = this.view, q = [(start[0] - x) / k, (start[1] - y) / k];
      if (this.pts.length >= (this.floor ? 1 : this.board ? 2 : 40) || q[0] < 0 || q[1] < 0 || q[0] > this.clip.size[0] || q[1] > this.clip.size[1]) return;
      this.sel = this.pts.push(q) - 1; this.update();
    };
    for (const n of ["pointerup", "pointercancel"]) b.addEventListener(n, up);
  },

  height() { const t = $("#fixheight").value.trim().replace(",", "."), h = +t; return !t ? null : h >= 0.05 && h <= 5 ? h : NaN; },
  ringNow() { const H = this.clip.ring?.H?.slice(9 * this.frame, 9 * this.frame + 9); return H?.length === 9 && H[0] !== null ? H : null; },
  updateFloor() {
    const n = this.pts.length, H = this.ringNow(), a = H && n ? floorAngle(H, this.pts[0]) : null, bad = !H || n > 0 && a === null;
    this.mid = a;
    $("#fixinfo").textContent = !H ? "This frame has no ring: choose another one." : !n ? "Tap the floor in the middle of the sector, well in front of the ring. The painted centre line is best."
      : bad ? "That point gives no direction. Put it on the floor, outside the ring." : `The throw goes ${Math.abs(a).toFixed(0)}\u00b0 to the ${a > 0 ? "left" : "right"} of the camera's line.`;
    $("#fixinfo").classList.toggle("bad", bad);
    $("#fixframe").disabled = n > 0; $("#fixdel").disabled = $("#fixclear").disabled = !n; $("#fixsend").disabled = a === null;
    this.draw();
  },
  updateBoard() {
    if (this.floor) return this.updateFloor();
    const n = this.pts.length, H = this.ringNow(), a = H && n ? boardAngles(H, camera(this.clip.size), this.pts) : [];
    let t = ["Tap one end of the toe board. Pinch or use + to zoom in.", "Now tap its other end.", ""][n], bad = false;
    this.mid = null;
    if (!H) { t = "This frame has no ring: choose another one."; bad = true; }
    else if (a.includes(null)) { t = "That point isn't above the ring. Drag it onto the end of the toe board, or fix the ring first."; bad = true; }
    else if (n === 2) {
      const deg = (a[0] + a[1]) / 2, span = Math.abs(a[1] - a[0]);
      this.mid = span > 0.5 * BOARD_SPAN && span < 1.5 * BOARD_SPAN ? deg : null;         // else it can't be the board's two ends: not sent
      t = Math.abs(deg) < 0.05 ? "The sector is straight ahead of the camera." : `The sector's center is ${Math.abs(deg).toFixed(1)}\u00b0 to the ${deg > 0 ? "left" : "right"} of the camera's line.`;
      if (span < 0.75 * BOARD_SPAN || span > 1.25 * BOARD_SPAN) { t += ` The ends are ${span.toFixed(0)}\u00b0 apart, but a toe board spans ${BOARD_SPAN.toFixed(0)}\u00b0: check the points and the ring.`; bad = true; }
    }
    $("#fixinfo").textContent = t; $("#fixinfo").classList.toggle("bad", bad);
    $("#fixframe").disabled = n > 0; $("#fixdel").disabled = $("#fixclear").disabled = !n;
    $("#fixsend").disabled = this.mid === null;
    this.draw();
  },
  update() {
    if (this.board) return this.updateBoard();
    const n = this.pts.length, h = this.height(), big = +$("#fixcircle").value / (2 * RING_R);        // a discus circle is fitted as a 2.135 m one
    this.fit = n >= 5 && !Number.isNaN(h) ? fitRing(this.pts, this.clip.size, h && h / big) : null;
    let t = "", bad = false;
    if (Number.isNaN(h)) { t = "The phone's height must be between 0.05 and 5 m."; bad = true; }
    else if (!this.fit) t = n ? `${n} of at least 5 points. Spread them as far around the ring as you can see.` : "Tap points on the ring's rim. Pinch or use + to zoom in, drag a point to adjust it.";
    else {
      const far = Math.max(...this.fit.err), [d, up] = this.fit.pose.slice(3).map(v => v * big);
      t = `Green is the ring through your ${n} points: phone ${up.toFixed(2)} m up, ${d.toFixed(1)} m from its centre.`;
      if (far > 0.004 * Math.max(...this.clip.size)) { t += " A point is off the line: check it's on the rim."; bad = true; }
      else if (up < 0.3 || up > 2.5 || d < 2 || d > 15) { t += " That's an unlikely place for the phone: spread the points wider."; bad = true; }
      else if (n < 6) t += " A few more points make it safer.";
    }
    $("#fixinfo").textContent = t; $("#fixinfo").classList.toggle("bad", bad);
    $("#fixframe").disabled = n > 0; $("#fixdel").disabled = $("#fixclear").disabled = !n;
    $("#fixsend").disabled = !this.fit; $("#fixsize").disabled = +$("#fixcircle").value === (this.circle === 2.5 ? 2.5 : 2.135);
    this.draw();
  },
  draw() {
    if (!this.clip || !$("#fix").open || !this.box.clientWidth) return;
    if (!this.view) return this.settle([this.least(), 0, 0]);
    const [k, x, y] = this.view, w = this.box.clientWidth, h = this.box.clientHeight, r = window.devicePixelRatio || 1, cv = this.canvas, [W, H] = this.clip.size;
    Object.assign(this.video.style, { width: `${W * k}px`, height: `${H * k}px`, transform: `translate(${x}px, ${y}px)` });
    cv.width = Math.round(w * r); cv.height = Math.round(h * r);
    const g = cv.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0);
    const line = (M, col, dash) => {                               // on a dark edge, to show on light concrete too
      g.beginPath(); for (const [a, b] of outline(M)) g.lineTo(a * k + x, b * k + y); g.closePath();
      for (const [c, lw, da] of [["#000000a0", 4, dash], [col, 2, dash]]) { g.strokeStyle = c; g.lineWidth = lw; g.setLineDash(da); g.stroke(); }
      g.setLineDash([]);
    };
    const old = this.ringNow();
    if (old) line(old, "#d0d0d0", [6, 5]);
    if (this.board && old && this.mid !== null && this.pts.length === (this.floor ? 1 : 2)) {       // green: from the ring's centre to the middle of the board
      const at = (r, d) => { const X = r * Math.cos(rad(d)), Y = r * Math.sin(rad(d)), w = old[6] * X + old[7] * Y + old[8]; return [(old[0] * X + old[1] * Y + old[2]) / w * k + x, (old[3] * X + old[4] * Y + old[5]) / w * k + y]; };
      for (const [c, lw] of [["#000000a0", 5], ["#3cff3c", 3]]) { g.strokeStyle = c; g.lineWidth = lw; g.beginPath(); g.moveTo(...at(0, 0)); g.lineTo(...at(RING_R, this.mid)); g.stroke(); }
    }
    if (this.fit) line(this.fit.H, "#3cff3c", []);
    this.pts.forEach(([a, b], i) => {
      const X = a * k + x, Y = b * k + y, c = i === this.sel ? "#ffffff" : "#ffd83c";
      for (const [col, lw] of [["#000000", 4], [c, 2]]) { g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); g.arc(X, Y, 8, 0, 7); g.stroke(); }
      g.fillStyle = c; g.fillRect(X - 1, Y - 1, 2, 2);
    });
  },

  // ask: true shows the step before Dropbox's permission page
  panel(ask) { $("#fixtools").hidden = ask; $("#fixask").hidden = !ask; $("#fixinfo").hidden = ask; if (!ask && this.clip) this.update(); },
  // size: the same ring, taken as the chosen circle; the marks aren't sent
  async submit(none = false, size = false) {
    const h = this.height(), send = $("#fixsend"), only = $("#fixsize"), off = send.disabled, off2 = only.disabled, circle = +$("#fixcircle").value;
    const payload = this.board ? { version: 1, clip: this.id, frame: this.frame, points: none ? null : this.pts.map(p => p.map(v => Math.round(v * 10) / 10)), video_size: this.clip.size, made: new Date().toISOString() }
      : size ? { version: 1, clip: this.id, points: null, circle, made: new Date().toISOString() } : { version: 1, clip: this.id, circle, frame: this.frame, points: this.pts.map(p => p.map(v => Math.round(v * 10) / 10)), camera_height: h, video_size: this.clip.size };
    send.disabled = only.disabled = true; $("#fixinfo").textContent = "Sending…";
    try { await this.send(payload); } catch (e) { $("#fixinfo").textContent = e.message; $("#fixinfo").classList.add("bad"); }
    send.disabled = off; only.disabled = off2;
  },
};
