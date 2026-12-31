// ─────────────────────────────────────────────────────────────────────────────
//  Holo Terrain — Flagship Hand-Tracked Synthwave Procedural Terrain Flyover
//  MediaPipe Hand Tracking + Three.js WebGL2 + GPU Ping-Pong Sculpt Heightmap
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { HandTracker, screenToWorld, damp, lerp } from './core/hand.js';
import { createUI } from './core/ui.js';
import {
  SCULPT_VERT,
  SCULPT_FRAG,
  TERRAIN_VERT,
  TERRAIN_FRAG,
  PEAK_POINTS_VERT,
  PEAK_POINTS_FRAG,
  SKY_VERT,
  SKY_FRAG,
  SUN_VERT,
  SUN_FRAG,
  GLYPH_VERT,
  GLYPH_FRAG,
  SYNTH_POST_SHADER,
} from './src/shaders.js';
import { createGlyphAtlas, GLYPH_COLS, GLYPH_ROWS } from './src/glyphAtlas.js';
import { SculptMirror, corridorCenterX } from './src/terrainMath.js';
import { HandReticle, SculptBursts } from './src/handReticle.js';

// ── Constants ────────────────────────────────────────────────────────────────
const MAP_WORLD_SIZE = 192.0;    // Repeating world size of sculpted heightmap torus
const SCULPT_SCALE = 15.0;       // Max vertical raise/dig amplitude in world units
const TERRAIN_SIZE = 280.0;      // World span of infinite snapping terrain mesh
const TERRAIN_SEGS = 220;        // Subdivisions (~96k tris — crisp ridges at 60fps)
const GRID_SNAP = TERRAIN_SIZE / TERRAIN_SEGS;
const SCULPT_RES = 256;          // GPU ping-pong sculpt heightmap resolution
const GLYPH_COUNT = 1500;        // Floating holographic data glyph particles
const PEAK_NODE_COUNT = 3600;    // Subtle surface LIDAR data nodes

// ── UI & Hand Tracker ────────────────────────────────────────────────────────
const ui = createUI({
  title: 'Holo Terrain',
  subtitle: 'Procedural Synthwave Flyover · Sculpt with Hands',
  accent: '#ff3ea5',
  gestures: [
    ['POINT / 1', 'Raise glowing mountain peak'],
    ['FIST / RMB', 'Dig electric valley trench'],
    ['PINCH / LMB', 'Drag to steer & warp speed'],
    ['OPEN PALM', 'Height sets flight altitude'],
    ['HAND ROLL', 'Bank camera into turns'],
    ['C / R', 'LIDAR scan · Reset sculpt'],
  ],
});

// Sleek optional quick-control pills at bottom center (mouse & touch convenience)
const actionBar = document.createElement('div');
actionBar.className = 'ht-controls glass';
actionBar.innerHTML = `
  <button class="ht-btn" data-act="raise" title="Toggle raise brush (1 / Shift)">Raise</button>
  <button class="ht-btn cyan" data-act="dig" title="Toggle dig brush (F / Right-click)">Dig</button>
  <button class="ht-btn" data-act="scan" title="Trigger LIDAR scan wave (C)">Scan</button>
  <button class="ht-btn" data-act="cruise" title="Pause / Resume cruise (Space)">Pause</button>
  <button class="ht-btn" data-act="reset" title="Flatten sculpted terrain (R)">Reset</button>
`;
document.body.appendChild(actionBar);

const tracker = new HandTracker({ numHands: 2, onStatus: ui.status });
tracker.start();

// ── Renderer & Scene ─────────────────────────────────────────────────────────
const canvas = document.getElementById('webgl');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.4, 900);
camera.rotation.order = 'YXZ';

// ── Post-Processing Pipeline ─────────────────────────────────────────────────
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.68,  // strength
  0.48,  // radius
  0.40   // threshold
);
composer.addPass(bloomPass);

const synthPass = new ShaderPass(SYNTH_POST_SHADER);
synthPass.uniforms.uResolution.value = new THREE.Vector2(window.innerWidth, window.innerHeight);
composer.addPass(synthPass);

composer.addPass(new OutputPass());

