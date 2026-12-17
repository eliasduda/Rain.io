/*
 * Rain.io WebGL2 renderer.
 *
 * Passes per frame:
 *  1. trail   – world-space fog map (1024², wraps). Drops wipe the condensation, it slowly fogs up again.
 *  2. bg      – procedural night city behind the window, in parallax layers (back to front):
 *               sky + horizon + city sprawl, distant skyline, skyscrapers with rooftops,
 *               close-by tower facades, street-light bokeh, near bokeh. Rendered sharp at half res.
 *  3. blur    – separable gaussian chain: a lightly blurred copy (wiped glass) and a heavily
 *               blurred 1/16-res copy (frosted / fogged glass).
 *  4. height  – every water blob is splatted additively as a metaball (blob-local position for
 *               normals, height, tint), so merged drops shade as one body of water.
 *  5. compose – refraction through the drops, thin-film fade of tails, rim darkening, caustics,
 *               specular, frost grain, dew, lightning, vignette.
 */
(function () {
  'use strict';

  const VS_FULL = `#version 300 es
layout(location=0) in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const HASH = `
vec4 hash42(vec2 p){ vec4 p4 = fract(vec4(p.xyxy) * vec4(.1031, .1030, .0973, .1099)); p4 += dot(p4, p4.wzxy + 33.33); return fract((p4.xxyz + p4.yzzw) * p4.zywx); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }`;

  // ---------------- night city background ----------------
  const FS_BG = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uSize, uScale, uMargin, uRes;
uniform vec2 uOff[6];
uniform vec2 uTilt;                 // tilt parallax: the whole scene shifts against the phone's tilt
uniform float uTime, uRain, uTheme; // theme: 0 night city, 1 forest, 2 phone camera
uniform sampler2D uVid;
uniform vec4 uVidXf;                // camera: uv = sp * xy + zw
${HASH}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  float a = hash12(mod(i,256.0)), b = hash12(mod(i+vec2(1,0),256.0)), c = hash12(mod(i+vec2(0,1),256.0)), d = hash12(mod(i+vec2(1,1),256.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
}
float band(float x, float a, float b, float e){ return smoothstep(a - e, a + e, x) * (1.0 - smoothstep(b - e, b + e, x)); }
vec3 winColor(float h){
  if (h < 0.55) return vec3(1.0, 0.70, 0.40);   // warm living rooms
  if (h < 0.80) return vec3(0.85, 0.90, 1.0);   // offices
  if (h < 0.92) return vec3(0.45, 0.70, 1.0);   // TV glow
  return vec3(1.0, 0.45, 0.30);
}
vec3 pal(float h){
  if (h < 0.35) return vec3(1.0, 0.55, 0.20);   // sodium street lights
  if (h < 0.50) return vec3(1.0, 0.82, 0.55);
  if (h < 0.64) return vec3(1.0, 0.20, 0.16);   // tail lights
  if (h < 0.78) return vec3(0.60, 0.80, 1.0);
  if (h < 0.90) return vec3(0.25, 0.95, 0.85);  // neon
  return vec3(1.0, 0.35, 0.80);
}

// layer 0: sky, glowing horizon, endless city sprawl below it
vec3 sky(vec2 sp, float hz){
  float H = uRes.y;
  float up = max(hz - sp.y, 0.0);
  vec3 c = mix(vec3(0.20, 0.09, 0.11), vec3(0.010, 0.014, 0.040), smoothstep(0.0, H * 0.55, up));
  float cl = vnoise(vec2((sp.x + uOff[0].x * 0.6) / 420.0, sp.y / 70.0));
  c += vec3(0.07, 0.035, 0.04) * smoothstep(0.5, 1.0, cl) * (1.0 - smoothstep(0.0, H * 0.5, up));   // low clouds lit by the city
  c += vec3(0.45, 0.20, 0.08) * exp(-abs(sp.y - hz) / 9.0) * 0.45;                                  // horizon glow
  if (sp.y > hz) {
    float d = sp.y - hz;
    c = vec3(0.035, 0.024, 0.03) + vec3(0.16, 0.08, 0.035) * exp(-d / 26.0);
    float cw = 3.0 + d * 0.12;
    vec2 q = vec2((sp.x + uOff[0].x * 2.0) / cw, d / (1.4 + d * 0.08));
    vec2 id = floor(q), f = fract(q);
    vec4 h = hash42(mod(id, 256.0) + 5.0);
    float dt = 1.0 - smoothstep(0.12, 0.38, length(f - 0.5 - (h.xy - 0.5) * 0.4));
    c += step(0.7, h.w) * dt * mix(vec3(1.0, 0.6, 0.25), vec3(0.8, 0.85, 1.0), step(0.85, h.z)) * (0.5 + 0.7 * h.z);
  }
  return c;
}

// layer 1: distant skyline right on the horizon
void skyline(vec2 sp, float hz, inout vec3 c){
  float x = sp.x + uOff[1].x;
  for (int k = 0; k < 2; k++) {
    float fk = float(k);
    float cw = k == 0 ? 34.0 : 23.0;
    float cx = floor(x / cw), fx = x / cw - cx;
    vec4 h = hash42(vec2(mod(cx, 256.0), 3.0 + fk * 7.0));
    if (h.w < 0.15) continue;
    float bh = (k == 0 ? 18.0 : 8.0) + h.x * h.x * (k == 0 ? 120.0 : 45.0);
    float m = band(fx, 0.06 + 0.2 * h.y, 0.7 + 0.28 * h.z, 0.02) * step(hz - bh, sp.y) * step(sp.y, hz + 3.0);
    if (m <= 0.0) continue;
    vec3 body = vec3(0.022, 0.02, 0.036) + vec3(0.10, 0.05, 0.03) * smoothstep(hz - bh, hz, sp.y) * 0.4;
    vec2 g = vec2(x, sp.y) / vec2(3.0, 4.0);
    vec4 wh = hash42(mod(floor(g), 256.0) + 9.0 + fk);
    vec2 wf = fract(g);
    body += step(0.8 - h.y * 0.15, wh.x) * step(wf.x, 0.6) * step(wf.y, 0.55) * winColor(wh.y) * 0.75;
    c = mix(c, body, m);
  }
}

// layer 2: skyscrapers with rooftops and blinking aviation lights
void towers(vec2 sp, float hz, inout vec3 c){
  float x = sp.x + uOff[2].x;
  float cw = 95.0;
  float cx = floor(x / cw), fx = x / cw - cx;
  vec4 h = hash42(vec2(mod(cx, 256.0), 21.0));
  if (h.w < 0.22) return;
  float x0 = 0.04 + 0.25 * h.y, x1 = min(0.97, x0 + 0.35 + 0.4 * h.z);
  float top = hz - (70.0 + h.x * h.x * 340.0);
  float lx = (fx - x0) * cw, wpx = (x1 - x0) * cw;
  if (fx < x0 || fx > x1 || sp.y < top) {
    float ax = (x0 + x1) * 0.5 * cw;
    float onAnt = step(0.45, h.y);
    float ant = step(abs(fx * cw - ax), 0.7) * step(top - 16.0, sp.y) * step(sp.y, top);
    c = mix(c, vec3(0.02, 0.02, 0.03), ant * onAnt);
    float blink = 0.25 + 0.75 * step(0.55, fract(uTime * 0.6 + h.x * 7.0));
    c += vec3(1.0, 0.1, 0.06) * (1.0 - smoothstep(0.8, 2.4, length(vec2(fx * cw - ax, sp.y - top + 16.0)))) * blink * onAnt * 2.0;
    return;
  }
  vec3 body = mix(vec3(0.03, 0.032, 0.052), vec3(0.014, 0.014, 0.024), clamp((sp.y - top) / 500.0, 0.0, 1.0));
  body += vec3(0.07, 0.045, 0.05) * (1.0 - smoothstep(0.0, 3.0, lx));            // lit edge
  vec2 wp = vec2(lx - 4.0, sp.y - top - 6.0);
  if (wp.x > 0.0 && wp.x < wpx - 8.0 && wp.y > 0.0) {
    vec2 g = wp / vec2(7.0, 9.0);
    vec4 wh = hash42(mod(floor(g), 256.0) + h.xy * 97.0);
    vec2 wf = fract(g);
    float lit = step(1.0 - (0.15 + 0.4 * h.y), wh.x);
    float win = step(wf.x, 0.5) * step(wf.y, 0.55);
    body += win * mix(vec3(0.018, 0.022, 0.035), winColor(wh.y < 0.8 ? h.z : wh.z) * (0.5 + 0.45 * wh.w), lit);
  }
  c = body;
}

// layer 3: tall towers right across the street – endless facades, scroll in both axes
void facades(vec2 sp, inout vec3 c){
  vec2 p = sp + uOff[3];
  float cw = 260.0;
  float cx = floor(p.x / cw), fx = p.x / cw - cx;
  vec4 h = hash42(vec2(mod(cx, 256.0), 47.0));
  if (h.w < 0.55) return;
  float x0 = 0.08 + 0.3 * h.y, x1 = min(0.95, x0 + 0.28 + 0.35 * h.z);
  if (fx < x0 || fx > x1) return;
  float lx = (fx - x0) * cw, wpx = (x1 - x0) * cw;
  vec3 body = vec3(0.011, 0.012, 0.019) + vec3(0.06, 0.04, 0.045) * (1.0 - smoothstep(0.0, 6.0, lx));
  vec2 wp = vec2(lx - 9.0, p.y);
  if (wp.x > 0.0 && wp.x < wpx - 16.0) {
    vec2 g = wp / vec2(16.0, 20.0);
    vec4 wh = hash42(mod(floor(g), 256.0) + h.xy * 91.0);
    vec2 wf = fract(g);
    float lit = step(1.0 - (0.12 + 0.3 * h.x), wh.x);
    float win = step(wf.x, 0.56) * step(wf.y, 0.62);
    float flick = wh.y > 0.8 && wh.y < 0.92 ? 0.75 + 0.25 * sin(uTime * (3.0 + wh.z * 5.0)) : 1.0;
    body += win * mix(vec3(0.022, 0.027, 0.042), winColor(wh.y < 0.75 ? h.z : wh.y) * (0.5 + 0.4 * wh.w) * flick, lit);
  }
  c = body;
}

// layers 4/5: out-of-focus lights (street lamps, cars, neon) – classic bokeh discs
vec3 bokeh(vec2 p, float cell, float seed, float dens, float bright, float soft){
  vec2 q = p / cell; vec2 id = floor(q); vec2 f = q - id;
  vec3 col = vec3(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 o = vec2(float(i), float(j));
    vec4 h = hash42(mod(id + o, 256.0) + seed);
    if (h.w > dens) continue;
    vec2 c = o + 0.15 + 0.7 * h.xy;
    float r = 0.14 + 0.28 * h.z;
    float d = length(f - c);
    float e = max(r * soft, 0.01);
    float tw = 0.8 + 0.2 * sin(uTime * (0.4 + 1.6 * h.x) + h.y * 60.0);
    col += pal(fract(h.w * 17.3 + h.z * 5.1)) * bright * (0.35 + 0.9 * h.y * h.y) * tw
         * (1.0 - smoothstep(r - e, r + e, d)) * (1.0 + 0.4 * smoothstep(r * 0.5, r, d));
  }
  return col;
}

// ================= forest / meadow (overcast day) =================
float fbm(vec2 p){ return 0.55 * vnoise(p) + 0.3 * vnoise(p * 2.0 + 7.3) + 0.15 * vnoise(p * 4.0 + 1.7); }

// layer 2: a dense line of misty firs standing on the far meadow
void firs(vec2 sp, float hz, inout vec3 c){
  float x = sp.x + uOff[2].x;
  float cw = 19.0;
  float cx = floor(x / cw);
  for (int i = -2; i <= 2; i++) {
    float id = cx + float(i);
    vec4 h = hash42(vec2(mod(id, 1024.0), 13.0));
    if (h.w < 0.2) continue;
    float tx = (id + 0.5 + (h.x - 0.5) * 0.8) * cw;
    float th = 30.0 + h.y * h.y * 130.0;
    float base = hz + 10.0 + h.z * 22.0;
    float top = base - th;
    if (sp.y < top || sp.y > base) continue;
    float t = (sp.y - top) / th;
    float tier = fract(t * (5.0 + h.x * 3.0) + h.y);
    float hw = th * 0.2 * t * (0.6 + 0.4 * tier) + 0.8;
    float jag = (vnoise(vec2(x * 0.5, sp.y * 0.4)) - 0.5) * 2.0;
    float m = 1.0 - smoothstep(hw - 1.2, hw + 1.2, abs(x - tx) + jag);
    vec3 col = mix(vec3(0.13, 0.22, 0.17), vec3(0.56, 0.63, 0.61), 0.2 + 0.45 * h.z);   // farther trees fade into mist
    c = mix(c, col, m);
  }
}

// layer 3: big pine trunks right in front of the window – endless, scroll in both axes
void trunks(vec2 sp, inout vec3 c){
  vec2 p = sp + uOff[3];
  float cw = 260.0;
  float cx = floor(p.x / cw), fx = p.x - cx * cw;
  vec4 h = hash42(vec2(mod(cx, 256.0), 47.0));
  if (h.w < 0.45) return;
  float tx = cw * (0.2 + 0.6 * h.y), tw = 10.0 + 18.0 * h.z;
  float dx = fx - tx;
  float m = 1.0 - smoothstep(tw * 0.5 - 1.0, tw * 0.5 + 1.0, abs(dx));
  float bark = vnoise(vec2(dx / 3.0, p.y / 20.0) + h.xy * 50.0);
  vec3 tc = mix(vec3(0.26, 0.15, 0.10), vec3(0.47, 0.30, 0.20), bark);
  tc *= 1.0 - 0.5 * smoothstep(0.0, tw * 0.5, abs(dx + tw * 0.15));                   // round trunk shading
  c = mix(c, tc, m);
  // needle clusters on branches, one per 160 px of trunk
  float row = floor(p.y / 160.0), fy = p.y - row * 160.0;
  vec4 b = hash42(vec2(mod(row, 32.0) + 0.37 * mod(cx, 256.0), 5.0 + h.x * 9.0));
  if (b.w < 0.35) return;
  vec2 bc = vec2(tx + (b.x - 0.5) * (90.0 + 90.0 * b.y), 80.0 + (b.z - 0.5) * 60.0);
  vec2 q = (vec2(fx, fy) - bc) / vec2(55.0 + 40.0 * b.y, 20.0 + 14.0 * b.z);
  float nb = 0.65 * vnoise(vec2(fx, p.y) / 20.0) + 0.35 * vnoise(vec2(fx, p.y) / 10.0 + 3.0);
  float cl = 1.0 - smoothstep(0.75, 1.0, length(q) + (nb - 0.5) * 0.7);
  c = mix(c, mix(vec3(0.08, 0.17, 0.09), vec3(0.22, 0.36, 0.16), nb), cl);
}

// layers 4/5: out-of-focus leaves hanging in front of everything
vec3 leaves(vec2 p, float cell, float seed, float dens, float soft, vec3 c){
  vec2 q = p / cell; vec2 id = floor(q); vec2 f = q - id;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 o = vec2(float(i), float(j));
    vec4 h = hash42(mod(id + o, 256.0) + seed);
    if (h.w > dens) continue;
    vec2 dv = f - (o + 0.15 + 0.7 * h.xy);
    dv.y *= 1.0 + 0.7 * h.x;
    float r = 0.12 + 0.3 * h.z, e = max(r * soft, 0.01);
    float m = 1.0 - smoothstep(r - e, r + e, length(dv));
    c = mix(c, mix(vec3(0.16, 0.32, 0.11), vec3(0.58, 0.74, 0.26), h.y), m * 0.92);
  }
  return c;
}

vec3 forest(vec2 sp){
  float H = uRes.y, hz = H * 0.5;
  float up = clamp((hz - sp.y) / hz, 0.0, 1.0);
  vec3 c = mix(vec3(0.87, 0.89, 0.89), vec3(0.77, 0.81, 0.83), up);                       // overcast sky
  c += (fbm(vec2((sp.x + uOff[0].x) / 500.0, sp.y / 150.0)) - 0.5) * 0.07;
  float x1 = sp.x + uOff[1].x;                                                            // two misty ridges
  float r1 = hz - 25.0 - 60.0 * fbm(vec2(x1 / 420.0, 3.0));
  c = mix(c, vec3(0.67, 0.73, 0.73), smoothstep(r1 - 1.5, r1 + 1.5, sp.y) * 0.85);
  float r2 = hz - 4.0 - 38.0 * fbm(vec2(x1 / 260.0 + 9.0, 5.0));
  c = mix(c, vec3(0.55, 0.63, 0.59), smoothstep(r2 - 1.5, r2 + 1.5, sp.y) * 0.9);
  if (sp.y > hz) {                                                                        // fields with rapeseed patches
    float d = sp.y - hz;
    vec2 fp = vec2((sp.x + uOff[2].x * 1.6) / (50.0 + d * 1.6), d / (7.0 + d * 0.22));
    vec3 g = mix(vec3(0.42, 0.57, 0.30), vec3(0.20, 0.38, 0.15), fbm(fp));
    g = mix(g, vec3(0.86, 0.80, 0.22), smoothstep(0.6, 0.72, fbm(fp * 0.6 + 11.0)) * 0.85);
    g = mix(g, vec3(0.62, 0.68, 0.64), exp(-d / 45.0) * 0.75);                          // mist on the horizon
    c = mix(c, g, smoothstep(hz, hz + 3.0, sp.y));
  }
  firs(sp, hz, c);
  trunks(sp, c);
  c = leaves(sp + uOff[4], 130.0, 37.0, 0.40, 0.10, c);
  c = leaves(sp + uOff[5], 240.0, 71.0, 0.20, 0.25, c);
  return c;
}

void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 sp = vec2(fc.x, uSize.y - fc.y) / uScale - uMargin;   // css px, y down
  vec3 c;
  if (uTheme > 1.5) {                 // see-through: what the back camera sees, behind the glass
    vec2 uv = sp * uVidXf.xy + uVidXf.zw;
    c = pow(texture(uVid, clamp(uv, 0.0, 1.0)).rgb, vec3(1.12)) * 0.93;
    o = vec4(c, 1.0);
    return;
  }
  sp += uTilt;
  if (uTheme > 0.5) {
    c = forest(sp) * (1.0 - 0.25 * uRain);
  } else {
    float hz = uRes.y * 0.6;
    c = sky(sp, hz);
    skyline(sp, hz, c);
    towers(sp, hz, c);
    facades(sp, c);
    c *= 1.0 - 0.3 * uRain;
    c += bokeh(sp + uOff[4], 130.0, 37.0, 0.45, 0.55, 0.12);
    c += bokeh(sp + uOff[5], 240.0, 71.0, 0.30, 0.35, 0.25);
  }
  if (uRain > 0.01) {   // rain falling between us and the city
    vec2 rq = vec2(sp.x / 6.0, sp.y / 180.0 - uTime * 5.0);
    float hh = hash12(vec2(mod(floor(rq.x), 512.0), 7.0));
    float fy = fract(rq.y + hh * 13.0), fx = fract(rq.x);
    c += vec3(0.55, 0.6, 0.7) * uRain * 0.25 * step(0.8, hh) * smoothstep(0.0, 0.04, fy) * (1.0 - smoothstep(0.04, 0.32, fy)) * (1.0 - smoothstep(0.0, 0.35, abs(fx - 0.5)));
  }
  o = vec4(c, 1.0);
}`;

  // ---------------- separable gaussian (9 taps via 5 linear fetches) ----------------
  const FS_BLUR = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uDir, uDst;
void main(){
  vec2 uv = gl_FragCoord.xy / uDst;
  vec3 c = texture(uSrc, uv).rgb * 0.2270270270;
  c += (texture(uSrc, uv + uDir * 1.3846153846).rgb + texture(uSrc, uv - uDir * 1.3846153846).rgb) * 0.3162162162;
  c += (texture(uSrc, uv + uDir * 3.2307692308).rgb + texture(uSrc, uv - uDir * 3.2307692308).rgb) * 0.0702702703;
  o = vec4(c, 1.0);
}`;

  // ---------------- metaball height splats ----------------
  const VS_BLOB = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aInst;   // x, y (css px), influence radius (css px), tint
layout(location=2) in vec4 aInst2;  // height scale, frosted
uniform vec2 uRes;
out vec2 vL; out float vTint; out float vH; out float vDull;
void main(){
  vL = aCorner; vTint = aInst.w; vH = aInst2.x; vDull = aInst2.y;
  vec2 p = aInst.xy + aCorner * aInst.z;
  gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
}`;
  const FS_BLOB = `#version 300 es
precision highp float;
in vec2 vL; in float vTint; in float vH; in float vDull;
layout(location=0) out vec4 o;
layout(location=1) out vec4 o2;
uniform float uHMax;
void main(){
  float d2 = dot(vL, vL);
  if (d2 >= 1.0) discard;
  float f = 1.0 - d2; f *= f * uHMax * vH;
  o = vec4((vL * 0.5 + 0.5) * f, f, (vTint * 0.5 + 0.5) * f);
  o2 = vec4(vDull * f, 0.0, 0.0, 0.0);
}`;

  // ---------------- trail / fog map ----------------
  const VS_STAMP = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aInst;  // world x, y, radius, value
uniform float uW;
out vec2 vL; out float vVal;
void main(){
  vL = aCorner; vVal = aInst.w;
  vec2 p = aInst.xy + aCorner * aInst.z;
  gl_Position = vec4(p / uW * 2.0 - 1.0, 0.0, 1.0);
}`;
  const FS_STAMP = `#version 300 es
precision highp float;
in vec2 vL; in float vVal; out vec4 o;
void main(){
  float d = length(vL);
  if (vVal < 0.5) o = vec4(1.0 - smoothstep(0.4, 1.0, d), 0.0, 0.0, 1.0);
  else o = vec4(0.0, max(0.0, 1.0 - d * d), 0.0, 1.0);
}`;
  const FS_FADE = `#version 300 es
precision highp float;
uniform vec4 uVal; out vec4 o;
void main(){ o = uVal; }`;

  // ---------------- final composite ----------------
  const FS_COMP = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uH, uH2, uTrail, uBg0, uBg1, uBg2;    // frosted, wiped, sharp
uniform vec2 uRes, uCam, uAnchor, uBgExt, uMargin;
uniform float uDpr, uUpp, uW, uHMax, uTime, uRain, uFlash, uRefr, uDay, uTrailTex;
${HASH}
vec2 bgUV(vec2 sp){ return vec2((sp.x + uMargin.x) / uBgExt.x, 1.0 - (sp.y + uMargin.y) / uBgExt.y); }
void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 full = uRes * uDpr;
  vec2 uv = fc / full;
  vec2 sp = vec2(fc.x, full.y - fc.y) / uDpr;
  vec2 world = uCam + (sp - uAnchor) * uUpp;

  // ----- frosted vs. wiped glass -----
  float fog = 1.0 - texture(uTrail, world / uW).r;
  vec2 bu = bgUV(sp);
  vec2 jit = (hash22(mod(floor(world * 0.7), 4096.0)) - 0.5) * 14.0 / uBgExt;   // frosted scatter
  vec3 frost = texture(uBg0, bu + jit * fog).rgb * mix(1.35, 1.0, uDay); // frosting scatters light into glows
  vec3 g = mix(texture(uBg1, bu).rgb, frost, fog);
  float lum = dot(g, vec3(0.299, 0.587, 0.114));
  g = mix(g, mix(vec3(lum), g, 0.75) * mix(0.9, 0.86, uDay) + mix(vec3(0.035, 0.042, 0.055), vec3(0.12, 0.13, 0.13), uDay), fog * mix(0.6, 0.5, uDay));  // milky haze
  g += (hash12(mod(floor(world * 1.1), 4096.0)) - 0.5) * 0.03 * fog;              // frost grain

  // ----- rivulets: the thin wandering line of water a drop leaves behind -----
  vec2 tuv = world / uW;
  float wv = texture(uTrail, tuv).g;
  if (wv > 0.03) {
    float tx = 1.0 / uTrailTex;
    vec2 grad = vec2(texture(uTrail, tuv + vec2(tx, 0.0)).g - texture(uTrail, tuv - vec2(tx, 0.0)).g,
                     texture(uTrail, tuv + vec2(0.0, tx)).g - texture(uTrail, tuv - vec2(0.0, tx)).g) / (2.0 * tx * uW);
    float wet = smoothstep(0.12, 0.35, wv);
    float slope = clamp(length(grad) * 3.0, 0.0, 1.0);
    vec3 rv = texture(uBg2, bgUV(sp + grad / uUpp * 25.0)).rgb;                    // thin cylinder lens
    rv = rv * mix(1.1, 1.0, uDay) * (1.0 - 0.55 * slope);
    rv += vec3(0.6, 0.65, 0.7) * pow(max(0.0, -grad.x * 0.7 - grad.y * 0.7) * 3.0, 3.0) * 0.5;   // glint on the lit edge
    g = mix(g, rv, wet);
  }

  // ----- water -----
  vec4 H = texture(uH, uv);
  float h = H.b;
  float T = 0.3 * uHMax;
  float aa = max(fwidth(h) * 0.75, 1e-4);
  float mask = smoothstep(T - aa, T + aa, h);
  float tk = smoothstep(T, T + 0.45 * uHMax, h);                    // thickness: thin tail film -> 0
  g *= 1.0 - 0.45 * smoothstep(T * 0.65, T, h) * (1.0 - mask);       // dark contact edge
  vec3 col = g;
  if (h > T - aa) {
    // slope of the water surface (in px): drives refraction even in thin tails and rivulets
    vec2 px = 2.0 / full;
    vec2 gh = vec2(texture(uH, uv + vec2(px.x, 0.0)).b - texture(uH, uv - vec2(px.x, 0.0)).b,
                   texture(uH, uv - vec2(0.0, px.y)).b - texture(uH, uv + vec2(0.0, px.y)).b) / (4.0 * uHMax);
    vec3 ng = normalize(vec3(-gh * 9.0 / uDpr, 1.0));
    vec2 L = (H.rg / max(h, 1e-5) * 2.0 - 1.0) / 0.672;             // position inside the drop, ~1 at the edge
    float ll = length(L);
    float l = min(ll, 1.0);
    vec2 dir = L / max(ll, 1e-4);
    vec3 nL = normalize(vec3(L * 1.15, sqrt(max(1.0 - l * l, 0.0)) + 0.08));
    vec3 n = normalize(mix(ng, nL, tk));
    vec2 lens = mix(gh / uDpr * 260.0, L * uRefr, tk);                  // thin parts: slope lens; body: inverted image
    vec3 refr = texture(uBg2, bgUV(sp - lens)).rgb;
    vec3 d = refr * mix(1.0, mix(1.6, 0.97, uDay), tk) + vec3(0.03, 0.04, 0.055) * (1.0 - l * l) * tk * (1.0 - uDay);
    float edge = mix(clamp(length(ng.xy) * 1.6, 0.0, 1.0), smoothstep(0.7, 1.0, l), tk);
    d *= 1.0 - 0.62 * edge;                                             // total internal reflection at the rim
    float cres = smoothstep(0.5, 0.88, l) * (1.0 - smoothstep(0.92, 1.0, l)) * smoothstep(0.0, 0.9, dir.y) * tk;
    d += (refr * 2.2 + vec3(0.10, 0.13, 0.16)) * cres * mix(0.7, 0.3, uDay);   // light focused at the bottom
    float fres = smoothstep(0.82, 0.97, l) * (1.0 - smoothstep(0.97, 1.02, l)) * (1.0 - smoothstep(-0.8, 0.1, dir.y + dir.x * 0.4));
    d += vec3(0.55, 0.65, 0.8) * fres * 0.35;                        // thin reflected rim on the top-left
    vec3 Hv = normalize(normalize(vec3(-0.4, -0.75, 0.8)) + vec3(0.0, 0.0, 1.0));
    float nh = max(dot(n, Hv), 0.0);
    d += (vec3(1.0) * pow(nh, 70.0) * mix(1.6, 1.0, uDay) + vec3(0.55, 0.65, 0.8) * pow(nh, 8.0) * mix(0.1, 0.0, uDay)) * mix(0.3, 1.0, tk);
    float tint = clamp(H.a / max(h, 1e-5) * 2.0 - 1.0, -1.0, 1.0);
    vec3 tc = tint > 0.0 ? vec3(0.35, 1.0, 0.6) : vec3(1.0, 0.35, 0.3);
    d = mix(d, d * tc * 1.35 + tc * 0.035, abs(tint) * 0.45 * tk);
    // crumbs too small to bother with: frosted condensation, shaded by light only – never clear water
    float dull = clamp(texture(uH2, uv).r / max(h, 1e-5), 0.0, 1.0);
    if (dull > 0.01) {
      float lit = dot(ng.xy, vec2(0.55, 0.8));
      vec3 dl = g * (1.06 + 0.9 * lit - 0.25 * clamp(length(ng.xy) * 1.6, 0.0, 1.0)) + vec3(0.035);
      d = mix(d, dl, dull);
    }
    col = mix(g, d, mask * mix(0.85, 1.0, tk));                     // the tail melts into the glass
  }
  col += uFlash * (0.12 + col * 0.9) * vec3(0.85, 0.9, 1.0);
  vec2 q = uv - 0.5;
  col *= 1.0 - dot(q, q) * mix(0.55, 0.35, uDay);
  col = mix(1.0 - exp(-col * 1.2), clamp(col * 1.03, 0.0, 1.0), uDay);
  o = vec4(col, 1.0);
}`;

  class RainRenderer {
    constructor(canvas) {
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
      if (!gl) throw new Error('WebGL2 is not supported by this browser.');
      this.gl = gl;
      this.canvas = canvas;
      this.floatOK = !!gl.getExtension('EXT_color_buffer_float');
      this.hMax = this.floatOK ? 1.0 : 0.55;
      this.pBg = this.program(VS_FULL, FS_BG);
      this.pBlur = this.program(VS_FULL, FS_BLUR);
      this.pBlob = this.program(VS_BLOB, FS_BLOB);
      this.pStamp = this.program(VS_STAMP, FS_STAMP);
      this.pFade = this.program(VS_FULL, FS_FADE);
      this.pComp = this.program(VS_FULL, FS_COMP);

      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this.instBuf = gl.createBuffer();
      const vao = (attrs) => {
        const v = gl.createVertexArray();
        gl.bindVertexArray(v);
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        if (attrs) {
          gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
          attrs.forEach(([loc, stride, offset]) => {
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, stride, offset);
            gl.vertexAttribDivisor(loc, 1);
          });
        }
        gl.bindVertexArray(null);
        return v;
      };
      this.vaoFull = vao(null);
      this.vaoBlob = vao([[1, 32, 0], [2, 32, 16]]);   // 8 floats per blob
      this.vaoStamp = vao([[1, 16, 0]]);               // 4 floats per stamp

      this.trailSize = 2048;
      // camera picture for the see-through scenery
      this.vidTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.vidTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([60, 70, 70, 255]));
      [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(p => gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      this.trail = this.target(this.trailSize, this.trailSize, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.REPEAT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.trail.fbo);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.fadeAcc = [0, 0];
      this.margin = 140;
      this.size = { w: 0, h: 0, dpr: 0 };
      this.targets = [];
    }

    program(vs, fs) {
      const gl = this.gl;
      const sh = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src);
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
      return { p, u };
    }

    target(w, h, internal, format, type, wrapMode) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapMode || gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapMode || gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo, w, h };
    }

    resize(cssW, cssH, dpr) {
      const gl = this.gl;
      if (this.size.w === cssW && this.size.h === cssH && this.size.dpr === dpr) return;
      this.size = { w: cssW, h: cssH, dpr };
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      for (const t of this.targets) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
      this.targets = [];
      const mk = (w, h, f) => { const t = f ? this.target(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT) : this.target(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE); this.targets.push(t); return t; };

      const hw = Math.max(1, Math.round(cssW * dpr * 0.5)), hh = Math.max(1, Math.round(cssH * dpr * 0.5));
      // water target with two layers: height/shape/tint, and the "frosted" flag
      const water = fl => {
        const h0 = mk(hw, hh, fl), h1 = mk(hw, hh, fl);
        gl.bindFramebuffer(gl.FRAMEBUFFER, h0.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, h1.tex, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        h0.aux = h1;
        return h0;
      };
      this.height = water(this.floatOK);
      if (this.floatOK && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        this.floatOK = false; this.hMax = 0.55;
        this.height = water(false);
      }

      const m = this.margin;
      const extW = cssW + 2 * m, extH = cssH + 2 * m;
      const bw = Math.max(8, Math.round(extW * Math.min(dpr, 2) * 0.5)), bh = Math.max(8, Math.round(extH * Math.min(dpr, 2) * 0.5));
      const half = (d) => [Math.max(1, Math.round(bw / d)), Math.max(1, Math.round(bh / d))];
      this.bg = { sharp: mk(bw, bh), w: bw, h: bh, extW, extH };
      this.bg.a = mk(...half(2)); this.bg.mid = mk(...half(2));
      this.bg.b = mk(...half(4)); this.bg.c = mk(...half(4));
      this.bg.d = mk(...half(8)); this.bg.e = mk(...half(8));
      this.bg.f = mk(...half(8)); this.bg.fog = mk(...half(8));
    }

    upload(data, n, stride) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * stride), gl.DYNAMIC_DRAW);
    }

    blur(src, dst, dx, dy, spread) {
      const gl = this.gl, u = this.pBlur.u;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(u.uSrc, 0);
      gl.uniform2f(u.uDir, dx * spread / src.w, dy * spread / src.h);
      gl.uniform2f(u.uDst, dst.w, dst.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    /**
     * f: { dt, time, W, camX, camY, anchorX, anchorY, upp, blobs (8 floats each), nBlobs,
     *      stamps (4 floats each), nStamps, off: [12], rain, flash }
     */
    render(f) {
      const gl = this.gl, S = this.size, B = this.bg;
      gl.disable(gl.DEPTH_TEST);

      // 1. trail / fog map
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.trail.fbo);
      gl.viewport(0, 0, this.trailSize, this.trailSize);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      // wiped glass fogs up again in ~10 s, rivulets dry in ~20 s
      const fade = [10 / 255, 20 / 255].map((period, i) => {
        this.fadeAcc[i] += f.dt;
        const n = Math.floor(this.fadeAcc[i] / period);
        this.fadeAcc[i] -= n * period;
        return Math.min(n, 20) / 255;
      });
      if (fade[0] > 0 || fade[1] > 0) {
        gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
        gl.useProgram(this.pFade.p);
        gl.uniform4f(this.pFade.u.uVal, fade[0], fade[1], 0, 0);
        gl.bindVertexArray(this.vaoFull);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (f.nStamps) {
        gl.blendEquation(gl.MAX);
        gl.useProgram(this.pStamp.p);
        gl.uniform1f(this.pStamp.u.uW, f.W);
        this.upload(f.stamps, f.nStamps, 4);
        gl.bindVertexArray(this.vaoStamp);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.nStamps);
      }
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);

      // 2. city background
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.sharp.fbo);
      gl.viewport(0, 0, B.w, B.h);
      let u = this.pBg.u;
      gl.useProgram(this.pBg.p);
      gl.uniform2f(u.uSize, B.w, B.h);
      gl.uniform2f(u.uScale, B.w / B.extW, B.h / B.extH);
      gl.uniform2f(u.uMargin, this.margin, this.margin);
      gl.uniform2f(u.uRes, S.w, S.h);
      gl.uniform2fv(u['uOff[0]'], f.off);
      gl.uniform1f(u.uTime, f.time);
      gl.uniform1f(u.uRain, f.rain);
      gl.uniform1f(u.uTheme, f.theme === 'city' ? 0 : f.theme === 'camera' ? 2 : 1);
      gl.uniform2f(u.uTilt, f.tiltX || 0, f.tiltY || 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.vidTex);
      if (f.theme === 'camera' && f.video && f.video.readyState >= 2 && f.video.videoWidth) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f.video);
      }
      gl.uniform1i(u.uVid, 0);
      const vx = f.vidXf || [0, 0, 0.5, 0.5];
      gl.uniform4f(u.uVidXf, vx[0], vx[1], vx[2], vx[3]);
      gl.bindVertexArray(this.vaoFull);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // 3. blur chain: mid = wiped glass, fog = frosted glass
      gl.useProgram(this.pBlur.p);
      this.blur(B.sharp, B.a, 1, 0, 1.0);
      this.blur(B.a, B.mid, 0, 1, 1.0);
      this.blur(B.mid, B.b, 1, 0, 1.0);
      this.blur(B.b, B.c, 0, 1, 1.0);
      this.blur(B.c, B.d, 1, 0, 1.0);
      this.blur(B.d, B.e, 0, 1, 1.0);
      this.blur(B.e, B.f, 1, 0, 1.5);
      this.blur(B.f, B.fog, 0, 1, 1.5);

      // 4. water height field
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.height.fbo);
      gl.viewport(0, 0, this.height.w, this.height.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (f.nBlobs) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(this.pBlob.p);
        gl.uniform2f(this.pBlob.u.uRes, S.w, S.h);
        gl.uniform1f(this.pBlob.u.uHMax, this.hMax);
        this.upload(f.blobs, f.nBlobs, 8);
        gl.bindVertexArray(this.vaoBlob);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.nBlobs);
        gl.disable(gl.BLEND);
      }

      // 5. composite
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      u = this.pComp.u;
      gl.useProgram(this.pComp.p);
      const texs = [this.height.tex, this.height.aux.tex, this.trail.tex, B.fog.tex, B.mid.tex, B.sharp.tex];
      ['uH', 'uH2', 'uTrail', 'uBg0', 'uBg1', 'uBg2'].forEach((name, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, texs[i]);
        gl.uniform1i(u[name], i);
      });
      gl.uniform2f(u.uRes, S.w, S.h);
      gl.uniform1f(u.uDpr, this.canvas.width / S.w);
      gl.uniform2f(u.uCam, f.camX, f.camY);
      gl.uniform2f(u.uAnchor, f.anchorX, f.anchorY);
      gl.uniform2f(u.uBgExt, B.extW, B.extH);
      gl.uniform2f(u.uMargin, this.margin, this.margin);
      gl.uniform1f(u.uUpp, f.upp);
      gl.uniform1f(u.uW, f.W);
      gl.uniform1f(u.uHMax, this.hMax);
      gl.uniform1f(u.uTime, f.time);
      gl.uniform1f(u.uRain, f.rain);
      gl.uniform1f(u.uFlash, f.flash);
      gl.uniform1f(u.uRefr, 95);
      gl.uniform1f(u.uDay, f.theme === 'city' ? 0 : 1);
      gl.uniform1f(u.uTrailTex, this.trailSize);
      gl.bindVertexArray(this.vaoFull);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
    }
  }

  window.RainRenderer = RainRenderer;
})();
