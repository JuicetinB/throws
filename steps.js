// The screen for moving a step (a foot landing or leaving, the release) frame by frame. It opens zoomed in on the feet.
// How far a step can move follows shotput/steps.py (limits).
import { Fix } from "./ring.js";

const $ = q => document.querySelector(q), clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
const NAME = { start: "Weight starts", lift: "Right lifts", land: "Right lands", R_off: "Right leaves", L_off: "Left leaves", R_TD: "Right lands", L_TD: "Left lands", R_lift: "Right lifts", release: "Release", R_rev: "Reverse lands" };
const name = k => { const m = /^(lift|land)(\d+)$/.exec(k); return m ? `${NAME[m[1]]} ${m[2]}` : NAME[k] ?? k; };

export function limits(k, found, now, n) {
  if (k === "R_lift") return [(now.R_TD ?? -1) + 1, n - 1];
  const order = Object.keys(found).filter(q => q !== "R_lift").sort((p, q) => found[p] - found[q]), i = order.indexOf(k), p = order[i - 1], q = order[i + 1];
  return [p === undefined ? 0 : now[p] + (found[p] < found[k]), q === undefined ? n - 1 : now[q] - (found[q] > found[k])];
}

export const Steps = {
  // picture <-> screen and the gestures are the ring screen's; there is nothing to mark, so a tap does nothing
  still: true, pts: [], seek: Fix.seek, least: Fix.least, settle: Fix.settle, zoom: Fix.zoom, gestures: Fix.gestures,

  // o: {id, name, clip, url (of its video), send(payload)}
  open(o) {
    Object.assign(this, o, { view: null, asked: null });
    if (!this.video) this.bind();
    const { found, hand } = o.clip.steps;
    this.found = found; this.was = { ...found, ...hand }; this.now = { ...this.was };
    this.keys = Object.keys(found).sort((p, q) => this.was[p] - this.was[q]);
    this.video.src = o.url;
    this.video.onloadeddata = () => { this.video.play().then(() => this.video.pause()).catch(() => {}).then(() => this.seek()); };
    $("#stpname").textContent = o.name;
    $("#stplist").replaceChildren(...this.keys.map(k => { const b = document.createElement("button"); b.dataset.k = k; b.onclick = () => this.choose(k); return b; }));
    this.panel(false);
    $("#stp").showModal();
    this.choose(this.keys.find(k => k !== "start") ?? this.keys[0]);
  },
  close() { $("#stp").close(); },
  bind() {
    this.video = $("#stp video"); this.box = $("#stp .stage");
    this.video.onseeked = () => { const f = this.asked; this.asked = null; if (f !== this.frame) this.seek(); this.draw(); };
    $("#stp").addEventListener("close", () => { this.video.removeAttribute("src"); this.video.load(); });
    $("#stpclose").onclick = () => this.close();
    $("#stpless").onclick = () => this.move(-1); $("#stpmore").onclick = () => this.move(1);
    $("#stpfound").onclick = () => { this.now[this.key] = this.found[this.key]; this.go(); };
    $("#stpfeet").onclick = () => this.focus();
    $("#stpin").onclick = () => this.zoom(this.box.clientWidth / 2, this.box.clientHeight / 2, 1.6);
    $("#stpout").onclick = () => this.zoom(this.box.clientWidth / 2, this.box.clientHeight / 2, 1 / 1.6);
    $("#stpsend").onclick = () => this.submit();
    $("#stp").addEventListener("keydown", e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); this.move(e.key === "ArrowLeft" ? -1 : 1); } });
    new ResizeObserver(() => { this.view = null; this.draw(); }).observe(this.box);
    this.gestures();
  },
  choose(k) { this.key = k; this.view = null; this.go(); },
  move(d) {
    const [lo, hi] = limits(this.key, this.found, this.now, this.clip.n), f = this.now[this.key] + d;
    if (f < lo || f > hi) return;
    this.now[this.key] = f; this.go();
  },
  go() {
    const k = this.key, f = this.frame = this.now[k], [lo, hi] = limits(k, this.found, this.now, this.clip.n), d = f - this.found[k];
    for (const b of $("#stplist").children) {
      const q = b.dataset.k, m = this.now[q] - this.found[q];
      b.textContent = name(q) + (m ? ` (${m > 0 ? "+" : "−"}${Math.abs(m)})` : ""); b.setAttribute("aria-pressed", q === k);
    }
    $("#stpless").disabled = f <= lo; $("#stpmore").disabled = f >= hi; $("#stpfound").disabled = !d;
    $("#stpinfo").classList.remove("bad");
    $("#stpinfo").textContent = `${name(k)}: frame ${f}, ` + (d ? `${Math.abs(d)} frame${Math.abs(d) === 1 ? "" : "s"} ${d > 0 ? "later" : "earlier"} than detected.` : "as detected.") + (f <= lo || f >= hi ? " It can't pass the step next to it." : "");
    $("#stpsend").disabled = this.keys.every(q => this.now[q] === this.was[q]);
    this.seek(); this.draw();
  },
  // the feet, or the whole body where the arms are what counts
  focus() {
    const { kp, size: [W, H] } = this.clip, whole = this.key === "start" || this.key === "release", at = j => [kp[(this.frame * 23 + j) * 2], kp[(this.frame * 23 + j) * 2 + 1]];
    const pts = [...Array(23).keys()].slice(whole ? 0 : 15).map(at), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), leg = Math.hypot(...[0, 1].map(i => (at(11)[i] + at(12)[i] - at(15)[i] - at(16)[i]) / 2)) || H / 4;
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], pad = (whole ? 0.6 : 0.35) * leg, w = this.box.clientWidth, h = this.box.clientHeight;
    const k = clamp(Math.min(w / (x1 - x0 + 2 * pad), h / (y1 - y0 + 2 * pad)), this.least(), this.least() * 16);
    this.settle([k, w / 2 - (x0 + x1) / 2 * k, h / 2 - (y0 + y1) / 2 * k]);
  },
  draw() {
    if (!this.clip || !$("#stp").open || !this.box.clientWidth) return;
    if (!this.view) return this.focus();
    const [k, x, y] = this.view, [W, H] = this.clip.size;
    Object.assign(this.video.style, { width: `${W * k}px`, height: `${H * k}px`, transform: `translate(${x}px, ${y}px)` });
    $("#stptag").textContent = `${name(this.key)}, frame ${this.frame}`;
  },
  panel(ask) { $("#stptools").hidden = ask; $("#stpask").hidden = !ask; },
  async submit() {
    const steps = Object.fromEntries(this.keys.filter(k => this.now[k] !== this.found[k]).map(k => [k, this.now[k]]));
    $("#stpsend").disabled = true; $("#stpinfo").textContent = "Sending…";
    try { await this.send({ version: 1, clip: this.id, steps, made: new Date().toISOString() }); } catch (e) { $("#stpinfo").textContent = e.message; $("#stpinfo").classList.add("bad"); }
    $("#stpsend").disabled = false;
  },
};
