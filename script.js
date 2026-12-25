{
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const TAU = Math.PI * 2;
const CELL = 3;        // px per column of the snow height map
const CORNER = 20;     // composer corner radius
const WORLD = 2600;    // width of the shared field, the same for every player
const GRAVITY = 900;
const MIN_BALL = 13;   // smallest ball worth stacking
const BUMPS = 13;      // points around the outline of a hand-rolled ball
// A ball's own shape: how far each outline point sticks out, and how it is turned
const lump = (rough) => ({ turn: rand(0, TAU), bumps: Array.from({ length: BUMPS }, () => rand(-rough, rough)) });
// Ball sizes for snowmen that nobody rolled by hand, from the bottom up
const SIZES = { 1: [20], 2: [21, 16], 3: [25, 19, 14.5] };
const COLORS = ["#d4774f", "#5fae7b", "#c56bb0", "#d6a63f", "#4fa9b8", "#cf5d63", "#9a7be0"];
const shade = (hex) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * .8).toString(16).padStart(2, "0")).join("");
const PELLET = lump(.16);
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- sound: everything is synthesised ---------- */
const sound = {
  on: true, ctx: null, step: 0, timer: 0,
  // Jingle Bells chorus (1857): [semitones from C5, beats]
  tune: [[4,1],[4,1],[4,2],[4,1],[4,1],[4,2],[4,1],[7,1],[0,1.5],[2,.5],[4,4],
         [5,1],[5,1],[5,1.5],[5,.5],[5,1],[4,1],[4,1],[4,.5],[4,.5],[4,1],[2,1],[2,1],[4,1],[2,2],[7,2],
         [4,1],[4,1],[4,2],[4,1],[4,1],[4,2],[4,1],[7,1],[0,1.5],[2,.5],[4,4],
         [5,1],[5,1],[5,1.5],[5,.5],[5,1],[4,1],[4,1],[4,.5],[4,.5],[7,1],[7,1],[5,1],[2,1],[0,4],[null,8]],
  wake() {
    if (!this.on) return;
    try {
      if (!this.ctx) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        const len = this.ctx.sampleRate / 2;
        this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      this.ctx.resume().catch(() => {});
      if (!this.timer) this.music();
    } catch { this.ctx = null; }
  },
  music() {
    if (!this.on) { this.timer = 0; return; }
    const [n, beats] = this.tune[this.step++ % this.tune.length];
    if (n !== null && !document.hidden) this.tone(523.25 * 2 ** (n / 12), null, .5, .028, "sine");
    this.timer = setTimeout(() => this.music(), beats * 290);
  },
  tone(from, to, dur, vol, type = "triangle") {
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t); o.stop(t + dur);
  },
  puff(freq, dur, vol) {
    const c = this.ctx, t = c.currentTime, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise;
    f.type = "lowpass"; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    s.connect(f).connect(g).connect(c.destination);
    s.start(t); s.stop(t + dur);
  },
  play(name) {
    if (!this.on || !this.ctx) return;
    if (name === "roll") this.puff(500, .09, .07);
    if (name === "stack") { this.puff(700, .15, .25); this.tone(330, 660, .16, .08); }
    if (name === "throw") { this.puff(2400, .16, .1); this.tone(300, 620, .13, .04); }
    if (name === "splat") this.puff(1300, .16, .2);
    if (name === "hit") { this.puff(1700, .2, .35); this.tone(240, 110, .16, .13); }
    if (name === "collapse") { this.puff(900, .45, .5); this.tone(200, 55, .4, .18); }
    if (name === "land") { this.puff(420, .22, .4); this.tone(120, 60, .16, .16); }
  },
};

/* ---------- the game ---------- */
class SnowGame {
  constructor(saved) {
    this.cv = $("sky");
    this.g = this.cv.getContext("2d");
    this.h = [];
    this.flakes = [];
    this.bits = [];
    this.shots = [];
    this.friends = [];
    this.me = null;          // { x, level, r, sq, dir }
    this.ball = null;        // the ball being rolled
    this.aim = null;         // set while the player holds the snowman
    this.screen = { x: 0, y: 0 };   // pointer, in stage pixels
    this.players = new Map();       // everyone else here right now, see Net
    this.sent = { shots: [], hits: [], n: 0 };
    this.kos = saved.kos | 0;
    this.w = WORLD;
    this.cam = saved.cam ?? WORLD / 2 + rand(-160, 160);
    this.holdCam = 0;               // no automatic camera until this time
    this.keys = {};
    this.storm = false;
    this.angry = false;      // rivals only fight back after your first throw
    this.streak = saved.streak | 0;
    this.best = 0;
    this.time = 0;
    this.nextFriend = 0;
    try { this.best = +localStorage.getItem("snow-best") || 0; } catch {}

    this.measure();
    if (saved.me) this.me = this.man(saved.me.x * this.w, saved.me.level, "", saved.me.lumps, saved.me.radii);
    if (saved.friends?.length)
      for (const f of saved.friends) this.friends.push(this.man(f.x * this.w, f.level, f.name, f.lumps, f.radii));
    else this.friends.push(this.man(this.cam + this.view.w * .8, 3));
    if (saved.text) $("prompt").value = saved.text;
    this.showScore();
  }

  state() {
    const pack = (m) => ({ x: m.x / this.w, level: m.level, name: m.name, lumps: m.lumps, radii: m.radii });
    return { streak: this.streak, kos: this.kos, cam: this.cam + this.view.w / 2, me: this.me && pack(this.me), friends: this.friends.map(pack), text: $("prompt").value };
  }

  man(x, level, name = "", lumps = [lump(.09), lump(.09), lump(.07)], radii = [...SIZES[level]]) {
    return { x, level, name, lumps, radii, sq: 0, sv: 0, up: 0, vy: 0, dir: -1, wait: rand(2, 4), blink: rand(1, 4) };
  }

