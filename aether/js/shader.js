/**
 * Aether / shader.js - the WebGL2 (GLSL ES 3.00) shader sources, as JS strings (UMD so Node can load them for checks).
 *
 * TRACE is the path-tracing kernel: a GLSL port of cpu.js/math.js/scene.js. One call = one sample per pixel,
 * blended into the accumulation targets (running mean in RGBA + running E[L^2] for the noise estimate, and the
 * first-hit normal/depth for the denoiser). The other programs are the a-trous denoiser, bloom, the noise-estimate
 * reducer and the display (tone-map) pass.
 *
 * Variant switches (prepended by the renderer): F8 = RGBA8 fallback accumulation (no MRT, dithered sqrt encoding),
 * MRT = float accumulation with the auxiliary buffer.
 */
(function (g, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else { g.Aether = g.Aether || {}; g.Aether.Shaders = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n';

  const VERT = HEAD + `
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const TRACE = HEAD + `
#define MAXOBJ 16
#define PI 3.14159265359
#define TMIN 1e-3
#define EPS 2e-3
#define INF 1e30
#define PLANE_MAX 150.0
#define GLASS_MAX 24
#define FOG 0.0105
#define MIN_ALPHA 0.015
#define COAT_ALPHA 0.05
#define FAVG 0.0857

uniform vec2 uRes;
uniform int uFrame;          // index of the sample being generated (0 = first: ignore history)
uniform uint uSalt;          // changes on every accumulation reset
uniform float uBlend;        // 1 / (uFrame + 1)
uniform int uMaxDepth;
uniform int uFake;           // fast caustics: glass is transparent to shadow rays, light seen through it is not double counted
uniform float uClamp;        // firefly clamp on indirect radiance
uniform sampler2D uPrev0;
uniform sampler2D uPrev1;

uniform vec3 uCamPos, uCamF, uCamR, uCamU;
uniform float uTanHalf, uAperture, uFocus;

uniform int uNObj;
uniform vec4 uP[MAXOBJ];   // xyz position, w type (0 sphere 1 box 2 plane 3 roundbox 4 torus 5 blob 6 quad)
uniform vec4 uS[MAXOBJ];   // size parameters
uniform vec4 uX[MAXOBJ];   // x = bounding radius
uniform vec4 uA[MAXOBJ];   // rgb colour, w kind (0 surface 1 glass 2 emissive)
uniform vec4 uB[MAXOBJ];   // roughness, metallic, ior, emission
uniform vec4 uC[MAXOBJ];   // clearcoat, glass density, checker scale, light-selection probability
uniform mat3 uRot[MAXOBJ]; // world -> local

uniform int uNLights;
uniform int uLightIdx[8];  // object index, -1 = sun
uniform float uLightCdf[8];

uniform vec3 uSunDir, uSunRad, uEnv;
uniform float uSunOn, uCosSun, uSunOmega, uSunProb, uSkyOn, uSkyGain;

#ifdef MRT
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
#else
layout(location = 0) out vec4 o0;
#endif

// ---- RNG (PCG hash, same arithmetic as math.js) ----
uint rs;
uint pcg(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
float rnd() { rs = pcg(rs); return float(rs >> 8u) * (1.0 / 16777216.0); }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

mat3 basisOf(vec3 n) {
  float s = n.z >= 0.0 ? 1.0 : -1.0, a = -1.0 / (s + n.z), b = n.x * n.y * a;
  return mat3(vec3(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3(b, s + n.y * n.y * a, -n.y), n); // columns t, b, n
}

// ---- sky / sun (mirrors Scene.skyRadiance) ----
vec3 skyRad(vec3 rd) {
  if (uSkyOn < 0.5) return uEnv;
  float e = uSunDir.y;
  float day = smoothstep(-0.18, 0.2, e);
  float tw = exp(-abs(e) * 5.0) * smoothstep(-0.3, -0.05, e);
  vec3 zen = mix(vec3(0.004, 0.007, 0.02), vec3(0.13, 0.3, 0.72), day);
  vec3 hor = mix(vec3(0.012, 0.014, 0.03), vec3(0.62, 0.76, 0.92), day);
  hor = mix(hor, vec3(0.95, 0.4, 0.14), tw * 0.75);
  float k = pow(1.0 - max(rd.y, 0.0), 4.0);
  vec3 col = mix(zen, hor, k);
  float s = max(dot(rd, uSunDir), 0.0);
  col += vec3(1.0, 0.5, 0.2) * (tw * pow(s, 6.0) * 0.9 + day * pow(s, 40.0) * 0.25);
  if (rd.y < 0.0) {
    vec3 gcol = mix(vec3(0.3, 0.32, 0.3), hor, 0.4) * (0.2 + 0.8 * day);
    col = mix(hor, gcol, smoothstep(0.0, 0.12, -rd.y));
  }
  return uEnv + col * uSkyGain;
}

// ---- GGX / Smith ----
float ggxD(float nh, float a2) { float d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
float lambdaS(float c, float a2) { float c2 = c * c; return (-1.0 + sqrt(1.0 + a2 * (1.0 - c2) / c2)) * 0.5; }
float G1(float c, float a2) { return 1.0 / (1.0 + lambdaS(c, a2)); }
float G2(float co, float ci, float a2) { return 1.0 / (1.0 + lambdaS(co, a2) + lambdaS(ci, a2)); }
vec3 sampleVNDF(vec3 wo, float alpha, float u1, float u2) {
  vec3 Vh = normalize(vec3(alpha * wo.x, alpha * wo.y, wo.z));
  float lsq = Vh.x * Vh.x + Vh.y * Vh.y;
  vec3 T1 = lsq > 0.0 ? vec3(-Vh.y, Vh.x, 0.0) * inversesqrt(lsq) : vec3(1.0, 0.0, 0.0);
  vec3 T2 = cross(Vh, T1);
  float r = sqrt(u1), phi = 2.0 * PI * u2;
  float t1 = r * cos(phi), t2 = r * sin(phi);
  float s = 0.5 * (1.0 + Vh.z);
  t2 = (1.0 - s) * sqrt(max(0.0, 1.0 - t1 * t1)) + s * t2;
  vec3 Nh = t1 * T1 + t2 * T2 + sqrt(max(0.0, 1.0 - t1 * t1 - t2 * t2)) * Vh;
  return normalize(vec3(alpha * Nh.x, alpha * Nh.y, max(0.0, Nh.z)));
}
float pdfRefl(float woz, float nh, float a2) { return G1(woz, a2) * ggxD(nh, a2) / (4.0 * woz); }

// layered surface BSDF: Lambert + GGX (F0 = mix(.04, albedo, metal)) + clearcoat
void lobeProbs(vec3 wo, vec3 alb, float metal, float coat, out vec3 F0, out float pd, out float ps, out float pc) {
  F0 = mix(vec3(0.04), alb, metal);
  float fw = pow(1.0 - wo.z, 5.0);
  float sw = max(lum(F0 + (1.0 - F0) * fw), 0.04), dw = (1.0 - metal) * lum(alb), cw = coat * (0.04 + 0.96 * fw);
  float tot = sw + dw + cw;
  pd = dw / tot; ps = sw / tot; pc = cw / tot;
}
vec3 bsdfEval(vec3 wo, vec3 wi, vec3 alb, float rough, float metal, float coat, out float pdf) {
  pdf = 0.0;
  if (wo.z <= 0.0 || wi.z <= 0.0) return vec3(0.0);
  vec3 F0; float pd, ps, pc;
  lobeProbs(wo, alb, metal, coat, F0, pd, ps, pc);
  vec3 h = normalize(wo + wi);
  float voh = max(dot(wo, h), 0.0), fv = pow(1.0 - voh, 5.0);
  float a = max(rough * rough, MIN_ALPHA), a2 = a * a, ac2 = COAT_ALPHA * COAT_ALPHA;
  float D = ggxD(h.z, a2), G = G2(wo.z, wi.z, a2), den = 4.0 * wo.z * wi.z;
  float Fo = 0.04 + 0.96 * pow(1.0 - wo.z, 5.0), Fi = 0.04 + 0.96 * pow(1.0 - wi.z, 5.0);
  float kd = (1.0 - Fo) * (1.0 - Fi) / (1.0 - FAVG);
  float layer = (1.0 - coat * Fo) * (1.0 - coat * Fi);
  float Fc = coat * (0.04 + 0.96 * fv);
  float coatSpec = Fc * ggxD(h.z, ac2) * G2(wo.z, wi.z, ac2) / den;
  vec3 Fs = F0 + (1.0 - F0) * fv;
  vec3 f = ((1.0 - metal) * alb / PI * kd / (1.0 - coat * FAVG) + Fs * D * G / den) * layer + coatSpec;
  pdf = pd * wi.z / PI + ps * pdfRefl(wo.z, h.z, a2) + pc * pdfRefl(wo.z, h.z, ac2);
  return f;
}
bool bsdfSample(vec3 wo, vec3 alb, float rough, float metal, float coat, out vec3 wi, out float pdf, out vec3 weight) {
  vec3 F0; float pd, ps, pc;
  lobeProbs(wo, alb, metal, coat, F0, pd, ps, pc);
  float ul = rnd(), u1 = rnd(), u2 = rnd();
  if (ul < pd) {
    float r = sqrt(u1), p = 2.0 * PI * u2;
    wi = vec3(r * cos(p), r * sin(p), sqrt(max(0.0, 1.0 - u1)));
  } else {
    float alpha = ul < pd + ps ? max(rough * rough, MIN_ALPHA) : COAT_ALPHA;
    vec3 h = sampleVNDF(wo, alpha, u1, u2);
    wi = 2.0 * dot(wo, h) * h - wo;
  }
  weight = vec3(0.0); pdf = 0.0;
  if (wi.z <= 1e-6) return false;
  vec3 f = bsdfEval(wo, wi, alb, rough, metal, coat, pdf);
  if (!(pdf > 0.0)) return false;
  weight = f * wi.z / pdf;
  return true;
}

float fresnelSchlickDielectric(float cosI, float n1, float n2) {
  float r0 = (n1 - n2) / (n1 + n2); r0 *= r0;
  if (n1 > n2) {
    float e = n1 / n2, sin2 = e * e * (1.0 - cosI * cosI);
    if (sin2 > 1.0) return 1.0;
    cosI = sqrt(1.0 - sin2);
  }
  float x = 1.0 - clamp(cosI, 0.0, 1.0);
  return r0 + (1.0 - r0) * x * x * x * x * x;
}
// returns the new direction; transmit tells the caller whether the ray crossed the surface
vec3 glassScatter(vec3 d, vec3 n, float ior, bool entering, float rough, out bool transmit) {
  float n1 = entering ? 1.0 : ior, n2 = entering ? ior : 1.0;
  float u0 = rnd(), u1 = rnd(), u2 = rnd();
  vec3 nm = n;
  if (rough > 0.02) {
    mat3 B = basisOf(n);
    vec3 wo = vec3(dot(-d, B[0]), dot(-d, B[1]), dot(-d, B[2]));
    vec3 h = sampleVNDF(wo, max(rough * rough, MIN_ALPHA), u1, u2);
    vec3 hw = B * h;
    if (dot(-d, hw) > 0.0) nm = hw;
  }
  float F = fresnelSchlickDielectric(-dot(d, nm), n1, n2);
  vec3 dir = vec3(0.0); transmit = false;
  if (u0 >= F) {
    dir = refract(d, nm, n1 / n2);
    transmit = dot(dir, dir) > 0.0;
  }
  if (!transmit) dir = reflect(d, nm);
  if (transmit ? dot(dir, n) > 0.0 : dot(dir, n) < 0.0) {
    transmit = false;
    if (u0 >= F) { dir = refract(d, n, n1 / n2); transmit = dot(dir, dir) > 0.0; }
    if (!transmit) dir = reflect(d, n);
  }
  return normalize(dir);
}

// ---- geometry ----
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }
float sdfObj(int i, vec3 p) {
  vec4 s = uS[i];
  int ty = int(uP[i].w + 0.5);
  if (ty == 3) {
    vec3 q = abs(p) - (s.xyz - s.w);
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - s.w;
  }
  if (ty == 4) return length(vec2(length(p.xz) - s.x, p.y)) - s.y;
  float d1 = length(p + vec3(s.y, 0.0, 0.0)) - s.x;
  float d2 = length(p - vec3(s.y, 0.45 * s.y, 0.2 * s.y)) - s.x * 0.78;
  float d3 = length(p - vec3(0.0, s.x * 0.75, s.x * 0.55)) - s.w;
  return smax(smin(d1, d2, s.z), -d3, s.z * 0.5);
}
vec3 sdfNormal(int i, vec3 p) {
  const vec2 k = vec2(1.0, -1.0); const float e = 1e-4;
  return normalize(k.xyy * sdfObj(i, p + k.xyy * e) + k.yyx * sdfObj(i, p + k.yyx * e) + k.yxy * sdfObj(i, p + k.yxy * e) + k.xxx * sdfObj(i, p + k.xxx * e));
}
vec3 emitN(int i) { mat3 R = uRot[i]; return -vec3(R[0][1], R[1][1], R[2][1]); }

// returns hit distance or -1; n = outward geometric normal
float isect(int i, vec3 ro, vec3 rd, bool inside, float tmax, out vec3 n) {
  n = vec3(0.0, 1.0, 0.0);
  int ty = int(uP[i].w + 0.5);
  vec3 c = uP[i].xyz; vec4 s = uS[i];
  if (ty == 0) {
    vec3 oc = ro - c; float b = dot(oc, rd), d = b * b - (dot(oc, oc) - s.x * s.x);
    if (d < 0.0) return -1.0;
    float sq = sqrt(d), t = inside ? -b + sq : -b - sq;
    if (t < TMIN || t > tmax) return -1.0;
    n = (ro + rd * t - c) / s.x;
    return t;
  }
  if (ty == 2) {
    float dn = dot(s.xyz, rd);
    if (abs(dn) < 1e-9) return -1.0;
    float t = (s.w - dot(s.xyz, ro)) / dn;
    if (t < TMIN || t > tmax || t > PLANE_MAX) return -1.0;
    n = s.xyz;
    return t;
  }
  mat3 R = uRot[i];
  vec3 lo = R * (ro - c), ld = R * rd;
  if (ty == 6) {
    float t = -lo.y / ld.y;
    if (!(t >= TMIN) || t > tmax) return -1.0;
    vec3 p = lo + ld * t;
    if (abs(p.x) > s.x || abs(p.z) > s.z) return -1.0;
    n = emitN(i);
    return t;
  }
  if (ty == 1) {
    vec3 inv = 1.0 / mix(ld, vec3(1e-9), lessThan(abs(ld), vec3(1e-9)));
    vec3 t1 = (-s.xyz - lo) * inv, t2 = (s.xyz - lo) * inv;
    vec3 tmn = min(t1, t2), tmx = max(t1, t2);
    float tn = max(max(tmn.x, tmn.y), tmn.z), tf = min(min(tmx.x, tmx.y), tmx.z);
    if (tn > tf || tf < TMIN) return -1.0;
    float t = inside ? tf : tn;
    if (t < TMIN || t > tmax) return -1.0;
    vec3 nl = inside ? sign(ld) * step(tmx.xyz, tmx.yzx) * step(tmx.xyz, tmx.zxy) : -sign(ld) * step(tmn.yzx, tmn.xyz) * step(tmn.zxy, tmn.xyz);
    n = nl * R;
    return t;
  }
  // signed-distance shapes: sphere trace inside the bounding sphere
  float bR = uX[i].x;
  vec3 oc = ro - c; float b = dot(oc, rd), disc = b * b - (dot(oc, oc) - bR * bR);
  if (disc < 0.0) return -1.0;
  float sq = sqrt(disc);
  float t = inside ? 0.0 : max(-b - sq, 0.0), te = min(-b + sq, tmax);
  if (te < t) return -1.0;
  float sg = inside ? -1.0 : 1.0;
  for (int k = 0; k < 64; k++) {
    vec3 p = lo + ld * t;
    float d = sg * sdfObj(i, p);
    if (d < 0.0004 + 0.0004 * t) {
      if (t < TMIN) return -1.0;
      n = sdfNormal(i, p) * R;
      return t;
    }
    t += d * 0.85;
    if (t > te) return -1.0;
  }
  return -1.0;
}

float hitT; int hitId; vec3 hitN;
bool sceneHit(vec3 ro, vec3 rd, float tmax, int inObj) {
  hitT = tmax; hitId = -1; vec3 n;
  if (inObj >= 0) {
    float t = isect(inObj, ro, rd, true, tmax, n);
    if (t > 0.0) { hitT = t; hitId = inObj; hitN = n; }
    return hitId >= 0;
  }
  for (int i = 0; i < MAXOBJ; i++) {
    if (i >= uNObj) break;
    float t = isect(i, ro, rd, false, hitT, n);
    if (t > 0.0 && t < hitT) { hitT = t; hitId = i; hitN = n; }
  }
  return hitId >= 0;
}

vec3 absorb(int id, float t) {
  return pow(clamp(uA[id].rgb, 0.001, 1.0), vec3(uC[id].y * t));
}

// ---- light sampling ----
float misW(float a, float b) { return a * a / (a * a + b * b); }
float lightPdf(int i, vec3 x, float t, vec3 rd) {
  float pr = uC[i].w;
  if (int(uP[i].w + 0.5) == 0) {
    vec3 d = uP[i].xyz - x; float r2 = uS[i].x * uS[i].x;
    float cm = sqrt(max(0.0, 1.0 - r2 / dot(d, d)));
    return pr / (2.0 * PI * (1.0 - cm));
  }
  return pr * t * t / (abs(dot(emitN(i), rd)) * 4.0 * uS[i].x * uS[i].z);
}
bool sampleLight(vec3 x, out vec3 wi, out float dist, out float pdf, out vec3 Lo) {
  wi = vec3(0.0, 1.0, 0.0); dist = 0.0; pdf = 1.0; Lo = vec3(0.0);
  if (uNLights == 0) return false;
  float u = rnd(); int k = uNLights - 1;
  for (int j = 0; j < 8; j++) { if (u < uLightCdf[j]) { k = j; break; } }
  float prob = min(uLightCdf[k], 1.0) - (k > 0 ? uLightCdf[k - 1] : 0.0);
  int id = uLightIdx[k];
  float u1 = rnd(), u2 = rnd();
  if (id < 0) {
    mat3 B = basisOf(uSunDir);
    float c = 1.0 - u1 * (1.0 - uCosSun), s = sqrt(max(0.0, 1.0 - c * c)), p = 2.0 * PI * u2;
    wi = B * vec3(s * cos(p), s * sin(p), c);
    dist = INF; pdf = prob / uSunOmega; Lo = uSunRad;
    return true;
  }
  vec3 le = uA[id].rgb * uB[id].w;
  if (int(uP[id].w + 0.5) == 0) {
    vec3 toC = uP[id].xyz - x; float d = length(toC), r = uS[id].x;
    if (d <= r * 1.001) return false;
    vec3 dir = toC / d; float cosMax = sqrt(1.0 - r * r / (d * d));
    mat3 B = basisOf(dir);
    float c = 1.0 - u1 * (1.0 - cosMax), s = sqrt(max(0.0, 1.0 - c * c)), p = 2.0 * PI * u2;
    wi = B * vec3(s * cos(p), s * sin(p), c);
    dist = d * c - sqrt(max(0.0, r * r - d * d * (1.0 - c * c)));
    pdf = prob / (2.0 * PI * (1.0 - cosMax)); Lo = le;
    return true;
  }
  vec3 lp = vec3((u1 * 2.0 - 1.0) * uS[id].x, 0.0, (u2 * 2.0 - 1.0) * uS[id].z);
  vec3 v = uP[id].xyz + lp * uRot[id] - x;
  float d = length(v); wi = v / d;
  float cosL = -dot(emitN(id), wi);
  if (cosL <= 1e-6) return false;
  dist = d; pdf = prob * d * d / (cosL * 4.0 * uS[id].x * uS[id].z); Lo = le;
  return true;
}
vec3 shadowRay(vec3 ro, vec3 rd, float tmax) {
  vec3 tr = vec3(1.0);
  for (int k = 0; k < 6; k++) {
    if (!sceneHit(ro, rd, tmax, -1)) return tr;
    int id = hitId;
    if (uFake == 0 || int(uA[id].w + 0.5) != 1) return vec3(0.0);
    float th = hitT; vec3 p = ro + rd * th, n;
    float te = isect(id, p + rd * EPS, rd, true, INF, n);
    if (te < 0.0) return vec3(0.0);
    tr *= absorb(id, te) * 0.92;
    ro = p + rd * (te + EPS); tmax -= th + te + EPS;
  }
  return vec3(0.0);
}

// ---- the path tracer ----
vec3 trace(vec3 ro, vec3 rd, out vec3 auxN, out float auxD) {
  vec3 L = vec3(0.0), Ld = vec3(0.0), T = vec3(1.0), prevX = vec3(0.0);
  float prevPdf = 0.0;
  int mode = 0, inObj = -1;   // mode: 0 full weight, 1 MIS against light sampling, 2 skip (already counted by NEE)
  bool direct = true, auxSet = false;
  auxN = vec3(0.0); auxD = 0.0;
  int depth = 0, glassSteps = 0;
  float fogT = -1.0;
  vec3 rd0 = rd;
  for (int it = 0; it < 48; it++) {
    if (depth > uMaxDepth) break;
    if (!sceneHit(ro, rd, INF, inObj)) {
      vec3 c = T * skyRad(rd);
      if (uSunOn > 0.5 && mode != 2 && dot(rd, uSunDir) > uCosSun) c += T * uSunRad * (mode == 1 ? misW(prevPdf, uSunProb / uSunOmega) : 1.0);
      if (direct) Ld += c; else L += c;
      break;
    }
    int id = hitId; float t = hitT; vec3 hn = hitN;
    if (depth == 0 && glassSteps == 0 && fogT < 0.0) fogT = t;
    int kind = int(uA[id].w + 0.5);
    if (inObj >= 0) T *= absorb(id, t);
    vec3 x = ro + rd * t;
    if (kind == 2) {
      int ty = int(uP[id].w + 0.5);
      bool facing = ty != 6 || dot(emitN(id), rd) < 0.0;
      if (facing && mode != 2) {
        float w = 1.0;
        if (mode == 1 && uC[id].w > 0.0) w = misW(prevPdf, lightPdf(id, prevX, t, rd));
        vec3 c = T * uA[id].rgb * uB[id].w * w;
        if (direct) Ld += c; else L += c;
      }
      break;
    }
    vec3 n = dot(hn, rd) > 0.0 ? -hn : hn;
    if (kind == 1) {
      bool entering = inObj < 0, transmit;
      rd = glassScatter(rd, n, uB[id].z, entering, uB[id].x, transmit);
      if (transmit) inObj = entering ? id : -1;
      ro = x + n * (transmit ? -EPS : EPS);
      if (mode == 1) mode = uFake == 1 ? 2 : 0;
      if (++glassSteps >= GLASS_MAX) break;
      continue;   // glass crossings do not use up the diffuse-bounce budget
    }
    direct = false;
    mat3 B = basisOf(n);
    vec3 wo = vec3(dot(-rd, B[0]), dot(-rd, B[1]), dot(-rd, B[2]));
    vec3 alb = uA[id].rgb;
    if (uC[id].z > 0.0) { vec2 q = floor(x.xz / uC[id].z); alb *= mod(q.x + q.y, 2.0) < 0.5 ? 0.45 : 1.0; }
    float rough = uB[id].x, metal = uB[id].y, coat = uC[id].x;
    if (!auxSet) { auxSet = true; auxN = n; auxD = t; }
    vec3 lwi, lLo; float ldist, lpdf;
    if (sampleLight(x, lwi, ldist, lpdf, lLo)) {
      vec3 wi = vec3(dot(lwi, B[0]), dot(lwi, B[1]), dot(lwi, B[2]));
      if (wi.z > 0.0) {
        vec3 sh = shadowRay(x + n * EPS, lwi, ldist >= INF ? INF : ldist * 0.999 - 2.0 * EPS);
        if (sh.x + sh.y + sh.z > 0.0) {
          float bp; vec3 f = bsdfEval(wo, wi, alb, rough, metal, coat, bp);
          L += T * sh * f * lLo * (wi.z * misW(lpdf, bp) / lpdf);
        }
      }
    }
    mode = 1;
    vec3 swi, wgt; float spdf;
    if (!bsdfSample(wo, alb, rough, metal, coat, swi, spdf, wgt)) break;
    T *= wgt; prevPdf = spdf; prevX = x;
    rd = B * swi; ro = x + n * EPS;
    depth++;
    if (depth >= 4) {
      float q = clamp(max(T.x, max(T.y, T.z)), 0.05, 0.95);
      if (rnd() > q) break;
      T /= q;
    }
  }
  float m = max(L.x, max(L.y, L.z));
  if (m > uClamp) L *= uClamp / m;
  vec3 res = L + Ld;
  if (uSkyOn > 0.5 && fogT > 0.0) { // aerial perspective: distant surfaces fade into the horizon haze
    float tr = exp(-fogT * FOG * fogT * FOG);
    res = res * tr + skyRad(normalize(vec3(rd0.x, 0.02, rd0.z))) * (1.0 - tr);
  }
  return res;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  rs = pcg(uint(px.x) ^ pcg(uint(px.y) ^ pcg(uint(uFrame) ^ uSalt)));
  uint hp = pcg(uint(px.x) ^ pcg(uint(px.y) + 7u));
  vec2 off = vec2(float(hp >> 8u), float(pcg(hp) >> 8u)) * (1.0 / 16777216.0);
  vec2 jit = fract(off + vec2(0.7548776662, 0.5698402910) * float(uFrame & 4095));   // R2 sequence + Cranley-Patterson shift
  vec2 ndc = ((vec2(px) + jit) / uRes) * 2.0 - 1.0;
  float aspect = uRes.x / uRes.y;
  vec3 dp = normalize(uCamF + uCamR * (ndc.x * aspect * uTanHalf) + uCamU * (ndc.y * uTanHalf));
  vec3 fp = uCamPos + dp * (uFocus / dot(dp, uCamF));
  float lr = sqrt(rnd()), la = 2.0 * PI * rnd();
  vec3 ro = uCamPos + uCamR * (lr * cos(la) * uAperture) + uCamU * (lr * sin(la) * uAperture);
  vec3 rd = normalize(fp - ro);
  vec3 auxN; float auxD;
  vec3 L = trace(ro, rd, auxN, auxD);
  if (any(isnan(L)) || any(isinf(L))) L = vec3(0.0);
  L = max(L, vec3(0.0));
#ifdef F8
  vec3 prev = texelFetch(uPrev0, px, 0).rgb; prev = prev * prev * 8.0;
  vec3 nm = uFrame == 0 ? L : mix(prev, L, uBlend);
  o0 = vec4(sqrt(clamp(nm / 8.0, 0.0, 1.0)) + (rnd() - 0.5) / 255.0, 1.0);
#else
  float l = lum(L);
  vec4 s0 = vec4(L, l * l);
  vec4 s1 = vec4(any(isnan(auxN)) ? vec3(0.0) : auxN, auxD);
  if (uFrame == 0) { o0 = s0; o1 = s1; }
  else { o0 = mix(texelFetch(uPrev0, px, 0), s0, uBlend); o1 = mix(texelFetch(uPrev1, px, 0), s1, uBlend); }
#endif
}`;

  // ---- a-trous edge-avoiding denoiser (normal / depth / luminance stops) ----
  const DENOISE = HEAD + `
uniform sampler2D uColor, uAux;
uniform int uStep;
uniform float uSigma;
layout(location = 0) out vec4 o;
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), sz = textureSize(uColor, 0);
  vec4 cc = texelFetch(uColor, p, 0), ac = texelFetch(uAux, p, 0);
  vec3 nc = ac.xyz; float nl = length(nc); nc = nl > 1e-3 ? nc / nl : vec3(0.0);
  float lc = lum(cc.rgb);
  float den = max(uSigma * 6.0 * (lc + 0.05), 0.015);
  float k[3] = float[3](0.375, 0.25, 0.0625);
  vec3 sum = vec3(0.0); float wsum = 0.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    ivec2 q = clamp(p + ivec2(i, j) * uStep, ivec2(0), sz - 1);
    vec4 cq = texelFetch(uColor, q, 0), aq = texelFetch(uAux, q, 0);
    vec3 nq = aq.xyz; float nlq = length(nq); nq = nlq > 1e-3 ? nq / nlq : vec3(0.0);
    float w = k[abs(i)] * k[abs(j)];
    w *= exp(-abs(lum(cq.rgb) - lc) / den);
    float dn = (nl > 1e-3 && nlq > 1e-3) ? dot(nc, nq) : (((nl > 1e-3) == (nlq > 1e-3)) ? 1.0 : 0.0);
    w *= pow(max(dn, 0.0), 24.0);
    w *= exp(-abs(aq.w - ac.w) / (0.06 * ac.w + 0.02));
    sum += cq.rgb * w; wsum += w;
  }
  o = vec4(wsum > 1e-6 ? sum / wsum : cc.rgb, cc.a);
}`;

  // ---- bloom: 4x4 box downsample of (hdr - 1), then separable 9-tap gaussian ----
  const BLOOM_DOWN = HEAD + `
uniform sampler2D uSrc; uniform float uExposure; uniform int uF8;
layout(location = 0) out vec4 o;
vec3 fetch(ivec2 p) { vec3 c = texelFetch(uSrc, p, 0).rgb; if (uF8 == 1) c = c * c * 8.0; return c; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 4, sz = textureSize(uSrc, 0);
  vec3 s = vec3(0.0);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
    vec3 c = fetch(min(p + ivec2(i, j), sz - 1)) * uExposure;
    s += max(c - 1.5, 0.0);
  }
  o = vec4(s / 16.0, 1.0);
}`;
  const BLOOM_BLUR = HEAD + `
uniform sampler2D uSrc; uniform vec2 uDir;
layout(location = 0) out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), sz = textureSize(uSrc, 0);
  float w[5] = float[5](0.2270270270, 0.1945945946, 0.1216216216, 0.0540540541, 0.0162162162);
  vec3 s = texelFetch(uSrc, p, 0).rgb * w[0];
  for (int i = 1; i < 5; i++) {
    ivec2 d = ivec2(uDir * float(i));
    s += texelFetch(uSrc, clamp(p + d, ivec2(0), sz - 1), 0).rgb * w[i];
    s += texelFetch(uSrc, clamp(p - d, ivec2(0), sz - 1), 0).rgb * w[i];
  }
  o = vec4(s, 1.0);
}`;

  // ---- noise estimate: relative standard error of the mean, averaged per block into a 32x32 target ----
  const NOISE = HEAD + `
