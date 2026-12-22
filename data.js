// Where the clips come from. The rest of the site only uses index(), status(), clip(id) and video(id).
import { DROPBOX } from "./config.js";

export class SourceError extends Error {
  constructor(code, message) { super(message); this.code = code; }          // code: "signin" | "folder" | "setup" | "other"
}

export class LocalSource {
  constructor(base) { this.base = base; }

  async get(path) {
    const r = await fetch(this.base + path.split("/").map(encodeURIComponent).join("/"), { cache: "no-cache" });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r;
  }
  async index() { return (await this.get("index.json")).json(); }
  async status() { return (await this.get("status.json")).json(); }       // only when index.watched
  async clip(id) { return (await this.get(`clips/${id}/clip.json`)).json(); }
  // the whole file, not a link: seeking is then exact and doesn't need range requests from the server
  async video(id) { return new Blob([await (await this.get(`clips/${id}/video.mp4`)).arrayBuffer()], { type: "video/mp4" }); }
}

// ---------------------------------------------------------------- Dropbox
// Sign-in is OAuth 2 with PKCE: no secret and no server. The token lasts a few hours and stays in this browser.
// It can only read. Permission to save is asked for when someone sends a ring fix, a toe board, a name or a throw type, and lasts as long as that sign-in.
const TOKEN = "dropbox-token", PENDING = "dropbox-signin", FOLDER = "dropbox-folder", REQUEST = "request", WRITE = "files.content.write";
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const home = () => location.origin + location.pathname.replace(/index\.html$/, "");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const go = url => location.assign(url);

export class DropboxSource extends LocalSource {
  constructor(leave = go) {
    super("");
    this.remote = true;
    this.leave = leave;
    this.folder = localStorage.getItem(FOLDER) || DROPBOX.folder;
  }

  get saved() {
    try {
      const t = JSON.parse(localStorage.getItem(TOKEN));
      return t && t.key === DROPBOX.appKey && t.until > Date.now() ? t : null;
    } catch { return null; }
  }
  get token() { return this.saved?.token ?? null; }
  get canSave() { return (this.saved?.scope ?? "").split(" ").includes(WRITE); }

  setFolder(path) {
    this.folder = "/" + path.trim().replace(/\\/g, "/").split("/").filter(Boolean).join("/");
    localStorage.setItem(FOLDER, this.folder);
  }

  async signIn(save = false) {
    const verifier = random(), state = random();
    const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
    this.leave("https://www.dropbox.com/oauth2/authorize?" + new URLSearchParams({
      client_id: DROPBOX.appKey, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state,
      redirect_uri: home(), scope: "files.metadata.read files.content.read" + (save ? ` ${WRITE}` : ""), token_access_type: "online" }));
  }