  /* ----- layout ----- */
  measure() {
    const box = $("composer").getBoundingClientRect(), stage = $("stage").getBoundingClientRect();
    const first = !this.view;
    this.W = stage.width; this.H = stage.height;
    this.top = box.top - stage.top;
    this.zoom = Math.max(clamp(this.W / 720, .74, 1.1), this.W / (WORLD + 120));
    const z = this.zoom;
    this.boxH = box.height / z;
    this.view = { w: this.W / z, up: this.top / z, down: (this.H - this.top) / z };
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.cv.width = this.W * this.dpr; this.cv.height = this.H * this.dpr;
    if (first) {
      this.cam -= this.view.w / 2;
      // the same starting snow for everyone
      this.h = Array.from({ length: Math.ceil(WORLD / CELL) + 1 }, (_, i) => {
        const x = i * CELL;
        return 9 + 2 * Math.sin(x / 47) + 1.4 * Math.sin(x / 19 + 2);
      });
      for (let x = 180; x < WORLD; x += 330) this.pile(x + 60 * Math.sin(x), 26, 9);
    }
    this.moveCam(this.cam);
    const count = this.flakeCount();
    while (this.flakes.length < count) this.flakes.push(this.flake(rand(-this.view.up, this.view.down)));
  }
  moveCam(x) { this.cam = clamp(x, -60, WORLD + 60 - this.view.w); }
  look(x) { this.moveCam(x - this.view.w / 2); this.holdCam = this.time + 3; }
  toWorld(x, y) { return { x: x / this.zoom + this.cam, y: (y - this.top) / this.zoom }; }
  get pointer() { return this.toWorld(this.screen.x, this.screen.y); }

  flakeCount() {
    const area = clamp(this.W * this.H / 700000, .5, 1.8);
    return Math.round((calm ? 25 : this.storm ? 330 : 80) * area);
  }
  flake(y = -this.view.up - 5) {
    return { x: this.cam + rand(-40, this.view.w + 40), y, r: rand(.6, 1.9), v: rand(28, 75), p: rand(0, TAU), far: Math.random() < .35 };
  }

  base(x) {                       // outline of the box, including its round corners
    const d = CORNER - Math.min(x, this.w - x);
    return d > 0 ? CORNER - Math.sqrt(Math.max(0, CORNER * CORNER - d * d)) : 0;
  }
  depth(x) { return this.h[clamp(Math.round(x / CELL), 0, this.h.length - 1)]; }
  ground(x) { return this.base(clamp(x, 0, this.w)) - this.depth(x); }

