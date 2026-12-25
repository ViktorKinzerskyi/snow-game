/* Rooms by link. One player's browser hosts the room and passes messages on;
   the others connect straight to it (WebRTC through PeerJS). If the host
   leaves, the remaining players elect a new one by racing for the room's id. */
{
const PREFIX = "claude-snow-game-v1-";
const MAX_PLAYERS = 8, MAX_BYTES = 6000, SILENCE = 20000;
const LIB = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";
const LIB_HASH = "sha384-nlUQ8ZqCbvStErob+biJNzSgltf6urV3VGqhfIfzhmg9RXmpeRm76ELw0pYnKlTR";
const $ = (id) => document.getElementById(id);
const clean = (s) => String(s ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 18);
const roomInUrl = () => /^#[a-z0-9]{8,20}$/.test(location.hash) ? location.hash.slice(1) : "";
const store = {
  get name() { try { return localStorage.getItem("snow-name") || ""; } catch { return ""; } },
  set name(v) { try { localStorage.setItem("snow-name", v); } catch {} },
};

const loadLib = () => window.Peer ? Promise.resolve() : new Promise((ok, fail) => {
  const s = document.createElement("script");
  s.src = LIB; s.integrity = LIB_HASH; s.crossOrigin = "anonymous";
  s.onload = ok; s.onerror = () => { s.remove(); fail(new Error("PeerJS did not load")); };
  document.head.append(s);
});

class Room {
  constructor() {
    this.code = ""; this.state = "solo"; this.name = store.name;
    this.id = "me"; this.mine = {};
    this.others = new Map();      // id -> what that player shares
    this.guests = new Map();      // host only: id -> { conn, seen, budget }
    this.onPeersFns = []; this.onStateFns = [];
    this.run = 0;                 // bumps on every new attempt, so late events of old ones are ignored
    setInterval(() => this.beat(), 2500);
    addEventListener("pagehide", () => this.peer?.destroy());
    addEventListener("pageshow", (e) => { if (e.persisted && this.code) this.connect(); });
  }

  /* what the game uses */
  onPeers(fn) { this.onPeersFns.push(fn); this.changed(); }
  onConnection(fn) { this.onStateFns.push(fn); fn(this.state === "live"); }
  async presence(patch) {
    this.mine = { ...this.mine, ...patch };
    const d = this.shared();
    if (this.link) this.send(this.link, { t: "p", d });
    else for (const g of this.guests.values()) this.send(g.conn, { t: "p", id: this.id, d });
  }

  shared() { return { ...this.mine, n: this.name }; }
  send(conn, msg) { if (conn.open) try { conn.send(msg); } catch {} }
  setState(s) { this.state = s; for (const f of this.onStateFns) f(s === "live"); }
  changed() {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = 0;
      const peers = [{ peer: this.id, by: null, sameTab: true, kind: "viewer", presence: this.mine },
        ...[...this.others].map(([id, presence]) => ({ peer: id, by: id, sameTab: false, kind: "viewer", presence }))];
      for (const f of this.onPeersFns) f({ peers });
    });
  }
  put(id, d) {
    if (!d || typeof d !== "object" || typeof id !== "string" || id === this.id) return false;
    if (!this.others.has(id) && this.others.size >= MAX_PLAYERS) return false;
    try { if (JSON.stringify(d).length > MAX_BYTES) return false; } catch { return false; }
    this.others.set(id, d);
    this.changed();
    return true;
  }

  /* connecting */
  join(code, name) {
    this.name = clean(name) || "Player"; store.name = this.name;
    this.code = code;
    if (roomInUrl() !== code) history.replaceState(null, "", "#" + code);
    this.connect();
  }
  reset() {
    this.run++;
    clearTimeout(this.timer);
    this.link = null; this.guests.clear();
    const had = this.others.size;
    this.others.clear();
    if (had) this.changed();
    this.peer?.destroy(); this.peer = null;
  }
  retry(ms) {
    this.reset();
    this.timer = setTimeout(() => this.connect(), ms);
  }
  async connect() {
    this.reset();
    const run = this.run;
    if (this.state !== "failed") this.setState("connecting");
    try { await loadLib(); } catch { if (run === this.run) { this.setState("failed"); this.retry(6000); } return; }
    if (run === this.run) this.host(run);
  }
  host(run) {                     // the first one to claim the room's id is the host
    const peer = this.peer = new window.Peer(PREFIX + this.code);
    const live = () => run === this.run && peer === this.peer;
    peer.on("open", () => {
      if (!live()) return;
      this.id = "host-" + Math.random().toString(36).slice(2, 10);
      this.setState("live"); this.changed();
    });
    peer.on("connection", (conn) => live() && this.welcome(conn, live));
    peer.on("disconnected", () => { if (live()) setTimeout(() => { if (live() && peer.disconnected && !peer.destroyed) peer.reconnect(); }, 3000); });
    peer.on("error", (e) => {
      if (!live()) return;
      if (e.type === "unavailable-id" && this.state !== "live") { peer.destroy(); this.guest(run); }
      else if (this.state !== "live") { this.setState("failed"); this.retry(6000); }
    });
  }
  welcome(conn, live) {
    const id = conn.peer;
    conn.on("open", () => {
      if (!live()) return;
      if (this.guests.size >= MAX_PLAYERS - 1) { this.send(conn, { t: "full" }); setTimeout(() => conn.close(), 500); return; }
      this.guests.set(id, { conn, seen: Date.now(), budget: 90 });
      this.send(conn, { t: "w", id, all: [[this.id, this.shared()], ...this.others] });
    });
    conn.on("data", (m) => {
      const g = this.guests.get(id);
      if (!live() || !g || !m) return;
      g.seen = Date.now();
      if (m.t !== "p" || g.budget-- <= 0) return;
      if (this.put(id, m.d))
        for (const [other, o] of this.guests) if (other !== id) this.send(o.conn, { t: "p", id, d: m.d });
    });
    const gone = () => { if (live()) this.drop(id); };
    conn.on("close", gone); conn.on("error", gone);
  }
  drop(id) {
    const g = this.guests.get(id);
    if (!g) return;
    this.guests.delete(id); this.others.delete(id);
    g.conn.close();
    for (const o of this.guests.values()) this.send(o.conn, { t: "x", id });
    this.changed();
  }
  guest(run) {
    const peer = this.peer = new window.Peer();
    const live = () => run === this.run && peer === this.peer;
    const again = () => { if (live()) { if (this.state !== "live") this.setState("failed"); else this.setState("connecting"); this.retry(400 + Math.random() * 1600); } };
    this.timer = setTimeout(again, 7000);
    peer.on("error", again);
    peer.on("open", () => {
      if (!live()) return;
      const conn = peer.connect(PREFIX + this.code, { reliable: true });
      conn.on("data", (m) => {
        if (!live() || !m) return;
        this.heard = Date.now();
        if (m.t === "w" && Array.isArray(m.all)) {
          clearTimeout(this.timer);
          this.id = String(m.id); this.link = conn;
          for (const e of m.all) if (Array.isArray(e)) this.put(e[0], e[1]);
          this.send(conn, { t: "p", d: this.shared() });
          this.setState("live"); this.changed();
        }
        if (m.t === "p") this.put(m.id, m.d);
        if (m.t === "x") { this.others.delete(m.id); this.changed(); }
        if (m.t === "full") { this.reset(); this.code = ""; this.setState("full"); }
      });
      conn.on("close", again); conn.on("error", again);
    });
  }
  beat() {
    const now = Date.now();
    if (this.link) {
      this.send(this.link, { t: "h" });
      if (now - this.heard > SILENCE) this.connect();
    }
    for (const [id, g] of [...this.guests]) {
      g.budget = 90;              // about 36 updates a second each
      this.send(g.conn, { t: "h" });
      if (now - g.seen > SILENCE) this.drop(id);
    }
  }
}

