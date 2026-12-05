// Draw the Cutest Puppy — a fully procedural puppy portrait.
// Pure Node built-ins only (node:fs, node:zlib). No network, no deps.
// Deterministic: fixed-seed PRNG, 2x supersampled, hand-written PNG encoder.
//
// Usage: MAKEFUN_OUTPUT_DIR=out node main.ts
// Writes exactly one file: <MAKEFUN_OUTPUT_DIR>/entry.png (1024x1024).

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32, fixed seed)
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0x9e3779b9);

// ---------------------------------------------------------------------------
// Canvas (supersampled 2x) + software rasterizer
// ---------------------------------------------------------------------------
const OUT_W = 1024;
const OUT_H = 1024;
const SS = 2; // supersampling factor
const W = OUT_W * SS;
const H = OUT_H * SS;

// Float RGB buffer, values 0..255
const buf = new Float32Array(W * H * 3);

type RGB = [number, number, number];

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// Blend a color onto pixel (x, y) with alpha 0..1 (supersampled coords).
function blend(x: number, y: number, c: RGB, a: number): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= W || iy >= H) return;
  const i = (iy * W + ix) * 3;
  const inv = 1 - a;
  buf[i] = buf[i] * inv + c[0] * a;
  buf[i + 1] = buf[i + 1] * inv + c[1] * a;
  buf[i + 2] = buf[i + 2] * inv + c[2] * a;
}

// Fill an axis-aligned ellipse centered at (cx, cy) with radii (rx, ry).
// All coordinates are in final 1024-space; they are scaled by SS internally.
function fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a: number): void {
  const scx = cx * SS;
  const scy = cy * SS;
  const srx = rx * SS;
  const sry = ry * SS;
  const x0 = Math.max(0, Math.floor(scx - srx));
  const x1 = Math.min(W - 1, Math.ceil(scx + srx));
  const y0 = Math.max(0, Math.floor(scy - sry));
  const y1 = Math.min(H - 1, Math.ceil(scy + sry));
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - scy) / sry;
    const dxMax = Math.sqrt(Math.max(0, 1 - dy * dy)) * srx;
    const xa = Math.max(x0, Math.ceil(scx - dxMax));
    const xb = Math.min(x1, Math.floor(scx + dxMax));
    for (let x = xa; x <= xb; x++) {
      blend(x, y, c, a);
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGB, a: number): void {
  fillEllipse(cx, cy, r, r, c, a);
}

// Rotated ellipse: fill by sampling the bounding box and testing the
// inverse-rotated point against the unit ellipse equation.
function fillEllipseRot(
  cx: number, cy: number, rx: number, ry: number, angleDeg: number, c: RGB, a: number
): void {
  const ang = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  const scx = cx * SS;
  const scy = cy * SS;
  const srx = rx * SS;
  const sry = ry * SS;
  // Bounding radius of the rotated ellipse.
  const br = Math.sqrt(srx * srx + sry * sry);
  const x0 = Math.max(0, Math.floor(scx - br));
  const x1 = Math.min(W - 1, Math.ceil(scx + br));
  const y0 = Math.max(0, Math.floor(scy - br));
  const y1 = Math.min(H - 1, Math.ceil(scy + br));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - scx;
      const dy = y + 0.5 - scy;
      // Rotate point back by -angle.
      const px = dx * cos + dy * sin;
      const py = -dx * sin + dy * cos;
      const v = (px * px) / (srx * srx) + (py * py) / (sry * sry);
      if (v <= 1) blend(x, y, c, a);
    }
  }
}

