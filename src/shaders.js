// ─────────────────────────────────────────────────────────────────────────────
//  shaders.js — All GLSL shaders for Holo Terrain
//  Shared fbm math, GPU sculpt ping-pong, holographic terrain, retro sun,
//  sky dome, LIDAR point lattice, data glyphs, and post-processing pass.
// ─────────────────────────────────────────────────────────────────────────────

// Exact shared procedural noise used by both terrain vertex & fragment shaders
// and mirrored mathematically in main.js for zero-stall 3D hand reticle snapping.
export const NOISE_GLSL = /* glsl */ `
float htHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float htNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = htHash21(i);
  float b = htHash21(i + vec2(1.0, 0.0));
  float c = htHash21(i + vec2(0.0, 1.0));
  float d = htHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float htFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * htNoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

float htRidgeFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    float n = 1.0 - abs(htNoise(p) * 2.0 - 1.0);
    v += a * n * n;
    p = rot * p * 2.12 + vec2(11.3, 27.9);
    a *= 0.48;
  }
  return v;
}

// Base infinite procedural mountain height at world XZ (without user sculpt)
float htBaseHeight(vec2 wp, float centerX) {
  // Meandering synthwave valley corridor following world forward axis (-Z)
  float corridor = centerX + sin(wp.y * 0.013) * 14.0 + cos(wp.y * 0.0055) * 9.0;
  float distFromCenter = abs(wp.x - corridor);
  // Dramatic smooth canyon walls rising away from the valley floor
  float valleyMask = smoothstep(8.0, 56.0, distFromCenter);
  float ridge = htRidgeFbm(wp * 0.024);
  float macro = htFbm(wp * 0.011 + vec2(3.4, -7.2));
  float detail = htFbm(wp * 0.068) * 1.4;
  float hills = macro * 3.8 + detail * 0.65;
  float peaks = ridge * (13.0 + macro * 18.0) * (0.14 + valleyMask * 1.25);
  return peaks + hills * (0.28 + valleyMask * 0.85) - 2.6;
}
`;

// ── GPU Ping-Pong Sculpt Heightmap Shader ────────────────────────────────────
// Texture uses RepeatWrapping mapped over world area of size `uMapWorldSize`.
// Channels:
//   R: sculpted height encoded in [0..1] (0.5 = flat, >0.5 raised peak, <0.5 dug valley)
//   G: hot magenta raise energy glow [0..1] (decays smoothly)
//   B: electric cyan dig energy glow [0..1] (decays smoothly)
//   A: ripple/freshness indicator [0..1]
export const SCULPT_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const SCULPT_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uPrev;
uniform float uDt;
uniform float uTime;
uniform float uMapWorldSize;
uniform vec2 uCamXZ;          // current terrain center XZ
uniform vec2 uDeltaUV;        // camera shift wrapped into UV space
uniform float uReset;         // > 0.5 clears map
uniform vec4 uBrush0;         // xy = UV pos (0..1), z = radius (in UV), w = signed strength (+raise / -dig)
uniform vec4 uBrush1;         // second hand / simultaneous brush
uniform vec4 uAutoBrush;      // attract mode autonomous swell

varying vec2 vUv;

float wrapDist(vec2 a, vec2 b) {
  vec2 d = abs(a - b);
  d = min(d, 1.0 - d);
  return length(d);
}

void applyBrush(inout float h, inout float heatR, inout float heatB, inout float fresh, vec4 b) {
  if (b.z <= 0.0001 || abs(b.w) <= 0.0001) return;
  float d = wrapDist(vUv, b.xy);
  if (d < b.z) {
    float q = d / b.z;
    // Smooth volumetric mountain/trench kernel with tiny ridge micro-crispness
    float falloff = exp(-q * q * 3.8) * (1.0 - smoothstep(0.75, 1.0, q));
    float ridgeNoise = 0.85 + 0.30 * sin(vUv.x * 160.0 + vUv.y * 120.0 + uTime * 0.4);
    float delta = b.w * falloff * ridgeNoise * uDt * 0.42;
    h = clamp(h + delta, 0.02, 0.98);
    if (b.w > 0.0) {
      heatR = clamp(heatR + falloff * abs(b.w) * uDt * 2.2, 0.0, 1.0);
    } else {
      heatB = clamp(heatB + falloff * abs(b.w) * uDt * 2.2, 0.0, 1.0);
    }
    fresh = clamp(fresh + falloff * uDt * 2.5, 0.0, 1.0);
  }
}

