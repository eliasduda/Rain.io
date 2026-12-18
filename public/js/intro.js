/*
 * Rain.io intro: a raindrop forms inside a cloud, falls out of the sky and lands on the window.
 * The drop stays in the centre of the screen the whole time – only the camera moves around it.
 *
 * Shots (seconds):  0.0–0.8 inside the cloud, the drop condenses
 *                   0.8–1.7 out of the cloud base, swinging over the top, the land far below
 *                   1.7–2.6 swing round behind the window; the glass rushes past the camera
 *                   2.6      impact: the drop splats onto the glass
 *                   2.7–3.3 pull back until the drop is game-sized, then cross-fade into the game
 * The world is drop-centred: the drop (radius 1) sits at the origin, y is up.
 */
(() => {
  'use strict';
  const T_IMPACT = 2.6, T_PULL = 2.72, T_PULL_END = 3.3, FADE = 0.45, HOLD_MAX = 1.2;

  const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

  const FS = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uRes; uniform float uTime;
uniform vec3 uRo, uRight, uUp, uFwd; uniform float uTan;
uniform float uCloud, uFog, uGround, uGlass, uGlassOn, uNight, uFlash, uDof;
uniform vec3 uScale, uCenter, uSun; uniform vec2 uDrift;

float h12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h12(i), h12(i + vec2(1, 0)), f.x), mix(h12(i + vec2(0, 1)), h12(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }

vec3 horizon(){ return mix(vec3(0.80, 0.84, 0.86), vec3(0.10, 0.10, 0.17), uNight); }
vec3 skyCol(vec3 rd){
  vec3 top = mix(vec3(0.40, 0.53, 0.70), vec3(0.02, 0.03, 0.07), uNight);
  vec3 c = mix(horizon(), top, pow(clamp(rd.y, 0.0, 1.0), 0.6));
  float sd = max(dot(rd, uSun), 0.0);
  c += mix(vec3(1.0, 0.86, 0.62), vec3(0.55, 0.65, 0.85), uNight) * (pow(sd, 700.0) * mix(7.0, 2.5, uNight) + pow(sd, 7.0) * mix(0.35, 0.10, uNight));
  return c;
}
// everything around the drop: sky, the cloud deck it fell out of, and the land far below
vec3 world(vec3 ro, vec3 rd){
  vec3 c = skyCol(rd);
  if (rd.y > 0.0 && uCloud > ro.y) {
    float t = (uCloud - ro.y) / rd.y;
    vec2 q = (ro.xz + rd.xz * t) * 0.012 + uDrift;
    float d = fbm(q), d2 = fbm(q * 3.1 + 5.0);
    float cov = smoothstep(0.35, 0.72, d * 0.75 + d2 * 0.35);
    vec3 cc = mix(mix(vec3(0.52, 0.56, 0.62), vec3(0.05, 0.06, 0.10), uNight),
                  mix(vec3(0.94, 0.95, 0.96), vec3(0.17, 0.19, 0.27), uNight), d2);
    cc += (1.0 - cov) * pow(max(dot(rd, uSun), 0.0), 4.0) * mix(vec3(0.7, 0.55, 0.35), vec3(0.1, 0.12, 0.2), uNight);  // light breaking through
    c = mix(c, cc, cov * exp(-t * 0.0004));
  }
  if (rd.y < 0.0) {
    float t = (uGround - ro.y) / rd.y;
    vec2 q = (ro.xz + rd.xz * t) * 1.6 + uDrift * 300.0;
    float hc = h12(floor(q / 90.0));                                   // patchwork of fields
    vec3 g = mix(vec3(0.30, 0.42, 0.20), vec3(0.55, 0.55, 0.26), hc);
    g = mix(g, vec3(0.70, 0.64, 0.20), step(0.84, hc));               // rapeseed
    g *= 0.9 + 0.2 * fbm(q * 0.006);
    g = mix(g, vec3(0.10, 0.20, 0.11), smoothstep(0.5, 0.64, fbm(q * 0.0015 + 3.0)));  // forests
    g *= 0.7 + 0.3 * smoothstep(0.3, 0.6, fbm(q * 0.0007 + uDrift * 40.0));              // cloud shadows
    vec2 sq = fract(q / 60.0);                                         // night: streets full of lights
    float street = (1.0 - smoothstep(0.0, 0.05, min(sq.x, sq.y))) * step(0.42, fbm(q * 0.003));
    float pts = step(0.985, h12(floor(q / 6.0)));
    vec3 ng = vec3(0.025, 0.03, 0.05) + vec3(1.0, 0.6, 0.25) * (street * 1.3 + pts * 2.6);
    g = mix(g, ng, uNight);
    c = mix(g, horizon(), 1.0 - exp(-t * 0.00022));
  }
  // a line of misty hills and forest along the horizon
  float az = atan(rd.x, rd.z);
  float ridge = 0.012 + 0.035 * fbm(vec2(az * 5.0, 1.3)) + 0.012 * fbm(vec2(az * 31.0, 7.1));
  if (rd.y < ridge && rd.y > -0.02) {
    vec3 hill = mix(mix(vec3(0.42, 0.50, 0.50), vec3(0.04, 0.05, 0.08), uNight), horizon(), 0.35 + 0.4 * smoothstep(0.0, 0.04, ridge - 0.01));
    hill += uNight * vec3(1.0, 0.65, 0.3) * step(0.992, h12(floor(vec2(az * 400.0, rd.y * 300.0)))) * 1.2;   // windows at night
    c = mix(c, hill, smoothstep(ridge, ridge - 0.002, rd.y) * smoothstep(-0.02, 0.0, rd.y));
  }
  return c;
}
// the view out of the window, out of focus like the game's background: a misty forest by day,
// soft street-light bokeh at night
vec3 blurred(vec3 rd){
  vec2 q = vec2(atan(rd.x, rd.z), rd.y);
  float y = rd.y;
  vec3 sky = mix(vec3(0.80, 0.83, 0.84), vec3(0.68, 0.73, 0.76), clamp(y * 2.0, 0.0, 1.0));
  float trees = smoothstep(0.12, -0.06, y + (fbm(vec2(q.x * 2.5, 1.0)) - 0.5) * 0.3);
  vec3 c = mix(sky, mix(vec3(0.15, 0.23, 0.14), vec3(0.34, 0.43, 0.24), fbm(q * vec2(4.0, 6.0))), trees * 0.9);
  c = mix(c, vec3(0.58, 0.64, 0.42), smoothstep(0.55, 0.75, fbm(q * vec2(3.0, 5.0) + 4.0)) * trees * 0.5);
  c = mix(c, vec3(0.52, 0.60, 0.42), smoothstep(-0.05, -0.3, y) * 0.6);                 // fields below
  vec3 n = mix(vec3(0.03, 0.04, 0.08), vec3(0.09, 0.07, 0.11), smoothstep(0.3, -0.2, y));
  for (int i = 0; i < 3; i++) {                                                         // out-of-focus lights
    float sc = 5.0 + float(i) * 3.5;
    vec2 g = q * sc + float(i) * 7.3, ci = floor(g), cf = fract(g) - 0.5;
    float hh = h12(ci + float(i) * 13.0);
    float on = step(0.55, hh) * smoothstep(0.35, -0.35, y + float(i) * 0.05);
    float disc = smoothstep(0.32, 0.27, length(cf - (vec2(h12(ci + 2.0), h12(ci + 6.0)) - 0.5) * 0.3));
    vec3 lc = mix(vec3(1.0, 0.62, 0.28), vec3(0.95, 0.9, 0.8), step(0.8, hh));
    n += lc * disc * on * (0.35 - float(i) * 0.08);
    c += vec3(1.0) * disc * step(0.93, hh) * trees * 0.08;                              // daylight glints
  }
  return mix(c, n, uNight);
}
vec3 env(vec3 ro, vec3 rd){
  if (uDof <= 0.0) return world(ro, rd);
  if (uDof >= 1.0) return blurred(rd);
  return mix(world(ro, rd), blurred(rd), uDof);
}

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y);
  vec3 rd = normalize(uFwd + (uv.x * uRight + uv.y * uUp) * uTan);
  vec3 ro = uRo, col;
  float dist = 1e4;

  // ---- the raindrop: an ellipsoid of water that refracts the world upside down ----
  vec3 lo = (ro - uCenter) / uScale, ld = rd / uScale;
  float a = dot(ld, ld), b = dot(lo, ld), cq = dot(lo, lo) - 1.0, disc = b * b - a * cq;
  float tDrop = disc > 0.0 ? (-b - sqrt(disc)) / a : -1.0;
  float tG = (uGlassOn > 0.5 && abs(rd.z) > 1e-4) ? (uGlass - ro.z) / rd.z : -1.0;
  if (tDrop > 0.0) {
    vec3 pl = lo + ld * tDrop, p = ro + rd * tDrop;
    vec3 n = normalize(pl / uScale);
    float fr = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, n), 0.0), 5.0);
    vec3 refl = env(p, reflect(rd, n));
    vec3 r1 = refract(rd, n, 1.0 / 1.33);
    vec3 ld2 = r1 / uScale;
    float a2 = dot(ld2, ld2), b2 = dot(pl, ld2), c2 = dot(pl, pl) - 1.0;
    vec3 pl2 = pl + ld2 * ((-b2 + sqrt(max(b2 * b2 - a2 * c2, 0.0))) / a2);
    vec3 n2 = normalize(pl2 / uScale);
    vec3 r2 = refract(r1, -n2, 1.33);
    if (dot(r2, r2) < 0.01) r2 = reflect(r1, -n2);
    col = mix(env(p, r2) * vec3(0.93, 0.97, 1.0), refl, fr);
    col += mix(vec3(1.0, 0.95, 0.85), vec3(0.75, 0.85, 1.0), uNight) * pow(max(dot(reflect(rd, n), uSun), 0.0), 220.0) * 3.0;
    col *= mix(0.5, 1.0, smoothstep(0.0, 0.4, dot(-rd, n)));          // dark rim: total internal reflection
    dist = tDrop;
  } else col = env(ro, rd);

  // ---- the window: rushes past the camera, then the drop lands on it ----
  if (tG > 0.0 && (tDrop < 0.0 || tG < tDrop)) {
    vec3 gp = ro + rd * tG;
    float vis = smoothstep(0.4, 2.2, tG);                              // no huge blobs as it passes the lens
    vec2 q = gp.xy * 0.7, ci = floor(q), cf = fract(q) - 0.5;
    float hh = h12(ci + 17.0), rr = 0.05 + 0.3 * pow(h12(ci + 5.0), 3.0);
    vec2 off = (vec2(h12(ci + 3.0), h12(ci + 9.0)) - 0.5) * (0.9 - 2.0 * rr);
    vec2 nn = (cf - off) / rr;
    float dd = length(nn);
    vec3 gc = col * 0.9 + skyCol(reflect(rd, vec3(0.0, 0.0, -1.0))) * 0.05 + (fbm(gp.xy * 0.8) - 0.5) * 0.04;
    if (hh > 0.62 && dd < 1.0 && length(gp.xy - uCenter.xy) > 2.4) {   // little drops already on the glass
      vec3 dc = env(gp, normalize(rd - vec3(nn, 0.0) * 0.7)) * mix(0.45, 1.0, smoothstep(1.0, 0.45, dd));
      gc = mix(gc, dc, smoothstep(1.0, 0.82, dd));
    }
    col = mix(col, gc, vis);
  }

  // ---- inside the cloud: thick mist, wisps rushing upward as we fall ----
  float wisp = fbm(vec2(rd.x * 7.0 + rd.z * 4.0, rd.y * 6.0 - uTime * 5.0));
  float fd = 1.0 - exp(-dist * 0.16 * (0.7 + 0.6 * wisp));
  col = mix(col, mix(vec3(0.80, 0.82, 0.85), vec3(0.07, 0.08, 0.12), uNight) * (0.72 + 0.5 * wisp), uFog * fd);

  // ---- lens: flash, vignette, grain, soft tone curve ----
  col += uFlash;
  vec2 sv = gl_FragCoord.xy / uRes - 0.5;
  col *= 1.0 - dot(sv, sv) * 0.9;
  col += (h12(gl_FragCoord.xy + fract(uTime * 7.0) * 100.0) - 0.5) * 0.035;
  col = col / (1.0 + col * 0.15);
  o = vec4(col, 1.0);
}`;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  const backOut = x => { x = clamp(x, 0, 1); const c = 1.7; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
  const v3 = (x, y, z) => [x, y, z];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => mul(a, 1 / Math.hypot(a[0], a[1], a[2]));

  // camera keys until impact: [time, yaw, pitch, distance, roll]. Yaw π = looking out through the window.
  const KEYS = [
    [0.00, 0.30, -0.20, 4.0, 0.10],    // in the cloud, a little below the forming drop
    [0.85, 1.10, -0.40, 4.8, -0.06],   // looking up past it as it drops out of the cloud base
    [1.45, 2.30, 0.80, 6.5, 0.12],     // swing over the top: the land far below
    [1.95, Math.PI, 0.08, 7.0, 0.0],   // round behind the window
    [2.60, Math.PI, 0.03, 6.2, 0.0]    // impact
  ];
  function key(t, i) {                                       // Catmull-Rom through the keys
    const K = KEYS, n = K.length;
    if (t <= K[0][0]) return K[0][i];
    if (t >= K[n - 1][0]) return K[n - 1][i];
    let j = 0; while (t > K[j + 1][0]) j++;
    const p0 = K[Math.max(0, j - 1)][i], p1 = K[j][i], p2 = K[j + 1][i], p3 = K[Math.min(n - 1, j + 2)][i];
    const u = (t - K[j][0]) / (K[j + 1][0] - K[j][0]);
    return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
  }

  /** Everything the scene needs at time t (seconds since the start). */
  function scene(t, endDist) {
    const s = {};
    // the drop condenses, wobbles as it falls, then splats onto the glass
    const grow = Math.max(0.08, backOut((t - 0.05) / 0.55));
    const wob = 0.05 * Math.sin(t * 21) * (t < T_IMPACT ? 1 : 0);
    let sc = [grow * (1 + wob), grow * (1 - wob), grow * (1 + wob)];
    s.glassOn = t > 1.7 ? 1 : 0;
    const gp = clamp((t - 1.75) / (T_IMPACT - 1.75), 0, 1);
    s.glass = s.glassOn ? -1 - 20 * Math.pow(1 - gp, 2) : -1e4;
    let center = [0, 0, 0];
    if (t >= T_IMPACT) {
      const k = backOut((t - T_IMPACT) / 0.14), j = 0.07 * Math.sin((t - T_IMPACT) * 42) * Math.exp(-(t - T_IMPACT) * 7);
      sc = [1 + 0.45 * k + j, 1 + 0.35 * k - j, 1 - 0.58 * k];
      const sag = 0.25 * smooth((t - T_IMPACT - 0.15) / 0.8);         // it starts to sag down the glass
      sc[1] += sag; center = [0, -sag * 0.6, -1 + sc[2] + 0.01];
    }
    s.scale = sc; s.center = center;
    // falling out of the cloud: its underside recedes overhead
    s.cloud = t < 0.75 ? -4 + 4 * Math.pow(t / 0.75, 2) : 60 * (Math.exp(3.2 * (t - 0.75)) - 1);
    s.fog = 1 - smooth((s.cloud + 0.5) / 7);
    s.ground = -3000;
    s.drift = [t * 0.02, t * 0.05];
    s.dof = smooth((t - 1.75) / 0.5);
    s.flash = t >= T_IMPACT ? 0.32 * Math.exp(-(t - T_IMPACT) * 14) : 0;
    // camera
    let yaw, pitch, dist, roll;
    if (t <= T_IMPACT) { yaw = key(t, 1); pitch = key(t, 2); dist = key(t, 3); roll = key(t, 4); }
    else {
      yaw = Math.PI; roll = 0;
      const k = smooth((t - T_PULL) / (T_PULL_END - T_PULL));
      pitch = 0.03 * (1 - k); dist = 6.2 + (endDist - 6.2) * k * k * (0.5 + 0.5 * k);
    }
    const shake = t >= T_IMPACT ? 0.05 * Math.exp(-(t - T_IMPACT) * 10) : 0;
    const target = add(center, [Math.sin(t * 91) * shake, Math.cos(t * 77) * shake, 0]);
    const pos = add(target, mul([Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)], dist));
    const fwd = norm(sub(target, pos));
    let right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    [right, up] = [add(mul(right, cr), mul(up, sr)), sub(mul(up, cr), mul(right, sr))];
    Object.assign(s, { pos, fwd, right, up, dist });
    return s;
  }

  const Intro = {
    supported: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (_) { return false; } })(),
    running: false, opaque: false, debugT: null,

    /**
     * opts: night (bool), endPx (on-screen radius of the drop in the game), onImpact(), ready() → bool,
     *       onDone(), sound: { start(seconds to impact), impact() }
     */
    play(opts) {
      if (this.running) return;
      const root = document.createElement('div');
      root.id = 'intro';
      root.style.cssText = 'position:fixed;inset:0;z-index:30;background:#000;cursor:pointer;touch-action:none;';
      const cv = document.createElement('canvas'), ov = document.createElement('canvas');
      cv.style.cssText = ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
      const barT = document.createElement('div'), barB = document.createElement('div'), cap = document.createElement('div');
      for (const b of [barT, barB]) b.style.cssText = 'position:absolute;left:0;right:0;height:0;background:#000;';
      barT.style.top = '0'; barB.style.bottom = '0';
      cap.textContent = 'RAIN.IO';
      cap.style.cssText = 'position:absolute;left:0;right:0;text-align:center;color:#dfefff;font:300 13px ui-rounded,"Segoe UI",system-ui,sans-serif;letter-spacing:.9em;text-indent:.9em;opacity:0;pointer-events:none;';
      root.append(cv, ov, barT, barB, cap);
      document.body.appendChild(root);

      const gl = cv.getContext('webgl2', { antialias: false, alpha: false, depth: false });
      if (!gl) { root.remove(); opts.onImpact(); opts.onDone(); return; }
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      let prog;
      try {
        prog = gl.createProgram();
        gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
        gl.bindAttribLocation(prog, 0, 'p'); gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      } catch (e) { console.warn('intro shader failed', e); root.remove(); opts.onImpact(); opts.onDone(); return; }
      gl.useProgram(prog);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const U = {};
      for (const n of ['uRes', 'uTime', 'uRo', 'uRight', 'uUp', 'uFwd', 'uTan', 'uCloud', 'uFog', 'uGround', 'uGlass', 'uGlassOn', 'uNight', 'uFlash', 'uScale', 'uCenter', 'uSun', 'uDrift', 'uDof']) U[n] = gl.getUniformLocation(prog, n);
      const ctx = ov.getContext('2d');
      const night = opts.night ? 1 : 0;
      let TAN = 0.5;
      const sun = norm(night ? [-0.3, 0.35, 0.9] : [-0.4, 0.5, 0.75]);

      // mist and other raindrops around ours: streaks rushing up past it as it falls
      const parts = [];
      for (let i = 0; i < 170; i++) {
        let p; do { p = [Math.random() * 50 - 25, Math.random() * 50 - 25, Math.random() * 50 - 25]; } while (Math.hypot(...p) < 2.5);
        parts.push({ p, vy: 30 + Math.random() * 40, big: false });
      }
      for (let i = 0; i < 14; i++) {
        let p; do { p = [Math.random() * 24 - 12, Math.random() * 24 - 12, Math.random() * 24 - 12]; } while (Math.hypot(...p) < 3.5);
        parts.push({ p, vy: Math.random() * 6 - 3, big: true, r: 0.35 + Math.random() * 0.5 });
      }
      const splash = Array.from({ length: 16 }, (_, i) => ({ a: (i / 16) * Math.PI * 2 + Math.random() * 0.3, d: 1.6 + Math.random() * 1.8, r: 0.08 + Math.random() * 0.14 }));

      let W = 0, H = 0, dpr = 1;
      function resize() {
        W = innerWidth; H = innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const k = Math.min(1, Math.sqrt(1.1e6 / (W * H * dpr * dpr)));        // keep phones smooth
        cv.width = Math.round(W * dpr * k); cv.height = Math.round(H * dpr * k);
        ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        TAN = 0.5 * Math.max(1, 0.6 * H / W);
      }
      resize();
      addEventListener('resize', resize);

      const self = this;
      this.running = true; this.opaque = true;
      let t0 = performance.now(), skip = 0, impacted = false, fadeAt = 0, done = false;
      const endDist = () => 1.45 * (H / 2) / (Math.max(8, opts.endPx || 28) * TAN);
      const onSkip = e => {
        if (e && e.type === 'keydown' && ![' ', 'Enter', 'Escape'].includes(e.key)) return;
        if (e) e.preventDefault();
        const t = (performance.now() - t0) / 1000 + skip;
        if (t < T_IMPACT - 0.35) skip += T_IMPACT - 0.35 - t;                  // jump straight to the landing
        else if (t > T_PULL && t < T_PULL_END) skip += T_PULL_END - t;
      };
      root.addEventListener('pointerdown', onSkip);
      addEventListener('keydown', onSkip, true);
      if (opts.sound) opts.sound.start(T_IMPACT);

      const project = (s, p) => {
        const v = sub(p, s.pos), z = dot(v, s.fwd);
        if (z < 0.2) return null;
        return [W / 2 + dot(v, s.right) / (z * TAN) * (H / 2), H / 2 - dot(v, s.up) / (z * TAN) * (H / 2), z];
      };

      function frame() {
        if (done) return;
        requestAnimationFrame(frame);
        const now = performance.now();
        const t = self.debugT != null ? self.debugT : (now - t0) / 1000 + skip;   // debugT: freeze a moment to look at it
        const s = scene(t, endDist());
        if (!impacted && t >= T_IMPACT) {
          impacted = true;
          if (opts.sound) opts.sound.impact();
          opts.onImpact();
        }
        if (!fadeAt && t >= T_PULL_END && (opts.ready() || t > T_PULL_END + HOLD_MAX)) { fadeAt = now; self.opaque = false; }
        const fk = fadeAt ? clamp((now - fadeAt) / 1000 / FADE, 0, 1) : 0;
        root.style.opacity = String(1 - fk);
        root.style.background = fadeAt ? 'transparent' : '#000';
        root.style.pointerEvents = fadeAt ? 'none' : 'auto';
        if (fk >= 1) { finish(); return; }

        gl.viewport(0, 0, cv.width, cv.height);
        gl.uniform2f(U.uRes, cv.width, cv.height);
        gl.uniform1f(U.uTime, t);
        gl.uniform3fv(U.uRo, s.pos); gl.uniform3fv(U.uRight, s.right); gl.uniform3fv(U.uUp, s.up); gl.uniform3fv(U.uFwd, s.fwd);
        gl.uniform1f(U.uTan, TAN);
        gl.uniform1f(U.uCloud, s.cloud); gl.uniform1f(U.uFog, s.fog); gl.uniform1f(U.uGround, s.ground);
        gl.uniform1f(U.uGlass, s.glass); gl.uniform1f(U.uGlassOn, s.glassOn);
        gl.uniform1f(U.uNight, night); gl.uniform1f(U.uFlash, s.flash);
        gl.uniform3fv(U.uScale, s.scale); gl.uniform3fv(U.uCenter, s.center); gl.uniform3fv(U.uSun, sun);
        gl.uniform2fv(U.uDrift, s.drift); gl.uniform1f(U.uDof, s.dof);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        // ---- overlay: streaks, other drops, the splash, letterbox and title ----
        ctx.clearRect(0, 0, W, H);
        const fall = 1 - smooth((t - 2.0) / 0.5);                           // the rush calms as the window arrives
        const fogVis = 1 - s.fog * 0.75;
        ctx.lineCap = 'round';
        for (const q of parts) {
          const L = 50;
          let y = ((q.p[1] + q.vy * t + 25) % L + L) % L - 25;
          const p = [q.p[0], y, q.p[2]];
          const a = project(s, p);
          if (!a || a[0] < -50 || a[0] > W + 50 || a[1] < -50 || a[1] > H + 50) continue;
          const depth = clamp(1 - a[2] / 30, 0, 1);
          if (q.big) {
            const R = q.r / (a[2] * TAN) * (H / 2);
            if (R < 0.6) continue;
            const dropR = 1.1 / (s.dist * TAN) * (H / 2);
            if (a[2] > s.dist && Math.hypot(a[0] - W / 2, a[1] - H / 2) < dropR + R) continue;
            const g = ctx.createRadialGradient(a[0] - R * 0.3, a[1] - R * 0.35, R * 0.1, a[0], a[1], R);
            const al = depth * fogVis * fall;
            if (al < 0.02) continue;
            g.addColorStop(0, `rgba(255,255,255,${0.6 * al})`);
            g.addColorStop(0.55, `rgba(210,228,242,${0.12 * al})`);
            g.addColorStop(0.9, `rgba(120,140,160,${0.22 * al})`);
            g.addColorStop(1, `rgba(230,240,250,${0.3 * al})`);
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(a[0], a[1], R, 0, Math.PI * 2); ctx.fill();
          } else if (fall > 0.01) {
            const b = project(s, [p[0], p[1] - q.vy * 0.02, p[2]]);
            if (!b) continue;
            ctx.strokeStyle = `rgba(225,238,250,${0.35 * depth * fall * fogVis})`;
            ctx.lineWidth = Math.max(0.6, 2.2 * depth);
            ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
          }
        }
        if (t >= T_IMPACT) {                                                 // spray flung across the glass
          const e = t - T_IMPACT, gz = s.glass;
          for (const d of splash) {
            const k = 1 - Math.exp(-e * 9), dd = 1.1 + d.d * k;
            const a = project(s, [Math.cos(d.a) * dd, Math.sin(d.a) * dd * 0.85 - 0.1 * e, gz]);
            if (!a) continue;
            const R = d.r * (1 - 0.3 * k) / (a[2] * TAN) * (H / 2);
            const fade = Math.max(0, 1 - e * 0.8);
            const g = ctx.createRadialGradient(a[0], a[1], R * 0.2, a[0], a[1], R);
            g.addColorStop(0, `rgba(230,240,248,${0.12 * fade})`);
            g.addColorStop(0.75, `rgba(150,170,185,${0.12 * fade})`);
            g.addColorStop(0.92, `rgba(25,35,45,${0.35 * fade})`);
            g.addColorStop(1, `rgba(25,35,45,0)`);
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(a[0], a[1], R, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = `rgba(255,255,255,${0.7 * fade})`; ctx.beginPath(); ctx.arc(a[0] - R * 0.3, a[1] - R * 0.35, R * 0.18, 0, Math.PI * 2); ctx.fill();
          }
          const ringR = 1.2 + e * 7, ra = Math.max(0, 0.45 - e * 1.1);
          if (ra > 0) {
            ctx.strokeStyle = `rgba(230,242,255,${ra})`; ctx.lineWidth = 2; ctx.beginPath();
            for (let i = 0; i <= 40; i++) {
              const an = i / 40 * Math.PI * 2, a = project(s, [Math.cos(an) * ringR, Math.sin(an) * ringR, gz]);
              if (!a) continue;
              i ? ctx.lineTo(a[0], a[1]) : ctx.moveTo(a[0], a[1]);
            }
            ctx.stroke();
          }
        }
        // letterbox slides in, then away before the game appears
        const lb = smooth(t / 0.5) * (1 - smooth((t - T_PULL) / 0.5));
        const barH = Math.min(H * 0.12, Math.max(H * 0.06, (H - W / 2.39) / 2)) * lb;
        barT.style.height = barB.style.height = barH + 'px';
        cap.style.bottom = Math.max(4, barH / 2 - 8) + 'px';
        cap.style.opacity = String(smooth((t - 0.5) / 0.5) * (1 - smooth((t - 2.1) / 0.4)) * 0.85);
      }

      function finish() {
        done = true;
        self.running = false; self.opaque = false;
        removeEventListener('resize', resize);
        removeEventListener('keydown', onSkip, true);
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
        root.remove();
        opts.onDone();
      }
      requestAnimationFrame(frame);
    }
  };
  window.RainIntro = Intro;
})();
