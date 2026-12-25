/* Rooms by link. Players talk through two public MQTT relays at once, so one
   of them may be down. Everything is encrypted with a key made from the code
   in the link: the relays, and anyone listening there, see only noise. */
{
const RELAYS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
const MAX_PLAYERS = 8, MAX_BYTES = 6000;
const PACE = 90;                  // ms between updates while something is moving
const ALIVE = 2000;               // ms between updates while nothing is
const $ = (id) => document.getElementById(id);
const clean = (s) => String(s ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 18);
const roomInUrl = () => /^#[a-z0-9]{8,20}$/.test(location.hash) ? location.hash.slice(1) : "";
const store = {
  get name() { try { return localStorage.getItem("snow-name") || ""; } catch { return ""; } },
  set name(v) { try { localStorage.setItem("snow-name", v); } catch {} },
};

const utf8 = new TextEncoder(), text = new TextDecoder();
const random = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 36).toString(36)).join("");

/* Just enough MQTT 3.1.1 to join one topic: connect, subscribe, publish, ping. */
class Relay {
  constructor(url, topic, me, onData, onState) {
    Object.assign(this, { url, topic, me, onData, onState, ready: false, wait: 1500 });
    this.open();
  }
  packet(type, ...parts) {
    const body = parts.flatMap((p) => typeof p === "string" ? [...this.str(p)] : [...p]), size = [];
    let n = body.length;
    do { size.push(n % 128 | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
    if (this.ws?.readyState === 1) this.ws.send(new Uint8Array([type, ...size, ...body]));
  }
  str(s) { const b = utf8.encode(s); return [b.length >> 8, b.length & 255, ...b]; }
  open() {
    const ws = this.ws = new WebSocket(this.url, "mqtt");
    ws.binaryType = "arraybuffer";
    this.buf = new Uint8Array(0);
    const slow = setTimeout(() => ws.close(), 8000);
    ws.onopen = () => this.packet(0x10, "MQTT", [4, 2, 0, 60], "snow" + random(16));
    ws.onmessage = (e) => { if (ws === this.ws && e.data instanceof ArrayBuffer) this.read(new Uint8Array(e.data), slow); };
    ws.onclose = () => {
      clearTimeout(slow); clearInterval(this.ping);
      if (ws !== this.ws) return;
      this.ready = false; this.onState();
      this.again = setTimeout(() => this.open(), this.wait);
      this.wait = Math.min(this.wait * 1.7, 15000);
    };
  }
  read(chunk, slow) {
    const all = new Uint8Array(this.buf.length + chunk.length);
    all.set(this.buf); all.set(chunk, this.buf.length);
    let at = 0;
    while (at < all.length) {
      let size = 0, i = at + 1, k = 1, b;
      do { if (i >= all.length) { this.buf = all.slice(at); return; } b = all[i++]; size += (b & 127) * k; k *= 128; } while (b & 128 && k < 3e8);
      if (size > 65536) { this.ws.close(); return; }
      if (i + size > all.length) break;
      const type = all[at] >> 4, body = all.subarray(i, i + size);
      if (type === 2) {
        if (body[1] !== 0) { this.ws.close(); return; }
        this.packet(0x82, [0, 1], this.topic + "/+", [0]);
      }
      if (type === 9) {
        clearTimeout(slow);
        this.ready = true; this.wait = 1500;
        this.ping = setInterval(() => this.packet(0xc0), 25000);
        this.onState();
      }
      if (type === 3) {
        const n = body[0] << 8 | body[1], from = text.decode(body.subarray(2, 2 + n));
        if (from !== `${this.topic}/${this.me}`) this.onData(body.slice(2 + n + (all[at] & 6 ? 2 : 0)));
      }
      at = i + size;
    }
    this.buf = all.slice(at);
  }
  publish(data) { if (this.ready && this.ws.bufferedAmount < 65536) this.packet(0x30, `${this.topic}/${this.me}`, data); }
  stop() { const ws = this.ws; this.ws = null; this.ready = false; clearTimeout(this.again); clearInterval(this.ping); ws?.close(); }
}

class Room {
  constructor() {
    this.code = ""; this.state = "solo"; this.name = store.name;
    this.id = random(16); this.mine = {}; this.seq = 0; this.sentAt = 0;
    this.others = new Map();      // id -> { d: what that player shares, seq, at }
    this.gone = new Set();
    this.relays = [];
    this.onPeersFns = []; this.onStateFns = [];
    setInterval(() => this.beat(), 500);
    addEventListener("pagehide", () => { if (this.bye) for (const r of this.relays) r.publish(this.bye); });
  }

  /* what the game uses */
  onPeers(fn) { this.onPeersFns.push(fn); this.changed(); }
  onConnection(fn) { this.onStateFns.push(fn); fn(this.state === "live"); }
  async presence(patch) { this.mine = { ...this.mine, ...patch }; this.queue(); }

  setState(s) { if (s === this.state) return; this.state = s; for (const f of this.onStateFns) f(s === "live"); }
  changed() {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = 0;
      const peers = [{ peer: this.id, by: null, sameTab: true, kind: "viewer", presence: this.mine },
        ...[...this.others].map(([id, o]) => ({ peer: id, by: id, sameTab: false, kind: "viewer", presence: o.d }))];
      for (const f of this.onPeersFns) f({ peers });
    });
  }

