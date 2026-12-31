// ─────────────────────────────────────────────────────────────────────────────
//  terrainMath.js — Exact JS mirror of NOISE_GLSL + lightweight sculpt height mirror
//  Used for zero-stall 3D raymarching of hand cursors onto sculpted mountains/valleys.
// ─────────────────────────────────────────────────────────────────────────────

const fract = (x) => x - Math.floor(x);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function hash21(px, py) {
  let x = fract(px * 123.34);
  let y = fract(py * 456.21);
  const d = x * (x + 45.32) + y * (y + 45.32);
  x += d;
  y += d;
  return fract(x * y);
}

function noise2(px, py) {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash21(ix, iy);
  const b = hash21(ix + 1, iy);
  const c = hash21(ix, iy + 1);
  const d = hash21(ix + 1, iy + 1);
  return mix(mix(a, b, ux), mix(c, d, ux), uy);
}

function fbm(px, py) {
  let v = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 5; i++) {
    v += a * noise2(x, y);
    const nx = (0.8 * x + 0.6 * y) * 2.03 + 17.1;
    const ny = (-0.6 * x + 0.8 * y) * 2.03 + 31.7;
    x = nx;
    y = ny;
    a *= 0.5;
  }
  return v;
}

function ridgeFbm(px, py) {
  let v = 0;
  let a = 0.52;
  let x = px;
  let y = py;
  for (let i = 0; i < 4; i++) {
    const n = 1 - Math.abs(noise2(x, y) * 2 - 1);
    v += a * n * n;
    const nx = (0.8 * x + 0.6 * y) * 2.12 + 11.3;
    const ny = (-0.6 * x + 0.8 * y) * 2.12 + 27.9;
    x = nx;
    y = ny;
    a *= 0.48;
  }
  return v;
}

export function corridorCenterX(wz) {
  return Math.sin(wz * 0.013) * 14.0 + Math.cos(wz * 0.0055) * 9.0;
}

export function baseTerrainHeight(wx, wz, centerX = 0) {
  const corridor = centerX + corridorCenterX(wz);
  const distFromCenter = Math.abs(wx - corridor);
  const valleyMask = smoothstep(8.0, 56.0, distFromCenter);
  const ridge = ridgeFbm(wx * 0.024, wz * 0.024);
  const macro = fbm(wx * 0.011 + 3.4, wz * 0.011 - 7.2);
  const detail = fbm(wx * 0.068, wz * 0.068) * 1.4;
  const hills = macro * 3.8 + detail * 0.65;
  const peaks = ridge * (13.0 + macro * 18.0) * (0.14 + valleyMask * 1.25);
  return peaks + hills * (0.28 + valleyMask * 0.85) - 2.6;
}

/** Coarse CPU mirror of the GPU sculpt heightmap for instant ray-surface snapping. */
export class SculptMirror {
  constructor(mapWorldSize, sculptScale, res = 64) {
    this.mapWorldSize = mapWorldSize;
    this.sculptScale = sculptScale;
    this.res = res;
    this.grid = new Float32Array(res * res);
    this.grid.fill(0.5);
  }

  reset() {
    this.grid.fill(0.5);
  }

  sample(wx, wz) {
    const u = fract(wx / this.mapWorldSize);
    const v = fract(wz / this.mapWorldSize);
    const x = Math.floor(u * this.res) % this.res;
    const y = Math.floor(v * this.res) % this.res;
    return (this.grid[y * this.res + x] - 0.5) * 2.0 * this.sculptScale;
  }

  stamp(wx, wz, radiusWorld, strength, dt) {
    if (radiusWorld <= 0.01 || Math.abs(strength) <= 0.001) return;
    const r = this.res;
    const u0 = fract(wx / this.mapWorldSize);
    const v0 = fract(wz / this.mapWorldSize);
    const radUV = radiusWorld / this.mapWorldSize;
    const radCells = Math.ceil(radUV * r);
    const cx = Math.floor(u0 * r);
    const cy = Math.floor(v0 * r);
    for (let dy = -radCells; dy <= radCells; dy++) {
      const iy = (cy + dy + r) % r;
      const dv = dy / r;
      for (let dx = -radCells; dx <= radCells; dx++) {
        const ix = (cx + dx + r) % r;
        const du = dx / r;
        const d = Math.hypot(du, dv);
        if (d < radUV) {
          const q = d / radUV;
          const falloff = Math.exp(-q * q * 3.8) * (1 - smoothstep(0.75, 1.0, q));
          const idx = iy * r + ix;
          this.grid[idx] = clamp(this.grid[idx] + strength * falloff * dt * 0.42, 0.02, 0.98);
        }
      }
    }
  }

  /** Fast terrain height query matching the GPU vertex shader (including horizon curve). */
  heightAt(wx, wz, camX, camZ) {
    const base = baseTerrainHeight(wx, wz, 0);
    const sc = this.sample(wx, wz);
    const dx = wx - camX;
    const dz = wz - camZ;
    const curve = -0.00028 * (dx * dx + dz * dz);
    return base + sc + curve;
  }
}
