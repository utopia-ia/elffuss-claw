// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
//
// A page longer than the detector takes (4000 pixels) read in pieces at its
// own resolution, instead of shrunk to fit: a long screenshot of 1080 × 11600
// shrunk to 372 × 4000 has letters a third of their size. The page is cut
// across its long side into tiles of at most that length that share a band,
// each tile is read on its own, and every line is kept from the one tile where
// it sits furthest from a cut (the middle of the shared band), so a line cut by
// a tile's edge is never the one kept. Plain arithmetic on RGBA pixels.

/** Longest side of a tile: the detector's own limit. */
export const TILE_SIDE = 4000;

/** Share of a tile kept in common with the next (at least MIN_OVERLAP pixels). */
export const OVERLAP_SHARE = 0.1;
/** Fewest pixels two tiles share: a line taller than half of it could be cut in both. */
export const MIN_OVERLAP = 320;

/**
 * Where to cut a page: spans along its long side, each at most `tile` long,
 * consecutive ones sharing at least `overlap` pixels, spread evenly. A page
 * that fits gives one span.
 * @param {number} width
 * @param {number} height
 * @param {{ tile?: number, overlap?: number }} [opts]
 * @returns {{ axis: 'y'|'x', spans: [number, number][], cuts: number[] }} `axis` the long side; `cuts[i]` the
 *   boundary between span i and i + 1 (the middle of what they share)
 */
export function planTiles(width, height, { tile = TILE_SIDE, overlap } = {}) {
  const axis = height >= width ? 'y' : 'x';
  const total = axis === 'y' ? height : width;
  if (total <= tile) return { axis, spans: [[0, total]], cuts: [] };
  const ov = Math.min(Math.floor(tile / 2), overlap ?? Math.max(MIN_OVERLAP, Math.round(tile * OVERLAP_SHARE)));
  const n = Math.ceil((total - ov) / (tile - ov));
  const step = (total - tile) / (n - 1);
  const spans = Array.from({ length: n }, (_, i) => {
    const a = Math.round(i * step);
    return [a, Math.min(total, a + tile)];
  });
  const cuts = spans.slice(1).map(([a], i) => (a + spans[i][1]) / 2);
  return { axis, spans, cuts };
}

/**
 * A rectangle of RGBA pixels, copied.
 * @param {{ width: number, height: number, data: Uint8ClampedArray|Uint8Array }} img
 * @param {number} x0
 * @param {number} y0
 * @param {number} w
 * @param {number} h
 */
export function cropRgba(img, x0, y0, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** The tile of span `i` of a plan. */
export function tileOf(img, plan, i) {
  const [a, b] = plan.spans[i];
  return plan.axis === 'y' ? cropRgba(img, 0, a, img.width, b - a) : cropRgba(img, a, 0, b - a, img.height);
}

/**
 * Whether a line read in tile `i` is the one to keep: its centre along the
 * long side lies between the cuts on either side of that tile.
 * @param {{ points: number[][] }} line its points already in the page's pixels
 * @param {{ axis: 'y'|'x', cuts: number[] }} plan
 * @param {number} i
 */
export function keepsLine(line, plan, i) {
  const k = plan.axis === 'y' ? 1 : 0;
  let lo = Infinity, hi = -Infinity;
  for (const p of line.points) { if (p[k] < lo) lo = p[k]; if (p[k] > hi) hi = p[k]; }
  const c = (lo + hi) / 2;
  return (i === 0 || c >= plan.cuts[i - 1]) && (i === plan.cuts.length || c < plan.cuts[i]);
}

/** Move points read in a tile to the page: add the tile's start along the long side. */
export function shiftPoints(points, plan, i) {
  const a = plan.spans[i][0];
  return plan.axis === 'y' ? points.map(([x, y]) => [x, y + a]) : points.map(([x, y]) => [x + a, y]);
}