  /* connecting */
  async join(code, name) {
    this.name = clean(name) || "Player"; store.name = this.name;
    this.code = code;
    if (roomInUrl() !== code) history.replaceState(null, "", "#" + code);
    this.setState("connecting");
    const hash = (s) => crypto.subtle.digest("SHA-256", utf8.encode(s));
    this.key = await crypto.subtle.importKey("raw", await hash("snow key " + code), "AES-GCM", false, ["encrypt", "decrypt"]);
    const topic = "snowfight1/" + Array.from(new Uint8Array(await hash("snow topic " + code)).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
    this.bye = await this.seal({ i: this.id, x: 1 });
    this.joinedAt = Date.now();
    this.relays = RELAYS.map((url) => new Relay(url, topic, this.id, (data) => this.hear(data), () => this.link()));
  }
  link() {
    if (this.relays.some((r) => r.ready)) { this.setState("live"); this.queue(); }
    else if (this.state === "live") this.setState("connecting");
  }
  leave(state) { for (const r of this.relays) r.stop(); this.relays = []; this.others.clear(); this.changed(); this.setState(state); }

  async seal(msg) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, utf8.encode(JSON.stringify(msg))));
    const out = new Uint8Array(12 + data.length);
    out.set(iv); out.set(data, 12);
    return out;
  }
  queue() {                       // at most one update per PACE, always the newest state
    if (this.timer || this.state !== "live") return;
    this.timer = setTimeout(async () => {
      this.timer = 0; this.sentAt = Date.now();
      const data = await this.seal({ i: this.id, q: ++this.seq, d: { ...this.mine, n: this.name } });
      for (const r of this.relays) r.publish(data);
    }, Math.max(0, this.sentAt + PACE - Date.now()));
  }
  async hear(data) {
    if (data.length > MAX_BYTES) return;
    let m;
    try { m = JSON.parse(text.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, this.key, data.slice(12)))); } catch { return; }
    if (typeof m?.i !== "string" || m.i.length > 24 || m.i === this.id || this.gone.has(m.i)) return;
    const o = this.others.get(m.i);
    if (m.x) { this.gone.add(m.i); if (this.others.delete(m.i)) this.changed(); return; }
    if (!m.d || typeof m.d !== "object" || !Number.isFinite(m.q)) return;
    if (o) {
      if (m.q <= o.seq) return;   // the same update from the other relay, or an old one
      o.seq = m.q; o.at = Date.now();
      if (JSON.stringify(o.d) === JSON.stringify(m.d)) return;
      o.d = m.d;
    } else {
      if (this.others.size >= MAX_PLAYERS - 1) { if (Date.now() - this.joinedAt < 4000) this.leave("full"); return; }
      this.others.set(m.i, { d: m.d, seq: m.q, at: Date.now() });
      this.queue();               // introduce yourself to the newcomer
    }
    this.changed();
  }
  beat() {
    const now = Date.now();
    if (this.state === "live" && now - this.sentAt > ALIVE) this.queue();
    if (this.state === "connecting" && now - this.joinedAt > 9000) this.setState("failed");
    if (this.state !== "live") return;
    for (const [id, o] of this.others) // a hidden tab is slowed down by the browser, so give it longer
      if (now - o.at > (o.d.z === 1 ? 90000 : 9000)) { this.others.delete(id); this.changed(); }
  }
}

const room = new Room();
const user = { profiles: async (ids) => Object.fromEntries(ids.map((id) => [id, { name: clean(room.others.get(id)?.d.n) }])) };

/* ---------- the invite window ---------- */
const box = $("invite"), nameField = $("name"), link = $("link");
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
  room.join(invited || random(16), nameField.value).catch(() => room.setState("failed"));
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