// Scanline polygon fill (even-odd), points in 1024-space.
function fillPolygon(pts: Array<[number, number]>, c: RGB, a: number): void {
  const n = pts.length;
  if (n < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const y0 = Math.max(0, Math.floor(minY * SS));
  const y1 = Math.min(H - 1, Math.ceil(maxY * SS));
  for (let y = y0; y <= y1; y++) {
    const ys = (y + 0.5) / SS;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      if ((p1[1] <= ys && p2[1] > ys) || (p2[1] <= ys && p1[1] > ys)) {
        const t = (ys - p1[1]) / (p2[1] - p1[1]);
        xs.push(p1[0] + t * (p2[0] - p1[0]));
      }
    }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] * SS));
      const xb = Math.min(W - 1, Math.floor(xs[k + 1] * SS));
      for (let x = xa; x <= xb; x++) blend(x, y, c, a);
    }
  }
}

// Rounded rectangle fill.
function fillRoundRect(x: number, y: number, w: number, h: number, r: number, c: RGB, a: number): void {
  // Central rectangles.
  const x0 = Math.floor(x * SS);
  const x1 = Math.ceil((x + w) * SS);
  const y0 = Math.floor(y * SS);
  const y1 = Math.ceil((y + h) * SS);
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const px = (xx + 0.5) / SS;
      const py = (yy + 0.5) / SS;
      // Distance to the inner rectangle (clamped point).
      const qx = Math.max(x + r, Math.min(px, x + w - r));
      const qy = Math.max(y + r, Math.min(py, y + h - r));
      const dx = px - qx;
      const dy = py - qy;
      if (dx * dx + dy * dy <= r * r) blend(xx, yy, c, a);
    }
  }
}

// Thick line segment: stamp circles along the segment.
function thickLine(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a: number): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  const steps = Math.max(1, Math.ceil(len * SS));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    fillCircle(x1 + dx * t, y1 + dy * t, w / 2, c, a);
  }
}

// Polyline through points with round caps/joins.
function polyline(pts: Array<[number, number]>, w: number, c: RGB, a: number): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
  }
}

// Arc stroke: sample points along an ellipse arc.
function arcStroke(
  cx: number, cy: number, rx: number, ry: number,
  a0deg: number, a1deg: number, w: number, c: RGB, a: number
): void {
  const steps = Math.max(8, Math.ceil(Math.abs(a1deg - a0deg) / 3));
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0deg + ((a1deg - a0deg) * i) / steps;
    const rad = (t * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)]);
  }
  polyline(pts, w, c, a);
}

// Small heart shape (two circles + triangle), pointing down.
function fillHeart(cx: number, cy: number, s: number, c: RGB, a: number): void {
  fillCircle(cx - s * 0.32, cy - s * 0.18, s * 0.36, c, a);
  fillCircle(cx + s * 0.32, cy - s * 0.18, s * 0.36, c, a);
  fillPolygon(
    [
      [cx - s * 0.62, cy - s * 0.05],
      [cx + s * 0.62, cy - s * 0.05],
      [cx, cy + s * 0.72],
    ],
    c,
    a
  );
}

// Four-point sparkle (star) shape.
function fillSparkle(cx: number, cy: number, s: number, c: RGB, a: number): void {
  fillPolygon(
    [
      [cx, cy - s],
      [cx + s * 0.22, cy - s * 0.22],
      [cx + s, cy],
      [cx + s * 0.22, cy + s * 0.22],
      [cx, cy + s],
      [cx - s * 0.22, cy + s * 0.22],
      [cx - s, cy],
      [cx - s * 0.22, cy - s * 0.22],
    ],
    c,
    a
  );
}