uniform sampler2D uAcc; uniform float uN;
layout(location = 0) out vec4 o;
void main() {
  ivec2 sz = textureSize(uAcc, 0), cell = ivec2(gl_FragCoord.xy);
  vec2 b0 = vec2(cell) / 32.0 * vec2(sz), b1 = vec2(cell + 1) / 32.0 * vec2(sz);
  float rel = 0.0, mean = 0.0;
  for (int j = 0; j < 6; j++) for (int i = 0; i < 6; i++) {
    vec2 q = mix(b0, b1, (vec2(float(i), float(j)) + 0.5) / 6.0);
    vec4 a = texelFetch(uAcc, clamp(ivec2(q), ivec2(0), sz - 1), 0);
    float m = dot(a.rgb, vec3(0.2126, 0.7152, 0.0722));
    float v = max(a.a - m * m, 0.0);
    rel += sqrt(v / max(uN, 1.0)) / (m + 0.05); mean += m;
  }
  o = vec4(rel / 36.0, mean / 36.0, 0.0, 1.0);
}`;

  // ---- display: bilinear fetch, bloom, exposure, ACES, sRGB, dither ----
  const DISPLAY = HEAD + `
uniform sampler2D uSrc, uBloom;
uniform float uExposure, uBloomAmt, uVig, uSeed;
uniform int uF8;
uniform vec2 uOut;
layout(location = 0) out vec4 o;
vec3 fetch(ivec2 p) { vec3 c = texelFetch(uSrc, p, 0).rgb; if (uF8 == 1) c = c * c * 8.0; return c; }
vec3 bilinear(vec2 uv) {
  ivec2 sz = textureSize(uSrc, 0);
  vec2 q = uv * vec2(sz) - 0.5; ivec2 i0 = ivec2(floor(q)); vec2 f = fract(q);
  ivec2 hi = sz - 1;
  vec3 a = fetch(clamp(i0, ivec2(0), hi)), b = fetch(clamp(i0 + ivec2(1, 0), ivec2(0), hi));
  vec3 c = fetch(clamp(i0 + ivec2(0, 1), ivec2(0), hi)), d = fetch(clamp(i0 + ivec2(1, 1), ivec2(0), hi));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 oetf(vec3 c) { return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 uv = gl_FragCoord.xy / uOut;
  vec3 c = bilinear(uv) * uExposure;
  if (uBloomAmt > 0.0) c += texture(uBloom, uv).rgb * uBloomAmt;
  vec2 d = uv - 0.5;
  c *= 1.0 - uVig * dot(d, d) * 1.6;
  c = oetf(aces(min(c, vec3(1e4))));
  c += (hash12(gl_FragCoord.xy + uSeed) - 0.5) / 255.0;
  o = vec4(c, 1.0);
}`;

  return { VERT, TRACE, DENOISE, BLOOM_DOWN, BLOOM_BLUR, NOISE, DISPLAY };
});