void main() {
  if (uReset > 0.5) {
    gl_FragColor = vec4(0.5, 0.0, 0.0, 0.0);
    return;
  }

  vec4 prev = texture2D(uPrev, vUv);
  float h = prev.r;
  float heatR = prev.g;
  float heatB = prev.b;
  float fresh = prev.a;

  // Gently clear the far seam opposite the camera center so recycled UV space
  // is completely flat before it enters the distant horizon.
  vec2 camUV = fract(uCamXZ / uMapWorldSize);
  vec2 rel = abs(vUv - camUV);
  rel = min(rel, 1.0 - rel);
  float edge = max(rel.x, rel.y);
  float seamFade = smoothstep(0.41, 0.495, edge);
  h = mix(h, 0.5, clamp(seamFade * 0.35 + uDt * 0.012, 0.0, 1.0));

  // Cool energy glow trails gracefully while keeping the sculpted silhouette persistent
  heatR *= exp(-uDt * 0.65);
  heatB *= exp(-uDt * 0.65);
  fresh *= exp(-uDt * 0.95);

  applyBrush(h, heatR, heatB, fresh, uBrush0);
  applyBrush(h, heatR, heatB, fresh, uBrush1);
  applyBrush(h, heatR, heatB, fresh, uAutoBrush);

  gl_FragColor = vec4(h, heatR, heatB, fresh);
}
`;

// ── Main Holographic Terrain Shader ──────────────────────────────────────────
export const TERRAIN_VERT = /* glsl */ `
uniform float uTime;
uniform float uMapWorldSize;
uniform float uSculptScale;
uniform float uCorridorX;
uniform vec2 uSnapOffset;
uniform vec2 uCamXZ;
uniform sampler2D uSculptMap;

varying vec3 vWorldPos;
varying float vHeight;
varying float vSculpt;
varying float vHeatR;
varying float vHeatB;
varying float vFresh;
varying float vDist;

${NOISE_GLSL}

vec4 sampleSculpt(vec2 wp) {
  return texture2D(uSculptMap, wp / uMapWorldSize);
}

float totalHeight(vec2 wp, out float sculptOut) {
  vec4 s = sampleSculpt(wp);
  sculptOut = (s.r - 0.5) * 2.0 * uSculptScale;
  float baseH = htBaseHeight(wp, uCorridorX);
  // Subtle living breathing harmonic ripple on peaks
  float breathe = sin(wp.x * 0.08 + uTime * 0.9) * cos(wp.y * 0.07 - uTime * 0.6) * 0.12;
  return baseH + sculptOut + breathe;
}