const room = new Room();
const user = { profiles: async (ids) => Object.fromEntries(ids.map((id) => [id, { name: clean(room.others.get(id)?.n) }])) };

/* ---------- the invite window ---------- */
const box = $("invite"), nameField = $("name"), link = $("link");
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join("");
const show = () => {
  const joined = !!room.code;
  $("ask").hidden = joined; $("share").hidden = !joined;
  $("ask-title").textContent = roomInUrl() ? "Join the snowball fight" : "Play with friends";
  $("go").textContent = roomInUrl() ? "Join" : "Create a link";
  nameField.value = room.name;
  link.value = location.href;
  $("copy").textContent = "Copy link";
  if (!box.open) box.showModal();
  (joined ? $("copy") : nameField).focus();
};
$("ask").onsubmit = (e) => {
  e.preventDefault();
  const invited = roomInUrl();
  room.join(invited || newCode(), nameField.value);
  if (invited) box.close(); else show();
};
$("copy").onclick = async () => {
  try { await navigator.clipboard.writeText(link.value); $("copy").textContent = "Copied"; }
  catch { link.select(); $("copy").textContent = "Press ⌘C or Ctrl+C"; }
};
for (const b of box.querySelectorAll(".close")) b.onclick = () => box.close();
addEventListener("hashchange", () => { if (roomInUrl() && roomInUrl() !== room.code) location.reload(); });

window.snowTransport = {
  use: async (what) => what === "room" ? room : what === "user" ? user : null,
  note: (alone) => ({
    connecting: "Connecting…",
    failed: "Can't connect yet, trying again…",
    full: "This game is full.",
    live: alone ? "Online. Send the link to a friend" : "",
  })[room.state] || "",
  button() {
    const b = document.createElement("button");
    b.type = "button"; b.className = "invite";
    b.textContent = room.code ? "Invite link" : "Play with friends";
    b.onclick = show;
    return b;
  },
};
if (roomInUrl()) show();
}
