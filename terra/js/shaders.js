/* TERRA - shaders.js : hand-written GLSL ES 3.00 for the planet, rivers, stars and the atmosphere/cloud/moon composite. */
(function () {
  'use strict';
  const T = (window.Terra = window.Terra || {});
  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

  /* value noise on a hashed lattice, with an fbm whose octaves fade out as they get finer than a pixel (no shimmer, no wasted work) */
  const NOISE = `
float hash13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// p: position in noise space; pxp: size of one pixel in that space. Octaves finer than ~1 pixel are faded out.
float fbmL(vec3 p, float pxp){
  float a = 0.5, s = 0.0, n = 0.0, fr = 1.0;
  for (int i = 0; i < 5; i++) { float fade = 1.0 - smoothstep(0.35, 0.9, pxp * fr); s += a * fade * vnoise(p * fr); n += a * fade; a *= 0.5; fr *= 2.03; p += 11.7; }
  return n > 0.0 ? s / n : 0.5;
}
vec3 srgb2lin(vec3 c){ return pow(c, vec3(2.2)); }
vec3 lin2srgb(vec3 c){ return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
`;

  /* clouds: coverage from an equirectangular rainfall-derived texture, shaped by animated fbm */
  const CLOUDS = `
uniform sampler2D uCloudMap; uniform float uTime; uniform mat3 uRotInv;
float cloudAt(vec3 dirLocal, float pxp, float t){
  float lon = atan(dirLocal.z, dirLocal.x), lat = asin(clamp(dirLocal.y, -1.0, 1.0));
  float cov = texture(uCloudMap, vec2(lon / 6.2831853 + 0.5, lat / 3.14159265 + 0.5)).r;
  vec3 q = dirLocal * 3.2 + vec3(t * 0.004, 0.0, t * 0.0027);
  float w = fbmL(q * 0.6 + 7.0, pxp * 1.9);
  q += (w - 0.5) * 1.3;
  float n = fbmL(q * 2.4, pxp * 7.7) * 0.62 + fbmL(q * 7.0 + 3.0, pxp * 22.0) * 0.38;
  float thr = 0.7 - cov * 0.18;
  return smoothstep(thr, thr + 0.1, n);
}
`;

  const TERRAIN_VS = HEAD + `
in vec3 aPos; in vec3 aNrm; in float aElev; in float aWd; in float aTa; in float aPa; in float aWet; in float aPlate; in vec3 aBnd; in float aTm; in float aPm;
uniform mat4 uVP; uniform mat3 uRot; uniform float uEx;
out vec3 vDir; out vec3 vWorld; out vec3 vN; out float vElev; out float vWd; out float vTa; out float vPa; out float vWet; out vec3 vPlate; out vec3 vBnd; out float vTm; out float vPm;
void main(){
  float hs = max(0.0, aElev + max(aWd, 0.0));
  vec3 p = aPos * (1.0 + uEx * hs * 0.001);
  vWorld = uRot * p; vN = uRot * aNrm; vDir = aPos;
  vElev = aElev; vWd = aWd; vTa = aTa; vPa = aPa; vWet = aWet; vBnd = aBnd; vTm = aTm; vPm = aPm;
  float pl = aPlate; vPlate = vec3(mod(pl, 256.0), mod(floor(pl / 256.0), 256.0), floor(pl / 65536.0)) / 255.0;
  gl_Position = uVP * vec4(vWorld, 1.0);
}`;

  const TERRAIN_FS = HEAD + NOISE + CLOUDS + `
in vec3 vDir; in vec3 vWorld; in vec3 vN; in float vElev; in float vWd; in float vTa; in float vPa; in float vWet; in vec3 vPlate; in vec3 vBnd; in float vTm; in float vPm;
uniform int uMode; uniform vec3 uSun; uniform vec3 uCam; uniform float uSeaDepthScale; uniform float uMonthOn; uniform float uShadows; uniform float uEx; uniform float uNight;
uniform sampler2D uNat; uniform sampler2D uPalT; uniform sampler2D uPalP; uniform sampler2D uPalH; uniform sampler2D uBiomeMap;
out vec4 outColor;

vec3 pal(sampler2D s, float t){ return texture(s, vec2(clamp(t, 0.0, 1.0) * 0.996 + 0.002, 0.5)).rgb; }
vec3 bump(vec3 N, vec3 P, float h){ // derivative bump mapping: the height field h perturbs the shading normal
  vec3 dpdx = dFdx(P), dpdy = dFdy(P); float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dpdy, N), r2 = cross(N, dpdx); float det = dot(dpdx, r1);
  return normalize(abs(det) * N - sign(det) * (dhx * r1 + dhy * r2));
}
void main(){
  vec3 Ng = normalize(vWorld), N0 = normalize(vN), V = normalize(uCam - vWorld), L = normalize(uSun);
  float px = length(fwidth(vDir));
  float nA = fbmL(vDir * 160.0, px * 160.0), nB = fbmL(vDir * 1500.0 + 5.0, px * 1500.0), nC = fbmL(vDir * 40.0 + 2.0, px * 40.0);
  // ragged shoreline below the mesh resolution: jitter by about half a cell's worth of the local depth gradient, so coasts are organic at every zoom
  float gcell = min(fwidth(vWd) * (0.018 / max(px, 1e-7)), 3500.0);
  float wd = vWd + ((nB - 0.5) * 0.6 + (nA - 0.5) * 1.3) * (gcell * 0.7 + 0.6);
  bool water = wd > 0.0;
  float h = max(vElev, 0.0);
  float tm = uMonthOn > 0.5 ? vTm : vTa, pm = vPm;
  float day = smoothstep(-0.07, 0.14, dot(Ng, L));
  vec3 col; vec3 N = N0; float spec = 0.0; float shade;
  bool natural = uMode == 0;

  /* ------- surface colour ------- */
  vec3 lowTint = vec3(1.0);
  if (uMode == 1) { // elevation
    if (water) col = pal(uPalH, 0.5 - clamp(max(wd, 0.0) / 7000.0, 0.0, 1.0) * 0.5);
    else col = pal(uPalH, 0.5 + clamp(h / 6500.0, 0.0, 1.0) * 0.5 + 0.004);
    if (!water) { float c = abs(fract(h / 500.0 - 0.5) - 0.5) / max(fwidth(h / 500.0), 1e-4); col = mix(col * 0.82, col, clamp(c, 0.0, 1.0)); }
  } else if (uMode == 2) { col = pal(uPalT, (tm + 35.0) / 70.0); }
  else if (uMode == 3) { col = pal(uPalP, sqrt(clamp(pm / 300.0, 0.0, 1.0))); }
  else if (uMode == 5) { // plates: colour per plate, boundaries by type
    col = vPlate * 0.78 + 0.1;
    float cv = smoothstep(0.35, 0.9, vBnd.x), dv = smoothstep(0.35, 0.9, vBnd.y), tr = smoothstep(0.35, 0.9, vBnd.z);
    col = mix(col, vec3(0.95, 0.35, 0.22), cv); col = mix(col, vec3(0.25, 0.62, 1.0), dv); col = mix(col, vec3(0.98, 0.84, 0.3), tr);
  } else { // natural, biomes, rivers
    vec3 jit = vec3(0.0);
    float T = vTa + (nA - 0.5) * 3.4 + (nC - 0.5) * 2.0, P = vPa * (0.72 + 0.56 * nC) * (0.9 + 0.2 * nB);
    vec2 uv = vec2((T + 40.0) / 80.0, sqrt(clamp(P / 4000.0, 0.0, 1.0)));
    if (water) {
      float depth = max(vWd, 0.0);
      if (uMode == 4) col = mix(vec3(0.09, 0.2, 0.33), vec3(0.17, 0.4, 0.58), exp(-depth / 300.0));
      else if (uMode == 6) col = vec3(0.02, 0.045, 0.08);
      else col = vec3(0.0);
    } else {
      vec3 base = (uMode == 4) ? texture(uBiomeMap, uv).rgb : texture(uNat, uv).rgb;
      if (uMode == 4) { // biome map: crisp classes, alpine and ice as in the classifier
        float alp = step(3300.0, h) + step(1500.0, h) * step(-9.0, -T) * step(T, -1.0) ;
        base = mix(base, vec3(0.6, 0.58, 0.55), clamp(alp, 0.0, 1.0)); base = mix(base, vec3(1.0), step(T, -10.0));
        base = mix(base, vec3(0.36, 0.6, 0.54), smoothstep(0.55, 0.8, vWet));
        col = base;
      } else if (uMode == 6) { col = vec3(0.15, 0.17, 0.19) + 0.16 * lin2srgb(vec3(h / 4000.0)); }
      else {
        col = srgb2lin(base);
        float rockAmt = smoothstep(2300.0, 3800.0, h + (nA - 0.5) * 700.0), slope = 1.0 - dot(N0, normalize(vDir));
        col = mix(col, srgb2lin(vec3(0.47, 0.44, 0.4)) * (0.8 + 0.5 * nB), clamp(rockAmt * 0.8 + smoothstep(0.1, 0.35, slope) * 0.35 * step(1500.0, h), 0.0, 0.9));
        col = mix(col, srgb2lin(vec3(0.33, 0.45, 0.43)), smoothstep(0.55, 0.85, vWet) * 0.6);
        col *= 0.8 + 0.4 * nB; col *= 0.9 + 0.2 * nC;
        float coastSand = (1.0 - smoothstep(0.0, 28.0, -wd)) * step(wd, 0.0) * smoothstep(-400.0, 200.0, 600.0 - P) * 0.5;
        col = mix(col, srgb2lin(vec3(0.76, 0.69, 0.5)), coastSand);
        float snowT = smoothstep(-3.0, -9.0, tm + (nA - 0.5) * 4.0 + (nB - 0.5) * 1.5);
        col = mix(col, srgb2lin(vec3(0.94, 0.96, 0.975)) * (0.92 + 0.12 * nB), snowT * (0.82 + 0.18 * nA));
      }
    }
  }

  /* ------- lighting ------- */
  vec3 outc;
  if (natural && water) {
    float depth = max(vWd, 0.0) + 1.0;
    // ocean: depth colour, shore turquoise, wave normal, fresnel sky, sun glint, foam
    vec3 deep = vec3(0.002, 0.016, 0.05), mid = vec3(0.008, 0.075, 0.15), shallow = vec3(0.025, 0.24, 0.32);
    float k = 1.0 - exp(-depth / (120.0 * uSeaDepthScale)), ks = exp(-depth / 22.0);
    vec3 wc = mix(mix(shallow, mid, smoothstep(0.0, 0.35, k)), deep, smoothstep(0.25, 1.0, k));
    wc = mix(wc, vec3(0.1, 0.34, 0.4), ks * 0.3);
    if (vElev > 0.0) wc = vec3(0.012, 0.1, 0.17) * (0.8 + 0.5 * nC);   // lakes: darker, greener
    float wv = fbmL(vDir * 900.0 + vec3(uTime * 0.03, 0.0, uTime * 0.02), px * 900.0) + 0.5 * fbmL(vDir * 2400.0 - vec3(0.0, uTime * 0.05, 0.0), px * 2400.0);
    vec3 Nw = bump(Ng, vWorld, wv * 0.00012);
    float fr = pow(1.0 - max(dot(Nw, V), 0.0), 4.0);
    float diff = max(dot(Ng, L), 0.0) * day;
    vec3 sunC = mix(vec3(1.0, 0.5, 0.25), vec3(1.0, 0.96, 0.88), smoothstep(0.0, 0.5, dot(Ng, L)));
    vec3 sky = vec3(0.1, 0.2, 0.42) * (0.25 + 0.75 * day);
    vec3 R = reflect(-L, Nw);
    float glint = pow(max(dot(R, V), 0.0), 220.0) * 6.0 + pow(max(dot(R, V), 0.0), 28.0) * 0.25;
    outc = wc * (0.04 + diff * 1.15) * sunC + sky * fr * 0.9 + sunC * glint * day * (0.35 + 0.65 * fr);
    // sea ice
    float ice = smoothstep(-2.0, -7.0, vTa + (nA - 0.5) * 5.0);
    vec3 ic = vec3(0.86, 0.92, 0.96) * (0.82 + 0.3 * nB) * (0.05 + diff * 1.0) * sunC; outc = mix(outc, ic, ice);
    // foam along coasts
    float foam = smoothstep(10.0, 0.0, depth) * (0.3 + 0.7 * smoothstep(0.4, 0.75, fbmL(vDir * 2600.0 + uTime * 0.05, px * 2600.0))) * (0.6 + 0.4 * sin(uTime * 1.1 + nA * 30.0));
    outc += vec3(0.8, 0.9, 0.95) * foam * 0.3 * (0.04 + diff) * (1.0 - ice);
    outc += vec3(0.0, 0.01, 0.025) * (1.0 - day) * 0.6;
    outc = lin2srgb(aces(outc * 1.05));
  } else if (natural) {
    float crag = (1.0 - abs(2.0 * nA - 1.0)) * 0.0011 * smoothstep(1200.0, 4200.0, h);
    float hb = (nB - 0.5) * 0.00018 + (nA - 0.5) * 0.0005 + crag;
    N = bump(N0, vWorld, hb * (0.4 + clamp(h / 1500.0, 0.0, 1.5)));
    float diff = max(dot(N, L), 0.0) * day;
    vec3 sunC = mix(vec3(1.0, 0.52, 0.27), vec3(1.0, 0.96, 0.9), smoothstep(0.0, 0.5, dot(Ng, L)));
    float sh = 1.0;
    if (uShadows > 0.5) { vec3 dl = vDir + (uRotInv * L) * 0.012; float c = cloudAt(normalize(dl), px * 1.0, uTime); sh = 1.0 - 0.5 * c; }
    vec3 amb = vec3(0.13, 0.15, 0.2) * (0.22 + 0.78 * day) + vec3(0.004, 0.006, 0.012);
    outc = col * (amb * 0.55 + diff * 1.18 * sunC * sh);
    outc = lin2srgb(aces(outc * 1.1));
  } else {
    // data modes: a hillshade blended from the sun and the camera so the whole visible hemisphere stays readable
    vec3 Lh = normalize(L * 0.95 + V * 0.45);
    vec3 Nb = bump(N0, vWorld, (nB - 0.5) * 0.0001 * step(0.5, h + 1.0));
    shade = 0.34 + 0.8 * max(dot(Nb, Lh), 0.0);
    outc = col * shade * (0.6 + 0.4 * smoothstep(-0.2, 0.3, dot(Ng, L)));
    if (water && (uMode == 2 || uMode == 3)) outc *= 0.74;
  }
  outColor = vec4(outc, 1.0);
}`;

  /* river ribbons: a quad strip per river segment; width is the larger of the physical width and a minimum in pixels */
  const RIVER_VS = HEAD + `
in vec3 aC; in vec3 aPerp; in float aSide; in float aW; in float aE; in float aQ;
uniform mat4 uVP; uniform mat3 uRot; uniform float uEx; uniform vec3 uCam; uniform float uPxScale; uniform float uLift; uniform float uWidthMul;
out float vAlpha; out float vQ; out vec3 vWorld; out vec3 vNg; out float vSide;
void main(){
  float r = 1.0 + uEx * max(aE, 0.0) * 0.001 + uLift;
  vec3 c = uRot * (aC * r); float dist = length(uCam - c);
  float pxw = uPxScale * dist;                                // world units per pixel
  float want = max(aW * uWidthMul, pxw * (0.9 + 1.0 * clamp(log2(max(aQ, 1.0) / 150.0) / 6.0, 0.0, 1.0)));
  vAlpha = clamp(aW * uWidthMul / (pxw * 0.7), 0.3, 1.0);
  vec3 p = c + (uRot * aPerp) * aSide * want;
  vWorld = p; vNg = normalize(c); vQ = aQ; vSide = aSide;
  gl_Position = uVP * vec4(p, 1.0);
}`;
  const RIVER_FS = HEAD + `
in float vAlpha; in float vQ; in vec3 vWorld; in vec3 vNg; in float vSide;
uniform vec3 uSun; uniform int uMode; uniform float uVis;
out vec4 outColor;
void main(){
  float day = smoothstep(-0.07, 0.14, dot(vNg, normalize(uSun))), lit = 0.18 + 0.82 * day;
  vec3 c = vec3(0.10, 0.36, 0.62) * lit + vec3(0.02, 0.05, 0.1);
  if (uMode == 6) c = vec3(0.25, 0.85, 1.0) * (0.55 + 0.45 * lit);
  if (uMode == 4) c = vec3(0.16, 0.5, 0.85);
  if (uMode == 1) c = vec3(0.35, 0.6, 0.9);
  if (uMode == 5) c = vec3(1.0, 0.97, 0.9);
  float edge = 1.0 - smoothstep(0.35, 1.0, abs(vSide));
  outColor = vec4(c, (uMode == 5 ? 0.96 : vAlpha) * uVis * edge);
}`;

  const QUAD_VS = HEAD + `
out vec2 vUv; void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const STARS_FS = HEAD + NOISE + `
in vec2 vUv; uniform vec3 uRight; uniform vec3 uUp; uniform vec3 uFwd; uniform float uTan; uniform float uAspect; uniform float uTime; uniform float uStarVis;
out vec4 outColor;
vec3 starLayer(vec3 d, float scale, float dens, float seed, float size){
  vec3 p = d * scale, ip = floor(p), f = fract(p);
  float h = hash13(ip + seed); if (h < dens) return vec3(0.0);
  vec3 o = vec3(hash13(ip + seed + 1.3), hash13(ip + seed + 2.7), hash13(ip + seed + 4.1)) * 0.7 + 0.15;
  float r = length(f - o), b = pow(hash13(ip + seed + 9.0), 4.0) * 0.9 + 0.1;
  float tw = 0.85 + 0.15 * sin(uTime * (1.0 + h * 3.0) + h * 40.0);
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.86, 0.7), hash13(ip + seed + 6.0));
  return tint * smoothstep(size, 0.0, r) * b * tw;
}
void main(){
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 d = normalize(uFwd + ndc.x * uAspect * uTan * uRight + ndc.y * uTan * uUp);
  vec3 s = starLayer(d, 70.0, 0.93, 1.0, 0.06) * 1.3 + starLayer(d, 140.0, 0.95, 7.0, 0.07) * 0.9 + starLayer(d, 260.0, 0.965, 3.0, 0.09) * 0.7;
  vec3 ax = normalize(vec3(0.3, 0.82, 0.5)); float band = exp(-pow(dot(d, ax) * 3.2, 2.0));
  float g = fbmL(d * 5.0, 0.01) * 0.8 + fbmL(d * 18.0 + 4.0, 0.03) * 0.5;
  vec3 mw = vec3(0.35, 0.4, 0.55) * band * pow(g, 2.2) * 0.22 + vec3(0.5, 0.35, 0.3) * band * pow(g, 4.0) * 0.1;
  vec3 c = (s + mw) * uStarVis + vec3(0.002, 0.003, 0.006);
  outColor = vec4(pow(c, vec3(0.9)), 1.0);
}`;

  /* atmosphere (single scattering, Rayleigh + Mie), clouds on a thin shell, and the moon: one analytic full-screen pass over the planet */
  const SKY_FS = HEAD + NOISE + CLOUDS + `
