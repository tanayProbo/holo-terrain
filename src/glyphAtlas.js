// ─────────────────────────────────────────────────────────────────────────────
//  glyphAtlas.js — Procedural high-DPI canvas texture atlas for floating data glyphs
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three';

const GLYPHS = [
  '0', '1', '▲', '◇',
  '+', '╳', '◈', '◬',
  '≡', '◎', 'Σ', 'Δ',
  'λ', 'Ω', '◆', '▚',
];

export const GLYPH_COLS = 4;
export const GLYPH_ROWS = 4;

export function createGlyphAtlas() {
  const cell = 128;
  const size = cell * GLYPH_COLS;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, size, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  GLYPHS.forEach((ch, idx) => {
    const col = idx % GLYPH_COLS;
    const row = Math.floor(idx / GLYPH_COLS);
    const cx = col * cell + cell * 0.5;
    const cy = row * cell + cell * 0.5;

    ctx.save();
    // Subtle outer glow
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 18;
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.font = '600 66px "JetBrains Mono", monospace';
    ctx.fillText(ch, cx, cy + 2);

    // Extra crisp core stroke
    ctx.shadowBlur = 6;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(ch, cx, cy + 2);

    // Minimal tech corner bracket on alternating cells
    if (idx % 3 === 0) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 3;
      const r = cell * 0.34;
      const l = 12;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy - r + l); ctx.lineTo(cx - r, cy - r); ctx.lineTo(cx - r + l, cy - r);
      ctx.moveTo(cx + r - l, cy - r); ctx.lineTo(cx + r, cy - r); ctx.lineTo(cx + r, cy - r + l);
      ctx.moveTo(cx - r, cy + r - l); ctx.lineTo(cx - r, cy + r); ctx.lineTo(cx - r + l, cy + r);
      ctx.moveTo(cx + r - l, cy + r); ctx.lineTo(cx + r, cy + r); ctx.lineTo(cx + r, cy + r - l);
      ctx.stroke();
    }
    ctx.restore();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