  /* ----- effects ----- */
  say(text) {
    $("prompt").placeholder = text;
    $("live").textContent = text;
  }
  spray(x, y, n, power = 1) {     // x, y in screen space
    for (let i = 0; i < n; i++) {
      const a = rand(-Math.PI, 0), v = rand(40, 230) * power;
      this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: rand(1, 3.6) * power, t: rand(.5, 1) });
    }
  }
  pile(x, r, amount) {            // drop a mound of snow on the ledge
    const from = Math.max(0, Math.floor((x - r * 2.5) / CELL)), to = Math.min(this.h.length - 1, (x + r * 2.5) / CELL);
    for (let i = from; i <= to; i++) {
      const d = (i * CELL - x) / (r * .8);
      this.h[i] += amount * Math.exp(-d * d);
    }
  }
  dig(x, r, amount) {             // a rolling ball picks snow up
    const from = Math.max(0, Math.ceil((x - r * .6) / CELL)), to = Math.min(this.h.length - 1, (x + r * .6) / CELL);
    for (let i = from; i <= to; i++) this.h[i] -= clamp(this.h[i] - 2.5, 0, amount);
  }
  showScore() {
    $("score").textContent = this.online() ? `Knockouts ${this.kos}`
      : `Streak ${this.streak}` + (this.best ? ` · best ${this.best}` : "");
  }

  /* ----- snowmen ----- */
  parts(m) {                      // stacked balls from the bottom up, screen space
    const x = m.x, radii = m.radii.slice(0, m.level);
    const squash = 1 - m.sq;
    let y = this.ground(m.x) + 3 - m.up;
    return radii.map((r, i) => {
      const cy = y - r * squash;
      y -= r * (i === radii.length - 1 ? 2 : 1.55) * squash;
      return { x, y: cy, r, lump: m.lumps[i] };
    });
  }
  hand(m, dir) {
    const p = this.parts(m), b = p[Math.max(0, p.length - 2)];
    return { x: b.x + dir * b.r * 1.3, y: b.y - b.r * .8 };
  }
  online() { return this.players.size > 0; }
  rivals() {
    return [...this.friends, ...[...this.players.values()].filter((p) => p.man && !p.away).map((p) => p.man)];
  }
  rival() {
    return this.rivals().reduce((a, f) => !a || Math.abs(f.x - this.me.x) < Math.abs(a.x - this.me.x) ? f : a, null);
  }
  maxFriends() { return this.online() ? 0 : clamp(Math.floor(this.view.w / 170), 1, 4); }

  invite(name = "") {
    if (this.friends.length >= this.maxFriends()) { this.say("The ledge is full. Knock someone out first."); return false; }
    const others = [this.me, ...this.friends].filter(Boolean);
    const mid = this.me ? this.me.x : this.cam + this.view.w / 2, half = this.view.w * .8;
    let spot = mid, room = -1;
    for (let i = 0; i < 24; i++) {
      const x = clamp(rand(mid - half, mid + half), 40, this.w - 40), d = Math.min(...others.map((o) => Math.abs(o.x - x)), 200);
      if (d > room) { room = d; spot = x; }
    }
    const f = this.man(spot, Math.random() < .5 ? 2 : 3, name);
    f.up = this.view.up + 60;
    this.friends.push(f);
    this.say(name ? `${name} dropped in!` : "A new snowman dropped in!");
    return true;
  }

  stack(ball) {
    if (!this.me) {
      this.me = this.man(ball.x, 1);
      this.say("Nice! Now roll another ball for the head.");
    } else {
      this.me.level++;
      this.say(this.me.level === 2 ? "Throwing unlocked! Hold your snowman to throw." : "Scarf on! You can take one extra hit.");
    }
    // the ball keeps the exact shape and size you rolled
    this.me.lumps[this.me.level - 1] = ball.lump;
    this.me.radii[this.me.level - 1] = ball.r;
    this.me.sv = 5;
    this.spray(this.me.x, this.parts(this.me).at(-1).y, 12, .6);
    sound.play("stack");
  }

  /* ----- hits ----- */
  hit(target, to, who = "") {
    target.sv = 7;
    this.spray(to.x, to.y, 16, .9);
    sound.play("hit");
    const mine = target === this.me;
    if (target.level === 3) {     // scarf snowman
      target.level = 2;
      this.say(!mine ? "Direct hit!" : who ? `${who} knocked your top ball off!` : "Ouch! You lost your top ball.");
      return;
    }
    if (mine) {
      this.me = null; this.aim = null; this.angry = false;
      this.streak = 0;
    } else {
      this.friends = this.friends.filter((f) => f !== target);
      this.streak++;
      this.nextFriend = 1.8;
      if (this.streak > this.best) {
        this.best = this.streak;
        try { localStorage.setItem("snow-best", this.best); } catch {}
      }
    }
    this.spray(target.x, to.y, 38, 1.16);   // snow burst
    const r = target.radii[0];
    this.pile(target.x, r, r * .7);
    sound.play("collapse");
    this.say(!mine ? "Knockout!" : `${who ? who + " knocked you down" : "Knocked down"}! Roll a new snowball.`);
    this.showScore();
  }

  /* ----- input ----- */
  down(sx, sy) {
    this.screen = { x: sx, y: sy };
    const { x, y } = this.pointer;
    const shot = this.shots.find((s) => !s.mine && Math.hypot(s.x - x, s.y - y) < 44);
    if (shot) {
      this.shots = this.shots.filter((s) => s !== shot);
      this.spray(shot.x, shot.y, 14, .8);
      sound.play("splat");
      this.say("Swatted!");
      return true;
    }
    if (this.me && this.parts(this.me).some((p) => Math.hypot(p.x - x, p.y - y) < p.r + 12)) {
      if (this.me.level > 1) this.startAim();
      else { this.ball = { x: this.me.x, r: this.me.radii[0], lump: this.me.lumps[0], way: 99 }; this.me = null; }
      return true;
    }
    if (this.ball || x < 0 || x > this.w || y < this.ground(x) - 60 || y > 22) return false;
    if (this.me?.level === 3) this.me.goal = x;
    else this.ball = { x: clamp(x, 14, this.w - 14), r: 6, lump: lump(.12), way: 0 };
    return true;
  }
  startAim(byKey = false) {
    if (this.me?.level > 1 && !this.aim) this.aim = { t: 0, byKey };
  }
  throwVelocity() {
    const power = (1 - Math.cos(this.aim.t * 2.600)) / 2;    // swings up and down while held
    const near = this.rival(), dir = near && near.x < this.me.x ? -1 : 1;
    let a = dir > 0 ? -Math.PI / 4 : -Math.PI * 3 / 4;
    const head = this.parts(this.me).at(-1);
    const onBody = this.parts(this.me).some((p) => Math.hypot(this.pointer.x - p.x, this.pointer.y - p.y) < p.r + 24);
    if (!this.aim.byKey && !onBody)
      a = Math.atan2(this.pointer.y - head.y, this.pointer.x - head.x);
    const v = 200 + power * 660;
    return { vx: Math.cos(a) * v, vy: Math.sin(a) * v, dir: Math.cos(a) < 0 ? -1 : 1, power };
  }
  up() {
    if (this.aim && this.me) {
      const v = this.throwVelocity(), from = this.hand(this.me, v.dir);
      const shot = { ...from, vx: v.vx, vy: v.vy, r: 6.5, mine: true, id: ++this.sent.n };
      this.shots.push(shot);
      this.sent.shots = [...this.sent.shots, { i: shot.id, x: shot.x, y: shot.y, vx: shot.vx, vy: shot.vy }].slice(-4);
      this.me.sv = 3;
      this.angry = true;
      sound.play("throw");
    }
    this.aim = null;
    const b = this.ball;
    if (!b || b.hop) return;
    if (this.me && b.way < 12) {      // a tap, not a drag: walk there
      this.me.goal = b.x;
      this.ball = null;
    } else if (b.r < MIN_BALL) {
      this.pile(b.x, b.r + 4, b.r * .5);
      this.ball = null;
      this.say("Too small. Keep dragging to make it bigger.");
    } else if (this.me) this.hop();
    else { this.ball = null; this.stack(b); }
  }
  cancel() {
    this.aim = null;
    if (this.ball && !this.ball.hop) this.up();
  }
  hop() {
    const b = this.ball;
    b.hop = { t: 0, x: b.x, y: this.ground(b.x) - b.r };
  }

  /* ----- simulation ----- */
  step(dt) {
    this.time += dt;
    this.stepSnow(dt);
    this.stepBall(dt);
    this.stepPlayers(dt);
    this.stepCamera(dt);
    if (this.aim) this.aim.t += dt;

    const men = [this.me, ...this.friends].filter(Boolean);
    const others = [...this.players.values()].filter((p) => p.man).map((p) => p.man);
    for (const m of [...men, ...others]) {
      m.sv += (-m.sq * 240 - m.sv * 13) * dt;
      m.sq = clamp(m.sq + m.sv * dt, -.25, .4);
      m.blink -= dt;
      if (m.blink < -.12) m.blink = rand(1.5, 5);
      if (m.up > 0) {
        m.vy += 1500 * dt; m.up -= m.vy * dt;
        if (m.up <= 0) {
          m.up = 0; m.vy = 0; m.sv = 9;
          this.spray(m.x, this.ground(m.x), 20, .8);
          sound.play("land");
        }
      }
    }
    if (this.me && !this.aim) {
      const move = (this.keys.ArrowRight ? 1 : 0) - (this.keys.ArrowLeft ? 1 : 0);
      const me = this.me;
      if (move) me.goal = null;
      if (me.goal != null && Math.abs(me.goal - me.x) < 3) me.goal = null;
      me.x += (move || (me.goal != null ? Math.sign(me.goal - me.x) : 0)) * 190 * dt;
      for (const o of others) {      // other players hold their ground, you step aside
        const gap = me.radii[0] + o.radii[0] + 12 - Math.abs(o.x - me.x);
        if (gap > 0) { me.x += (me.x < o.x ? -1 : 1) * Math.min(gap, 240 * dt); me.goal = null; }
      }
    }
    // keep everyone apart and on the ledge
    for (const a of men) for (const b of men) if (a !== b && a.x <= b.x) {
      const gap = Math.max(62, a.radii[0] + b.radii[0] + 12) - (b.x - a.x);
      if (gap > 0) { const p = Math.min(gap / 2, 120 * dt); a.x -= p; b.x += p; }
    }
    for (const m of men) m.x = clamp(m.x, 34, this.w - 34);

    if (this.me) {
      const near = this.rival();
      if (near) this.me.dir = near.x < this.me.x ? -1 : 1;
    }
    for (const f of this.friends) {
      const goal = this.me || this.ball;
      if (goal) f.dir = goal.x < f.x ? -1 : 1;
      if (this.angry && this.me?.level > 1 && !f.up && Math.abs(f.x - this.me.x) < 800 && (f.wait -= dt) <= 0) this.fightBack(f);
    }
    if (this.nextFriend > 0 && (this.nextFriend -= dt) <= 0) {
      const want = Math.min(1 + Math.floor(this.streak / 3), this.maxFriends());
      if (this.friends.length < want) this.invite();
      if (this.friends.length < want) this.nextFriend = 1.5;
    }
    this.stepShots(dt);

    for (const b of this.bits) { b.vy += 620 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.t -= dt; }
    this.bits = this.bits.filter((b) => b.t > 0);
  }

  fightBack(f) {
    f.wait = rand(3, 5.500) - Math.min(this.streak * .12, 1.300);
    const from = this.hand(f, f.dir), body = this.parts(this.me)[1];
    const miss = rand(-1, 1) * Math.max(20, 85 - this.streak * 5);
    const T = clamp(Math.abs(body.x - from.x) / 330, .75, 1.3);
    this.shots.push({
      ...from, r: 6.5, mine: false,
      vx: (body.x + miss - from.x) / T,
      vy: (body.y - from.y - GRAVITY * T * T / 2) / T,
    });
    f.sv = 3;
    sound.play("throw");
  }

  stepShots(dt) {
    const keep = [], touches = (m, s) => this.parts(m).some((p) => Math.hypot(p.x - s.x, p.y - s.y) < p.r + s.r);
    for (const s of this.shots) {
      s.vy += GRAVITY * dt; s.x += s.vx * dt; s.y += s.vy * dt;
      if (s.mine) {
        const bot = this.friends.find((f) => touches(f, s));
        if (bot) { this.hit(bot, s); continue; }
      } else if (this.me && touches(this.me, s)) {
        // each player's own game decides whether that player was hit
        if (this.me.level > 1) {
          this.sent.hits = [...this.sent.hits, { i: ++this.sent.n, s: s.id | 0, p: s.from || "", k: this.me.level === 2 ? 1 : 0, x: s.x, y: s.y }].slice(-4);
          this.hit(this.me, s, this.players.get(s.from)?.label);
        } else { this.spray(s.x, s.y, 12, .7); sound.play("splat"); }
        continue;
      }
      let splat = false;
      for (const p of this.players.values())
        if (p.man && !p.away && p.key !== s.from && touches(p.man, s)) splat = true;
      const landed = s.x > 0 && s.x < this.w && s.y > this.ground(s.x) && s.y < this.boxH;
      if (splat || landed) {
        this.spray(s.x, s.y, 9, .6);
        if (landed && s.y < 24) this.pile(s.x, 10, 3);
        sound.play("splat");
        if (s.mine && !splat) this.say("Missed! Hold a little longer or shorter.");
        continue;
      }
      if (s.y < this.view.down + 30) keep.push(s);
      else if (s.mine) this.say("Over the edge! Try a softer throw.");
    }
    this.shots = keep;
  }

  /* ----- other players ----- */
  stepPlayers(dt) {
    const ease = 1 - Math.exp(-dt * 16);
    for (const p of this.players.values()) {
      if (p.man) p.man.x += (p.man.to - p.man.x) * ease;
      if (p.ball) {
        const dx = (p.ball.to - p.ball.x) * ease;
        p.ball.x += dx;
        this.dig(p.ball.x, p.ball.r, Math.abs(dx) * .06);
      }
    }
    for (const o of [this, ...this.players.values()]) if (o.bubble && (o.bubble.t -= dt) <= 0) o.bubble = null;
  }
  stepCamera(dt) {
    const v = this.view, b = this.ball, me = this.me;
    const edge = (x, m) => x < this.cam + v.w * m ? x - v.w * m : x > this.cam + v.w * (1 - m) ? x - v.w * (1 - m) : null;
    let want = null, rate = 3;
    if (b && !b.hop) { want = edge(b.x, .2); rate = 7; }
    else if (me && !this.aim && !this.pan && this.time > this.holdCam) {
      const near = this.rival();
      want = near && Math.abs(near.x - me.x) < v.w * .8 ? (near.x + me.x - v.w) / 2 : edge(me.x, .25);
    } else if (!me && !b) {
      const move = (this.keys.ArrowRight ? 1 : 0) - (this.keys.ArrowLeft ? 1 : 0);
      if (move) this.moveCam(this.cam + move * 600 * dt);
    }
    if (want !== null) this.moveCam(this.cam + (want - this.cam) * (1 - Math.exp(-dt * rate)));
  }
  playersChanged(was) {           // bots only play while you are alone
    if (this.online() && !was) {
      for (const f of this.friends) this.spray(f.x, this.ground(f.x) - 25, 26);
      this.friends = []; this.nextFriend = 0;
    }
    if (!this.online() && was) { this.nextFriend = 2; this.say("You're alone again. A practice snowman is on its way."); }
    this.showScore();
    showPlayers(this);
  }
  playerHit(p, h, byMe) {         // a player reports that a snowball got them
    const y = clamp(h.y, -400, 20), x = p.man ? p.man.x : h.x;
    if (p.man) p.man.sv = 7;
    this.spray(x, y, h.k ? 44 : 18, h.k ? 1.16 : .9);
    if (h.k) this.pile(x, 20, 12);
    sound.play(h.k ? "collapse" : "hit");
    if (!byMe) return;
    if (h.k) this.kos++;
    this.say(h.k ? `Knockout! You got ${p.label}.` : `Direct hit on ${p.label}!`);
    this.showScore();
  }

  stepBall(dt) {
    const b = this.ball;
    if (!b) return;
    if (b.hop) {
      if (!this.me) { b.hop = null; this.ball = null; this.stack(b); return; }
      b.hop.t += dt / .38;
      if (b.hop.t >= 1) { this.ball = null; this.stack(b); }
      return;
    }
    const want = clamp(this.pointer.x, b.r, this.w - b.r);
    b.way += Math.abs(want - b.x) > 1 ? 560 * dt : 0;
    const dx = clamp(want - b.x, -560 * dt, 560 * dt), d = Math.abs(dx);
    if (d < .01) return;
    b.x += dx;
    b.lump.turn += dx / b.r;
    // snow sticks unevenly to whichever side touches the ground
    const side = ((Math.PI / 2 - b.lump.turn) / TAU % 1 + 1) % 1;
    const at = Math.round(side * BUMPS) % BUMPS;
    b.lump.bumps[at] = clamp(b.lump.bumps[at] * (1 - Math.min(d * .02, .5)) + rand(-1, 1) * Math.sqrt(d) * .022, -.14, .14);
    const max = 32;
    if (this.depth(b.x) > 3) b.r = Math.min(max, b.r + d * .075);
    this.dig(b.x, b.r, d * .06);
    b.noise = (b.noise || 0) + d;
    if (b.noise > 26) { b.noise = 0; sound.play("roll"); }
    if (this.me && b.r >= MIN_BALL && Math.abs(this.me.x - b.x) < b.r + 12) this.hop();
  }

  stepSnow(dt) {
    const wind = Math.sin(this.time * .3) * (this.storm ? 45 : 12);
    const count = this.flakeCount(), cap = this.storm ? 24 : 12;
    if (this.flakes.length < count) this.flakes.push(this.flake());
    const keep = [];
    const span = this.view.w + 80;
    for (const f of this.flakes) {
      const v = f.v * (this.storm ? 1.9 : 1);
      f.y += v * dt;
      f.x += (wind + Math.sin(this.time + f.p) * 9) * dt;
      if (f.x < this.cam - 40) f.x += span; else if (f.x > this.cam - 40 + span) f.x -= span;
      let gone = f.y > this.view.down + 5;
      if (!f.far && f.x > 0 && f.x < this.w && f.y > this.ground(f.x)) {
        gone = true;
        if (this.depth(f.x) < cap) this.pile(f.x, 9, f.r * .5);
      }
      if (!gone) keep.push(f);
      else if (keep.length < count) keep.push(this.flake());
    }
    this.flakes = keep;
    // steep snow slides, and it thins out towards the corners
    const h = this.h, last = h.length - 1, fall = (this.storm ? .5 : .12) * dt;
    for (let i = 0; i < last; i++) {
      const d = h[i] - h[i + 1];
      if (h[i] < cap * .75) h[i] += fall;      // it also snows where nobody is looking
      if (Math.abs(d) > 1.300) { const m = (d - Math.sign(d) * 1.300) * .2; h[i] -= m; h[i + 1] += m; }
    }
    for (let i = 0; i <= last; i++) {
      const edge = Math.min(i, last - i) * CELL;
      h[i] = clamp(h[i], 0, Math.min(46, 3 + edge * .5));
    }
  }

  /* ----- drawing ----- */
  disc(x, y, r, shape, sq = 0, dents = true) {
    const g = this.g, f = g.createRadialGradient(x - r * .35, y - r * .45, r * .1, x, y, r * 1.1);
    f.addColorStop(0, "#ffffff"); f.addColorStop(.55, "#f1f2fb"); f.addColorStop(1, "#bcc2e2");
    const pts = shape.bumps.map((b, i) => {
      const a = shape.turn + i / BUMPS * TAU, d = r * (1 + b);
      return [x + Math.cos(a) * d * (1 + sq * .6), y + Math.sin(a) * d * (1 - sq)];
    });
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    g.fillStyle = f;
    g.beginPath();
    g.moveTo(...mid(pts.at(-1), pts[0]));
    pts.forEach((p, i) => g.quadraticCurveTo(...p, ...mid(p, pts[(i + 1) % BUMPS])));
    g.fill();
    if (!dents) return;
    g.fillStyle = "#aab1d64d";           // shallow dents that turn with the ball
    for (const [i, far, size] of [[1, .55, .2], [5, .4, .14], [9, .62, .17]]) {
      const a = shape.turn + i / BUMPS * TAU;
      g.beginPath();
      g.ellipse(x + Math.cos(a) * r * far, y + Math.sin(a) * r * far * (1 - sq), r * size, r * size * .55, a + 1.57, 0, TAU);
      g.fill();
    }
  }
  dot(x, y, r, color) {
    this.g.fillStyle = color;
    this.g.beginPath(); this.g.arc(x, y, r, 0, TAU); this.g.fill();
  }
  twig(b, side, lift) {
    const g = this.g, x = b.x + side * b.r * .85, y = b.y - b.r * .15;
    const tx = x + side * b.r * .8, ty = y - b.r * (.45 + lift);
    g.strokeStyle = "#8a5a3f"; g.lineWidth = 2.400; g.lineCap = "round";
    g.beginPath();
    g.moveTo(x, y); g.lineTo(tx, ty);
    g.moveTo(x + (tx - x) * .6, y + (ty - y) * .6); g.lineTo(tx + side, ty + b.r * .3);
    g.moveTo(x + (tx - x) * .6, y + (ty - y) * .6); g.lineTo(tx - side * b.r * .25, ty - b.r * .12);
    g.stroke();
  }
  drawMan(m, label = m.name, color = COLORS[0]) {
    const g = this.g, p = this.parts(m), mine = m === this.me, head = p.at(-1), k = head.r;
    const dir = mine && this.aim ? this.throwVelocity().dir : m.dir;
    g.fillStyle = "#8f97c455";
    g.beginPath(); g.ellipse(p[0].x, this.ground(m.x) + 3, p[0].r * 1.15, 3.500, 0, 0, TAU); g.fill();
    if (m.level > 1) {
      const body = p[p.length - 2];
      const lift = (mine ? this.aim : m.lift || this.angry && m.wait < .5) ? .8 : 0;
      this.twig(body, dir, lift);
      this.twig(body, -dir, 0);
    }
    for (const b of p) this.disc(b.x, b.y, b.r, b.lump, m.sq, m.level === 1 || b !== head);
    if (m.level > 1) {
      const fx = head.x + dir * k * .22, ey = head.y - k * .15;
      for (const side of [-1, 1]) {
        g.fillStyle = "#2b2a33";
        g.beginPath(); g.ellipse(fx + side * k * .34, ey, k * .1, m.blink < 0 ? k * .025 : k * .13, 0, 0, TAU); g.fill();
        this.dot(fx + side * k * .52, ey + k * .34, k * .14, "#f0a79a66");
      }
      g.fillStyle = "#ec8642";                       // carrot
      g.beginPath();
      g.moveTo(fx, ey + k * .14); g.lineTo(fx + dir * k * .72, ey + k * .32); g.lineTo(fx, ey + k * .42);
      g.closePath(); g.fill();
      const body = p[p.length - 2];
      if (m.level === 3) {
        const y = head.y + k * .82, c = mine ? "#7391dc" : color, dark = shade(c);
        g.strokeStyle = c; g.lineWidth = k * .42; g.lineCap = "round";
        g.beginPath(); g.moveTo(head.x - k * .72, y - k * .08); g.quadraticCurveTo(head.x, y + k * .3, head.x + k * .72, y - k * .08); g.stroke();
        g.strokeStyle = dark; g.lineWidth = k * .36;
        g.beginPath(); g.moveTo(head.x - dir * k * .4, y + k * .15); g.lineTo(head.x - dir * k * .5, y + k * .8); g.stroke();
      }
      this.dot(body.x + dir * body.r * .2, body.y + body.r * (m.level === 3 ? .35 : .05), body.r * .08, "#2b2a33");
      this.dot(body.x + dir * body.r * .2, body.y + body.r * (m.level === 3 ? .7 : .45), body.r * .08, "#2b2a33");
    }
    if (label && !m.up && !(mine && this.aim)) {
      g.font = `500 ${13 / this.zoom}px Inter, system-ui, sans-serif`; g.textAlign = "center";
      g.fillStyle = mine ? "#a9bff5" : label === m.name ? "#c9c8c1" : color;
      g.fillText(label, head.x, head.y - k - 9);
    }
  }
  drawTrees() {                   // dim firs behind the field, so you can tell you are moving
    const g = this.g, shift = this.cam * .55;
    g.fillStyle = "#242423";
    for (let i = 0; i < 34; i++) {
      const x = i * 92 + 34 * Math.sin(i * 7.3) + shift, t = 84 + 46 * Math.sin(i * 3.1);
      if (x < this.cam - 60 || x > this.cam + this.view.w + 60) continue;
      g.beginPath();
      for (const [y, w] of [[0, .34], [.28, .27], [.54, .19]]) {
        g.moveTo(x - t * w, -t * y); g.lineTo(x, -t * (y + .48)); g.lineTo(x + t * w, -t * y);
      }
      g.fill();
    }
  }
  drawBox() {
    const g = this.g;
    g.beginPath(); g.roundRect(0, 0, this.w, this.boxH, CORNER);
    g.fillStyle = "#363635"; g.fill();
    g.strokeStyle = "#4b4b49"; g.lineWidth = 1; g.stroke();
  }
  drawLedge() {
    const g = this.g, last = this.h.length - 1;
    const a = clamp(Math.floor(this.cam / CELL) - 2, 0, last), b = clamp(Math.ceil((this.cam + this.view.w) / CELL) + 2, 0, last);
    const X = (i) => Math.min(i * CELL, this.w);
    g.beginPath();
    g.moveTo(X(a) - 1, this.base(X(a)) + 2);
    for (let i = a; i <= b; i++) g.lineTo(X(i), this.base(X(i)) - this.h[i]);
    g.lineTo(X(b) + 1, this.base(X(b)) + 2);
    for (let i = b; i >= a; i--) g.lineTo(X(i), this.base(X(i)) + 3 + 1.8 * Math.sin(X(i) / 31) + Math.sin(X(i) / 13));
    g.closePath();
    const f = g.createLinearGradient(0, -14, 0, 7);
    f.addColorStop(0, "#fbfbff"); f.addColorStop(.55, "#eceefa"); f.addColorStop(1, "#bfc5e6");
    g.fillStyle = f; g.fill();
  }
  drawBubble(m, text) {
    const g = this.g, k = 1 / this.zoom, head = this.parts(m).at(-1);
    g.font = `400 ${14 * k}px Inter, system-ui, sans-serif`; g.textAlign = "center";
    const w = Math.min(g.measureText(text).width, 300 * k) + 24 * k, y = head.y - head.r - 60 * k;
    const x = clamp(head.x, this.cam + w / 2 + 8, this.cam + this.view.w - w / 2 - 8);
    g.fillStyle = "#ecebe6";
    g.beginPath(); g.roundRect(x - w / 2, y, w, 30 * k, 12 * k); g.fill();
    g.beginPath(); g.moveTo(head.x - 6 * k, y + 29 * k); g.lineTo(head.x, y + 37 * k); g.lineTo(head.x + 6 * k, y + 29 * k); g.fill();
    g.fillStyle = "#1c1c1b"; g.fillText(text, x, y + 20 * k, 300 * k);
  }
  drawVisitor(p) {                // here, but no snowman yet: a name tag stuck in the snow
    const g = this.g, k = 1 / this.zoom, x = p.spot, y = this.ground(x), text = `${p.label} is here`;
    g.font = `500 ${13 * k}px Inter, system-ui, sans-serif`; g.textAlign = "center";
    const w = g.measureText(text).width + 20 * k;
    g.fillStyle = "#8a5a3f"; g.fillRect(x - 2 * k, y - 32 * k, 4 * k, 36 * k);
    g.fillStyle = p.color;
    g.beginPath(); g.roundRect(x - w / 2, y - 54 * k, w, 26 * k, 7 * k); g.fill();
    g.fillStyle = "#1c1c1b"; g.fillText(text, x, y - 36.5 * k);
    this.drawPointer({ x }, p.label, p.color);
  }
  drawPointer(m, label, color) {  // someone is outside the picture
    const right = m.x > this.cam + this.view.w, left = m.x < this.cam;
    if (!right && !left) return;
    const g = this.g, k = 1 / this.zoom, d = right ? 1 : -1;
    const x = right ? this.cam + this.view.w - 12 * k : this.cam + 12 * k, y = -40 * k;
    g.fillStyle = color;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x - d * 9 * k, y - 7 * k); g.lineTo(x - d * 9 * k, y + 7 * k); g.fill();
    g.font = `500 ${13 * k}px Inter, system-ui, sans-serif`; g.textAlign = right ? "right" : "left";
    g.fillText(label, x - d * 15 * k, y + 5 * k, this.view.w * .4);
  }
  drawAim() {
    const v = this.throwVelocity(), from = this.hand(this.me, v.dir);
    this.disc(from.x, from.y, 6.500, PELLET, 0, false);
    for (let i = 1; i <= 11; i++) {
      const t = i * .055;
      this.dot(from.x + v.vx * t, from.y + v.vy * t + GRAVITY * t * t / 2, 2.600 - i * .13, `rgba(169,191,245,${1 - i * .075})`);
    }
    const head = this.parts(this.me).at(-1), g = this.g;
    g.lineWidth = 3; g.lineCap = "round";
    g.strokeStyle = "#ffffff22"; g.beginPath(); g.arc(head.x, head.y, head.r + 7, -Math.PI * .9, -Math.PI * .1); g.stroke();
    g.strokeStyle = "#7391dc"; g.beginPath(); g.arc(head.x, head.y, head.r + 7, -Math.PI * .9, -Math.PI * (.9 - .8 * v.power)); g.stroke();
  }
  drawFlakes(far) {
    const g = this.g;
    g.fillStyle = "#e8eaf6";
    for (const f of this.flakes) if (f.far === far) {
      g.globalAlpha = (.25 + f.r * .3) * (far ? .6 : 1);
      g.beginPath(); g.arc(f.x, f.y, f.r, 0, TAU); g.fill();
    }
    g.globalAlpha = 1;
  }
  draw() {
    const g = this.g, z = this.zoom * this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.cv.width, this.cv.height);
    g.setTransform(z, 0, 0, z, -this.cam * z, this.top * this.dpr);
    this.drawTrees();
    this.drawFlakes(true);
    this.drawBox();
    this.drawFlakes(false);
    this.drawLedge();
    for (const p of this.players.values()) {
      g.globalAlpha = p.away ? .4 : 1;
      if (p.man) this.drawMan(p.man, p.away ? `${p.label} (away)` : p.label, p.color);
      if (p.ball) this.disc(p.ball.x, this.ground(p.ball.x) - p.ball.r + 3, p.ball.r, p.ball.lump);
      g.globalAlpha = 1;
      if (p.man || p.ball) this.drawPointer(p.man || p.ball, p.label, p.color);
      else if (p.spot && !p.away) this.drawVisitor(p);
    }
    for (const f of this.friends) { this.drawMan(f); this.drawPointer(f, f.name || "Snowman", COLORS[0]); }
    if (this.me) this.drawMan(this.me, "You");
    if (this.aim && this.me) this.drawAim();
    const b = this.ball;
    if (b) {
      let x = b.x, y = this.ground(b.x) - b.r + 3;
      if (b.hop && this.me) {
        const t = b.hop.t, end = this.parts(this.me).at(-1);
        x = b.hop.x + (end.x - b.hop.x) * t;
        y = b.hop.y + (end.y - end.r * .55 - b.r - b.hop.y) * t - Math.sin(t * Math.PI) * 60;
      }
      this.disc(x, y, b.r, b.lump);
    }
    for (const s of this.shots) {
      if (!s.mine) this.dot(s.x, s.y, s.r + 5, "#ffffff1f");
      this.disc(s.x, s.y, s.r, PELLET, 0, false);
    }
    g.fillStyle = "#f3f4fc";
    for (const p of this.bits) {
      g.globalAlpha = clamp(p.t * 2.5, 0, 1);
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, TAU); g.fill();
    }
    g.globalAlpha = 1;
    if (this.me && this.bubble) this.drawBubble(this.me, this.bubble.text);
    for (const p of this.players.values()) if (p.man && p.bubble) this.drawBubble(p.man, p.bubble.text);
  }
}