// Soft-edged ellipse (layered alpha falloff) for shadows and glows.
function fillSoftEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, peakA: number, layers: number): void {
  for (let i = layers; i >= 1; i--) {
    const t = i / layers;
    fillEllipse(cx, cy, rx * t, ry * t, c, (peakA / layers) * 0.9);
  }
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------
const CREAM: RGB = [255, 246, 232]; // head / body fur
const CREAM_SHADE: RGB = [245, 226, 200]; // soft shading on fur
const TAN: RGB = [222, 178, 128]; // ear patch / muzzle tint
const EAR_BROWN: RGB = [176, 122, 69]; // floppy ears
const EAR_DARK: RGB = [146, 96, 52]; // ear inner shade
const EYE_DARK: RGB = [46, 30, 22]; // eye outline / pupil
const IRIS: RGB = [107, 66, 38]; // warm brown iris
const NOSE_PINK: RGB = [232, 122, 144];
const NOSE_DARK: RGB = [196, 84, 108];
const BLUSH: RGB = [255, 150, 165];
const MOUTH: RGB = [120, 72, 52];
const SCARF: RGB = [235, 105, 120]; // coral-red scarf
const SCARF_DARK: RGB = [205, 75, 92];
const BOW_PINK: RGB = [255, 143, 176];
const BOW_DARK: RGB = [232, 105, 143];
const WHITE: RGB = [255, 255, 255];
const HEART_PINK: RGB = [255, 178, 193];
const GOLD: RGB = [255, 205, 120];

// ---------------------------------------------------------------------------
// Background: warm gradient + glow + faint hearts/dots + vignette
// ---------------------------------------------------------------------------
function drawBackground(): void {
  const top: RGB = [255, 233, 214];
  const bottom: RGB = [255, 214, 178];
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const r = top[0] + (bottom[0] - top[0]) * t;
    const g = top[1] + (bottom[1] - top[1]) * t;
    const b = top[2] + (bottom[2] - top[2]) * t;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
    }
  }
  // Warm radial glow behind the puppy.
  fillSoftEllipse(512, 470, 430, 420, [255, 250, 238], 0.55, 24);
  // Scattered faint hearts and dots (deterministic).
  for (let i = 0; i < 26; i++) {
    const x = 40 + rand() * 944;
    const y = 40 + rand() * 944;
    const s = 7 + rand() * 10;
    // Keep the face area clear.
    const dx = x - 512;
    const dy = y - 470;
    if (dx * dx + dy * dy < 330 * 330) continue;
    if (rand() < 0.55) {
      fillHeart(x, y, s, HEART_PINK, 0.16 + rand() * 0.12);
    } else {
      fillCircle(x, y, s * 0.45, [255, 255, 255], 0.20 + rand() * 0.15);
    }
  }
  // A few tiny gold sparkles near the top corners.
  const sparkles: Array<[number, number, number]> = [
    [120, 130, 14],
    [905, 150, 12],
    [880, 880, 13],
    [130, 880, 11],
    [210, 210, 9],
    [830, 250, 9],
  ];
  for (const [x, y, s] of sparkles) {
    fillSparkle(x, y, s, GOLD, 0.75);
    fillSparkle(x, y, s * 0.45, WHITE, 0.9);
  }
}