void main() {
  vec3 pos = position;
  vec2 worldXZ = pos.xz + uSnapOffset;

  float sculptH;
  float h = totalHeight(worldXZ, sculptH);

  // Subtle horizon bowl curvature for massive planetary scale
  vec2 rel = worldXZ - uCamXZ;
  float d = length(rel);
  float curve = -0.00028 * d * d;

  vec3 displaced = vec3(worldXZ.x, h + curve, worldXZ.y);

  vec4 sc = sampleSculpt(worldXZ);
  vWorldPos = displaced;
  vHeight = h;
  vSculpt = sculptH;
  vHeatR = sc.g;
  vHeatB = sc.b;
  vFresh = sc.a;
  vDist = d;

  gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
}
`;

export const TERRAIN_FRAG = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uMapWorldSize;
uniform float uSculptScale;
uniform float uCorridorX;
uniform float uPulseRadius;
uniform float uPulseStrength;
uniform vec2 uPulseCenter;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uSpeed;
uniform sampler2D uSculptMap;
uniform vec3 uColorFog;
uniform vec3 uColorLow;
uniform vec3 uColorMid;
uniform vec3 uColorHigh;
uniform vec3 uColorCyan;
uniform vec3 uColorGold;

varying vec3 vWorldPos;
varying float vHeight;
varying float vSculpt;
varying float vHeatR;
varying float vHeatB;
varying float vFresh;
varying float vDist;

${NOISE_GLSL}

float sampleH(vec2 wp) {
  vec4 sc = texture2D(uSculptMap, wp / uMapWorldSize);
  float s = (sc.r - 0.5) * 2.0 * uSculptScale;
  return htBaseHeight(wp, uCorridorX) + s;
}

// Anti-aliased world-space grid line via screen-space derivatives
float gridLine(vec2 coord, float spacing, float width) {
  vec2 p = coord / spacing;
  vec2 g = abs(fract(p - 0.5) - 0.5) / max(fwidth(p), vec2(0.0001));
  float line = min(g.x, g.y);
  return 1.0 - smoothstep(0.0, width, line);
}

void main() {
  vec2 wp = vWorldPos.xz;

  // Compute crisp surface normal from combined procedural + sculpt heightfield
  float eps = 0.85;
  float hL = sampleH(wp - vec2(eps, 0.0));
  float hR = sampleH(wp + vec2(eps, 0.0));
  float hD = sampleH(wp - vec2(0.0, eps));
  float hU = sampleH(wp + vec2(0.0, eps));
  vec3 N = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  // Lighting: synthwave horizon sun backlight + subtle cyan sky fill
  float ndl = max(dot(N, L), 0.0);
  float spec = pow(max(dot(N, H), 0.0), 42.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

  // Height normalization for rich color ramp
  float hn = clamp((vHeight + 5.0) / 26.0, 0.0, 1.0);
  float slope = 1.0 - clamp(N.y, 0.0, 1.0);

  vec3 albedo = mix(uColorLow, vec3(0.09, 0.02, 0.24), smoothstep(0.0, 0.42, hn));
  albedo = mix(albedo, vec3(0.28, 0.04, 0.34), smoothstep(0.32, 0.72, hn));
  albedo = mix(albedo, vec3(0.55, 0.14, 0.44), smoothstep(0.68, 1.0, hn));

  // Sun specular rim & atmospheric sheen
  vec3 col = albedo * (0.65 + 0.75 * ndl)
           + uColorMid * spec * 0.85
           + mix(uColorCyan, uColorMid, hn) * fresnel * 0.65;

  // Dual-scale glowing wireframe grid
  float major = gridLine(wp, 4.0, 1.45);
  float minor = gridLine(wp, 1.0, 1.15) * (1.0 - smoothstep(28.0, 95.0, vDist));
  float ridgeGlow = smoothstep(0.38, 0.92, hn + slope * 0.35);

  vec3 majorColor = mix(uColorMid, uColorHigh, ridgeGlow * 0.65);
  vec3 minorColor = mix(uColorCyan * 0.72, uColorMid * 0.9, hn);

  col += majorColor * major * (0.85 + 0.7 * ridgeGlow);
  col += minorColor * minor * (0.16 + 0.16 * clamp(uSpeed * 0.02, 0.0, 1.0));

  // Topographic holographic contour bands
  float contourFreq = 0.65;
  float cVal = abs(fract(vHeight * contourFreq - 0.5) - 0.5) / max(fwidth(vHeight * contourFreq), 0.001);
  float contour = (1.0 - smoothstep(0.0, 1.35, cVal)) * smoothstep(0.08, 0.65, hn + abs(vSculpt) * 0.08);
  float contourPulse = 0.55 + 0.45 * sin(vHeight * 0.7 - uTime * 2.2);
  col += mix(uColorCyan, uColorGold, hn) * contour * 0.42 * contourPulse;

  // Sculpted elevation persistence styling
  float raiseAmt = clamp(vSculpt / 6.0, 0.0, 1.0);
  float digAmt = clamp(-vSculpt / 5.5, 0.0, 1.0);
  col += mix(uColorMid, uColorGold, raiseAmt) * raiseAmt * 0.55;
  col += mix(uColorCyan, vec3(0.25, 0.0, 0.95), digAmt * 0.45) * digAmt * 0.65;

  // Fresh incandescent sculpt glow energy
  float ripple = 0.5 + 0.5 * sin(vDist * 1.4 - uTime * 8.0);
  col += mix(uColorMid, vec3(1.0, 0.92, 0.75), vHeatR * 0.65) * vHeatR * (1.25 + 0.4 * ripple);
  col += mix(uColorCyan, vec3(0.75, 1.0, 1.0), vHeatB * 0.55) * vHeatB * (1.35 + 0.4 * ripple);

  // Sweeping LIDAR pulse scan wave across terrain
  float pd = length(wp - uPulseCenter);
  float wave = exp(-pow((pd - uPulseRadius) * 0.24, 2.0)) * uPulseStrength;
  float waveLead = exp(-pow((pd - uPulseRadius - 1.2) * 0.85, 2.0)) * uPulseStrength;
  col += (uColorCyan * wave * 1.1 + vec3(1.0, 0.95, 1.0) * waveLead * 0.85) * (0.4 + 0.8 * major);

  // Subtle ambient forward horizon scanline shimmer
  float scanZ = sin(wp.y * 0.35 + uTime * 4.0) * 0.5 + 0.5;
  col += uColorMid * pow(scanZ, 24.0) * 0.06 * smoothstep(10.0, 80.0, vDist);

  // Exponential distance fog blended into luminous synthwave horizon
  float fogFactor = 1.0 - exp(-pow(vDist * 0.0086, 2.15));
  // Sunlit horizon glow tint behind the peaks
  float sunAlign = pow(max(dot(normalize(vWorldPos - uCamPos), normalize(uSunDir)), 0.0), 5.0);
  vec3 horizonFog = mix(uColorFog, vec3(0.68, 0.14, 0.46), sunAlign * 0.75);
  col = mix(col, horizonFog, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(col, 1.0);
}
`;

