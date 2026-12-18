/* Rain.io client: networking (or offline sim), interpolation, input, rendering setup, HUD and sound. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const { wd, wrap, radius: rad, rainIntensity } = RainSim;
  const qs = new URLSearchParams(location.search);
  const glCanvas = $('gl'), uiCanvas = $('ui'), ui = uiCanvas.getContext('2d');
  const mini = $('mini'), mctx = mini.getContext('2d');

  let renderer;
  try { renderer = new RainRenderer(glCanvas); }
  catch (e) {
    console.error(e);
    $('err').style.display = 'flex';
    $('err').textContent = 'Rain.io needs WebGL2. Please try a current Chrome, Edge, Firefox or Safari. (' + e.message.split('\n')[0] + ')';
    return;
  }

  // ------------------------------------------------------------------ state
  const S = {
    cfg: { WORLD: 4000, MIN_MASS: 8, START_MASS: 25, MAX_ANGLE: 1.05, EAT_RATIO: 1.15 },
    names: new Map(), meId: 0, alive: false, joinedAt: 0, myMass: 0,
    snaps: [], offset: null, delay: 0.1,
    pellets: new Map(), fx: [], kills: new Map(), pstate: new Map(), lastPlayers: new Map(),
    lb: [], rains: [], knownRains: new Set(), online: 0, rtt: 0,
    renderT: 0, players: [], focus: null
  };
  const cam = { ux: 0, uy: 0, x: 0, y: 0, upp: 1, init: false, focusId: 0, blend: 1 };
  const bgOff = new Array(12).fill(0), bgOffT = new Array(12).fill(0);
  // tilt parallax: as if the phone were a pane of glass turned in front of a scene that stays put.
  // Tilting moves your eye sideways relative to the glass by about viewing distance × sin(tilt)
  // (30 cm ≈ 1900 css px; we use ~60 % of that), so the far scene slides a long way against the
  // tilt while nearer layers slide less – the forest or city gets real depth behind the glass
  const PAR_PX = 1100, PAR_DEPTH = [1.0, 0.85, 0.7, 0.5, 0.32, 0.18];
  function parOff() {
    for (let i = 0; i < 6; i++) {
      bgOffT[i * 2] = bgOff[i * 2] + tilt.par.x * PAR_PX * (PAR_DEPTH[i] - 1);
      bgOffT[i * 2 + 1] = bgOff[i * 2 + 1] + tilt.par.y * PAR_PX * (PAR_DEPTH[i] - 1);
    }
    return bgOffT;
  }
  const PELLET_VIS = 1.45; // droplets are drawn a bit larger than their pickup radius for readability
  // background layers, back to front: [parallax x, parallax y, wrap period x, wrap period y]
  const LAYERS = [
    [0.01, 0, 1e6, 1],                   // sky, horizon, city sprawl
    [0.02, 0, 782 * 256, 1],             // distant skyline
    [0.045, 0, 95 * 256, 1],             // skyscrapers with rooftops
    [0.09, 0.09, 260 * 256, 20 * 256],   // tower facades across the street
    [0.17, 0.17, 130 * 256, 130 * 256],  // street-light bokeh
    [0.34, 0.34, 240 * 256, 240 * 256]   // near bokeh
  ];
  let session = null;
  let paused = false;           // tab hidden or not focused: the game and its sound stop
  // ------------------------------------------------------------------ see-through: the phone camera behind the glass
  // Goal: the picture lines up with what you would see if the phone were a pane of glass. Held at
  // ~30 cm, a phone screen covers only ~12° of your view, while a main camera sees ~55° across in
  // portrait, so we zoom in. Asking for zoom (instead of cropping ourselves) lets phones with several
  // back cameras switch to the telephoto lens on their own, which keeps the picture sharp.
  const Cam = {
    supported: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    touch: matchMedia('(pointer: coarse)').matches,
    video: null, stream: null, track: null, zoom: 1, mirror: false,
    fit: Math.max(0.4, Math.min(1.8, +store.get('rainio.camFit') || 1)),
    VIEW_CM: 30,                                    // assumed distance from eye to phone
    TAN_SHORT: Math.tan(28.5 * Math.PI / 180),      // a typical main camera: ~57° across its short side...
    TAN_LONG: Math.tan(36 * Math.PI / 180),         // ...and ~72° across its long side
    /** Half-width of the screen as seen from the eye, as a tangent. CSS px ≈ 1/160 inch on phones. */
    screenTan() { return (innerWidth / 160 * 2.54) / 2 / this.VIEW_CM / this.fit; },
    async start() {
      if (this.stream) return true;
      if (!this.supported) return false;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1920 }, frameRate: { ideal: 30 } } });
        this.stream = stream; this.track = stream.getVideoTracks()[0];
        const st = this.track.getSettings ? this.track.getSettings() : {};
        this.mirror = st.facingMode === 'user' || (!this.touch && st.facingMode !== 'environment');
        const v = this.video = document.createElement('video');
        v.playsInline = true; v.muted = true; v.srcObject = stream;
        await v.play();
        await this.applyZoom();
        return true;
      } catch (e) { console.warn('camera unavailable', e); this.stop(); return false; }
    },
    async applyZoom() {
      this.zoom = 1;
      const caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {};
      if (!this.touch || !caps.zoom) return;
      const want = this.TAN_SHORT / this.screenTan();
      const z = Math.max(caps.zoom.min, Math.min(caps.zoom.max, want));
      try { await this.track.applyConstraints({ advanced: [{ zoom: z }] }); } catch (_) {}
      const got = this.track.getSettings().zoom;
      this.zoom = got || z;
    },
    stop() {
      if (this.stream) this.stream.getTracks().forEach(t => t.stop());
      this.stream = this.track = null;
      if (this.video) { this.video.srcObject = null; this.video = null; }
    },
    /** Maps screen css px to video uv: [sx, sy, ox, oy] with uv = sp * s + o. */
    xform(w, h) {
      const v = this.video;
      if (!v || !v.videoWidth) return [0, 0, 0.5, 0.5];
      const vw = v.videoWidth, vh = v.videoHeight;
      const cover = Math.min(vw / w, vh / h);                      // video px per css px when just filling the screen
      let k = cover;
      if (this.touch) {
        const camTan = (vw < vh ? this.TAN_SHORT : this.TAN_LONG) / this.zoom;
        k = Math.min(cover, (this.screenTan() * vw) / (camTan * w)); // whatever zoom the camera couldn't do, we crop
      }
      const sx = (this.mirror ? -k : k) / vw, sy = k / vh;
      return [sx, sy, 0.5 - sx * w / 2, 0.5 - sy * h / 2];
    }
  };

  let theme = ['city', 'camera'].includes(store.get('rainio.theme')) ? store.get('rainio.theme') : 'forest';
  function markTheme(t) {
    document.querySelectorAll('#scenery button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    $('camFitRow').style.display = t === 'camera' && Cam.touch ? '' : 'none';
  }
  async function setTheme(t) {
    $('sceneNote').textContent = '';
    if (t === 'camera') {
      markTheme('camera');
      if (!(await Cam.start())) {
        $('sceneNote').textContent = !window.isSecureContext ? 'The camera needs an https address.' : 'No camera access – back to the forest.';
        t = 'forest';
      }
    } else Cam.stop();
    theme = t; store.set('rainio.theme', t);
    markTheme(t);
  }
  if (!Cam.supported) document.querySelector('#scenery [data-t="camera"]').style.display = 'none';
  $('camFit').value = Cam.fit;
  $('camFit').addEventListener('input', () => { Cam.fit = +$('camFit').value; store.set('rainio.camFit', Cam.fit); });
  $('camFit').addEventListener('change', () => Cam.applyZoom());
  document.querySelectorAll('#scenery button').forEach(b => b.addEventListener('click', () => setTheme(b.dataset.t)));
  setTheme(theme);

  // ------------------------------------------------------------------ sessions
  class NetSession {
    constructor(url, onOpen, onFail) {
      this.local = false; this.opened = false;
      this.ws = new WebSocket(url);
      this.timer = setTimeout(() => { if (!this.opened) { this.ws.close(); onFail(); onFail = () => {}; } }, 3500);
      this.ws.onopen = () => { this.opened = true; clearTimeout(this.timer); onOpen(); };
      this.ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
      this.ws.onclose = () => { clearTimeout(this.timer); if (!this.opened) { onFail(); onFail = () => {}; } else onDisconnect(); };
    }
    send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
    update() {}
  }
  class LocalSession {
    constructor() {
      this.local = true; this.acc = 0;
      this.room = new RainSim.Room({});
      this.cl = this.room.addClient(m => onMsg(m));
    }
    send(m) { this.room.message(this.cl, m); }
    update(dt) {
      this.acc += Math.min(dt, 0.25);
      const step = 1 / 30;
      while (this.acc >= step) { this.acc -= step; this.room.tick(step); }
    }
  }

  function serverUrl() {
    let s = qs.get('server') || window.RAIN_SERVER || '';
    if (s) {
      s = s.replace(/^http/, 'ws');
      if (!/^wss?:\/\//.test(s)) s = (location.protocol === 'https:' ? 'wss://' : 'ws://') + s;
      if (!/\/ws\/?$/.test(s)) s = s.replace(/\/$/, '') + '/ws';
      return s;
    }
    if (location.protocol === 'http:' || location.protocol === 'https:') return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    return null;
  }

  function setStatus(kind, text) { $('status').className = 'status ' + kind; $('statusTxt').textContent = text; }

  function startOffline(reason) {
    resetWorld();
    session = new LocalSession();
    S.delay = 0.045;
    setStatus('offline', 'Offline practice – bots only' + (reason ? ' (' + reason + ')' : ''));
  }

  function connect() {
    const url = serverUrl();
    if (qs.has('offline') || !url) return startOffline(url ? '' : 'no server');
    setStatus('', 'Connecting to ' + url.replace(/^wss?:\/\//, '') + ' …');
    try {
      session = new NetSession(url, () => {
        S.delay = 0.1;
        setStatus('online', 'Online');
      }, () => startOffline('server not reachable'));
    } catch (e) { startOffline('server not reachable'); }
  }

  function onDisconnect() {
    setStatus('offline', 'Disconnected – reload to reconnect, or keep playing offline');
    showMenu();
    startOffline('disconnected');
  }

  function resetWorld() {
    S.snaps = []; S.offset = null; S.pellets.clear(); S.fx = []; S.kills.clear(); S.pstate.clear(); S.lastPlayers.clear();
    S.names.clear(); S.meId = 0; S.alive = false; S.lb = []; S.rains = []; S.knownRains.clear(); cam.init = false;
  }

  // ------------------------------------------------------------------ messages
  function onMsg(m) {
    switch (m.t) {
      case 'hello':
        Object.assign(S.cfg, m.cfg);
        for (const [id, n, b] of m.names) S.names.set(id, { n, b });
        S.online = m.online;
        break;
      case 'n':
        for (const [id, n, b] of m.l) S.names.set(id, { n, b });
        break;
      case 'joined':
        S.meId = m.id; S.alive = true; S.joinedAt = performance.now(); S.myMass = S.cfg.START_MASS;
        cam.snap = true;                         // jump straight to the new drop instead of gliding over
        break;
      case 's': onSnap(m); break;
      case 'lb':
        S.lb = m.l; S.online = m.online; S.lbAt = performance.now();
        S.rains = m.rains.map(([id, x, y, r, start, end]) => ({ id, x, y, r, start, end }));
        for (const rn of S.rains) if (!S.knownRains.has(rn.id)) { S.knownRains.add(rn.id); announceRain(rn); }
        updateBoard();
        break;
      case 'k':
        S.kills.set(m.v, m.k);
        if (m.k === S.meId && S.alive) { Sound.gulp(); Haptics.buzz([18, 35, 30]); }
        addFeed(m.kn ? `<b>${esc(m.kn)}</b> absorbed <b>${esc(m.vn)}</b>` : `<b>${esc(m.vn)}</b> evaporated`);
        break;
      case 'dead': onDead(m); break;
      case 'pong': S.rtt = performance.now() - m.c; break;
    }
  }

  function onSnap(m) {
    const now = performance.now() / 1000;
    const off = m.st - now;
    // stay ~1.8 snapshots behind the server: as little lag as possible without running out of snapshots
    if (S.lastSt && session && !session.local) {
      const gap = Math.min(0.25, Math.max(0.01, m.st - S.lastSt));
      S.snapGap = S.snapGap ? S.snapGap + (gap - S.snapGap) * 0.05 : gap;
      S.delay = Math.min(0.13, Math.max(0.055, S.snapGap * 1.8 + 0.01));
    }
    S.lastSt = m.st;
    if (S.offset === null || off > S.offset || Math.abs(off - S.offset) > 1) S.offset = off;
    else S.offset += (off - S.offset) * 0.02;
    const pm = new Map();
    for (const p of m.p) pm.set(p[0], p);
    S.snaps.push({ st: m.st, f: m.f, me: m.me, pm, a: m.a, r: m.r, applied: false });
    if (m.me) { S.dashCd = m.dc || 0; S.dashCdAt = now; S.drunk = m.w || 0; }
    if (S.snaps.length > 240) { const old = S.snaps.shift(); if (!old.applied) applyEvents(old, S.renderT); }
  }

  function applyEvents(s, t) {
    for (const [id, by] of s.r) {
      const p = S.pellets.get(id);
      if (!p) continue;
      S.pellets.delete(id);
      if (by > 0) {
        S.fx.push({ k: 'abs', x: p.x, y: p.y, r: p.r, to: by, t0: t, dur: 0.16 });
        if (by === S.meId) { Sound.plip(p.m); Haptics.drop(p.m); }
      } else if (by === 0) S.fx.push({ k: 'fade', x: p.x, y: p.y, r: p.r, t0: t, dur: 0.5 });
    }
    for (const [id, x, y, m, kind, age] of s.a) {
      const r = rad(m);
      S.pellets.set(id, { id, x, y, m, r, kind, born: t - age });
      if (kind === 1 && age < 0.25) splash(x, y, r, t);
    }
    s.applied = true;
  }

  function splash(x, y, r, t) {
    const n = 4 + (Math.random() * 3 | 0);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 50 + Math.random() * 90;
      S.fx.push({ k: 'spl', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: r * (0.25 + Math.random() * 0.2), t0: t, dur: 0.3 + Math.random() * 0.2 });
    }
  }

  // ------------------------------------------------------------------ interpolation
  function samplePlayers(rt) {
    const snaps = S.snaps;
    for (const s of snaps) { if (s.st > rt) break; if (!s.applied) applyEvents(s, rt); }
    let a = null, b = null;
    for (let i = 0; i < snaps.length; i++) { if (snaps[i].st <= rt) a = snaps[i]; else { b = snaps[i]; break; } }
    if (!a) a = b;
    if (!a) return null;
    const ai = snaps.indexOf(a);
    if (ai > 0) snaps.splice(0, ai);
    const out = [];
    const mk = p => ({ id: p[0], x: p[1], y: p[2], m: p[3], a: p[4], prot: p[5] & 1, dash: p[5] & 2, slip: p[5] & 4, npc: p[5] & 8 });
    if (!b || b === a) for (const p of a.pm.values()) out.push(mk(p));
    else {
      const k = Math.max(0, Math.min(1, (rt - a.st) / (b.st - a.st)));
      const W = S.cfg.WORLD;
      for (const pb of b.pm.values()) {
        const pa = a.pm.get(pb[0]);
        if (!pa) { out.push(mk(pb)); continue; }
        out.push({
          id: pb[0], x: wrap(pa[1] + wd(pb[1] - pa[1], W) * k, W), y: wrap(pa[2] + wd(pb[2] - pa[2], W) * k, W),
          m: pa[3] + (pb[3] - pa[3]) * k, a: pa[4] + (pb[4] - pa[4]) * k, prot: pb[5] & 1, dash: pb[5] & 2, slip: pb[5] & 4, npc: pb[5] & 8
        });
      }
    }
    const src = b && (rt - a.st) > (b.st - a.st) * 0.5 ? b : a;
    return { players: out, focusId: src.f, me: src.me };
  }

  // ------------------------------------------------------------------ input
  // mouse steers, right-click dashes; A/D or arrows take over at once (until the mouse really moves);
  // on phones: tilt steers and a tap dashes – without tilt, dragging steers and a quick tap still dashes
  const input = { mode: 'mouse', mx: innerWidth / 2, my: innerHeight, left: false, right: false, steer: 0, lastSent: 9, lastSendT: 0,
    moved: 0, touch: null };
  const onGame = e => e.target === uiCanvas || e.target === glCanvas || e.target === document.body;
  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') {
      if (input.touch && e.pointerId === input.touch.id) {
        input.touch.dist = Math.max(input.touch.dist, Math.hypot(e.clientX - input.touch.x, e.clientY - input.touch.y));
        if (!tilt.active()) { input.mx = e.clientX; input.my = e.clientY; input.mode = 'touch'; }
      }
      return;
    }
    if (input.mode === 'keys') {                       // a nudge of the mouse must not steal control back
      input.moved += Math.hypot(e.movementX || 0, e.movementY || 0);
      if (input.moved < 30) return;
    }
    input.mx = e.clientX; input.my = e.clientY; input.mode = 'mouse';
  });
  addEventListener('pointerdown', e => {
    if (!onGame(e)) return;
    if (e.pointerType === 'touch') {
      input.touch = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), dist: 0 };
      if (tilt.active()) dash();                       // tilting steers, so every tap is a dash
      else { input.mx = e.clientX; input.my = e.clientY; input.mode = 'touch'; }
      return;
    }
    if (e.button === 2) { e.preventDefault(); dash(); }
  });
  addEventListener('pointerup', e => {
    if (e.pointerType !== 'touch' || !input.touch || e.pointerId !== input.touch.id) return;
    const t = input.touch; input.touch = null;
    if (!tilt.active() && performance.now() - t.t < 260 && t.dist < 14) dash();   // quick tap = dash
  });
  addEventListener('contextmenu', e => { if (onGame(e)) e.preventDefault(); });
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' && e.key !== 'Enter') return;
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'arrowleft') { input.left = true; input.mode = 'keys'; input.moved = 0; }
    if (k === 'd' || k === 'arrowright') { input.right = true; input.mode = 'keys'; input.moved = 0; }
    if (k === 'm' && e.target.tagName !== 'INPUT') Sound.toggle();
    if (k === 'n' && e.target.tagName !== 'INPUT') Sound.toggleMusic();
    if ((k === 'shift' || k === ' ') && e.target.tagName !== 'INPUT') { e.preventDefault(); dash(); }
    if (k === 'enter') {
      if (!$('menu').classList.contains('hidden')) play();
      else if (!$('dead').classList.contains('hidden')) play();
    }
  });
  addEventListener('keyup', e => {
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'arrowleft') input.left = false;
    if (k === 'd' || k === 'arrowright') input.right = false;
  });

  function dashLeft() { return Math.max(0, (S.dashCd || 0) - (performance.now() / 1000 - (S.dashCdAt || 0))); }
  function dash() {
    if (!session || !S.alive || dashLeft() > 0.05) return;
    session.send({ t: 'dash' });
    Sound.whoosh();
    Haptics.buzz(14);
  }

  // ------------------------------------------------------------------ tilt steering (phones, portrait)
  const isTouch = matchMedia('(pointer: coarse)').matches;
  const tilt = {
    on: isTouch && store.get('rainio.tilt') !== '0', seen: false, raw: 0, pitch: 0, rest: null, steer: 0, par: { x: 0, y: 0 },
    active() { return this.on && this.seen; },
    listen() {
      if (this.listening) return;
      this.listening = true;
      addEventListener('deviceorientation', e => {
        if (e.gamma == null) return;
        this.seen = true;
        const ang = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
        // portrait: gamma is the left/right tilt; (landscape just in case: beta)
        this.raw = ang === 90 ? e.beta : (ang === 270 || ang === -90) ? -e.beta : ang === 180 ? -e.gamma : e.gamma;
        this.pitch = e.beta == null ? 0 : (ang === 0 ? e.beta : ang === 180 ? -e.beta : (ang === 90 ? -e.gamma : e.gamma));
      });
    },
    /** Ask for sensor access (iOS needs this inside a tap) and start listening. */
    async enable() {
      try {
        if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
          if (await DeviceOrientationEvent.requestPermission() !== 'granted') this.denied = true;
        }
      } catch (_) { /* not inside a gesture, or denied */ }
      this.listen();
      // no sensor data shortly after starting → keep steering by touch and say why
      setTimeout(() => { if (this.on && !this.seen) { this.missing = true; updatePhoneOpts(); } }, 1500);
    },
    /** Tilt angle (degrees) → steering. A curve, not a line: the first ~10° only nudge the drop, so
     *  you can run straight and make fine corrections; past that it turns harder, fully at 28°. */
    curve(g) {
      const x = Math.min(1, Math.max(0, (Math.abs(g) - 1.5) / (28 - 1.5)));
      return Math.sign(g) * (0.25 * x + 0.75 * Math.pow(x, 2.5));
    },
    update(dt) {
      const target = this.curve(this.raw);
      this.steer += (target - this.steer) * (1 - Math.exp(-dt * 25));
      // parallax: how far the phone is tilted from how you usually hold it (that rest pose drifts slowly)
      if (!this.seen) return;
      if (this.rest == null) this.rest = this.pitch;                 // first reading = how you hold the phone
      this.rest += (this.pitch - this.rest) * (1 - Math.exp(-dt * 0.2));
      const D = Math.PI / 180, lim = v => Math.max(-0.6, Math.min(0.6, v));
      const px = lim(Math.sin(this.raw * D)), py = lim(Math.sin(((this.pitch || 0) - this.rest) * D));
      this.par.x += (px - this.par.x) * (1 - Math.exp(-dt * 10));
      this.par.y += (py - this.par.y) * (1 - Math.exp(-dt * 10));
    }
  };

  // ------------------------------------------------------------------ haptics: tiny raindrop ticks
  // The web vibration API only sets durations, not strength, but very short pulses on a good
  // linear motor feel like a drop tapping the phone. (Android browsers; iPhones ignore it.)
  const Haptics = {
    ok: typeof navigator.vibrate === 'function', on: store.get('rainio.vibe') !== '0', last: 0,
    buzz(p) {
      if (!this.ok || !this.on || document.hidden || paused || (navigator.userActivation && !navigator.userActivation.hasBeenActive)) return;
      const now = performance.now();
      if (typeof p === 'number' && now - this.last < 40) return;
      this.last = now;
      try { navigator.vibrate(p); } catch (_) {}
    },
    drop(m) { this.buzz(Math.round(Math.max(6, Math.min(22, 5 + m * 0.6)))); }
  };

  function updatePhoneOpts() {
    $('tiltBtn').classList.toggle('on', tilt.on);
    $('vibeBtn').classList.toggle('on', Haptics.on && Haptics.ok);
    $('vibeBtn').style.display = Haptics.ok ? '' : 'none';
    $('tiltNote').textContent = !tilt.on || tilt.seen ? ''
      : !window.isSecureContext ? 'Tilt needs an https address – steering by touch here.'
      : tilt.denied ? 'Motion access was blocked – steering by touch.'
      : tilt.missing ? 'No tilt sensor found – steering by touch.' : '';
  }
  $('tiltBtn').onclick = () => { tilt.on = !tilt.on; store.set('rainio.tilt', tilt.on ? '1' : '0'); if (tilt.on) tilt.enable(); updatePhoneOpts(); };
  $('vibeBtn').onclick = () => { Haptics.on = !Haptics.on; store.set('rainio.vibe', Haptics.on ? '1' : '0'); updatePhoneOpts(); Haptics.buzz(12); };
  updatePhoneOpts();
  if (isTouch) tilt.listen();        // tilt data also drives the background parallax


  function computeSteer(me, sx, sy) {
    const MA = S.cfg.MAX_ANGLE;
    if (input.mode === 'keys') return (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (tilt.active()) return tilt.steer;
    const dx = input.mx - sx, dy = input.my - sy;
    if (Math.abs(dx) < 4 && dy > -4) return 0;
    let ang = dy <= 2 ? Math.sign(dx) * MA : Math.atan2(dx, dy);
    return Math.max(-1, Math.min(1, ang / MA));
  }

  function sendInput(now) {
    if (!session || !S.alive) return;
    if (Math.abs(input.steer - input.lastSent) > 0.015 || now - input.lastSendT > 250) {
      if (now - input.lastSendT < 28) return;
      session.send({ t: 'in', s: Math.round(input.steer * 1000) / 1000 });
      input.lastSent = input.steer; input.lastSendT = now;
    }
  }

  // ------------------------------------------------------------------ menu / death
  $('name').value = store.get('rainio.name') || '';
  $('play').onclick = play;
  $('again').onclick = play;
  $('mute').onclick = () => Sound.toggle();
  $('musicBtn').onclick = () => Sound.toggleMusic();
  $('musicBtn').classList.toggle('off', store.get('rainio.music') === '0');
  function play() {
    if (!session) return;
    Sound.init();
    if (tilt.on) tilt.enable();
    if (isTouch && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen({ navigationUI: 'hide' })
        .then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('portrait').catch(() => {}))
        .catch(() => {});
    }
    const name = $('name').value.trim();
    store.set('rainio.name', name);
    $('menu').classList.add('hidden');
    $('dead').classList.add('hidden');
    document.activeElement && document.activeElement.blur();
    const join = () => session.send({ t: 'join', name });
    if (!window.RainIntro || !RainIntro.supported || qs.has('nointro') || RainIntro.running) {
      join(); $('hud').classList.add('on'); return;
    }
    // the drop falls out of the sky and lands on the window – we join the game the moment it lands
    S.introHold = true;
    RainIntro.play({
      night: theme === 'city',
      endPx: 0.0306 * Math.sqrt(view.w * view.h),          // the drop's on-screen size in the game, to match
      onImpact: () => { join(); Haptics.buzz([12, 40, 28]); },
      ready: () => S.alive && !!S.meId && S.snaps.some(sn => sn.pm.has(S.meId)),
      onDone: () => { S.introHold = false; S.introAt = performance.now(); $('hud').classList.add('on'); },
      sound: { start: d => Sound.introWind(d), impact: () => Sound.splat() }
    });
  }
  function showMenu() { $('menu').classList.remove('hidden'); $('dead').classList.add('hidden'); }
  function onDead(m) {
    S.alive = false; S.meId = 0;
    Sound.death();
    Haptics.buzz([35, 60, 90]);
    const drunk = m.drunk || 0, best = Math.max(+store.get('rainio.bestDrunk') || 0, 0);
    const isBest = drunk > best;
    if (isBest) store.set('rainio.bestDrunk', drunk);
    $('deadTitle').textContent = m.by ? 'Absorbed!' : 'You evaporated';
    $('deadSub').textContent = m.by ? `${m.by} swallowed your drop.` : 'Your drop ran dry on the glass.';
    $('dTime').textContent = fmtTime(m.time);
    $('dBest').textContent = Math.max(best, drunk);
    $('dDrunk').textContent = drunk;
    $('dPeak').textContent = m.peak;
    $('dKills').textContent = m.kills;
    $('newBest').textContent = isBest && drunk > 20 ? '★ New personal best!' : '';
    setTimeout(() => { if (!S.alive) $('dead').classList.remove('hidden'); }, 900);
  }

  // ------------------------------------------------------------------ HUD
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = s => { s = Math.floor(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const nameOf = id => (S.names.get(id) || { n: '…' }).n;

  function updateBoard() {
    const ext = S.lbAt ? (performance.now() - S.lbAt) / 1000 : 0;
    $('lb').innerHTML = S.lb.map(([id, , m]) =>
      `<li class="${id === S.meId ? 'me' : ''}"><span class="n">${esc(nameOf(id))}</span><span class="v">💧 ${m}</span></li>`).join('');   // m = water drunk
    $('onlineTxt').textContent = session && session.local ? 'offline practice · bots' : `${S.online} online` + (S.rtt ? ` · ${Math.round(S.rtt)} ms` : '');
  }

  function addFeed(html) {
    const d = document.createElement('div');
    d.innerHTML = html;
    $('feed').appendChild(d);
    while ($('feed').children.length > 4) $('feed').firstChild.remove();
    setTimeout(() => { d.style.opacity = 0; }, 4000);
    setTimeout(() => d.remove(), 5200);
  }

  let bannerTimer = 0;
  function banner(text, ms) {
    $('banner').textContent = text;
    $('banner').classList.add('on');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => $('banner').classList.remove('on'), ms || 3500);
  }
  function announceRain(rn) {
    if (!S.alive || !S.focus) return;
    const W = S.cfg.WORLD, dx = wd(rn.x - S.focus.x, W), dy = wd(rn.y - S.focus.y, W);
    const dirs = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
    const dir = dirs[((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8];
    banner(Math.hypot(dx, dy) < rn.r ? '☔ A shower is starting right here!' : `☔ Rain shower to the ${dir}!`);
  }

  function updateHud(me) {
    if (!S.alive) return;
    if (me) {
      $('timer').innerHTML = Math.round(S.drunk || 0) + '<small>water drunk</small>';
      S.myMass = me.m;
      const min = S.cfg.MIN_MASS;
      const pct = Math.max(0, Math.min(1, Math.log(me.m / min) / Math.log(400 / min)));
      $('waterFill').style.width = (pct * 100).toFixed(1) + '%';
      $('water').classList.toggle('low', me.m < min * 1.6);
      const rank = S.lb.findIndex(e => e[0] === S.meId);
      $('waterTxt').textContent = me.m < min * 1.6 ? '💧 drying out – you slow down!'
        : `size ${Math.round(me.m)} · ⏱ ${fmtTime((performance.now() - S.joinedAt) / 1000)}` + (rank >= 0 ? ` · #${rank + 1}` : '');
      const left = dashLeft(), cd = S.cfg.DASH_COOLDOWN || 4;
      $('dashFill').style.width = ((1 - left / cd) * 100).toFixed(1) + '%';
      $('dash').classList.toggle('ready', left <= 0.05);
      $('dashTxt').textContent = left <= 0.05 ? (isTouch ? '⚡ Dash ready – tap' : '⚡ Dash ready – right-click') : `⚡ Dash in ${left.toFixed(1)} s`;
      $('slip').classList.toggle('on', !!me.slip);
    }
  }

  // ------------------------------------------------------------------ sound
  // background: a recorded rain loop (public/audio/rain.mp3); gameplay: tiny synthesized cues
  const getFile = url => fetch(url).then(r => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
  const rainFile = getFile('audio/rain.mp3'), musicFile = getFile('audio/music.mp3');   // start downloading right away
  /** A short synthetic room echo, so the music sounds like it bounces around the next room. */
  function roomImpulse(ctx, secs) {
    const sr = ctx.sampleRate, n = Math.floor(sr * secs), b = ctx.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3); }
    return b;
  }
  /** Bakes a crossfade of the file's end into its start so the loop has no seam or gap,
   *  and evens out the level so any recording sits at the same background loudness. */
  function seamlessLoop(ctx, raw, fade, targetRms = 0.09) {
    const sr = raw.sampleRate, F = Math.min(Math.floor(fade * sr), Math.floor(raw.length / 3));
    const trim = Math.floor(0.05 * sr);                      // skip mp3 encoder padding at both ends
    const L = raw.length - 2 * trim - F;
    const out = ctx.createBuffer(raw.numberOfChannels, L, sr);
    for (let ch = 0; ch < raw.numberOfChannels; ch++) {
      const a = raw.getChannelData(ch), o = out.getChannelData(ch);
      for (let i = 0; i < L; i++) o[i] = a[trim + i];
      for (let i = 0; i < F; i++) {                          // equal-power crossfade: tail fades out over the head
        const x = i / F;
        o[i] = a[trim + i] * Math.sin(x * Math.PI / 2) + a[trim + L + i] * Math.cos(x * Math.PI / 2);
      }
    }
    let sum = 0, peak = 0, n = 0;
    for (let ch = 0; ch < out.numberOfChannels; ch++) {
      const o = out.getChannelData(ch);
      for (let i = 0; i < L; i += 4) { sum += o[i] * o[i]; n++; peak = Math.max(peak, Math.abs(o[i])); }
    }
    const k = Math.min(targetRms / Math.max(1e-6, Math.sqrt(sum / n)), 0.95 / Math.max(1e-6, peak));
    for (let ch = 0; ch < out.numberOfChannels; ch++) { const o = out.getChannelData(ch); for (let i = 0; i < L; i++) o[i] *= k; }
    out.gain = k;
    return out;
  }
  const Sound = {
    ctx: null, master: null, bedGain: null, muted: store.get('rainio.muted') === '1', musicOn: store.get('rainio.music') !== '0', lastPlip: 0,
    MUSIC_VOL: 0.1,
    init() {
      if (this.ctx) { this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = this.ctx = new AC();
      this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.7; this.master.connect(ctx.destination);
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;
      // --- background: recorded rain on a window, looped seamlessly; it swells a little inside showers ---
      this.bedGain = ctx.createGain(); this.bedGain.gain.value = 0;
      this.bedGain.connect(this.master);
      rainFile.then(ab => ab && ctx.decodeAudioData(ab)).then(raw => {
        if (!raw) return;
        const src = ctx.createBufferSource();
        src.buffer = seamlessLoop(ctx, raw, 2.5); src.loop = true;
        src.connect(this.bedGain); src.start(); this.bed = src;
        this.bedGain.gain.setTargetAtTime(this.bedLevel(this.rainK || 0), ctx.currentTime, 1.2);   // fade in
      }).catch(e => console.warn('rain sound failed to load', e));
      // --- music from another room: quiet, muffled by the wall (low-pass), with a little room echo ---
      this.musicGain = ctx.createGain(); this.musicGain.gain.value = 0;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;          // the wall swallows deep boom...
      const wall = ctx.createBiquadFilter(); wall.type = 'lowpass'; wall.frequency.value = 520; wall.Q.value = 0.5;   // ...and almost all treble
      const wall2 = ctx.createBiquadFilter(); wall2.type = 'lowpass'; wall2.frequency.value = 900;
      const verb = ctx.createConvolver(); verb.buffer = roomImpulse(ctx, 1.4);
      const dry = ctx.createGain(), wet = ctx.createGain(); dry.gain.value = 0.75; wet.gain.value = 0.35;
      hp.connect(wall); wall.connect(wall2); wall2.connect(dry); wall2.connect(verb); verb.connect(wet);
      dry.connect(this.musicGain); wet.connect(this.musicGain); this.musicGain.connect(this.master);
      musicFile.then(ab => ab && ctx.decodeAudioData(ab)).then(raw => {
        if (!raw) return;
        const src = ctx.createBufferSource();
        src.buffer = seamlessLoop(ctx, raw, 3); src.loop = true;
        src.connect(hp); src.start(); this.music = src;
        this.musicGain.gain.setTargetAtTime(this.musicOn ? this.MUSIC_VOL : 0, ctx.currentTime, 2);   // slow fade in
      }).catch(e => console.warn('music failed to load', e));
      $('musicBtn').classList.toggle('off', !this.musicOn);
      $('mute').textContent = this.muted ? '🔇' : '🔊';
    },
    suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend(); },
    resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },
    toggleMusic() {
      this.musicOn = !this.musicOn;
      store.set('rainio.music', this.musicOn ? '1' : '0');
      $('musicBtn').classList.toggle('off', !this.musicOn);
      if (this.musicGain) this.musicGain.gain.setTargetAtTime(this.musicOn ? this.MUSIC_VOL : 0, this.ctx.currentTime, 0.4);
    },
    toggle() {
      this.muted = !this.muted;
      store.set('rainio.muted', this.muted ? '1' : '0');
      $('mute').textContent = this.muted ? '🔇' : '🔊';
      if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.7, this.ctx.currentTime, 0.05);
    },
    bedLevel(k) { return 0.16 + 0.14 * k; },   // quiet bed, a little louder inside a shower
    setRain(k) {
      this.rainK = k;
      if (!this.ctx || !this.bedGain) return;
      this.bedGain.gain.setTargetAtTime(this.bedLevel(k), this.ctx.currentTime, 1.5);
    },
    tone(f0, f1, dur, vol, type) {
      if (!this.ctx || this.muted || paused) return;
      const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
    },
    plip(m) {
      const now = performance.now();
      if (now - this.lastPlip < 45) return;
      this.lastPlip = now;
      const f = 700 + Math.random() * 500 - m * 40;
      this.tone(f, f * 2.2, 0.07, 0.05);
    },
    gulp() { this.tone(180, 520, 0.18, 0.22); },
    whoosh() {
      if (!this.ctx || this.muted || paused) return;
      const t = this.ctx.currentTime, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      s.buffer = this.noise; f.type = 'bandpass'; f.Q.value = 1.2;
      f.frequency.setValueAtTime(600, t); f.frequency.exponentialRampToValueAtTime(3200, t + 0.35);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      s.connect(f); f.connect(g); g.connect(this.master); s.start(t); s.stop(t + 0.55);
    },
    death() { this.tone(520, 90, 0.7, 0.15, 'triangle'); },
    /** Intro: wind rising as the drop falls... */
    introWind(dur) {
      if (!this.ctx || this.muted) return;
      const t = this.ctx.currentTime, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      s.buffer = this.noise; s.loop = true; f.type = 'lowpass'; f.Q.value = 0.8;
      f.frequency.setValueAtTime(250, t); f.frequency.exponentialRampToValueAtTime(2400, t + dur);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + dur * 0.85);
      s.connect(f); f.connect(g); g.connect(this.master); s.start(t); s.stop(t + dur + 1);
      this.wind = { s, g };
    },
    /** ...and the splat when it hits the glass. */
    splat() {
      if (this.wind && this.ctx) {
        const t = this.ctx.currentTime, g = this.wind.g.gain;
        g.cancelScheduledValues(t); g.setValueAtTime(Math.max(0.0001, g.value), t); g.exponentialRampToValueAtTime(0.0001, t + 0.06);
        this.wind.s.stop(t + 0.1); this.wind = null;
      }
      this.tone(150, 55, 0.4, 0.32);
      this.tone(1100, 2300, 0.08, 0.07);
      if (!this.ctx || this.muted || paused) return;
      const t = this.ctx.currentTime, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      s.buffer = this.noise; f.type = 'highpass'; f.frequency.value = 1800;
      g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      s.connect(f); f.connect(g); g.connect(this.master); s.start(t); s.stop(t + 0.2);
    }
  };

  // ------------------------------------------------------------------ frame building
  let blobs = new Float32Array(8 * 2048), nBlobs = 0;
  let stamps = new Float32Array(4 * 256), nStamps = 0;
  let view = { w: 0, h: 0, ax: 0, ay: 0 };

  function pushBlob(x, y, r, tint, hgt = 1) { pushBlobRaw(x, y, r, tint, hgt, 0); }
  function pushBlobRaw(x, y, r, tint, hgt = 1, dull = 0) {
    const sx = wd(x - cam.x, S.cfg.WORLD) / cam.upp + view.ax;
    const sy = wd(y - cam.y, S.cfg.WORLD) / cam.upp + view.ay;
    const R = r / cam.upp * 1.49;
    if (R < 0.3 || sx < -R || sy < -R || sx > view.w + R || sy > view.h + R) return;
    if (nBlobs * 8 + 8 > blobs.length) { const nb = new Float32Array(blobs.length * 2); nb.set(blobs); blobs = nb; }
    const o = nBlobs * 8;
    blobs[o] = sx; blobs[o + 1] = sy; blobs[o + 2] = R; blobs[o + 3] = tint; blobs[o + 4] = hgt === undefined ? 1 : hgt; blobs[o + 5] = dull;
    nBlobs++;
  }
  function pushStamp(x, y, r, ch) {
    const W = S.cfg.WORLD;
    const xs = [x], ys = [y];
    if (x < r) xs.push(x + W); else if (x > W - r) xs.push(x - W);
    if (y < r) ys.push(y + W); else if (y > W - r) ys.push(y - W);
    for (const sx of xs) for (const sy of ys) {
      if (nStamps * 4 + 4 > stamps.length) { const nb = new Float32Array(stamps.length * 2); nb.set(stamps); stamps = nb; }
      stamps.set([sx, sy, r, ch], nStamps * 4);
      nStamps++;
    }
  }

  /** Droplets on glass are never perfect circles: 1–3 merged lobes, mostly sagging downwards. */
  const hashN = (n, k) => { const x = Math.sin(n * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
  function pelletBlobs(p, s) {
    const r = p.r * s * PELLET_VIS;
    const h = k => hashN(p.id, k);
    if (p.kind === 2) {                                              // trail beads: small, sagging
      pushBlob(p.x, p.y, r, 0); pushBlob(p.x, p.y + r * 0.25, r * 0.7, 0, 0.8); return;
    }
    const shape = h(1);
    if (shape < 0.3) {                                               // round bead with a sagging belly
      pushBlob(p.x + (h(2) - 0.5) * r * 0.1, p.y - r * 0.08, r * 0.9, 0);
      pushBlob(p.x, p.y + r * (0.2 + 0.15 * h(3)), r * (0.62 + 0.15 * h(4)), 0, 0.9);
    } else if (shape < 0.55) {                                       // stretched, slightly tilted
      const a = Math.PI / 2 + (h(2) - 0.5) * 0.9, len = r * (0.35 + 0.35 * h(3));
      for (let i = -1; i <= 1; i++) pushBlob(p.x + Math.cos(a) * len * i, p.y + Math.sin(a) * len * i, r * (0.72 - 0.12 * Math.abs(i) + (i > 0 ? 0.1 : 0)), 0, 0.95);
    } else if (shape < 0.8) {                                        // two drops that merged
      const a = (h(2) - 0.5) * 3 + Math.PI / 2, d = r * (0.4 + 0.25 * h(3));
      pushBlob(p.x - Math.cos(a) * d * 0.4, p.y - Math.sin(a) * d * 0.4, r * 0.8, 0);
      pushBlob(p.x + Math.cos(a) * d * 0.6, p.y + Math.sin(a) * d * 0.6, r * (0.45 + 0.3 * h(4)), 0, 0.9);
    } else {                                                         // lumpy cluster
      pushBlob(p.x, p.y, r * 0.7, 0);
      for (let i = 0; i < 3; i++) {
        const a = h(5 + i) * 6.283, d = r * (0.3 + 0.25 * h(9 + i));
        pushBlob(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, r * (0.35 + 0.25 * h(12 + i)), 0, 0.85);
      }
    }
  }

  /** Tracks where each drop has been, how fast it moves, and how long its tail is. */
  function trackPath(p, dt) {
    const W = S.cfg.WORLD;
    let st = S.pstate.get(p.id);
    if (!st) S.pstate.set(p.id, st = { lastM: p.m, wob: 0, run: 0 });
    if (p.m > st.lastM + 0.3) st.wob = Math.min(1, st.wob + (p.m - st.lastM) / p.m * 6);
    st.lastM = p.m;
    st.wob *= Math.exp(-dt * 5);
    const r = rad(p.m);
    if (st.ux === undefined) { st.ux = p.x; st.uy = p.y; st.pts = [{ x: p.x, y: p.y }]; st.spd = 0; st.L = 0; return st; }
    const dx = wd(p.x - wrap(st.ux, W), W), dy = wd(p.y - wrap(st.uy, W), W), d = Math.hypot(dx, dy);
    if (d > 400) { st.ux = p.x; st.uy = p.y; st.pts = [{ x: p.x, y: p.y }]; st.L = 0; return st; }
    st.ux += dx; st.uy += dy;
    if (dt > 0.002) st.spd += (d / dt - st.spd) * (1 - Math.exp(-dt * 5));
    const last = st.pts[0];
    if (Math.hypot(st.ux - last.x, st.uy - last.y) > Math.max(1.5, r * 0.15)) st.pts.unshift({ x: st.ux, y: st.uy });
    // fast drops stretch a long tail; a stuck drop pulls it back in and turns round
    const Lt = r * (0.3 + 6 * Math.min(1, st.spd / 380));
    st.L += (Lt - st.L) * (1 - Math.exp(-dt * (Lt > st.L ? 6 : 2.5)));
    st.run += (Math.min(1, st.spd / 300) - (st.run || 0)) * (1 - Math.exp(-dt * 8)) || 0;
    let acc = 0;
    for (let i = 1; i < st.pts.length; i++) {
      acc += Math.hypot(st.pts[i].x - st.pts[i - 1].x, st.pts[i].y - st.pts[i - 1].y);
      if (acc > st.L + r * 2) { st.pts.length = i + 1; break; }
    }
    return st;
  }

  /**
   * A resting drop is a round bead that sags a little at the bottom. A running drop stretches
   * into a slug: heavy round head, a short neck, then a thin rivulet wandering back up its path.
   */
  function playerBlobs(p, tint, t, scale, st) {
    const wob = st ? st.wob : 0, run = st ? st.run : 0;
    let r = rad(p.m) * scale;
    if (p.prot) r *= 0.92 + 0.08 * Math.sin(t * 14);
    const hr = r * (0.8 + 0.06 * run + wob * 0.1 * Math.sin(t * 32));
    const rest = 1 - run;
    pushBlob(p.x, p.y - r * 0.06 * rest, hr, tint, 1);
    pushBlob(p.x + r * 0.08 * Math.sin(t * 0.7 + p.id), p.y + r * 0.22 * rest, r * 0.78, tint, 0.9);   // sagging bottom
    // the contact line catches on tiny flaws in the glass: lumps that slowly creep and change
    for (let i = 0; i < 5; i++) {
      const h1 = hashN(p.id, 20 + i), h2 = hashN(p.id, 30 + i);
      // spread around the drop, mostly sideways and below (the top is held flat by the glass)
      let a = (i / 5 + h1 * 0.15) * 6.283 + Math.sin(t * (0.2 + 0.2 * h2) + i * 1.7) * 0.5;
      if (Math.sin(a) < -0.3) a = Math.PI - a;
      const d = r * (0.5 + 0.2 * Math.sin(t * (0.3 + 0.3 * h1) + h2 * 6.283)) * (0.3 + 0.7 * rest);
      pushBlob(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d + r * 0.1 * rest, r * (0.34 + 0.2 * h2), tint, 0.8);
    }
    if (!st || !st.pts || st.pts.length < 2 || st.L < r * 0.15) return;
    // walk back along the path the drop actually took
    const L = st.L * scale, nr = r * (0.55 + 0.6 * run);
    const width = s => r * (0.62 * Math.exp(-s / nr) + 0.36 * Math.pow(Math.max(0, 1 - s / L), 0.5) + 0.04);
    let ax = st.ux, ay = st.uy, acc = 0, s = Math.max(0.8, width(0) * 0.45);
    for (let i = 0; i < st.pts.length && s <= L; i++) {
      const bx = st.pts[i].x, by = st.pts[i].y, seg = Math.hypot(bx - ax, by - ay);
      while (seg > 0 && s <= acc + seg && s <= L) {
        const k = (s - acc) / seg, u = s / L, neck = Math.exp(-s / nr);
        const rr = width(s);                                                    // head → neck → thin rivulet
        const step = Math.max(0.6, rr * 0.28);                                  // dense enough to stay one smooth line
        const thick = (0.5 + 0.55 * neck) * Math.pow(1 - u, 0.5);                // flattens into a film far up
        const norm = Math.min(1, step / (1.6 * rr));                            // overlapping blobs must not add up
        pushBlob(p.x + (ax + (bx - ax) * k - st.ux), p.y + (ay + (by - ay) * k - st.uy), rr, tint, thick * norm);
        s += step;
      }
      acc += seg; ax = bx; ay = by;
    }
  }

  // ------------------------------------------------------------------ main loop
  let lastFrame = performance.now(), lastHud = 0, lastMini = 0, lastView = 0, lastPing = 0;
  let flash = 0, nextLightning = 6, thunderAt = 0, rainLevel = 0;

  function resize() {
    const w = innerWidth, h = innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.resize(w, h, dpr);
    uiCanvas.width = Math.round(w * dpr); uiCanvas.height = Math.round(h * dpr);
    ui.setTransform(dpr, 0, 0, dpr, 0, 0);
    mini.width = mini.clientWidth * dpr; mini.height = mini.clientHeight * dpr;
    view = { w, h, ax: w / 2, ay: h * 0.32, dpr };
  }
  addEventListener('resize', resize);
  resize();

  // the game and its sound only run while this tab is visible and focused: offline the world freezes,
  // online the server world goes on (other people are still playing) but nothing plays here
  function checkPause() {
    const p = document.hidden || !document.hasFocus();
    if (p === paused) return;
    paused = p;
    $('paused').classList.toggle('on', paused && S.alive);
    if (paused) {
      Sound.suspend(); checkPause.at = performance.now();
      if (session && S.alive) { session.send({ t: 'in', s: 0 }); input.lastSent = 0; }   // online: run straight while away
    }
    else {
      Sound.resume();
      if (session && session.local && checkPause.at) S.joinedAt += performance.now() - checkPause.at;   // offline the clock stopped too
    }
    lastFrame = performance.now();
  }
  addEventListener('blur', checkPause);
  addEventListener('focus', checkPause);
  document.addEventListener('visibilitychange', checkPause);
  $('paused').addEventListener('pointerdown', () => { window.focus(); checkPause(); });

  function frame(nowMs) {
    requestAnimationFrame(frame);
    checkPause();
    if (paused) { lastFrame = nowMs; $('paused').classList.toggle('on', S.alive && !(window.RainIntro && RainIntro.running)); return; }
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastFrame) / 1000));
    lastFrame = nowMs;
    if (innerWidth !== view.w || innerHeight !== view.h) resize();
    if (session) session.update(dt);
    if (window.RainIntro && RainIntro.opaque) return;      // the intro covers everything – save the GPU
    // after the intro the drop sits in the middle of the screen, then eases up to its usual place
    const ia = S.introHold ? 1 : S.introAt ? Math.max(0, 1 - (nowMs - S.introAt) / 1400) : 0;
    view.ay = view.h * (0.32 + 0.18 * ia * ia * (3 - 2 * ia));

    const now = nowMs / 1000;
    const W = S.cfg.WORLD;
    const rt = S.offset === null ? 0 : now + S.offset - S.delay;
    S.renderT = rt;
    const sample = S.offset === null ? null : samplePlayers(rt);
    const players = sample ? sample.players : [];
    const byId = new Map(players.map(p => [p.id, p]));
    if (sample && sample.me && !S.meId && S.alive) S.meId = sample.me;
    const me = S.alive ? byId.get(S.meId) : null;
    const focus = (sample && byId.get(sample.focusId)) || me || null;

    // vanished players -> absorb / evaporate effects
    for (const [id, p] of S.lastPlayers) {
      if (byId.has(id)) continue;
      const killer = S.kills.get(id);
      if (killer && byId.has(killer)) S.fx.push({ k: 'abs', x: p.x, y: p.y, r: rad(p.m), to: killer, t0: rt, dur: 0.28, player: p });
      else if (id === S.meId || Math.abs(wd(p.x - cam.x, W)) < view.w * cam.upp) S.fx.push({ k: 'evap', x: p.x, y: p.y, r: rad(p.m), t0: rt, dur: 0.7, player: p });
      S.pstate.delete(id);
    }
    S.lastPlayers = byId;
    for (const p of players) trackPath(p, dt);

    // camera
    if (focus) {
      S.focus = focus;
      if (!cam.init) { cam.ux = focus.x; cam.uy = focus.y; cam.init = true; cam.focusId = focus.id; }
      if (cam.snap && focus.id === S.meId) {             // just joined: be right there, with a little splash
        cam.snap = false; cam.ux = focus.x; cam.uy = focus.y; cam.focusId = focus.id; cam.blend = 1; cam.snapZoom = true;
        const r = rad(focus.m); splash(focus.x, focus.y, r * 0.5, rt); splash(focus.x, focus.y, r * 0.35, rt);
      }
      if (cam.focusId !== focus.id) { cam.focusId = focus.id; cam.blend = 0; }
      cam.blend = Math.min(1, cam.blend + dt * 0.8);
      const k = cam.blend >= 1 ? 1 : 1 - Math.exp(-dt * (2 + cam.blend * 10));
      const ox = cam.ux, oy = cam.uy;
      cam.ux += wd(focus.x - wrap(cam.ux, W), W) * k;
      cam.uy += wd(focus.y - wrap(cam.uy, W), W) * k;
      const r = rad(focus.m);
      const baseUpp = 820 / Math.sqrt(view.w * view.h);
      const fst = S.pstate.get(focus.id);
      let target = baseUpp * Math.pow(Math.max(r, 18) / 20, 0.45) * (1 + 0.22 * Math.min(1, (fst ? fst.spd : 0) / 450));
      target = Math.min(target, 3200 / Math.max(view.w, view.h));
      cam.upp += (target - cam.upp) * (cam.snapZoom ? 1 : 1 - Math.exp(-dt * 2));
      cam.snapZoom = false;
      LAYERS.forEach(([px, py, perX, perY], i) => {
        bgOff[i * 2] = (bgOff[i * 2] + (cam.ux - ox) / cam.upp * px) % perX;
        bgOff[i * 2 + 1] = (bgOff[i * 2 + 1] + (cam.uy - oy) / cam.upp * py) % perY;
      });
    } else if (!cam.init) { cam.upp = 820 / Math.sqrt(view.w * view.h); }
    cam.x = wrap(cam.ux, W); cam.y = wrap(cam.uy, W);

    // steering
    if (me) {
      const sx = wd(me.x - cam.x, W) / cam.upp + view.ax, sy = wd(me.y - cam.y, W) / cam.upp + view.ay;
      input.steer = computeSteer(me, sx, sy);
      sendInput(nowMs);
    }

    // rain intensity around the camera
    let rainK = 0;
    for (const rn of S.rains) {
      const d = Math.hypot(wd(rn.x - cam.x, W), wd(rn.y - cam.y, W));
      const k = rainIntensity(rn, rt) * Math.max(0, Math.min(1, (rn.r * 1.7 - d) / (rn.r * 0.9)));
      rainK = Math.max(rainK, k);
    }
    rainLevel += (rainK - rainLevel) * (1 - Math.exp(-dt * 1.5));
    Sound.setRain(rainLevel);
    if (rainLevel > 0.35) {
      nextLightning -= dt;
      if (nextLightning <= 0) { flash = 1; nextLightning = 5 + Math.random() * 10; thunderAt = now + 0.4 + Math.random(); setTimeout(() => { flash = Math.max(flash, 0.7); }, 140); }
    }
    if (thunderAt && now >= thunderAt) { thunderAt = 0; Haptics.buzz([25, 45, 40, 60, 20]); }
    // in a shower, the odd raindrop ticks against the phone
    if (S.alive && rainLevel > 0.2 && Math.random() < dt * 2.2 * rainLevel) Haptics.buzz(Math.random() < 0.7 ? 5 : 8);
    tilt.update(dt);
    flash *= Math.exp(-dt * 7);

    // ---- blobs ----
    nBlobs = 0; nStamps = 0;
    const hwU = (view.w / 2 + 60) * cam.upp, hhU = (view.h / 2 + 60) * cam.upp;
    const cyU = cam.y + (view.h / 2 - view.ay) * cam.upp;
    for (const p of S.pellets.values()) {
      if (Math.abs(wd(p.x - cam.x, W)) > hwU || Math.abs(wd(p.y - cyU, W)) > hhU) continue;
      const age = rt - p.born;
      let s = 1;
      if (age < 0.25) { const x = Math.max(0, age) / 0.25; s = 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2); s = Math.max(0.05, s); }
      pelletBlobs(p, s);
    }
    const myM = me ? me.m : 0, ER = S.cfg.EAT_RATIO;
    for (const p of players) {
      let tint = 0;
      if (me && p.id !== me.id && !p.prot) tint = myM >= p.m * ER ? 1 : p.m >= myM * ER ? -1 : 0;
      const st = S.pstate.get(p.id);
      playerBlobs(p, tint, now, 1, st);
      // wipe the fog and leave a rivulet – filled in along the whole way since last frame
      if (st) {
        const W = S.cfg.WORLD, r = rad(p.m), riv = Math.max(4, r * 0.42);
        if (st.sx === undefined) { st.sx = p.x; st.sy = p.y; }
        const dx = wd(p.x - st.sx, W), dy = wd(p.y - st.sy, W), d = Math.hypot(dx, dy);
        const n = d > 400 ? 1 : Math.min(48, Math.max(1, Math.ceil(d / (riv * 0.5))));
        for (let i = 1; i <= n; i++) {
          const k = d > 400 ? 1 : i / n, x = wrap(st.sx + dx * k, W), y = wrap(st.sy + dy * k, W);
          pushStamp(x, y, r * 0.7, 0);
          pushStamp(x, y, riv, 1);
        }
        st.sx = p.x; st.sy = p.y;
      }
      if (p.dash && Math.random() < 0.5) {   // dash spray
        const r = rad(p.m), side = Math.random() < 0.5 ? -1 : 1, a = p.a + Math.PI + side * (0.5 + Math.random() * 0.5);
        S.fx.push({ k: 'spl', x: p.x + Math.sin(p.a + side * 1.4) * r * 0.8, y: p.y + Math.cos(p.a + side * 1.4) * r * 0.8,
          vx: Math.sin(a) * 120, vy: Math.cos(a) * 120, r: r * (0.08 + Math.random() * 0.08), t0: rt, dur: 0.35 });
      }
    }
    // effects
    for (let i = S.fx.length - 1; i >= 0; i--) {
      const f = S.fx[i];
      const e = (rt - f.t0) / f.dur;
      if (e >= 1 || e < -2) { S.fx.splice(i, 1); continue; }
      const t = Math.max(0, e);
      if (f.k === 'abs') {
        const target = byId.get(f.to);
        if (!target) { pushBlob(f.x, f.y, f.r * PELLET_VIS * (1 - t), 0); continue; }
        const ease = t * t * (3 - 2 * t);
        const x = f.x + wd(target.x - f.x, W) * ease, y = f.y + wd(target.y - f.y, W) * ease;
        if (f.player) playerBlobs({ ...f.player, x, y }, 0, now, 1 - t * 0.7);
        else pushBlob(x, y, f.r * PELLET_VIS * (1 - 0.5 * t), 0);
      } else if (f.k === 'fade') pushBlob(f.x, f.y, f.r * PELLET_VIS * (1 - t), 0);
      else if (f.k === 'evap') playerBlobs(f.player, 0, now, Math.max(0.02, 1 - t));
      else if (f.k === 'spl') {
        const tt = t * f.dur, d = (1 - Math.exp(-7 * tt)) / 7;
        pushBlob(f.x + f.vx * d, f.y + f.vy * d, f.r * (1 - t * 0.6), 0);
      }
    }

    renderer.render({
      dt, time: now % 3600, W, camX: cam.x, camY: cam.y, anchorX: view.ax, anchorY: view.ay, upp: cam.upp,
      blobs, nBlobs, stamps, nStamps, off: parOff(), rain: rainLevel, flash, theme,
      tiltX: tilt.par.x * PAR_PX, tiltY: tilt.par.y * PAR_PX,
      video: theme === 'camera' ? Cam.video : null, vidXf: theme === 'camera' ? Cam.xform(view.w, view.h) : null
    });

    drawOverlay(players, me, now);

    if (session && nowMs - lastView > 1000) {
      lastView = nowMs;
      session.send({ t: 'view', hw: Math.round(hwU + 300), hh: Math.round(hhU + 300), oy: Math.round((view.h / 2 - view.ay) * cam.upp) });
    }
    if (session && !session.local && nowMs - lastPing > 2000) { lastPing = nowMs; session.send({ t: 'ping', c: nowMs }); }
    if (nowMs - lastHud > 100) { lastHud = nowMs; updateHud(me); }
    if (nowMs - lastMini > 200) { lastMini = nowMs; drawMini(); updateBoard(); }
  }

  // ------------------------------------------------------------------ 2D overlay
  function drawOverlay(players, me, now) {
    const W = S.cfg.WORLD;
    ui.clearRect(0, 0, view.w, view.h);
    ui.textAlign = 'center';
    ui.textBaseline = 'middle';
    for (const p of players) {
      if ((me && p.id === me.id) || p.npc) continue;
      const sx = wd(p.x - cam.x, W) / cam.upp + view.ax, sy = wd(p.y - cam.y, W) / cam.upp + view.ay;
      const rp = rad(p.m) / cam.upp;
      if (sx < -100 || sy < -100 || sx > view.w + 100 || sy > view.h + 100) continue;
      const fs = Math.max(11, Math.min(26, rp * 0.42));
      ui.font = `600 ${fs}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
      const y = rp < 22 ? sy + rp + fs * 0.9 : sy;
      ui.lineWidth = 3; ui.strokeStyle = 'rgba(0,0,0,.55)'; ui.fillStyle = 'rgba(255,255,255,.92)';
      const n = nameOf(p.id);
      ui.strokeText(n, sx, y); ui.fillText(n, sx, y);
    }
    if (!me) return;
    const sx = wd(me.x - cam.x, W) / cam.upp + view.ax, sy = wd(me.y - cam.y, W) / cam.upp + view.ay;
    // steering hint
    const ang = input.steer * S.cfg.MAX_ANGLE, rr = rad(me.m) / cam.upp + 26;
    ui.fillStyle = 'rgba(200,235,255,.35)';
    ui.beginPath(); ui.arc(sx + Math.sin(ang) * rr, sy + Math.cos(ang) * rr, 3.5, 0, Math.PI * 2); ui.fill();
    // arrows to rain showers
    for (const rn of S.rains) {
      const k = rainIntensity(rn, S.renderT);
      if (k <= 0) continue;
      const dx = wd(rn.x - me.x, W), dy = wd(rn.y - me.y, W), d = Math.hypot(dx, dy);
      if (d < rn.r * 0.8) continue;
      const tx = sx + dx / cam.upp, ty = sy + dy / cam.upp;
      if (tx > 40 && ty > 40 && tx < view.w - 40 && ty < view.h - 40) continue;
      const a = Math.atan2(dy, dx);
      const ex = Math.cos(a), ey = Math.sin(a);
      const m = 46;
      const s = Math.min((ex > 0 ? view.w - m - sx : sx - m) / Math.abs(ex || 1e-6), (ey > 0 ? view.h - m - sy : sy - m) / Math.abs(ey || 1e-6));
      const ax = sx + ex * s, ay = sy + ey * s;
      ui.save(); ui.translate(ax, ay);
      ui.globalAlpha = 0.55 + 0.35 * Math.sin(now * 4);
      ui.rotate(a);
      ui.fillStyle = '#9fdcff';
      ui.beginPath(); ui.moveTo(16, 0); ui.lineTo(-8, -10); ui.lineTo(-3, 0); ui.lineTo(-8, 10); ui.closePath(); ui.fill();
      ui.restore();
      ui.globalAlpha = 0.9; ui.font = '600 12px ui-rounded, "Segoe UI", system-ui, sans-serif'; ui.fillStyle = '#d6f0ff';
      ui.fillText('☔ ' + Math.round(d / 10) + ' m', ax - ex * 28, ay - ey * 22);
      ui.globalAlpha = 1;
    }
  }

  function drawMini() {
    const dpr = view.dpr || 1;
    if (mini.width !== Math.round(mini.clientWidth * dpr) && mini.clientWidth) { mini.width = Math.round(mini.clientWidth * dpr); mini.height = Math.round(mini.clientHeight * dpr); }
    const W = S.cfg.WORLD, w = mini.width, h = mini.height;
    mctx.clearRect(0, 0, w, h);
    const c = S.focus || { x: W / 2, y: W / 2 };
    const map = (x, y) => [w / 2 + wd(x - c.x, W) / W * w, h / 2 + wd(y - c.y, W) / W * h];
    for (const rn of S.rains) {
      const k = rainIntensity(rn, S.renderT);
      if (k <= 0) continue;
      const [x, y] = map(rn.x, rn.y);
      mctx.fillStyle = `rgba(110,190,255,${0.18 + 0.25 * k})`;
      mctx.beginPath(); mctx.arc(x, y, rn.r / W * w, 0, Math.PI * 2); mctx.fill();
    }
    for (const [id, , , x, y, size] of S.lb) {
      if (id === S.meId) continue;
      const m = size || 0, [px, py] = map(x, y);
      mctx.fillStyle = S.alive && m >= S.myMass * S.cfg.EAT_RATIO ? 'rgba(255,110,100,.9)' : 'rgba(210,225,240,.6)';
      mctx.beginPath(); mctx.arc(px, py, Math.max(2, Math.sqrt(m) * 0.25 * w / 150), 0, Math.PI * 2); mctx.fill();
    }
    mctx.fillStyle = '#fff';
    mctx.beginPath(); mctx.arc(w / 2, h / 2, 3.5 * w / 150, 0, Math.PI * 2); mctx.fill();
  }

  connect();
  requestAnimationFrame(frame);
  window.__rain = { tilt, input, Cam, get sound() { return Sound; }, S, cam, renderer, frame: () => frame(performance.now()), play, get session() { return session; } }; // handy for debugging in the console
})();