// ── GPU Ping-Pong Sculpt Heightmap ───────────────────────────────────────────
const hasFloatRT =
  renderer.capabilities.isWebGL2 && !!renderer.extensions.get('EXT_color_buffer_float');
const hasHalfFloatRT = renderer.capabilities.isWebGL2
  ? hasFloatRT || !!renderer.extensions.get('EXT_color_buffer_half_float')
  : !!renderer.extensions.get('OES_texture_half_float');
const rtType = hasHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;

const rtOptions = {
  type: rtType,
  format: THREE.RGBAFormat,
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  wrapS: THREE.RepeatWrapping,
  wrapT: THREE.RepeatWrapping,
  depthBuffer: false,
  stencilBuffer: false,
  generateMipmaps: false,
};

let sculptRead = new THREE.WebGLRenderTarget(SCULPT_RES, SCULPT_RES, rtOptions);
let sculptWrite = new THREE.WebGLRenderTarget(SCULPT_RES, SCULPT_RES, rtOptions);
const sculptMirror = new SculptMirror(MAP_WORLD_SIZE, SCULPT_SCALE, 64);

const sculptScene = new THREE.Scene();
const sculptCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const sculptMat = new THREE.ShaderMaterial({
  vertexShader: SCULPT_VERT,
  fragmentShader: SCULPT_FRAG,
  depthTest: false,
  depthWrite: false,
  uniforms: {
    uPrev: { value: sculptRead.texture },
    uDt: { value: 0.016 },
    uTime: { value: 0 },
    uMapWorldSize: { value: MAP_WORLD_SIZE },
    uCamXZ: { value: new THREE.Vector2(0, 0) },
    uDeltaUV: { value: new THREE.Vector2(0, 0) },
    uReset: { value: 1.0 },
    uBrush0: { value: new THREE.Vector4(0, 0, 0, 0) },
    uBrush1: { value: new THREE.Vector4(0, 0, 0, 0) },
    uAutoBrush: { value: new THREE.Vector4(0, 0, 0, 0) },
  },
});
sculptScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sculptMat));

function runSculptPass(resetFlag = 0.0) {
  sculptMat.uniforms.uPrev.value = sculptRead.texture;
  sculptMat.uniforms.uReset.value = resetFlag;
  renderer.setRenderTarget(sculptWrite);
  renderer.render(sculptScene, sculptCam);
  renderer.setRenderTarget(null);
  const tmp = sculptRead;
  sculptRead = sculptWrite;
  sculptWrite = tmp;
}

// Clear BOTH ping-pong buffers to neutral 0.5 height immediately
runSculptPass(1.0);
runSculptPass(1.0);

// ── Sky Dome & Retro Synthwave Sun ───────────────────────────────────────────
const sunDir = new THREE.Vector3(0, 0.09, -1).normalize();

const skyMat = new THREE.ShaderMaterial({
  vertexShader: SKY_VERT,
  fragmentShader: SKY_FRAG,
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uSunDir: { value: sunDir.clone() },
  },
});
const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(520, 40, 24), skyMat);
scene.add(skyMesh);

const sunMat = new THREE.ShaderMaterial({
  vertexShader: SUN_VERT,
  fragmentShader: SUN_FRAG,
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
  },
});
const sunMesh = new THREE.Mesh(new THREE.PlaneGeometry(176, 176), sunMat);
sunMesh.frustumCulled = false;
scene.add(sunMesh);

// ── Infinite Procedural Holographic Terrain ──────────────────────────────────
const terrainGeo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
terrainGeo.rotateX(-Math.PI / 2);

const terrainUniforms = {
  uTime: { value: 0 },
  uMapWorldSize: { value: MAP_WORLD_SIZE },
  uSculptScale: { value: SCULPT_SCALE },
  uCorridorX: { value: 0.0 },
  uSnapOffset: { value: new THREE.Vector2(0, 0) },
  uCamXZ: { value: new THREE.Vector2(0, 0) },
  uCamPos: { value: new THREE.Vector3(0, 14, 0) },
  uSunDir: { value: sunDir.clone() },
  uSpeed: { value: 18 },
  uPulseRadius: { value: 0 },
  uPulseStrength: { value: 0 },
  uPulseCenter: { value: new THREE.Vector2(0, 0) },
  uSculptMap: { value: sculptRead.texture },
  uColorFog: { value: new THREE.Color('#1a062e') },
  uColorLow: { value: new THREE.Color('#060214') },
  uColorMid: { value: new THREE.Color('#ff3ea5') },
  uColorHigh: { value: new THREE.Color('#ffb8e2') },
  uColorCyan: { value: new THREE.Color('#38f6ff') },
  uColorGold: { value: new THREE.Color('#ffe08a') },
};