/* ---------- multiplayer ----------
   Every open page shares one small object ("presence") with the others:
   its snowman, the ball it is rolling, its last throws and the hits it took.
   Everything that arrives is untrusted, so it is checked before use. */
const num = (v, a, b, or = a) => typeof v === "number" && Number.isFinite(v) ? clamp(v, a, b) : or;
const list = (v) => Array.isArray(v) ? v.slice(0, 4) : [];
const round = (v, k = 10) => Math.round(v * k) / k;
const packLump = (l) => [round(l.turn % TAU, 100), ...l.bumps.map((b) => round(b, 100))];
const readLump = (v) => ({ turn: num(v?.[0], -7, 7, 0), bumps: Array.from({ length: BUMPS }, (_, i) => num(v?.[i + 1], -.2, .2, 0)) });

class Net {
  constructor(game) { this.game = game; this.last = ""; this.lastAt = 0; }

  async start() {
    const api = window.snowTransport;
    const [room, user] = await Promise.all([api.use("room"), api.use("user")]);
    if (!room) { this.status("solo"); return; }      // plays on alone against the bots
    room.onConnection(() => this.status(room.state));
    this.room = room; this.user = user;
    room.onPeers((c) => this.peers(c.peers), () => { this.room = null; this.peers([]); this.status("solo"); });
    document.addEventListener("visibilitychange", () => this.send(true));
  }