// ---------------------------------------------------------------------------
// The puppy
// ---------------------------------------------------------------------------
function drawPuppy(): void {
  // --- Ground shadow ------------------------------------------------------
  fillSoftEllipse(512, 952, 300, 42, [120, 70, 40], 0.28, 16);

  // --- Body ---------------------------------------------------------------
  fillEllipse(512, 830, 235, 165, CREAM, 1);
  // Belly patch.
  fillEllipse(512, 860, 150, 115, [255, 252, 246], 1);
  // Body side shading.
  fillEllipseRot(330, 850, 60, 120, 18, CREAM_SHADE, 0.55);
  fillEllipseRot(694, 850, 60, 120, -18, CREAM_SHADE, 0.55);

  // --- Scarf (drawn before head bottom so it tucks under the chin) -------
  // Scarf band across the neck.
  fillRoundRect(300, 660, 424, 74, 34, SCARF, 1);
  fillRoundRect(300, 660, 424, 26, 26, SCARF_DARK, 0.35);
  // Scarf stripes.
  fillRoundRect(352, 660, 16, 74, 8, WHITE, 0.55);
  fillRoundRect(656, 660, 16, 74, 8, WHITE, 0.55);
  // Scarf knot.
  fillEllipse(512, 700, 52, 42, SCARF_DARK, 1);
  fillEllipse(512, 696, 44, 34, SCARF, 1);
  // Scarf tails hanging down the chest: two narrow tails, one angled.
  fillPolygon(
    [
      [492, 722],
      [530, 722],
      [534, 838],
      [512, 856],
      [490, 838],
    ],
    SCARF,
    1
  );
  fillPolygon(
    [
      [530, 724],
      [556, 726],
      [566, 812],
      [546, 826],
      [534, 810],
    ],
    SCARF_DARK,
    1
  );
  fillPolygon(
    [
      [500, 728],
      [522, 728],
      [524, 826],
      [512, 838],
      [500, 826],
    ],
    SCARF_DARK,
    0.4
  );

  // --- Floppy ears (behind the head) --------------------------------------
  // Left ear: long, hanging down beside the head.
  fillEllipseRot(238, 520, 92, 210, 24, EAR_BROWN, 1);
  fillEllipseRot(246, 540, 62, 168, 24, EAR_DARK, 0.5);
  fillEllipseRot(252, 470, 55, 110, 24, [196, 142, 88], 0.6);
  // Right ear.
  fillEllipseRot(786, 520, 92, 210, -24, EAR_BROWN, 1);
  fillEllipseRot(778, 540, 62, 168, -24, EAR_DARK, 0.5);
  fillEllipseRot(772, 470, 55, 110, -24, [196, 142, 88], 0.6);

  // --- Head ---------------------------------------------------------------
  fillEllipse(512, 450, 305, 278, CREAM, 1);
  // Head side shading for roundness.
  fillEllipseRot(268, 470, 70, 150, 12, CREAM_SHADE, 0.35);
  fillEllipseRot(756, 470, 70, 150, -12, CREAM_SHADE, 0.35);
  // Top head shading (very subtle, keeps the forehead soft).
  fillEllipse(512, 205, 150, 55, CREAM_SHADE, 0.10);

  // Tan patch over the right eye (character spot).
  fillEllipseRot(640, 400, 105, 92, -12, TAN, 0.95);
  fillEllipseRot(648, 392, 78, 66, -12, [228, 186, 136], 0.55);

  // --- Forehead curl: a tiny swirl of fur on top of the head --------------
  arcStroke(512, 218, 26, 20, 200, 470, 8, CREAM_SHADE, 0.8);
  arcStroke(512, 218, 14, 11, 200, 440, 6, CREAM_SHADE, 0.7);

  // --- Bow, sitting on the head just above the left ear ------------------
  const bowX = 322;
  const bowY = 250;
  fillPolygon(
    [
      [bowX - 11, bowY],
      [bowX - 74, bowY - 44],
      [bowX - 70, bowY + 34],
    ],
    BOW_PINK,
    1
  );
  fillPolygon(
    [
      [bowX + 11, bowY],
      [bowX + 74, bowY - 34],
      [bowX + 70, bowY + 44],
    ],
    BOW_PINK,
    1
  );
  fillPolygon(
    [
      [bowX - 11, bowY],
      [bowX - 58, bowY - 30],
      [bowX - 56, bowY + 24],
    ],
    BOW_DARK,
    0.35
  );
  fillPolygon(
    [
      [bowX + 11, bowY],
      [bowX + 58, bowY - 24],
      [bowX + 56, bowY + 30],
    ],
    BOW_DARK,
    0.35
  );
  fillCircle(bowX, bowY, 18, BOW_DARK, 1);
  fillCircle(bowX, bowY, 13, BOW_PINK, 1);
  fillCircle(bowX - 4, bowY - 4, 4, WHITE, 0.85);

  // --- Muzzle -------------------------------------------------------------
  fillEllipse(512, 565, 150, 96, [255, 251, 243], 1);
  fillEllipse(452, 585, 62, 48, [255, 251, 243], 1);
  fillEllipse(572, 585, 62, 48, [255, 251, 243], 1);

  // --- Eyes: huge, glossy, sparkling --------------------------------------
  drawEye(398, 428, false);
  drawEye(626, 428, true);

  // --- Eyebrows (tiny happy arcs) -----------------------------------------
  arcStroke(398, 348, 46, 22, 195, 345, 9, [150, 100, 60], 0.9);
  arcStroke(626, 348, 46, 22, 195, 345, 9, [150, 100, 60], 0.9);

  // --- Blush --------------------------------------------------------------
  fillEllipse(322, 545, 52, 30, BLUSH, 0.75);
  fillEllipse(322, 545, 34, 19, [255, 175, 185], 0.8);
  fillEllipse(702, 545, 52, 30, BLUSH, 0.75);
  fillEllipse(702, 545, 34, 19, [255, 175, 185], 0.8);
  // Tiny blush sparkles.
  fillSparkle(300, 520, 8, WHITE, 0.8);
  fillSparkle(726, 520, 8, WHITE, 0.8);

  // --- Nose: soft rounded triangle pointing down ------------------------
  fillEllipse(512, 548, 42, 24, NOSE_PINK, 1);
  fillPolygon(
    [
      [476, 544],
      [548, 544],
      [512, 592],
    ],
    NOSE_PINK,
    1
  );
  fillEllipse(512, 566, 26, 14, NOSE_PINK, 1);
  fillEllipse(496, 540, 14, 8, [255, 190, 205], 0.95);
  // Nose bottom line down to the mouth.
  thickLine(512, 588, 512, 612, 7, MOUTH, 0.9);

  // --- Mouth: little "w" smile + tiny tongue ------------------------------
  arcStroke(478, 612, 34, 24, 15, 165, 8, MOUTH, 0.95);
  arcStroke(546, 612, 34, 24, 15, 165, 8, MOUTH, 0.95);
  // Tongue peeking out, tilted to the side.
  fillEllipseRot(545, 655, 26, 34, -14, [255, 150, 175], 1);
  fillEllipseRot(545, 648, 18, 22, -14, [255, 178, 198], 1);
  thickLine(545, 640, 545, 668, 5, [230, 110, 140], 0.7);

  // --- Front paws ---------------------------------------------------------
  fillEllipse(428, 905, 92, 62, CREAM, 1);
  fillEllipse(596, 905, 92, 62, CREAM, 1);
  // Paw shading at the bottom.
  fillEllipse(428, 932, 78, 30, CREAM_SHADE, 0.5);
  fillEllipse(596, 932, 78, 30, CREAM_SHADE, 0.5);
  // Toe lines.
  for (const px of [398, 428, 458]) {
    thickLine(px, 888, px, 922, 6, [200, 160, 120], 0.75);
  }
  for (const px of [566, 596, 626]) {
    thickLine(px, 888, px, 922, 6, [200, 160, 120], 0.75);
  }
  // Tiny pink paw pads peeking above the paws.
  fillEllipse(428, 872, 16, 10, BLUSH, 0.9);
  fillEllipse(596, 872, 16, 10, BLUSH, 0.9);

  // --- Floating hearts near the puppy -------------------------------------
  fillHeart(150, 640, 22, HEART_PINK, 0.9);
  fillHeart(872, 600, 18, HEART_PINK, 0.85);
  fillHeart(905, 700, 13, [255, 150, 175], 0.8);
  fillHeart(118, 760, 14, [255, 150, 175], 0.8);
  fillSparkle(880, 480, 10, GOLD, 0.9);
  fillSparkle(140, 500, 9, GOLD, 0.9);
}