const terrainMat = new THREE.ShaderMaterial({
  vertexShader: TERRAIN_VERT,
  fragmentShader: TERRAIN_FRAG,
  uniforms: terrainUniforms,
  side: THREE.FrontSide,
});
const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
terrainMesh.frustumCulled = false;
scene.add(terrainMesh);

// ── Surface Peak LIDAR Data Nodes ────────────────────────────────────────────
const peakPos = new Float32Array(PEAK_NODE_COUNT * 3);
const peakSeed = new Float32Array(PEAK_NODE_COUNT);
for (let i = 0; i < PEAK_NODE_COUNT; i++) {
  peakPos[i * 3] = (Math.random() - 0.5) * TERRAIN_SIZE * 0.92;
  peakPos[i * 3 + 1] = 0;
  peakPos[i * 3 + 2] = (Math.random() - 0.5) * TERRAIN_SIZE * 0.92;
  peakSeed[i] = Math.random();
}
const peakGeo = new THREE.BufferGeometry();
peakGeo.setAttribute('position', new THREE.BufferAttribute(peakPos, 3));
peakGeo.setAttribute('aSeed', new THREE.BufferAttribute(peakSeed, 1));

const peakMat = new THREE.ShaderMaterial({
  vertexShader: PEAK_POINTS_VERT,
  fragmentShader: PEAK_POINTS_FRAG,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uTime: { value: 0 },
    uMapWorldSize: { value: MAP_WORLD_SIZE },
    uSculptScale: { value: SCULPT_SCALE },
    uCorridorX: { value: 0.0 },
    uSnapOffset: { value: new THREE.Vector2(0, 0) },
    uCamXZ: { value: new THREE.Vector2(0, 0) },
    uSculptMap: { value: sculptRead.texture },
  },
});
const peakPoints = new THREE.Points(peakGeo, peakMat);
peakPoints.frustumCulled = false;
scene.add(peakPoints);

// ── Floating Data Glyph Particles ────────────────────────────────────────────
const glyphAtlas = createGlyphAtlas();
const glyphPos = new Float32Array(GLYPH_COUNT * 3);
const glyphIdx = new Float32Array(GLYPH_COUNT);
const glyphPhase = new Float32Array(GLYPH_COUNT);
const glyphScale = new Float32Array(GLYPH_COUNT);
const glyphCol = new Float32Array(GLYPH_COUNT * 3);

const palette = [
  new THREE.Color('#ff3ea5'),
  new THREE.Color('#38f6ff'),
  new THREE.Color('#ffe08a'),
  new THREE.Color('#b07cff'),
];
for (let i = 0; i < GLYPH_COUNT; i++) {
  glyphPos[i * 3] = (Math.random() - 0.5) * 135;
  glyphPos[i * 3 + 1] = Math.random() * 38;
  glyphPos[i * 3 + 2] = (Math.random() - 0.5) * 135;
  glyphIdx[i] = Math.floor(Math.random() * GLYPH_COLS * GLYPH_ROWS);
  glyphPhase[i] = Math.random() * Math.PI * 2;
  glyphScale[i] = 0.5 + Math.random() * 1.1;
  const c = palette[Math.floor(Math.random() * palette.length)];
  glyphCol[i * 3] = c.r;
  glyphCol[i * 3 + 1] = c.g;
  glyphCol[i * 3 + 2] = c.b;
}