  status(s) { this.game.link = s; showPlayers(this.game); }

  pack() {
    const g = this.game, m = g.me, b = g.ball;
    return {
      m: m && { x: round(m.x), l: m.level, d: m.dir, r: m.radii.slice(0, m.level).map((r) => round(r)), b: m.lumps.slice(0, m.level).map(packLump) },
      b: b && { x: round(b.x), r: round(b.r), b: packLump(b.lump) },
      a: g.aim ? 1 : 0,
      s: g.sent.shots.map((s) => ({ i: s.i, x: round(s.x), y: round(s.y), vx: round(s.vx), vy: round(s.vy) })),
      h: g.sent.hits.map((h) => ({ ...h, x: round(h.x), y: round(h.y) })),
      k: g.kos,
      c: m || b ? null : Math.round((g.cam + g.view.w / 2) / 10) * 10,   // where a player without a snowman is looking
      z: document.hidden ? 1 : 0,
      t: g.said || null,
    };
  }
  send(now = false) {
    const t = performance.now();
    if (!this.room || !now && t - this.lastAt < 45) return;
    const state = this.pack(), text = JSON.stringify(state);
    if (text === this.last) return;
    this.last = text; this.lastAt = t;
    this.room.presence(state).catch(() => {});
  }

  peers(all) {
    const g = this.game, was = g.online(), here = new Set();
    for (const p of all) {
      if (p.sameTab) { this.self = p.peer; continue; }
      if (p.kind !== "viewer") continue;
      here.add(p.peer);
      let o = g.players.get(p.peer);
      if (!o) {
        let hash = 0;
        for (const c of p.peer) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
        const taken = new Set([...g.players.values()].map((q) => q.color));
        const mix = COLORS.map((_, i) => COLORS[(hash + i) % COLORS.length]);
        o = { key: p.peer, label: "Player", color: mix.find((c) => !taken.has(c)) || mix[0], kos: 0, man: null, ball: null, seen: null };
        g.players.set(p.peer, o);
      }
      if (o.by !== p.by || !o.named) this.name(o, p.by);
      if (o.raw !== p.presence) { o.raw = p.presence; this.read(o, p.presence || {}); }
    }
    for (const [key, o] of g.players) if (!here.has(key)) {
      g.players.delete(key);
      if (o.man) g.spray(o.man.x, g.ground(o.man.x) - 25, 26);
      g.say(`${o.label} left.`);
    }
    g.playersChanged(was);
  }
  async name(o, by) {
    o.by = by;
    const first = !o.named;
    o.named = true;
    if (by && this.user) {
      const who = (await this.user.profiles([by]))[by];
      if (o.by !== by) return;
      const name = String(who?.name || "").trim();
      if (name) o.label = name.length > 18 ? name.slice(0, 17) + "…" : name;
    }
    if (!this.game.players.has(o.key)) return;
    if (first) this.game.say(`${o.label} joined the game!`);
    showPlayers(this.game);
  }