// One big glossy eye.
// (onPatch) shifts the eye slightly so it sits nicely inside the tan patch.
function drawEye(cx: number, cy: number, onPatch: boolean): void {
  const ex = onPatch ? cx + 4 : cx;
  const ey = onPatch ? cy + 2 : cy;
  // Soft eye shadow above.
  fillEllipse(ex, ey - 58, 62, 26, CREAM_SHADE, 0.45);
  // White of the eye (barely visible rim, makes the eye pop).
  fillEllipse(ex, ey, 58, 68, WHITE, 1);
  // Iris: warm brown.
  fillEllipse(ex, ey + 2, 50, 60, IRIS, 1);
  // Dark outer ring of the iris.
  arcStroke(ex, ey + 2, 50, 60, 0, 360, 5, EYE_DARK, 0.55);
  // Pupil: big and dark.
  fillEllipse(ex, ey + 4, 30, 38, EYE_DARK, 1);
  // Big main highlight (top-left) — the sparkle that sells the cuteness.
  fillEllipse(ex - 22, ey - 26, 17, 21, WHITE, 0.98);
  // Small secondary highlight (bottom-right).
  fillEllipse(ex + 20, ey + 26, 9, 11, WHITE, 0.95);
  // Tiny third sparkle.
  fillEllipse(ex - 2, ey - 40, 6, 7, WHITE, 0.9);
  // Upper lash line: a soft dark arc hugging the top of the eye.
  arcStroke(ex, ey - 2, 58, 66, 185, 355, 9, EYE_DARK, 0.9);
  // Two little lashes at the outer corner.
  const dir = ex < 512 ? -1 : 1;
  thickLine(ex + dir * 52, ey - 34, ex + dir * 66, ey - 48, 6, EYE_DARK, 0.9);
  thickLine(ex + dir * 56, ey - 18, ex + dir * 72, ey - 26, 6, EYE_DARK, 0.9);
}