  // Back from Dropbox with ?code=... : swap it for a token, and take it out of the address bar.
  async finish() {
    const q = new URLSearchParams(location.search);
    if (!q.has("state") || !(q.has("code") || q.has("error"))) return;
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(PENDING)); } catch { /* treated as missing */ }
    sessionStorage.removeItem(PENDING);
    history.replaceState(null, "", home() + (isHere() ? "?dropbox" : ""));
    if (!p || p.state !== q.get("state")) throw new SourceError("signin", "That sign-in didn't start on this page. Please sign in again.");
    if (q.has("error")) throw new SourceError("signin", q.get("error") === "access_denied" ? "Dropbox access wasn't given." : `Dropbox said: ${q.get("error_description") || q.get("error")}`);
    const r = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", body: new URLSearchParams({
      code: q.get("code"), grant_type: "authorization_code", redirect_uri: home(), code_verifier: p.verifier, client_id: DROPBOX.appKey }) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.access_token) throw new SourceError("signin", `Sign-in failed: ${t.error_description || t.error || r.status}`);
    localStorage.setItem(TOKEN, JSON.stringify({ token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000, scope: t.scope, key: DROPBOX.appKey }));
  }

  async signOut() {
    const t = this.token;
    localStorage.removeItem(TOKEN);
    if (t) await fetch("https://api.dropboxapi.com/2/auth/token/revoke", { method: "POST", headers: { Authorization: `Bearer ${t}` } }).catch(() => {});
  }

  // --- requests: one small file per clip in results/ring_fixes/, sectors/, names/ or types/, which the desktop picks up
  async saveRequest(dir, body) {
    const r = await fetch("https://content.dropboxapi.com/2/files/upload", { method: "POST", body: new Blob([JSON.stringify(body)]), headers: {
      Authorization: `Bearer ${this.token}`, "Content-Type": "application/octet-stream", "Dropbox-API-Arg": this.arg({ path: `${this.folder}/${dir}/${body.clip}.json`, mode: "overwrite", mute: true }) } });
    if (r.ok) return;
    const what = await r.text().catch(() => "");
    if (what.includes("no_write_permission")) throw new SourceError("other", "You can only view the shared results folder. Ask its owner to let you edit it.");
    if (r.status === 401) throw new SourceError("other", "Dropbox didn't allow saving. Send it again to sign in once more.");
    throw new SourceError("other", `Dropbox couldn't save it (error ${r.status}). Try again.`);
  }
  // Signing in leaves the page, so the request waits in this tab until it is back.
  // requests: [[dir, body], ...]
  askToSave(requests) { sessionStorage.setItem(REQUEST, JSON.stringify(requests)); return this.signIn(true); }
  takeRequests() {
    const t = sessionStorage.getItem(REQUEST);
    sessionStorage.removeItem(REQUEST);
    try { return JSON.parse(t) ?? []; } catch { return []; }
  }

  // the argument travels in a header, which can't hold letters outside ASCII
  arg(o) { return JSON.stringify(o).replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")); }

  async get(path) {
    const arg = this.arg({ path: `${this.folder}/${path}` });
    for (let tries = 0; ; tries++) {
      const token = this.token;
      if (!token) throw new SourceError("signin", "Please sign in again: a sign-in lasts a few hours.");
      const r = await fetch("https://content.dropboxapi.com/2/files/download", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Dropbox-API-Arg": arg } });
      if (r.ok) return r;
      if ((r.status === 429 || r.status >= 500) && tries < 3) { await sleep(1000 * Math.min(+r.headers.get("Retry-After") || 2 ** tries, 20)); continue; }
      const text = await r.text().catch(() => "");
      let what = text.slice(0, 200) || `error ${r.status}`;
      try { what = JSON.parse(text).error_summary || what; } catch { /* some errors are plain text */ }
      if (what.startsWith("missing_scope")) { localStorage.removeItem(TOKEN); throw new SourceError("setup", "The Dropbox app isn't allowed to read files: turn on files.content.read in its Permissions tab, then sign in again."); }
      if (r.status === 401) { localStorage.removeItem(TOKEN); throw new SourceError("signin", "Please sign in again: a sign-in lasts a few hours."); }
      if (what.startsWith("path/")) throw path === "index.json" ? new SourceError("folder", `There are no results in ${this.folder}.`) : new SourceError("other", "it isn't in Dropbox (still uploading?)");
      throw new SourceError("other", `Dropbox: ${what}`);
    }
  }
}

const isHere = () => ["localhost", "127.0.0.1"].includes(location.hostname) || /^(192\.168|10)\./.test(location.hostname);

// On this computer the files next to the page, anywhere else Dropbox. Add ?dropbox to the address to try Dropbox here.
export async function openSource() {
  const q = new URLSearchParams(location.search), back = q.has("state") && (q.has("code") || q.has("error"));
  if (isHere() && !back && !q.has("dropbox")) return new LocalSource("data/");
  if (!DROPBOX.appKey) throw new SourceError("setup", "This site isn't connected to Dropbox yet: its app key is missing in config.js.");
  return new DropboxSource();
}