  read(o, d) {
    const g = this.game, shots = list(d.s), hits = list(d.h), first = !o.seen;
    if (first) o.seen = { shot: 0, hit: 0, said: 0 };
    // counters only go up, so a repeat of the same state changes nothing
    for (const s of shots) {
      const id = num(s?.i, 0, 1e9);
      if (id <= o.seen.shot) continue;
      o.seen.shot = id;
      if (first || g.shots.length > 60) continue;
      g.shots.push({ x: num(s.x, 0, WORLD), y: num(s.y, -400, 50), vx: num(s.vx, -900, 900, 0), vy: num(s.vy, -900, 900, 0), r: 6.5, mine: false, from: o.key, id });
      if (o.man) o.man.sv = 3;
      sound.play("throw");
    }
    for (const h of hits) {
      const id = num(h?.i, 0, 1e9);
      if (id <= o.seen.hit) continue;
      o.seen.hit = id;
      if (!first) g.playerHit(o, { x: num(h.x, 0, WORLD), y: num(h.y, -400, 50), k: h.k === 1 }, !!this.self && h.p === this.self);
    }
    const said = num(d.t?.i, 0, 1e9);
    if (said > o.seen.said) {
      o.seen.said = said;
      if (!first && typeof d.t.t === "string") o.bubble = { text: d.t.t.replace(/[\p{C}]/gu, "").slice(0, 40), t: 5 };
    }
    if (d.m && typeof d.m === "object") {
      const level = Math.round(num(d.m.l, 1, 3)), x = num(d.m.x, 0, WORLD, WORLD / 2);
      if (!o.man) o.man = g.man(x, level);
      if (level > o.man.level) o.man.sv = 5;
      Object.assign(o.man, {
        to: x, level, dir: d.m.d === 1 ? 1 : -1, lift: d.a === 1,
        radii: [0, 1, 2].map((i) => num(d.m.r?.[i], 8, 34, 16)),
        lumps: [0, 1, 2].map((i) => readLump(d.m.b?.[i])),
      });
    } else o.man = null;
    if (d.b && typeof d.b === "object") {
      const x = num(d.b.x, 0, WORLD, WORLD / 2);
      o.ball = { x: o.ball ? o.ball.x : x, to: x, r: num(d.b.r, 5, 34, 6), lump: readLump(d.b.b) };
    } else o.ball = null;
    o.spot = d.m || d.b || typeof d.c !== "number" ? null : num(d.c, 40, WORLD - 40);
    o.away = d.z === 1;
    o.kos = Math.round(num(d.k, 0, 9999));
  }
}