// ---------------------------------------------------------------------------
// Vignette (soft darkening at the corners) + downsample
// ---------------------------------------------------------------------------
function drawVignette(): void {
  const cx = W / 2;
  const cy = H / 2;
  const maxR = Math.sqrt(cx * cx + cy * cy);
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.sqrt(dx * dx + dy * dy) / maxR;
      if (r > 0.62) {
        const a = Math.min(0.16, (r - 0.62) * 0.45);
        for (let oy = 0; oy < 2; oy++) {
          for (let ox = 0; ox < 2; ox++) {
            blend(x + ox, y + oy, [150, 90, 50], a);
          }
        }
      }
    }
  }
}

// Downsample the 2x buffer to 1024x1024 RGB bytes.
function downsample(): Uint8Array {
  const out = new Uint8Array(OUT_W * OUT_H * 3);
  for (let y = 0; y < OUT_H; y++) {
    for (let x = 0; x < OUT_W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let oy = 0; oy < SS; oy++) {
        for (let ox = 0; ox < SS; ox++) {
          const i = ((y * SS + oy) * W + (x * SS + ox)) * 3;
          r += buf[i];
          g += buf[i + 1];
          b += buf[i + 2];
        }
      }
      const o = (y * OUT_W + x) * 3;
      const n = SS * SS;
      out[o] = clamp255(Math.round(r / n));
      out[o + 1] = clamp255(Math.round(g / n));
      out[o + 2] = clamp255(Math.round(b / n));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Minimal PNG encoder (hand-written: IHDR / IDAT / IEND, CRC32, zlib)
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8 + data.length), 0);
  dv.setUint32(8 + data.length, crc32(crcData));
  return out;
}

function encodePNG(rgb: Uint8Array, width: number, height: number): Uint8Array {
  // IHDR: width, height, bit depth 8, color type 2 (RGB), no interlace.
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Raw scanlines with filter byte 0 (None) per row.
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  let total = 0;
  for (const p of parts) total += p.length;
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  drawBackground();
  drawPuppy();
  drawVignette();
  const rgb = downsample();
  const png = encodePNG(rgb, OUT_W, OUT_H);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "entry.png"), png);
}

main();