const glyphGeo = new THREE.BufferGeometry();
glyphGeo.setAttribute('position', new THREE.BufferAttribute(glyphPos, 3));
glyphGeo.setAttribute('aGlyph', new THREE.BufferAttribute(glyphIdx, 1));
glyphGeo.setAttribute('aPhase', new THREE.BufferAttribute(glyphPhase, 1));
glyphGeo.setAttribute('aScale', new THREE.BufferAttribute(glyphScale, 1));
glyphGeo.setAttribute('aColor', new THREE.BufferAttribute(glyphCol, 3));

const glyphMat = new THREE.ShaderMaterial({
  vertexShader: GLYPH_VERT,
  fragmentShader: GLYPH_FRAG,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uAtlas: { value: glyphAtlas },
    uAtlasGrid: { value: new THREE.Vector2(GLYPH_COLS, GLYPH_ROWS) },
    uTime: { value: 0 },
    uCamPos: { value: new THREE.Vector3(0, 12, 0) },
    uSpeed: { value: 18 },
  },
});
const glyphPoints = new THREE.Points(glyphGeo, glyphMat);
glyphPoints.frustumCulled = false;
scene.add(glyphPoints);

// ── 3D Hand Reticles & Sculpt Particle Bursts ────────────────────────────────
const reticles = [new HandReticle(scene), new HandReticle(scene)];
const bursts = new SculptBursts(scene, 260);

// ── Flight, Interaction & Input State ────────────────────────────────────────
const state = {
  camX: corridorCenterX(0),
  camZ: 0,
  camY: 16.0,
  yaw: 0.0,
  targetYaw: 0.0,
  yawVel: 0.0,
  pitch: -0.14,
  roll: 0.0,
  targetRoll: 0.0,
  speed: 20.0,
  targetSpeed: 20.0,
  altitude: 15.0,
  targetAltitude: 15.0,
  paused: false,
  shiftDown: false,
  uiMode: null, // null | 'raise' | 'dig'
  pulseRadius: 0,
  pulseStrength: 0,
  pulseCenterX: 0,
  pulseCenterZ: 0,
  nextAutoPulse: 2.2,
  sculptEvents: 0,
  // Pinch drag steering anchor
  pinchActive: false,
  pinchAnchorX: 0.5,
  pinchAnchorY: 0.5,
  pinchBaseYaw: 0,
  pinchBaseSpeed: 20,
  // Wheel altitude boost
  wheelOffset: 0,
  // Track previous camera position
  prevCamX: corridorCenterX(0),
  prevCamZ: 0,
  resetFlash: 0,
};

function triggerScanPulse(cx = state.camX, cz = state.camZ, strength = 1.0) {
  state.pulseCenterX = cx;
  state.pulseCenterZ = cz;
  state.pulseRadius = 1.0;
  state.pulseStrength = strength;
}

function resetTerrain() {
  sculptMirror.reset();
  runSculptPass(1.0);
  runSculptPass(1.0);
  triggerScanPulse(state.camX, state.camZ, 1.4);
  state.resetFlash = 0.6;
}

function syncActionButtons() {
  const btns = actionBar.querySelectorAll('.ht-btn');
  btns.forEach((b) => {
    const act = b.dataset.act;
    if (act === 'raise') b.classList.toggle('active', state.uiMode === 'raise');
    if (act === 'dig') b.classList.toggle('active', state.uiMode === 'dig');
    if (act === 'cruise') {
      b.classList.toggle('active', state.paused);
      b.textContent = state.paused ? 'Resume' : 'Pause';
    }
  });
}

actionBar.addEventListener('click', (e) => {
  const btn = e.target.closest('.ht-btn');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'raise') state.uiMode = state.uiMode === 'raise' ? null : 'raise';
  if (act === 'dig') state.uiMode = state.uiMode === 'dig' ? null : 'dig';
  if (act === 'scan') triggerScanPulse();
  if (act === 'cruise') state.paused = !state.paused;
  if (act === 'reset') resetTerrain();
  syncActionButtons();
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') state.shiftDown = true;
  if (e.repeat) return;
  if (e.code === 'KeyR') resetTerrain();
  if (e.code === 'KeyC') triggerScanPulse();
  if (e.code === 'Space') {
    state.paused = !state.paused;
    syncActionButtons();
  }
  if (e.code === 'Digit1') {
    state.uiMode = state.uiMode === 'raise' ? null : 'raise';
    syncActionButtons();
  }
  if (e.code === 'KeyF') {
    state.uiMode = 'dig';
    syncActionButtons();
  }
  if (e.code === 'KeyO') {
    state.uiMode = null;
    syncActionButtons();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') state.shiftDown = false;
  if (e.code === 'KeyF' && state.uiMode === 'dig') {
    state.uiMode = null;
    syncActionButtons();
  }
});

