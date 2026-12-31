# Holo Terrain

> Infinite synthwave procedural terrain flyover — sculpt glowing mountains and electric canyons in real time with your hands.

**Live Demo:** https://tanayprobo.github.io/holo-terrain/

A real-time, TouchDesigner-grade WebGL2 simulation combining **MediaPipe Hand Tracking** with **Three.js** custom GLSL shaders, a **GPU ping-pong sculpted heightmap**, and cinematic post-processing. Zero build step, zero npm dependencies — pure ES modules running at 60 FPS directly in the browser.

## Features

- **Infinite Snapping Procedural Terrain** — Grid-snapped `220×220` vertex-displaced fbm & ridge-noise canyon corridor with zero vertex swimming across endless flight.
- **Persistent GPU Sculpt Heightmap** — Real-time `256×256` ping-pong `WebGLRenderTarget` (`HalfFloatType` with automatic fallback) storing signed elevation, hot magenta raise glow, and electric cyan trench glow.
- **Anti-Aliased Dual-Scale Grid & Contours** — Screen-space `fwidth` holographic grid lines, pulsing topographic contour bands, Fresnel rim lighting, and sun backlight reflections.
- **Iconic Synthwave Atmosphere** — Horizon-anchored retro sun with animated scanline cutouts, atmospheric aurora sky dome, twinkling horizon stars, depth fog, and surface LIDAR point nodes.
- **Floating Data Glyphs & Sculpt Bursts** — 1,500 wrapping procedural canvas-atlas glyph particles drifting overhead plus explosive upward/downward spark bursts while sculpting.
- **3D Hand Reticles & Autopilot Attract Mode** — Volumetric ground radar rings, pinch-fill progress arc, airborne hand orb, vertical laser tether, and a meandering S-curve autopilot before hands are detected.
- **Cinematic Post-Processing** — `EffectComposer` with `UnrealBloomPass`, custom speed-reactive chromatic aberration / scanline / film grain / vignette `ShaderPass`, and `ACESFilmicToneMapping`.
- **Full Mouse & Keyboard Fallback** — Works effortlessly with or without a webcam.

## Hand Gestures & Controls

| Gesture | Mouse / Key | Action |
|---|---|---|
| **POINT** (index finger) | `1` or hold `Shift` + move | Raise glowing magenta mountain peak |
| **FIST** | Right-click drag or hold `F` | Dig electric cyan valley trench |
| **PINCH** | Left-click drag | Grab & drag to steer heading and warp speed |
| **OPEN PALM** | Cursor Y / Mouse wheel | Control camera altitude above the terrain |
| **HAND ROLL** | Automatic on turns | Bank camera smoothly like a hovercraft |
| — | `C` | Trigger sweeping LIDAR scan wave |
| — | `R` | Reset / flatten sculpted terrain |
| — | `Space` | Pause / resume forward cruise drift |
| — | `H` | Toggle PiP camera preview |
| — | `V` | Toggle CV edge overlay on preview |

## Tech Stack

- **Three.js `0.170.0`** via ES module importmap (`EffectComposer`, `RenderPass`, `UnrealBloomPass`, `ShaderPass`, `OutputPass`)
- **MediaPipe Tasks Vision** (`HandLandmarker`) with One-Euro filtering & hysteresis pinch detection via `core/hand.js`
- **Custom GLSL Shaders** — Procedural ridge/fbm terrain, GPU ping-pong sculpt brush, sky dome, retro sun, peak LIDAR lattice, glyph particles, and finishing post pass
- **Pure Static Web App** — HTML5, CSS3, ES Modules (GitHub Pages ready)

## Run Locally

Because ES modules and camera access require HTTP/HTTPS, serve the folder with any local static server:

```bash
# Python 3
python -m http.server 8000

# or Node.js
npx serve .
```

Then open `http://localhost:8000` in Chrome/Edge/Firefox and allow camera access (or use mouse/keyboard mode immediately).

## License

MIT © 2026 [tanayProbo](https://github.com/tanayProbo)
