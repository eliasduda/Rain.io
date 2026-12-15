/*
 * Rain.io – shared game simulation.
 * Runs on the Node server (authoritative multiplayer) AND in the browser (offline practice mode).
 * World is a torus: everything wraps on both axes, so the glass is "infinite".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RainSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- Tunables (tweak these to balance the game) ----------
  const CFG = {
    WORLD: 4000,            // world size (square torus), in world units
    GRID: 200,              // spatial hash cell size (WORLD must be divisible by it)
    TICK: 30,               // simulation ticks per second
    START_MASS: 30,
    MIN_MASS: 8,            // below this you evaporate
    MAX_MASS: 3000,
    MAX_ANGLE: 1.05,        // max steering angle away from straight down (radians, ~60°)
    PELLET_BASE: 1100,      // water droplets lying on the glass
    PELLET_PER_PLAYER: 55,
    PELLET_REGEN: 30,       // droplets condensing per second while below target
    PELLET_MAX: 30,         // droplet sizes run from 0.7 up to this (most are small)
    PELLET_LIFE_MIN: 50, PELLET_LIFE_MAX: 110,   // droplets nobody collects slowly evaporate
    PELLET_CAP: 2.2,        // showers stop adding water above this × the normal amount
    FEED_MIN: 16,           // edible droplets every drop should find in the area ahead of it...
    FEED_AREA: 520,         // ...(half-size of that area, centred this far below the drop)
    FEED_MAX_MASS: 400,     // only drops up to this size get water condensing ahead of them
    PELLET_SKEW: 3,
    BEAD_SHARE: 0.35,       // share of lost water left behind as a trail of beads
    BEAD_LIFE: 9,           // seconds before trail beads dry up
    EAT_RATIO: 1.15,        // must be this much bigger to absorb another drop
    EAT_GAIN: 0.6,          // share of a victim's water you get
    SPAWN_PROTECT: 5,       // seconds of spawn protection
    BOT_FILL: 10,           // bots fill the room up to this many drops...
    BOT_MIN: 6,             // ...but this many bots always stay, however many people join
    RAIN_GAP_MIN: 9, RAIN_GAP_MAX: 18,      // seconds between showers
    RAIN_DUR_MIN: 14, RAIN_DUR_MAX: 20,
    RAIN_R_MIN: 450, RAIN_R_MAX: 750,
    RAIN_RATE: 30,          // new droplets per second at full shower intensity
    LOSS_BASE: 1.5,         // water lost per second (evaporation + wetting the glass)...
    LOSS_K: 0.004,          // ...plus this * mass^1.5 (big drops leak much faster)
    LOSS_STILL: 0.35,       // share of that loss while standing still (rest scales with speed)
    // Stick-slip running: a drop surges when it swallows water, then friction slows it to a crawl.
    // heavy drops beat the glass's grip and keep sliding; small ones barely move between gulps
    V_MIN_BASE: 6, V_MIN_K: 0.6,     // crawl speed  = 6 + 0.6*mass ...
    CRAWL_CAP: 0.85,                 // ... but at most this × running speed
    V_MAX_BASE: 90, V_MAX_K: 26,     // surge limit  = 90 + 26*sqrt(mass)
    V_CAP: 560,
    // stick-slip, measured from real footage: a drop breaks loose, runs for 0.3–2 s at almost
    // constant speed, then stops within a few tenths of a second and rests until it touches water
    RUN_PER_GAIN: 4,        // seconds of running per share of own mass swallowed...
    RUN_MIN: 0.3,           // ...but at least this much for any pickup
    RUN_MAX: 2.2,
    RUN_SPEED: 0.75,        // running speed (× surge limit)
    ACCEL: 14,              // how fast a drop breaks loose (1/s)
    BRAKE: 7,               // how fast it sticks again (1/s)
    DASH_TIME: 0.7,         // Shift dash
    DASH_COOLDOWN: 4,
    DASH_COST: 0.07,        // share of your water spent instantly
    DASH_SPEED: 1.3,        // × surge limit
    // the thin wet line a drop leaves behind: glass that is already wet barely holds a drop back
    TRAIL_CELL: 10,         // resolution of the wet-glass map (world units)
    TRAIL_LIFE: 20,         // seconds until a trail has dried up (matches the rivulet on screen)
    TRAIL_BOOST: 0.6,       // running speed bonus in a fresh trail (+60 %)
    TRAIL_GLIDE: 0.85,      // even a resting drop slides at this × surge limit in a fresh trail
    TRAIL_SAVE: 0.5,        // water loss reduced by up to 50 % on wet glass
    TRAIL_CATCH: 1.2,       // a trail within this many cells of your centre catches you...
    TRAIL_HOLD: 2.6,        // ...and you keep riding it while it is within this many cells
    TRAIL_BREAK: 0.75,      // steer this far (radians) away from the trail's direction...
    TRAIL_BREAK_TIME: 0.35, // ...for this long to break out of it
    // runners: small drops that break loose by themselves, draw a trail, and stay at its end
    RUNNER_GAP_MIN: 1.5, RUNNER_GAP_MAX: 3.5,
    RUNNER_MAX: 6, RUNNER_PER_PLAYER: 2,
    RUNNER_MASS_MIN: 10, RUNNER_MASS_MAX: 28,
    DASH_DRAIN: 2.5         // loss multiplier while dashing
  };

  const BOT_NAMES = ['Drizzle', 'Puddle', 'Monsoon', 'Mist', 'Dewey', 'Splash', 'Sprinkle', 'Nimbus',
    'Cumulus', 'Brolly', 'Hailey', 'Torrent', 'Plip', 'Plop', 'Squall', 'Stormy', 'Wet Willy',
    'Condensa', 'Deluge', 'Rainman', 'Puddles', 'Cloudy'];

  // ---------- Physics helpers ----------
  const radius = m => 4 * Math.sqrt(m);
  // droplet sizes: lots of tiny ones, fewer big ones, a few huge puddles – every drop size finds food
  const dewMass = c => 0.7 * Math.pow(c.PELLET_MAX / 0.7, Math.pow(Math.random(), c.PELLET_SKEW));
  const rainMass = c => 1.2 * Math.pow(c.PELLET_MAX / 1.2, Math.pow(Math.random(), c.PELLET_SKEW * 0.85));
  const angDiff = (a, b) => { let d = (a - b) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; };
  const vMax = (m, c) => Math.min(c.V_CAP, c.V_MAX_BASE + c.V_MAX_K * Math.sqrt(m)); // surge limit
  const vMin = (m, c) => Math.min(vMax(m, c) * c.RUN_SPEED * c.CRAWL_CAP, c.V_MIN_BASE + c.V_MIN_K * m); // crawl
  const lossRate = (m, v, c) => (c.LOSS_BASE + c.LOSS_K * Math.pow(m, 1.5)) * (c.LOSS_STILL + (1 - c.LOSS_STILL) * v / 200);
  const turnRate = m => 4.2 / (1 + m / 300);                              // big drops turn slower
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const wrap = (v, s) => { v %= s; return v < 0 ? v + s : v; };
  const wd = (d, s) => d - s * Math.round(d / s);                         // shortest wrapped delta
  const r1 = v => Math.round(v * 10) / 10;
  const r2 = v => Math.round(v * 100) / 100;
  const r3 = v => Math.round(v * 1000) / 1000;
  const rainIntensity = (rn, t) => clamp(Math.min((t - rn.start) / 2, (rn.end - t) / 3), 0, 1);

  // =====================================================================
  class Game {
    constructor(opts) {
      this.cfg = Object.assign({}, CFG, opts || {});
      const c = this.cfg;
      this.W = c.WORLD;
      this.G = Math.round(c.WORLD / c.GRID);
      this.grid = Array.from({ length: this.G * this.G }, () => new Set());
      this.t = 0;
      this.players = new Map();
      this.pellets = new Map();
      this.beads = new Set();
      this.nextPlayerId = 1;
      this.nextPelletId = 1;
      this.rains = [];
      this.nextRainId = 1;
      this.nextRainAt = rand(8, 14);
      this.regenAcc = 0;
      this.events = [];          // consumed by Room each tick
      this.removed = new Map();  // pelletId -> eaterId (0 = dried up) for this tick
      this.botQueue = [];        // times at which a bot may (re)spawn
      this.TN = Math.round(c.WORLD / c.TRAIL_CELL);
      this.trailT = new Float64Array(this.TN * this.TN).fill(-1e9);   // when each cell was last wetted...
      this.trailId = new Int32Array(this.TN * this.TN);               // ...by whom...
      this.trailA = new Float32Array(this.TN * this.TN);              // ...and which way it ran
      this.nextRunnerAt = rand(1, 3);
      this.realCount = 0;                                             // players, not runners
      const n = this.pelletTarget();
      for (let i = 0; i < n; i++) this.spawnPellet(rand(0, this.W), rand(0, this.W), dewMass(c), 0);
      this.removed.clear();
    }

    pelletTarget() { return this.cfg.PELLET_BASE + this.cfg.PELLET_PER_PLAYER * this.realCount; }

    cellIndex(x, y) {
      const S = this.cfg.GRID, G = this.G;
      return Math.min(G - 1, Math.floor(y / S)) * G + Math.min(G - 1, Math.floor(x / S));
    }

    spawnPellet(x, y, m, kind, owner) {
      x = wrap(x, this.W); y = wrap(y, this.W);
      const p = {
        id: this.nextPelletId++, x, y, m, r: radius(m), kind, born: this.t,
        cell: this.cellIndex(x, y), owner: owner || 0,
        ownerUntil: owner ? this.t + 1.2 : 0,
        dies: this.t + (kind === 2 ? this.cfg.BEAD_LIFE : rand(this.cfg.PELLET_LIFE_MIN, this.cfg.PELLET_LIFE_MAX))
      };
      this.pellets.set(p.id, p);
      this.grid[p.cell].add(p);
      if (kind === 2) this.beads.add(p);
      return p;
    }

    removePellet(p, by) {
      this.pellets.delete(p.id);
      this.grid[p.cell].delete(p);
      if (p.kind === 2) this.beads.delete(p);
      this.removed.set(p.id, by);
    }

    /** Calls fn(pellet) for every pellet inside the (wrapped) rectangle centered at cx,cy. */
    forEachPelletIn(cx, cy, hw, hh, fn) {
      const S = this.cfg.GRID, G = this.G, W = this.W;
      hw = Math.min(hw, W / 2 - S); hh = Math.min(hh, W / 2 - S);
      const x0 = Math.floor((cx - hw) / S), x1 = Math.floor((cx + hw) / S);
      const y0 = Math.floor((cy - hh) / S), y1 = Math.floor((cy + hh) / S);
      for (let gy = y0; gy <= y1; gy++) {
        const ry = ((gy % G) + G) % G;
        for (let gx = x0; gx <= x1; gx++) {
          const rx = ((gx % G) + G) % G;
          for (const p of this.grid[ry * G + rx]) {
            if (Math.abs(wd(p.x - cx, W)) <= hw && Math.abs(wd(p.y - cy, W)) <= hh) fn(p);
          }
        }
      }
    }

    /** Safe from big drops and with plenty to drink right below. */
    findSpawn() {
      const c = this.cfg;
      let best = null, bestScore = -1e9;
      for (let i = 0; i < 24; i++) {
        const x = rand(0, this.W), y = rand(0, this.W);
        let near = 1e9;
        for (const o of this.players.values()) {
          if (o.npc || o.m < c.START_MASS * 1.2) continue;
          near = Math.min(near, Math.hypot(wd(o.x - x, this.W), wd(o.y - y, this.W)) - o.r);
        }
        const food = this.edibleAhead(x, y);
        const score = Math.min(near, 900) / 900 + Math.min(food, 30) / 20 - (near < 600 ? 5 : 0);
        if (score > bestScore) { bestScore = score; best = { x, y }; }
      }
      return best;
    }
    /** How many droplets lie in the area ahead of (x, y). */
    edibleAhead(x, y) {
      const A = this.cfg.FEED_AREA;
      let n = 0;
      this.forEachPelletIn(x, y + A * 0.85, A, A, pel => { if (pel.kind !== 2) n++; });
      return n;
    }
    /** Condensation forms where a drop is about to run, so nobody ever runs into a desert. */
    feed(p) {
      const c = this.cfg, A = c.FEED_AREA;
      const missing = Math.min(8, c.FEED_MIN - this.edibleAhead(p.x, p.y));
      if (missing <= 0) return;
      if (p.m > c.FEED_MAX_MASS) return;                       // giants have to hunt
      for (let i = 0; i < missing; i++) this.spawnPellet(p.x + rand(-A, A), p.y + rand(A * 0.55, A * 1.85), dewMass(c), 0);
    }

    makeDrop(x, y, m) {
      const c = this.cfg;
      return {
        id: this.nextPlayerId++, name: '', bot: false, npc: false, x, y, m, r: radius(m),
        a: 0, steer: 0, alive: true, spawnT: this.t, prot: 0, peak: m,
        kills: 0, beadAcc: 0, beadDist: 0, think: 0, skill: 1, wander: 0,
        v: vMax(m, c) * 0.6, run: 1, gain: 0, dashUntil: 0, dashReady: 0, dist: 0, ph: rand(0, 6.28),
        lock: false, trailAng: 0, tws: 0, breakT: 0, unlockUntil: 0
      };
    }

    addPlayer(name, bot) {
      const c = this.cfg, pos = this.findSpawn();
      const p = this.makeDrop(pos.x, pos.y, c.START_MASS);
      p.name = name; p.bot = !!bot; p.prot = this.t + c.SPAWN_PROTECT; p.skill = bot ? rand(0.35, 1) : 1;
      this.players.set(p.id, p);
      this.realCount++;
      this.events.push({ type: 'spawn', p });
      return p;
    }

    /** A small drop breaks loose somewhere near a player and runs, drawing a fresh trail. */
    addRunner() {
      const c = this.cfg, humans = [...this.players.values()].filter(p => !p.npc && !p.bot);
      const pool = humans.length ? humans : [...this.players.values()].filter(p => !p.npc);
      const ref = pool.length ? pool[Math.floor(Math.random() * pool.length)] : { x: rand(0, this.W), y: rand(0, this.W) };
      const r = this.makeDrop(wrap(ref.x + rand(-900, 900), this.W), wrap(ref.y + rand(150, 1300), this.W), rand(c.RUNNER_MASS_MIN, c.RUNNER_MASS_MAX));
      r.npc = true;
      r.a = rand(-0.45, 0.45); r.steer = r.a / c.MAX_ANGLE;
      r.run = rand(1.6, 3.6); r.v = 0;
      this.players.set(r.id, r);
      return r;
    }

    /** A drop that stops (or leaves) stays where its trail ends, as water anyone can collect. */
    settle(p, m) {
      if (m > 0.5) this.spawnPellet(p.x, p.y, Math.min(m, this.cfg.PELLET_MAX * 2), 0);
    }

    removeDrop(p) {
      if (!p.alive) return false;
      p.alive = false;
      this.players.delete(p.id);
      if (!p.npc) this.realCount--;
      return true;
    }

    removePlayer(id) {
      const p = this.players.get(id);
      if (!p || !this.removeDrop(p)) return;
      this.settle(p, p.m * 0.5);
      this.events.push({ type: 'leave', p });
    }

    /** Shift-dash: costs water up front, sends you flying, then a cooldown. */
    trailCell(x, y) {
      const n = this.TN, k = this.cfg.TRAIL_CELL;
      return (Math.floor(wrap(y, this.W) / k) % n) * n + (Math.floor(wrap(x, this.W) / k) % n);
    }
    /** Freshness 0..1 of a trail left by someone other than `id` at (x, y). */
    trailAt(x, y, id) {
      const i = this.trailCell(x, y);
      if (this.trailId[i] === id) return 0;
      return Math.max(0, 1 - (this.t - this.trailT[i]) / this.cfg.TRAIL_LIFE);
    }
    wetLine(x0, y0, dx, dy, id) {
      const len = Math.hypot(dx, dy), n = Math.max(1, Math.ceil(len / (this.cfg.TRAIL_CELL * 0.5)));
      for (let i = 1; i <= n; i++) {
        const c = this.trailCell(x0 + dx * i / n, y0 + dy * i / n);
        // riding someone else's fresh trail keeps it theirs, so whoever follows still gets the boost
        if (this.trailId[c] === id || this.t - this.trailT[c] > this.cfg.TRAIL_LIFE * 0.5) { this.trailId[c] = id; this.trailA[c] = Math.atan2(dx, dy); }
        this.trailT[c] = this.t;
      }
    }
    dash(p) {
      const c = this.cfg;
      if (!p || !p.alive || this.t < p.dashReady) return false;
      const cost = Math.max(1.5, p.m * c.DASH_COST);
      if (p.m - cost < c.MIN_MASS + 1) return false;
      p.m -= cost;
      p.r = radius(p.m);
      p.dashUntil = this.t + c.DASH_TIME;
      p.dashReady = this.t + c.DASH_COOLDOWN;
      p.v = Math.max(p.v, vMax(p.m, c) * c.DASH_SPEED);
      return true;
    }

    kill(p, killer) {
      if (!this.removeDrop(p)) return;
      if (!killer) this.settle(p, 2);            // evaporated: a last little bead marks the trail's end
      if (p.npc) return;
      this.events.push({ type: 'death', p, killer: killer || null, survived: this.t - p.spawnT });
      if (p.bot) this.botQueue.push(this.t + rand(1.5, 4));
    }

    addBot() {
      const used = new Set([...this.players.values()].map(p => p.name));
      const free = BOT_NAMES.filter(n => !used.has(n));
      const name = free.length ? free[(Math.random() * free.length) | 0] : 'Drop ' + ((Math.random() * 900 + 100) | 0);
      return this.addPlayer(name, true);
    }

    manageBots() {
      let humans = 0, bots = 0;
      for (const p of this.players.values()) if (!p.npc) p.bot ? bots++ : humans++;
      const want = Math.max(this.cfg.BOT_MIN, this.cfg.BOT_FILL - humans, 0);
      this.botQueue.sort((a, b) => a - b);
      while (this.botQueue.length && this.botQueue[0] <= this.t && bots < want) { this.botQueue.shift(); this.addBot(); bots++; }
      if (bots + this.botQueue.length < want) this.botQueue.push(this.t + rand(0.2, 1.5));
      while (bots + this.botQueue.length > want && this.botQueue.length) this.botQueue.pop();
      if (bots > want) {
        let smallest = null;
        for (const p of this.players.values()) if (p.bot && (!smallest || p.m < smallest.m)) smallest = p;
        if (smallest) this.removePlayer(smallest.id);
      }
    }

    botThink(p) {
      const c = this.cfg, W = this.W, MA = c.MAX_ANGLE;
      let bestAng = p.a * 0.5, bestScore = 0, flee = 0;
      const look = 600 + p.r * 3;
      for (const o of this.players.values()) {
        if (o === p) continue;
        const dx = wd(o.x - p.x, W), dy = wd(o.y - p.y, W), d = Math.hypot(dx, dy);
        if (!o.npc && o.m > p.m * c.EAT_RATIO && d < 420 + o.r) {
          // threat: worse if it is above us (bigger = faster, it will run us down)
          const w = (1 - d / (420 + o.r)) * (dy < 0 ? 1.6 : 0.6);
          flee += (dx > 0 ? -1 : 1) * w;
        } else if (p.m > o.m * c.EAT_RATIO && d < look && this.t >= o.prot && dy > -p.r * 0.5) {
          const ang = Math.atan2(dx, Math.max(dy, 1));
          if (Math.abs(ang) < MA) {
            const s = o.m * 1.2 / (d + 60);
            if (s > bestScore) { bestScore = s; bestAng = ang; }
          }
        }
      }
      this.forEachPelletIn(p.x, p.y + look * 0.45, look * 0.7, look * 0.55, pel => {
        const dx = wd(pel.x - p.x, W), dy = wd(pel.y - p.y, W);
        if (dy < p.r * 0.2) return;
        const ang = Math.atan2(dx, dy);
        if (Math.abs(ang) > MA * 0.97) return;
        const d = Math.sqrt(dx * dx + dy * dy);
        const s = pel.m / (d + 50) / (1 + Math.abs(ang - p.a) * 1.2);
        if (s > bestScore) { bestScore = s; bestAng = ang; }
      });
      for (const rn of this.rains) {
        const dx = wd(rn.x - p.x, W), dy = wd(rn.y - p.y, W);
        if (dy > 0 && dy < 2200) {
          const ang = Math.atan2(dx, dy);
          if (Math.abs(ang) < MA && bestScore < 0.003) { bestScore = 0.003; bestAng = ang; }
        }
      }
      let steer = bestAng / MA;
      if (Math.abs(flee) > 0.15) steer = clamp(flee * 2, -1, 1);
      if (p.m > c.MIN_MASS * 2.5 && Math.random() < p.skill * 0.5 && (Math.abs(flee) > 0.7 || bestScore > 0.05)) this.dash(p);
      p.wander = (p.wander + (Math.random() - 0.5) * 0.5) * 0.9;
      steer += p.wander * (1.2 - p.skill);
      p.steer = clamp(steer, -1, 1);
    }

    step(dt) {
      const c = this.cfg, W = this.W;
      this.t += dt;
      this.removed.clear();
      this.manageBots();

      // --- rain showers ---
      if (this.t >= this.nextRainAt) {
        this.rains.push({
          id: this.nextRainId++, x: rand(0, W), y: rand(0, W), r: rand(c.RAIN_R_MIN, c.RAIN_R_MAX),
          start: this.t, end: this.t + rand(c.RAIN_DUR_MIN, c.RAIN_DUR_MAX), acc: 0
        });
        this.nextRainAt = this.t + rand(c.RAIN_GAP_MIN, c.RAIN_GAP_MAX);
      }
      for (let i = this.rains.length - 1; i >= 0; i--) {
        const rn = this.rains[i];
        if (this.t >= rn.end) { this.rains.splice(i, 1); continue; }
        rn.acc += c.RAIN_RATE * rainIntensity(rn, this.t) * dt;
        const full = this.pellets.size > this.pelletTarget() * c.PELLET_CAP;
        while (rn.acc >= 1) {
          rn.acc -= 1;
          if (full) continue;
          const ang = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * rn.r;
          this.spawnPellet(rn.x + Math.cos(ang) * d, rn.y + Math.sin(ang) * d, rainMass(c), 1);
        }
      }

      // --- ambient condensation ---
      if (this.pellets.size - this.beads.size < this.pelletTarget()) {
        this.regenAcc += c.PELLET_REGEN * dt;
        while (this.regenAcc >= 1) {
          this.regenAcc -= 1;
          let bx = 0, by = 0, bn = 1e9;                       // fill the emptiest of a few spots
          for (let k = 0; k < 4; k++) {
            const x = rand(0, W), y = rand(0, W), n = this.grid[this.cellIndex(x, y)].size;
            if (n < bn) { bn = n; bx = x; by = y; }
          }
          this.spawnPellet(bx, by, dewMass(c), 0);
        }
      } else this.regenAcc = 0;

      // --- runners ---
      if (this.t >= this.nextRunnerAt) {
        this.nextRunnerAt = this.t + rand(c.RUNNER_GAP_MIN, c.RUNNER_GAP_MAX);
        let n = 0;
        for (const p of this.players.values()) if (p.npc) n++;
        if (n < c.RUNNER_MAX + c.RUNNER_PER_PLAYER * this.realCount) this.addRunner();
      }

      // --- keep water ahead of every drop ---
      if ((this.feedAcc = (this.feedAcc || 0) + dt) >= 0.5) {
        this.feedAcc = 0;
        for (const p of this.players.values()) if (p.alive && !p.npc) this.feed(p);
      }

      // --- trail beads dry up fast, other droplets slowly ---
      for (const b of this.beads) if (this.t >= b.dies) this.removePellet(b, 0);
      if ((this.dryAcc = (this.dryAcc || 0) + dt) >= 0.5) {
        this.dryAcc = 0;
        for (const p of this.pellets.values()) if (p.kind !== 2 && this.t >= p.dies) this.removePellet(p, 0);
      }

      // --- bots ---
      for (const p of this.players.values()) {
        if (!p.bot) continue;
        p.think -= dt;
        if (p.think <= 0) { p.think = 0.08 + (1 - p.skill) * 0.25; this.botThink(p); }
      }

      // --- movement + water loss ---
      for (const p of this.players.values()) {
        const want = clamp(p.steer, -1, 1) * c.MAX_ANGLE;
        // --- riding a trail: find the wettest line across the drop ---
        const k = c.TRAIL_CELL, sx = Math.cos(p.a), sy = -Math.sin(p.a);
        const span = p.lock ? c.TRAIL_HOLD : c.TRAIL_CATCH;
        let bw = 0, bo = 0, bi = -1;
        for (let j = -4; j <= 4; j++) {
          const o = span * j / 4, i = this.trailCell(p.x + sx * o * k, p.y + sy * o * k);
          if (this.trailId[i] === p.id) continue;
          const w = Math.max(0, 1 - (this.t - this.trailT[i]) / c.TRAIL_LIFE);
          if (w > bw + 0.02 || (w > bw - 0.02 && Math.abs(o) < Math.abs(bo))) { bw = Math.max(bw, w); bo = o; bi = i; }
        }
        if (!p.lock && bw > 0.08 && this.t >= p.unlockUntil) { p.lock = true; p.trailAng = this.trailA[bi]; p.breakT = 0; }
        if (p.lock) {
          if (bw < 0.03) p.lock = false;                                      // the trail ends or has dried
          else {
            p.trailAng += angDiff(this.trailA[bi], p.trailAng) * (1 - Math.exp(-7 * dt));
            // break out only on purpose: steer clearly away from the trail for a moment
            p.breakT = Math.abs(angDiff(want, p.trailAng)) > c.TRAIL_BREAK ? p.breakT + dt : 0;
            if (p.breakT > c.TRAIL_BREAK_TIME) { p.lock = false; p.unlockUntil = this.t + 0.8; }
          }
        }
        const tr = turnRate(p.m) * dt;
        if (p.lock) p.a += clamp(angDiff(p.trailAng, p.a), -tr * 2, tr * 2);   // the groove turns you
        else p.a += clamp(want - p.a, -tr, tr);
        p.tws += ((p.lock ? Math.max(bw, 0.4) : 0) - p.tws) * (1 - Math.exp(-5 * dt));   // smooth, no flicker
        const tw = p.tws;
        p.trailW = p.lock ? tw : 0;
        // stick-slip: swallowed water makes the drop surge, then it sticks to the glass again
        const vmax = vMax(p.m, c), dashing = this.t < p.dashUntil;
        if (p.gain > 0) { p.run = Math.min(c.RUN_MAX, p.run + Math.max(c.RUN_MIN, c.RUN_PER_GAIN * p.gain / p.m)); p.gain = 0; }
        if (dashing) p.v = Math.max(p.v, vmax * c.DASH_SPEED * (1 + c.TRAIL_BOOST * 0.5 * tw));
        else {
          const target = p.run > 0
            ? vmax * c.RUN_SPEED * (0.8 + 0.2 * Math.min(1, p.run)) * (1 + c.TRAIL_BOOST * tw)
            : Math.max(vMin(p.m, c), vmax * c.TRAIL_GLIDE * tw);
          p.v += (target - p.v) * (1 - Math.exp(-(target > p.v ? c.ACCEL : p.lock ? 1.5 : c.BRAKE) * dt));
        }
        p.run = Math.max(0, p.run - dt);
        const v = p.v;
        // real drops never run straight: they wander left and right as the glass wets
        p.dist += v * dt;
        let ang = p.a + (1 - tw) * (0.2 * Math.sin(p.dist / (p.r * 2.1) + p.ph) + 0.12 * Math.sin(p.dist / (p.r * 0.8) + p.ph * 2.3));
        // in a groove: follow it and ease back onto its centre line
        if (p.lock) ang = p.trailAng + clamp(Math.atan2(bo * k, Math.max(p.r, 14)), -0.5, 0.5);
        const mx = Math.sin(ang) * v * dt, my = Math.cos(ang) * v * dt;
        if (v > 45) this.wetLine(p.x, p.y, mx, my, p.id);                  // barely moving drops leave no line
        p.x = wrap(p.x + mx, W);
        p.y = wrap(p.y + my, W);
        const loss = lossRate(p.m, v, c) * (dashing ? c.DASH_DRAIN : 1) * (1 - c.TRAIL_SAVE * tw) * dt;
        p.m -= loss;
        p.r = radius(Math.max(p.m, 0.1));
        p.beadAcc += loss * c.BEAD_SHARE;
        p.beadDist += v * dt;
        if (p.beadAcc >= 0.45 && p.beadDist > p.r * 0.9) {
          const back = p.r * 1.3, side = (Math.random() - 0.5) * p.r * 0.12;
          this.spawnPellet(
            p.x - Math.sin(p.a) * back + Math.cos(p.a) * side,
            p.y - Math.cos(p.a) * back - Math.sin(p.a) * side,
            p.beadAcc, 2, p.id);
          p.beadAcc = 0; p.beadDist = 0;
        }
      }

      // --- collect water ---
      for (const p of this.players.values()) {
        if (p.npc) continue;
        const reach = p.r + 30;
        this.forEachPelletIn(p.x, p.y, reach, reach, pel => {
          if (pel.owner === p.id && this.t < pel.ownerUntil) return;
          // every droplet you touch is yours: big ones give a lot, tiny ones a little
          const dx = wd(pel.x - p.x, W), dy = wd(pel.y - p.y, W), rr = p.r + pel.r * 0.9;
          if (dx * dx + dy * dy < rr * rr) { p.m += pel.m; p.gain += pel.m; this.removePellet(pel, p.id); }
        });
        p.r = radius(p.m);
      }

      // --- drops absorbing drops ---
      const arr = [...this.players.values()].sort((a, b) => b.m - a.m);
      for (let i = 0; i < arr.length; i++) {
        const A = arr[i];
        if (!A.alive || A.npc || this.t < A.prot) continue;
        for (let j = i + 1; j < arr.length; j++) {
          const B = arr[j];
          if (!B.alive || this.t < B.prot || A.m < B.m * c.EAT_RATIO) continue;
          const dx = wd(B.x - A.x, W), dy = wd(B.y - A.y, W), lim = A.r - B.r * 0.35;
          if (dx * dx + dy * dy < lim * lim) {
            A.m += B.m * c.EAT_GAIN; A.gain += B.m * c.EAT_GAIN; A.r = radius(A.m); if (!B.npc) A.kills++;
            this.kill(B, A);
          }
        }
      }

      // --- evaporation / bookkeeping ---
      for (const p of [...this.players.values()]) {
        if (p.npc && ((p.run <= 0 && p.v < vMin(p.m, c) * 1.3) || p.m < c.MIN_MASS)) {
          if (this.removeDrop(p)) this.settle(p, p.m);                         // stays at the end of its trail
          continue;
        }
        if (p.m < c.MIN_MASS) { this.kill(p, null); continue; }
        if (p.m > c.MAX_MASS) p.m = c.MAX_MASS;
        if (p.m > p.peak) p.peak = p.m;
        p.r = radius(p.m);
      }
    }
  }

  // =====================================================================
  /**
   * Room: connects abstract clients (send functions) to a Game.
   * Used by server.js over WebSockets and by the browser for offline mode.
   */
  function cleanName(n) {
    n = String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16);
    return n || 'Droplet ' + ((Math.random() * 900 + 100) | 0);
  }

  class Room {
    constructor(opts) {
      this.game = new Game(opts);
      this.clients = new Set();
      this.nextClientId = 1;
      this.boardAcc = 1;
    }

    publicCfg() {
      const c = this.game.cfg;
      return { WORLD: c.WORLD, MIN_MASS: c.MIN_MASS, START_MASS: c.START_MASS, MAX_ANGLE: c.MAX_ANGLE, EAT_RATIO: c.EAT_RATIO, TICK: c.TICK, DASH_COOLDOWN: c.DASH_COOLDOWN };
    }

    onlineCount() { return this.clients.size; }

    broadcast(msg) { for (const cl of this.clients) cl.send(msg); }

    addClient(send) {
      const cl = { id: this.nextClientId++, send, player: null, known: new Set(), hw: 1000, hh: 700, oy: 250, focus: null };
      this.clients.add(cl);
      send({
        t: 'hello', cfg: this.publicCfg(), online: this.onlineCount(),
        names: [...this.game.players.values()].filter(p => !p.npc).map(p => [p.id, p.name, p.bot ? 1 : 0])
      });
      return cl;
    }

    removeClient(cl) {
      if (cl.player && cl.player.alive) this.game.removePlayer(cl.player.id);
      this.clients.delete(cl);
    }

    message(cl, m) {
      if (!m || typeof m !== 'object') return;
      switch (m.t) {
        case 'join':
          if (cl.player && cl.player.alive) return;
          cl.player = this.game.addPlayer(cleanName(m.name), false);
          cl.send({ t: 'joined', id: cl.player.id });
          break;
        case 'in': {
          const s = Number(m.s);
          if (cl.player && cl.player.alive && Number.isFinite(s)) cl.player.steer = clamp(s, -1, 1);
          break;
        }
        case 'view': {
          const hw = Number(m.hw), hh = Number(m.hh), oy = Number(m.oy);
          if (Number.isFinite(hw)) cl.hw = clamp(hw, 300, 1800);
          if (Number.isFinite(hh)) cl.hh = clamp(hh, 300, 1800);
          if (Number.isFinite(oy)) cl.oy = clamp(oy, -cl.hh, cl.hh);
          break;
        }
        case 'dash':
          if (cl.player && cl.player.alive) this.game.dash(cl.player);
          break;
        case 'ping':
          cl.send({ t: 'pong', c: m.c });
          break;
      }
    }

    leader() {
      let best = null;
      for (const p of this.game.players.values()) if (!p.npc && (!best || p.spawnT < best.spawnT)) best = p;
      return best;
    }

    tick(dt) {
      const g = this.game;
      g.step(dt);
      const names = [];
      for (const e of g.events) {
        if (e.type === 'spawn') names.push([e.p.id, e.p.name, e.p.bot ? 1 : 0]);
        else if (e.type === 'death') {
          if (e.killer || !e.p.bot) {
            this.broadcast({ t: 'k', v: e.p.id, vn: e.p.name, k: e.killer ? e.killer.id : 0, kn: e.killer ? e.killer.name : null });
          }
          for (const cl of this.clients) {
            if (cl.player === e.p) {
              cl.send({ t: 'dead', by: e.killer ? e.killer.name : null, time: r1(e.survived), peak: Math.round(e.p.peak), kills: e.p.kills });
              cl.player = null;
            }
          }
        }
      }
      g.events.length = 0;
      if (names.length) this.broadcast({ t: 'n', l: names });
      for (const cl of this.clients) this.sendSnapshot(cl);
      this.boardAcc += dt;
      if (this.boardAcc >= 1) { this.boardAcc = 0; this.sendBoard(); }
    }

    sendSnapshot(cl) {
      const g = this.game, W = g.W;
      const f = cl.player && cl.player.alive ? cl.player : this.leader();
      if (f) cl.focus = { id: f.id, x: f.x, y: f.y };
      const fc = cl.focus || { id: 0, x: W / 2, y: W / 2 };
      const cx = fc.x, cy = wrap(fc.y + cl.oy, W);
      const ps = [];
      for (const p of g.players.values()) {
        if (Math.abs(wd(p.x - cx, W)) < cl.hw + p.r * 2 && Math.abs(wd(p.y - cy, W)) < cl.hh + p.r * 2) {
          ps.push([p.id, r1(p.x), r1(p.y), r2(p.m), r3(p.a), (g.t < p.prot ? 1 : 0) | (g.t < p.dashUntil ? 2 : 0) | (p.trailW > 0.05 ? 4 : 0) | (p.npc ? 8 : 0)]);
        }
      }
      const vis = new Set(), adds = [], rems = [];
      g.forEachPelletIn(cx, cy, cl.hw, cl.hh, pel => {
        vis.add(pel.id);
        if (!cl.known.has(pel.id)) adds.push([pel.id, r1(pel.x), r1(pel.y), r2(pel.m), pel.kind, r2(g.t - pel.born)]);
      });
      for (const id of cl.known) {
        if (!vis.has(id)) {
          const by = g.removed.get(id);
          rems.push([id, by === undefined ? -1 : by]); // -1 = just left the view
        }
      }
      cl.known = vis;
      const dc = cl.player && cl.player.alive ? r1(Math.max(0, cl.player.dashReady - g.t)) : 0;
      cl.send({ t: 's', st: r3(g.t), f: fc.id, me: cl.player ? cl.player.id : 0, dc, p: ps, a: adds, r: rems });
    }

    sendBoard() {
      const g = this.game;
      const l = [...g.players.values()].filter(p => !p.npc).sort((a, b) => a.spawnT - b.spawnT).slice(0, 10)
        .map(p => [p.id, Math.floor(g.t - p.spawnT), Math.round(p.m), Math.round(p.x), Math.round(p.y)]);
      const rains = g.rains.map(r => [r.id, Math.round(r.x), Math.round(r.y), Math.round(r.r), r1(r.start), r1(r.end)]);
      this.broadcast({ t: 'lb', l, rains, online: this.onlineCount(), n: g.realCount, st: r3(g.t) });
    }
  }

  return { CFG, Game, Room, radius, vMin, vMax, lossRate, wrap, wd, rainIntensity };
});