window.addEventListener(
  'wheel',
  (e) => {
    state.wheelOffset = Math.max(-7, Math.min(26, state.wheelOffset + e.deltaY * 0.015));
  },
  { passive: true }
);

// ── Ray-March Screen Point onto Displaced Terrain Surface ────────────────────
const _rayUnproj = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rayP = new THREE.Vector3();

function raycastTerrain(nx, ny, out) {
  _rayUnproj.set(nx * 2 - 1, -(ny * 2 - 1), 0.5).unproject(camera);
  _rayDir.copy(_rayUnproj).sub(camera.position).normalize();

  let prevT = 4.0;
  const maxT = 148.0;
  const steps = 28;
  const stepSize = (maxT - prevT) / steps;

  for (let i = 1; i <= steps; i++) {
    const t = prevT + stepSize;
    _rayP.copy(camera.position).addScaledVector(_rayDir, t);
    const h = sculptMirror.heightAt(_rayP.x, _rayP.z, state.camX, state.camZ);
    const diff = _rayP.y - h;
    if (diff <= 0) {
      // Binary refinement for silky exact surface placement
      let lo = prevT;
      let hi = t;
      for (let b = 0; b < 5; b++) {
        const mid = (lo + hi) * 0.5;
        _rayP.copy(camera.position).addScaledVector(_rayDir, mid);
        const mh = sculptMirror.heightAt(_rayP.x, _rayP.z, state.camX, state.camZ);
        if (_rayP.y - mh > 0) lo = mid;
        else hi = mid;
      }
      const hitT = (lo + hi) * 0.5;
      out.copy(camera.position).addScaledVector(_rayDir, hitT);
      out.y = sculptMirror.heightAt(out.x, out.z, state.camX, state.camZ);
      return true;
    }
    prevT = t;
  }

  // Fallback when pointing above the horizon: project smoothly forward on ground plane
  if (_rayDir.y < -0.02) {
    const t = Math.min(125, (2.0 - camera.position.y) / _rayDir.y);
    out.copy(camera.position).addScaledVector(_rayDir, Math.max(20, t));
  } else {
    const fwdDist = 68.0;
    out.copy(camera.position).addScaledVector(_rayDir, fwdDist);
  }
  out.y = sculptMirror.heightAt(out.x, out.z, state.camX, state.camZ);
  return false;
}

const wrap01 = (v) => {
  const f = v - Math.floor(v);
  return f < 0 ? f + 1 : f;
};

// ── Resize Handler ───────────────────────────────────────────────────────────
function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.resolution.set(w, h);
  synthPass.uniforms.uResolution.value.set(w, h);
}
window.addEventListener('resize', onResize);

// ── Scratch Vectors ──────────────────────────────────────────────────────────
const _groundHits = [new THREE.Vector3(), new THREE.Vector3()];
const _orbPos = [new THREE.Vector3(), new THREE.Vector3()];
const _brushVecs = [new THREE.Vector4(), new THREE.Vector4()];
const _autoBrush = new THREE.Vector4();
const _sunPos = new THREE.Vector3();