let shown = "";
const showPlayers = (game) => {
  const rows = [...game.players.values()].sort((a, b) => b.kos - a.kos);
  const key = JSON.stringify([game.link, game.kos, rows.map((p) => [p.key, p.label, p.kos, p.away])]);
  if (key === shown) return;
  shown = key;
  const box = $("players");
  const note = window.snowTransport.note(!rows.length);
  box.hidden = false;
  box.replaceChildren(...(rows.length ? [{ label: "You", kos: game.kos, color: "#7391dc", me: true }, ...rows] : []).map((p) => {
    const b = document.createElement("button"), dot = document.createElement("i"), n = document.createElement("b");
    b.type = "button";
    dot.style.background = p.color;
    n.textContent = p.kos;
    b.append(dot, p.label, n);
    b.setAttribute("aria-label", `${p.label}, ${p.kos} knockouts. Show on the field`);
    b.onclick = () => { const m = p.me ? game.me || game.ball : p.man || p.ball || p.spot && { x: p.spot }; if (m) game.look(m.x); else game.say(`${p.label} ${p.me ? "have" : "has"} no snowman yet.`); };
    return b;
  }));
  if (note) { const s = document.createElement("span"); s.textContent = note; box.append(s); }
  box.append(window.snowTransport.button());
  $("prompt").maxLength = rows.length ? 40 : 14;
  $("prompt").setAttribute("aria-label", rows.length ? "Say something to the other players" : "Name a snowman to invite");
  $("send").setAttribute("aria-label", rows.length ? "Say it" : "Invite a snowman");
};