// ── Terrain Peak Holographic Point Lattice ───────────────────────────────────
export const PEAK_POINTS_VERT = /* glsl */ `
attribute float aSeed;
uniform float uTime;
uniform float uMapWorldSize;
uniform float uSculptScale;
uniform float uCorridorX;
uniform vec2 uSnapOffset;
uniform vec2 uCamXZ;
uniform sampler2D uSculptMap;

varying float vAlpha;
varying float vMix;
varying float vHeat;

${NOISE_GLSL}

void main() {
  vec2 worldXZ = position.xz + uSnapOffset;
  vec4 sc = texture2D(uSculptMap, worldXZ / uMapWorldSize);
  float sculptH = (sc.r - 0.5) * 2.0 * uSculptScale;
  float h = htBaseHeight(worldXZ, uCorridorX) + sculptH;

  vec2 rel = worldXZ - uCamXZ;
  float d = length(rel);
  float curve = -0.00028 * d * d;
  float bob = sin(uTime * 2.4 + aSeed * 18.0) * 0.25;

  vec3 pos = vec3(worldXZ.x, h + curve + 0.55 + bob, worldXZ.y);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  float energy = sc.g + sc.b;
  float peakVis = smoothstep(2.5, 13.0, h) + energy * 1.4;
  float fade = (1.0 - smoothstep(65.0, 145.0, d)) * smoothstep(3.0, 12.0, d);
  vAlpha = clamp(peakVis * fade * (0.45 + 0.55 * sin(uTime * 1.8 + aSeed * 40.0)), 0.0, 1.0);
  vMix = clamp((h - 2.0) / 18.0, 0.0, 1.0);
  vHeat = clamp(sc.g - sc.b, -1.0, 1.0);

  gl_PointSize = clamp((18.0 + energy * 32.0 + vMix * 16.0) / max(-mv.z, 1.0), 1.0, 11.0);
}
`;

export const PEAK_POINTS_FRAG = /* glsl */ `
precision highp float;
varying float vAlpha;
varying float vMix;
varying float vHeat;

void main() {
  if (vAlpha < 0.02) discard;
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c);
  if (r > 0.5) discard;
  float glow = pow(1.0 - r * 2.0, 2.4);

  vec3 col = mix(vec3(0.22, 0.96, 1.0), vec3(1.0, 0.24, 0.65), vMix);
  if (vHeat > 0.08) col = mix(col, vec3(1.0, 0.88, 0.55), vHeat * 0.85);
  if (vHeat < -0.08) col = mix(col, vec3(0.35, 1.0, 1.0), -vHeat * 0.85);

  gl_FragColor = vec4(col * (1.2 + glow), glow * vAlpha);
}
`;