// ── Main Render Loop ─────────────────────────────────────────────────────────
const clock = new THREE.Clock();
let elapsed = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 1 / 30);
  elapsed += dt;

  const hands = tracker.getHands();
  const hasHands = hands.length > 0;
  const isMouse = hands.length === 1 && hands[0].label === 'Mouse';

  // Reset per-frame brush uniforms
  _brushVecs[0].set(0, 0, 0, 0);
  _brushVecs[1].set(0, 0, 0, 0);
  _autoBrush.set(0, 0, 0, 0);

  // ── Gesture Parsing ────────────────────────────────────────────────────────
  let steerHand = null;
  let altHand = null;
  let rollHand = null;
  let activeModeLabel = 'ATTRACT';

  const reticleStates = [
    { visible: false, mode: 'alt', pinch: 0, strength: 0, radius: 10 },
    { visible: false, mode: 'alt', pinch: 0, strength: 0, radius: 10 },
  ];

  for (let i = 0; i < Math.min(hands.length, 2); i++) {
    const h = hands[i];
    let mode = 'alt';
    let strength = 0;
    let radius = 11.5;

    // Determine effective gesture (supports both real MediaPipe hands and mouse/keys)
    const wantRaise =
      h.point ||
      (isMouse && (state.shiftDown || state.uiMode === 'raise'));
    const wantDig = h.fist || (isMouse && state.uiMode === 'dig');
    const wantSteer = h.pinching;

    if (wantSteer) {
      mode = 'steer';
      steerHand = h;
      activeModeLabel = 'STEER';
    } else if (wantDig) {
      mode = 'dig';
      strength = -1.75;
      radius = 12.5 + h.depth * 4.5;
      activeModeLabel = 'DIG';
    } else if (wantRaise) {
      mode = 'raise';
      strength = 1.65;
      radius = 11.0 + h.depth * 4.5;
      activeModeLabel = 'RAISE';
    } else {
      mode = 'alt';
      altHand = h;
      if (activeModeLabel === 'ATTRACT') activeModeLabel = 'GLIDE';
    }

    if (!rollHand && !isMouse) rollHand = h;

    // Project pointer tip onto terrain
    const pt = mode === 'steer' ? h.pinchPoint : h.indexTip;
    raycastTerrain(pt.x, pt.y, _groundHits[i]);
    screenToWorld(THREE, camera, pt.x, pt.y, 12.5, _orbPos[i]);

    // Apply persistent sculpt brush to GPU & coarse CPU mirror
    if (mode === 'raise' || mode === 'dig') {
      const uvX = wrap01(_groundHits[i].x / MAP_WORLD_SIZE);
      const uvZ = wrap01(_groundHits[i].z / MAP_WORLD_SIZE);
      _brushVecs[i].set(uvX, uvZ, radius / MAP_WORLD_SIZE, strength);
      sculptMirror.stamp(_groundHits[i].x, _groundHits[i].z, radius, strength, dt);
      bursts.emit(_groundHits[i], mode, 2);
      state.sculptEvents++;
    }

    reticleStates[i] = {
      visible: true,
      mode,
      pinch: h.pinch,
      strength: Math.abs(strength) / 1.75,
      radius,
    };
  }

  // ── Flight Dynamics (Steering, Altitude, Banking & Attract Mode) ──────────
  if (steerHand) {
    const pp = steerHand.pinchPoint;
    if (!state.pinchActive || steerHand.pinchStart) {
      state.pinchActive = true;
      state.pinchAnchorX = pp.x;
      state.pinchAnchorY = pp.y;
      state.pinchBaseYaw = state.targetYaw;
      state.pinchBaseSpeed = state.targetSpeed;
    }
    const dx = pp.x - state.pinchAnchorX;
    const dy = pp.y - state.pinchAnchorY;
    // Drag left/right to steer yaw smoothly; drag up/down to boost/brake speed
    state.targetYaw = state.pinchBaseYaw - dx * 2.15;
    state.targetSpeed = Math.max(0.0, Math.min(54.0, state.pinchBaseSpeed - dy * 75.0));
  } else {
    state.pinchActive = false;
    if (!hasHands) {
      // Autopilot meandering S-curve through the glowing mountain canyon
      const targetCorridor = corridorCenterX(state.camZ - 42.0);
      const aimYaw = -Math.atan2(targetCorridor - state.camX, 42.0);
      state.targetYaw = lerp(state.targetYaw, aimYaw * 0.85, damp(1.8, dt));
      state.targetSpeed = 20.0 + Math.sin(elapsed * 0.35) * 3.5;

      // Occasional organic attract-mode terrain swells ahead of the camera
      const autoPhase = elapsed * 0.45;
      const swellX = state.camX + Math.sin(autoPhase * 1.3) * 28.0;
      const swellZ = state.camZ - 64.0 + Math.cos(autoPhase * 0.8) * 14.0;
      const autoStrength = Math.sin(elapsed * 0.72) * 0.95;
      if (Math.abs(autoStrength) > 0.35) {
        _autoBrush.set(
          wrap01(swellX / MAP_WORLD_SIZE),
          wrap01(swellZ / MAP_WORLD_SIZE),
          14.0 / MAP_WORLD_SIZE,
          autoStrength
        );
        sculptMirror.stamp(swellX, swellZ, 14.0, autoStrength, dt);
      }
    } else {
      // Gentle return toward base forward cruise when not steering
      state.targetSpeed = lerp(state.targetSpeed, state.paused ? 0 : 20.0, damp(2.2, dt));
    }
  }

  // Open palm Y height controls altitude smoothly (plus gentle mouse wheel offset)
  if (altHand) {
    const invY = 1.0 - altHand.palm.y; // 0 = low, 1 = high
    const baseAlt = isMouse ? 10.5 + invY * 18.0 : 8.5 + invY * 29.0;
    state.targetAltitude = Math.max(7.5, Math.min(42.0, baseAlt + state.wheelOffset));
  } else if (!hasHands) {
    state.targetAltitude = 15.5 + Math.sin(elapsed * 0.42) * 3.8;
    state.wheelOffset = lerp(state.wheelOffset, 0, damp(1.5, dt));
  } else {
    state.targetAltitude = Math.max(7.5, Math.min(42.0, 15.5 + state.wheelOffset));
  }

  // Smooth kinematics with snappy high-lambda damping (12-18)
  const prevYaw = state.yaw;
  state.yaw = lerp(state.yaw, state.targetYaw, damp(12, dt));
  state.yawVel = (state.yaw - prevYaw) / Math.max(dt, 1e-4);

  const effTargetSpeed = state.paused && !steerHand ? 0.0 : state.targetSpeed;
  state.speed = lerp(state.speed, effTargetSpeed, damp(12, dt));

  state.altitude = lerp(state.altitude, state.targetAltitude, damp(10, dt));

  // Hand roll banks camera + natural aircraft bank from turn rate
  let rollTarget = Math.max(-0.34, Math.min(0.34, -state.yawVel * 0.35));
  if (rollHand) {
    rollTarget += Math.max(-0.42, Math.min(0.42, -rollHand.roll * 0.55));
  }
  state.roll = lerp(state.roll, rollTarget, damp(14, dt));

  // Advance infinite flyover position
  state.prevCamX = state.camX;
  state.prevCamZ = state.camZ;
  state.camX -= Math.sin(state.yaw) * state.speed * dt;
  state.camZ -= Math.cos(state.yaw) * state.speed * dt;

  // Keep camera comfortably above local terrain right beneath it
  const groundUnder = sculptMirror.heightAt(state.camX, state.camZ, state.camX, state.camZ);
  const desiredY = Math.max(groundUnder + 6.5, state.altitude);
  state.camY = lerp(state.camY, desiredY, damp(12, dt));

  // Update camera transform
  camera.position.set(state.camX, state.camY, state.camZ);
  const targetPitch = -0.15 - Math.min(0.08, (state.altitude - 14.0) * 0.004) + (state.speed - 20) * 0.0012;
  state.pitch = lerp(state.pitch, targetPitch, damp(10, dt));
  camera.rotation.set(state.pitch, state.yaw, state.roll);

  // ── Run GPU Ping-Pong Sculpt Update ────────────────────────────────────────
  sculptMat.uniforms.uDt.value = dt;
  sculptMat.uniforms.uTime.value = elapsed;
  sculptMat.uniforms.uCamXZ.value.set(state.camX, state.camZ);
  sculptMat.uniforms.uDeltaUV.value.set(
    (state.camX - state.prevCamX) / MAP_WORLD_SIZE,
    (state.camZ - state.prevCamZ) / MAP_WORLD_SIZE
  );
  sculptMat.uniforms.uBrush0.value.copy(_brushVecs[0]);
  sculptMat.uniforms.uBrush1.value.copy(_brushVecs[1]);
  sculptMat.uniforms.uAutoBrush.value.copy(_autoBrush);
  runSculptPass(0.0);

  // ── LIDAR Pulse Wave Automation & Decay ────────────────────────────────────
  if (!hasHands && elapsed >= state.nextAutoPulse) {
    triggerScanPulse(state.camX, state.camZ - 16, 0.92);
    state.nextAutoPulse = elapsed + 6.2;
  }
  if (state.pulseStrength > 0.005) {
    state.pulseRadius += dt * 48.0;
    state.pulseStrength *= Math.exp(-dt * 0.62);
  } else {
    state.pulseStrength = 0;
  }

  // ── Snap Terrain Grid to Avoid Vertex Swimming ─────────────────────────────
  const snapX = Math.floor(state.camX / GRID_SNAP) * GRID_SNAP;
  const snapZ = Math.floor(state.camZ / GRID_SNAP) * GRID_SNAP;

  terrainUniforms.uTime.value = elapsed;
  terrainUniforms.uSnapOffset.value.set(snapX, snapZ);
  terrainUniforms.uCamXZ.value.set(state.camX, state.camZ);
  terrainUniforms.uCamPos.value.copy(camera.position);
  terrainUniforms.uSpeed.value = state.speed;
  terrainUniforms.uSculptMap.value = sculptRead.texture;
  terrainUniforms.uPulseCenter.value.set(state.pulseCenterX, state.pulseCenterZ);
  terrainUniforms.uPulseRadius.value = state.pulseRadius;
  terrainUniforms.uPulseStrength.value = state.pulseStrength;

  peakMat.uniforms.uTime.value = elapsed;
  peakMat.uniforms.uSnapOffset.value.set(snapX, snapZ);
  peakMat.uniforms.uCamXZ.value.set(state.camX, state.camZ);
  peakMat.uniforms.uSculptMap.value = sculptRead.texture;

  // Keep sky dome & retro synthwave sun anchored on the distant horizon
  const sunYaw = state.yaw * 0.42;
  sunDir.set(-Math.sin(sunYaw), 0.088, -Math.cos(sunYaw)).normalize();
  terrainUniforms.uSunDir.value.copy(sunDir);

  skyMesh.position.set(state.camX, 0, state.camZ);
  skyMat.uniforms.uTime.value = elapsed;
  skyMat.uniforms.uSunDir.value.copy(sunDir);

  _sunPos.copy(sunDir).multiplyScalar(395);
  sunMesh.position.set(state.camX + _sunPos.x, _sunPos.y + 8.0, state.camZ + _sunPos.z);
  sunMesh.lookAt(camera.position.x, sunMesh.position.y * 0.4, camera.position.z);
  sunMat.uniforms.uTime.value = elapsed;

  // Update floating data glyphs & sculpt particle bursts
  glyphMat.uniforms.uTime.value = elapsed;
  glyphMat.uniforms.uCamPos.value.copy(camera.position);
  glyphMat.uniforms.uSpeed.value = state.speed;
  bursts.update(dt);

  // Update 3D hand reticles
  for (let i = 0; i < 2; i++) {
    reticles[i].update({
      ...reticleStates[i],
      groundPos: _groundHits[i],
      orbPos: _orbPos[i],
      time: elapsed,
      dt,
    });
  }

  // Dynamic post-processing chromatic aberration scales with speed & reset flash
  state.resetFlash *= Math.exp(-dt * 4.5);
  const speedWarp = Math.max(0, (state.speed - 18) / 36);
  synthPass.uniforms.uTime.value = elapsed;
  synthPass.uniforms.uAberration.value = 0.0014 + speedWarp * 0.0038 + state.resetFlash * 0.006;
  bloomPass.strength = 0.66 + speedWarp * 0.16 + state.resetFlash * 0.35;

  // Render via EffectComposer
  composer.render();

  // Telemetry & mandatory endFrame()
  ui.telemetry(tracker, {
    MODE: activeModeLabel,
    ALT: `${state.camY.toFixed(0)}m`,
    SPD: `${Math.round(state.speed * 3.6)} km/h`,
    BANK: `${Math.round((state.roll * 180) / Math.PI)}°`,
  });
  tracker.endFrame();
}

animate();