/* ---------- wiring ---------- */
const start = (saved) => {
  const game = window.snowGame = new SnowGame(saved || {});
  const stage = $("stage");
  const at = (e) => { const b = stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  let finger = null;

  stage.addEventListener("pointerdown", (e) => {
    sound.wake();
    if (e.target.closest("button, input") || finger !== null) return;
    if (!game.down(...at(e))) game.pan = { x: e.clientX, cam: game.cam };   // empty sky: look around
    e.preventDefault();
    $("prompt").blur();
    finger = e.pointerId;
    try { stage.setPointerCapture(finger); } catch {}
  });
  stage.addEventListener("pointermove", (e) => {
    const [x, y] = at(e);
    if (finger !== null && e.pointerId !== finger) return;
    game.screen = { x, y };
    if (game.pan) game.moveCam(game.pan.cam - (e.clientX - game.pan.x) / game.zoom);
  });
  const release = (end) => {
    finger = null;
    if (game.pan) { game.pan = null; game.holdCam = game.time + 3; }
    end.call(game);
  };
  stage.addEventListener("pointerup", (e) => { if (e.pointerId === finger) release(game.up); });
  stage.addEventListener("pointercancel", (e) => { if (e.pointerId === finger) release(game.cancel); });
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (finger !== null) return;
    game.moveCam(game.cam + (e.deltaX || e.deltaY) / game.zoom);
    game.holdCam = game.time + 3;
  }, { passive: false });

  // Keyboard: arrows slide your snowman, hold Space to throw
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("button, input")) return;
    if (e.code === "Space") { e.preventDefault(); sound.wake(); if (!e.repeat) game.startAim(true); }
    if (e.key.startsWith("Arrow")) { e.preventDefault(); game.keys[e.key] = true; }
  });
  addEventListener("keyup", (e) => {
    delete game.keys[e.key];
    if (e.code === "Space" && game.aim?.byKey) game.up();
  });
  addEventListener("blur", () => { game.keys = {}; release(game.cancel); });

  $("snow").onclick = () => {
    game.storm = !game.storm;
    $("snow").setAttribute("aria-pressed", game.storm);
    game.say(game.storm ? "Let it snow! Fresh powder is piling up." : "The snow is easing off.");
  };
  $("sound").onclick = () => {
    sound.on = !sound.on;
    $("sound").setAttribute("aria-pressed", sound.on);
    if (sound.on) sound.wake();
    else { clearTimeout(sound.timer); sound.timer = 0; }
  };
  $("composer").onsubmit = (e) => {
    e.preventDefault();
    const name = $("prompt").value.trim();
    $("prompt").value = "";   // cleared so the reply in the placeholder shows
    if (!game.online()) { game.invite(name.slice(0, 14)); return; }
    if (!name) game.say("Type something and your snowman will say it.");
    else if (!game.me) { $("prompt").value = name; game.say("Build a snowman first, then it can talk."); }
    else {
      game.bubble = { text: name, t: 5 };
      game.said = { i: ++game.sent.n, t: name };
    }
  };

  const watch = new ResizeObserver(() => game.measure());
  watch.observe(stage); watch.observe($("composer"));

  const net = game.net = new Net(game);
  net.start().catch(() => {});

  const STEP = 1 / 120;
  let last = performance.now(), debt = 0;
  const frame = (now) => {
    debt += Math.min((now - last) / 1000, .1);
    last = now;
    for (; debt >= STEP; debt -= STEP) game.step(STEP);
    game.draw();
    net.send();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
start({});
}