in vec2 vUv; uniform vec3 uRight; uniform vec3 uUp; uniform vec3 uFwd; uniform vec3 uCam; uniform float uTan; uniform float uAspect;
uniform vec3 uSun; uniform vec3 uMoon; uniform float uMoonR; uniform float uCloudVis; uniform float uAtmoVis; uniform float uMoonVis; uniform float uPlanetRot; uniform float uPxAng; uniform float uAtmoGain;
out vec4 outColor;
const float RA = 1.07, HR = 0.019, HM = 0.0075, CR = 1.014;
const vec3 BR = vec3(5.2, 12.0, 29.0) * 0.34, BM = vec3(2.2);
float phaseR(float mu){ return 0.0596831 * (1.0 + mu * mu); }
float phaseM(float mu, float g){ float gg = g * g; return 0.0795775 * (1.0 - gg) * (1.0 + mu * mu) / ((2.0 + gg) * pow(1.0 + gg - 2.0 * g * mu, 1.5)); }
vec2 sph(vec3 ro, vec3 rd, float r){ float b = dot(ro, rd), c = dot(ro, ro) - r * r, d = b * b - c; if (d < 0.0) return vec2(-1.0); d = sqrt(d); return vec2(-b - d, -b + d); }
void main(){
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + ndc.x * uAspect * uTan * uRight + ndc.y * uTan * uUp), ro = uCam, L = normalize(uSun);
  vec2 tp = sph(ro, rd, 1.0), ta = sph(ro, rd, RA), tc = sph(ro, rd, CR);
  bool hitP = tp.x > 0.0;
  vec3 col = vec3(0.0); float alpha = 0.0;
  float tSurf = hitP ? tp.x : 1e9;

  // moon (drawn in front of the background and the atmosphere, behind the planet)
  if (uMoonVis > 0.5) {
    vec2 tm = sph(ro - uMoon, rd, uMoonR);
    if (tm.x > 0.0 && tm.x < tSurf) {
      vec3 p = ro + rd * tm.x, n = normalize(p - uMoon);
      float px = uPxAng * tm.x / uMoonR;
      float c1 = fbmL(n * 3.0 + 4.0, px * 3.0), c2 = fbmL(n * 11.0, px * 11.0), c3 = fbmL(n * 40.0, px * 40.0);
      float mare = smoothstep(0.5, 0.62, c1);
      vec3 alb = mix(vec3(0.62, 0.6, 0.57), vec3(0.28, 0.29, 0.31), mare) * (0.8 + 0.4 * c2) * (0.9 + 0.2 * c3);
      float d = max(dot(n, L), 0.0), earthshine = 0.02;
      col = alb * (d * 1.15 + earthshine); col = pow(aces(col), vec3(1.0 / 2.2)); alpha = 1.0;
      tSurf = tm.x;
    }
  }

  // clouds: a shell just above the highest mountains
  if (uCloudVis > 0.5 && tc.y > 0.0) {
    float t = tc.x > 0.0 ? tc.x : -1.0;
    if (t > 0.0 && (!hitP || t < tp.x) && t < tSurf) {
      vec3 p = ro + rd * t, n = normalize(p);
      float px = uPxAng * t;
      vec3 dl = vec3(dot(p, vec3(cos(uPlanetRot), 0.0, -sin(uPlanetRot))), p.y, dot(p, vec3(sin(uPlanetRot), 0.0, cos(uPlanetRot))));
      dl = normalize(dl);
      float c = cloudAt(dl, px, uTime);
      float ndl = dot(n, L), day = smoothstep(-0.1, 0.2, ndl);
      vec3 sunC = mix(vec3(1.0, 0.55, 0.3), vec3(1.0), smoothstep(0.0, 0.45, ndl));
      float topShade = 0.62 + 0.38 * clamp(1.0 - 0.7 * c, 0.0, 1.0);
      vec3 cc = vec3(0.93, 0.95, 0.98) * topShade * (max(ndl, 0.0) * day * sunC * 1.05 + 0.025);
      cc = pow(aces(cc * 1.1), vec3(1.0 / 2.2));
      float a = c * 0.92 * smoothstep(0.0, 0.05, length(ro) - CR);
      col = col * (1.0 - a) + cc * a; alpha = alpha * (1.0 - a) + a;
    }
  }

  // atmosphere: integrate in-scatter along the view ray
  if (uAtmoVis > 0.5 && ta.y > 0.0) {
    float t0 = max(ta.x, 0.0), t1 = hitP ? tp.x : ta.y; t1 = min(t1, tSurf);
    if (t1 > t0) {
      const int NS = 14, NL = 4;
      float dt = (t1 - t0) / float(NS), odR = 0.0, odM = 0.0; vec3 sR = vec3(0.0), sM = vec3(0.0);
      for (int i = 0; i < NS; i++) {
        vec3 p = ro + rd * (t0 + dt * (float(i) + 0.5)); float hgt = max(length(p) - 1.0, 0.0);
        float dR = exp(-hgt / HR) * dt, dM = exp(-hgt / HM) * dt; odR += dR; odM += dM;
        vec2 tl = sph(p, L, RA); float dtl = tl.y / float(NL), lR = 0.0, lM = 0.0; 
        float impact = dot(p, L) < 0.0 ? length(p - L * dot(p, L)) : 9.0; float sunlit = smoothstep(0.99, 1.025, impact);
        if (sunlit > 0.001) {
          for (int j = 0; j < NL; j++) { vec3 q = p + L * dtl * (float(j) + 0.5); float hq = max(length(q) - 1.0, 0.0); lR += exp(-hq / HR) * dtl; lM += exp(-hq / HM) * dtl; }
          vec3 att = exp(-(BR * (odR + lR) + BM * 1.1 * (odM + lM))) * sunlit;
          sR += att * dR; sM += att * dM;
        }
      }
      float mu = dot(rd, L);
      vec3 sc = (sR * BR * phaseR(mu) + sM * BM * phaseM(mu, 0.76)) * 13.0;
      vec3 tr = exp(-(BR * odR + BM * odM));
      sc = pow(aces(sc * (hitP ? 0.36 * uAtmoGain : 1.0)), vec3(1.0 / 2.2)) * (hitP ? uAtmoGain : 1.0);
      float trs = dot(tr, vec3(0.3333));
      // premultiplied: scattered light adds, and whatever is behind (planet, stars, cloud) is dimmed by the optical depth
      col = sc + col * trs; alpha = 1.0 - trs * (1.0 - alpha);
    }
  }
  outColor = vec4(col, alpha);
}`;

  T.SHADERS = { TERRAIN_VS, TERRAIN_FS, RIVER_VS, RIVER_FS, QUAD_VS, STARS_FS, SKY_FS };
})();