// ── Synthwave Sky Dome Shader ────────────────────────────────────────────────
export const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const SKY_FRAG = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uSunDir;
varying vec3 vDir;

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x),
    mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec3 dir = normalize(vDir);
  float elev = clamp(dir.y, 0.0, 1.0);

  vec3 zenith = vec3(0.02, 0.008, 0.075);
  vec3 midSky = vec3(0.11, 0.022, 0.24);
  vec3 horizon = vec3(0.36, 0.055, 0.28);

  vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.28, elev));
  col = mix(col, zenith, smoothstep(0.18, 0.72, elev));

  // Subtle synthwave atmospheric aurora ribbons across the upper sky
  float auUVx = atan(dir.x, -dir.z) * 1.4;
  float n1 = noise2(vec2(auUVx * 1.6 + uTime * 0.03, elev * 4.5));
  float n2 = noise2(vec2(auUVx * 2.8 - uTime * 0.04, elev * 6.5 + 3.2));
  float ribbon = pow(smoothstep(0.42, 0.92, n1 * n2 * 1.85), 2.0);
  ribbon *= smoothstep(0.05, 0.26, elev) * (1.0 - smoothstep(0.58, 0.9, elev));
  vec3 auroraCol = mix(vec3(1.0, 0.24, 0.65), vec3(0.22, 0.96, 1.0), sin(auUVx + uTime * 0.15) * 0.5 + 0.5);
  col += auroraCol * ribbon * 0.28;

  // Sun corona & horizontal horizon band
  vec3 sdir = normalize(uSunDir);
  float sunCos = max(dot(dir, sdir), 0.0);
  float corona = pow(sunCos, 16.0) * 0.45 + pow(sunCos, 4.0) * 0.22;
  vec3 coronaCol = mix(vec3(1.0, 0.24, 0.65), vec3(1.0, 0.65, 0.25), pow(sunCos, 12.0));
  col += coronaCol * corona;

  // Bright magenta horizon line glow
  float hBand = exp(-abs(dir.y - 0.015) * 14.0);
  col += vec3(0.95, 0.20, 0.58) * hBand * (0.28 + 0.35 * pow(sunCos, 2.0));

  // Distant subtle horizon stars
  if (dir.y > 0.04) {
    vec2 sp = vec2(atan(dir.x, -dir.z) * 48.0, dir.y * 92.0);
    vec2 cell = floor(sp);
    vec2 f = fract(sp) - 0.5;
    float rnd = hash2(cell);
    if (rnd > 0.985) {
      float twinkle = 0.55 + 0.45 * sin(uTime * (2.0 + rnd * 5.0) + rnd * 100.0);
      float s = smoothstep(0.18, 0.02, length(f)) * twinkle * smoothstep(0.04, 0.24, elev);
      col += mix(vec3(0.65, 0.92, 1.0), vec3(1.0, 0.68, 0.92), fract(rnd * 17.3)) * s * 0.9;
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

// ── Iconic Retro Synthwave Sun with Scanline Cutouts ─────────────────────────
export const SUN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const SUN_FRAG = /* glsl */ `
precision highp float;
uniform float uTime;
varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);

  // Outer radiant corona glow
  float halo = exp(-max(r - 0.46, 0.0) * 5.5) * 0.62;
  vec3 haloCol = mix(vec3(1.0, 0.22, 0.62), vec3(1.0, 0.58, 0.20), smoothstep(0.95, 0.42, r));

  // Crisp solar disc
  float disc = 1.0 - smoothstep(0.49, 0.506, r);
  float vy = clamp((p.y + 0.5) / 1.0, 0.0, 1.0);

  vec3 cBot = vec3(1.0, 0.14, 0.58);
  vec3 cMid = vec3(1.0, 0.44, 0.36);
  vec3 cTop = vec3(1.0, 0.90, 0.52);
  vec3 sunCol = mix(cBot, cMid, smoothstep(0.0, 0.48, vy));
  sunCol = mix(sunCol, cTop, smoothstep(0.45, 0.95, vy));

  // Animated classic horizontal retro scanline gaps across the lower half
  float cutZone = smoothstep(0.56, 0.14, vy);
  float freq = mix(11.0, 21.0, 1.0 - vy);
  float wave = fract(vy * freq + uTime * 0.32);
  float gapWidth = mix(0.06, 0.52, cutZone);
  float scanMask = smoothstep(gapWidth, gapWidth + 0.07, wave);
  float discAlpha = disc * mix(1.0, scanMask, cutZone);

  // Subtle holographic CRT inner flicker
  float shimmer = 0.96 + 0.04 * sin(vUv.y * 140.0 - uTime * 6.0);
  sunCol *= shimmer * 1.48;

  // Soft bright rim around the top arc
  float rim = smoothstep(0.43, 0.495, r) * disc * smoothstep(0.3, 0.9, vy);
  sunCol += vec3(1.0, 0.95, 0.85) * rim * 0.55;

  vec3 outCol = haloCol * halo + sunCol * discAlpha;
  float alpha = clamp(halo * 0.85 + discAlpha, 0.0, 1.0);
  if (alpha < 0.01) discard;

  gl_FragColor = vec4(outCol, alpha);
}
`;

// ── Floating Data Glyph Particle Shader ──────────────────────────────────────
export const GLYPH_VERT = /* glsl */ `
attribute float aGlyph;
attribute float aPhase;
attribute float aScale;
attribute vec3 aColor;

uniform float uTime;
uniform vec3 uCamPos;
uniform float uSpeed;
uniform vec2 uAtlasGrid;

varying float vGlyph;
varying float vAlpha;
varying vec3 vColor;
varying float vRot;

void main() {
  // Infinite wrapping 3D volume around the camera position
  vec3 boxSize = vec3(135.0, 38.0, 135.0);
  vec3 rel = mod(position - uCamPos + boxSize * 0.5, boxSize) - boxSize * 0.5;
  // Gentle thermal upward drift + sinusoidal sway
  rel.y = mod(rel.y + uTime * (0.85 + aScale * 0.5) + boxSize.y * 0.5, boxSize.y) - boxSize.y * 0.5;
  rel.x += sin(uTime * 0.5 + aPhase) * 1.8;

  vec3 worldPos = uCamPos + rel;
  worldPos.y = max(worldPos.y, 1.5);

  vec4 mv = modelViewMatrix * vec4(worldPos, 1.0);
  gl_Position = projectionMatrix * mv;

  float d = length(rel);
  float distFade = (1.0 - smoothstep(38.0, 68.0, d)) * smoothstep(4.5, 11.0, d);
  float twinkle = 0.5 + 0.5 * sin(uTime * (1.2 + aScale) + aPhase * 7.0);
  vAlpha = distFade * (0.35 + 0.65 * twinkle);
  vGlyph = aGlyph;
  vColor = aColor;
  vRot = aPhase + uTime * 0.22 * (mod(aGlyph, 2.0) * 2.0 - 1.0);

  gl_PointSize = clamp((58.0 + aScale * 52.0 + uSpeed * 0.4) / max(-mv.z, 1.0), 4.0, 32.0);
}
`;

export const GLYPH_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas;
uniform vec2 uAtlasGrid;

varying float vGlyph;
varying float vAlpha;
varying vec3 vColor;
varying float vRot;

void main() {
  if (vAlpha < 0.02) discard;

  vec2 uv = gl_PointCoord - 0.5;
  float s = sin(vRot), c = cos(vRot);
  uv = mat2(c, -s, s, c) * uv + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;

  float idx = floor(vGlyph);
  float col = mod(idx, uAtlasGrid.x);
  float row = floor(idx / uAtlasGrid.x);
  vec2 atlasUv = (vec2(col, uAtlasGrid.y - 1.0 - row) + uv) / uAtlasGrid;

  vec4 tex = texture2D(uAtlas, atlasUv);
  if (tex.a < 0.05) discard;

  gl_FragColor = vec4(vColor * 1.45, tex.a * vAlpha * 0.85);
}
`;

// ── Synthwave Cinematic Finishing ShaderPass ─────────────────────────────────
export const SYNTH_POST_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAberration: { value: 0.0018 },
    uScanline: { value: 0.045 },
    uResolution: { value: null }, // set in main.js
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAberration;
    uniform float uScanline;
    uniform vec2 uResolution;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float r2 = dot(centered, centered);
      vec2 offset = centered * (uAberration * (0.4 + r2 * 4.5));

      float cr = texture2D(tDiffuse, vUv + offset).r;
      float cg = texture2D(tDiffuse, vUv).g;
      float cb = texture2D(tDiffuse, vUv - offset).b;
      vec3 col = vec3(cr, cg, cb);

      // Subtle holographic scanlines
      float scan = sin(vUv.y * uResolution.y * 1.35 + uTime * 2.0) * 0.5 + 0.5;
      col *= 1.0 - uScanline * scan;

      // Delicate film grain
      float grain = (rand(vUv * 512.0 + fract(uTime) * 37.0) - 0.5) * 0.022;
      col += grain;

      // Cinematic vignette deepening corners
      float vig = 1.0 - smoothstep(0.38, 1.05, r2 * 2.25);
      col *= mix(0.68, 1.02, vig);

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};
