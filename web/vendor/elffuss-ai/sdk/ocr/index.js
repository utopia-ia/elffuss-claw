// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
//
// @elffuss/ai/ocr: read the text of an image, in the browser. PP-OCR (PaddleOCR,
// Apache-2.0) detection and recognition with ONNX Runtime Web, on WebGPU or
// WebAssembly; the model comes from the Elffuss model store at a pinned
// revision. Validated on Spanish text (its tests read Spanish pages exactly);
// its character list also covers English and the other languages written with
// those characters, which is not verified in this environment. It has no «¡».
// A page turned a quarter or upside down is read turned upright.
//
//   import { Ocr } from '@elffuss/ai/ocr';
//   const reader = new Ocr({ device: 'auto' });
//   const { text, lines, markdown } = await reader.run(file);
//   await reader.dispose();

import { Task, oneShot } from '../core/task.js';
import { loadRegistry, getModel, defaultModelId, variantFiles } from '../core/registry.js';
import { probeWebGPU, chooseVariant } from '../core/device.js';
import { toAiError } from '../core/errors.js';

/**
 * @typedef {{ xmin: number, ymin: number, xmax: number, ymax: number }} OcrBox
 *   Axis-aligned box of a line, in pixels of the input.
 * @typedef {{ text: string, score: number, box: OcrBox, polygon: number[][] }} OcrLine
 *   One line of text: what it says, the recogniser's mean confidence (0-1), its
 *   box, and its four corners (top-left, top-right, bottom-right, bottom-left).
 * @typedef {{ text: string, lines: OcrLine[], width: number, height: number, device: 'webgpu'|'wasm',
 *   orientation: 0|90|180|270, lowConfidence: boolean, markdown: string, tiles: number }} OcrResult
 *   The page text (rows top to bottom, a row's lines joined with a space), the
 *   lines in reading order, the input's size and the backend that read it.
 *   `orientation`: how many degrees, clockwise, the page was turned to read it
 *   (a scan fed sideways or upside down; the boxes are still in the pixels of
 *   the input as given). `lowConfidence`: the recogniser's mean score over the
 *   page's characters is low, so the text may have mistakes. `markdown`: the
 *   page as Markdown (markdown.js: lines in reading order, paragraphs, headings,
 *   lists and tables from where the lines are); empty without text. `tiles`: in
 *   how many pieces it was read (a page longer than 4000 pixels is read in
 *   pieces at its own resolution instead of shrunk; such a page is read as it
 *   is given, never turned).
 * @typedef {{ signal?: AbortSignal, maxSide?: number, minScore?: number, orient?: boolean, tiles?: boolean }} OcrRunOptions
 *   `maxSide` scales a larger input down before reading it, in one piece (at
 *   most 4000, the detector's limit; boxes are still given in the input's
 *   pixels); `minScore` drops lines the recogniser is less sure of (0.5 by
 *   default); `orient: false` reads the page only as it is given; `tiles: false`
 *   reads a long page shrunk to 4000 in one piece, as `maxSide: 4000` does.
 */

/**
 * Text reader. Loads the detector and the recogniser once (through the model
 * store), then reads one image per `run(input, options)`, one after another,
 * and returns an `OcrResult`. The input is a `Blob` or `File` (PNG, JPEG,
 * GIF, WebP, BMP or AVIF), an `ImageBitmap` or an `ImageData`.
 * @extends Task
 */
export class Ocr extends Task {
  /** @param {import('../core/task.js').TaskOptions} [options] */
  constructor(options) {
    super({ task: 'ocr', workerUrl: new URL('./worker.js', import.meta.url), impl: () => import('./impl.js') }, options);
  }

  /**
   * Before anything is downloaded: can this browser run it, and how much it downloads. `missingBytes` is what the
   * store still lacks (the whole download without a store to ask). It runs on WebGPU and on WebAssembly, so a
   * browser without WebGPU fits too.
   * @param {{ store?: { has(url: string, bytes: number): Promise<boolean> }, registry?: object, model?: string }} [opts]
   * @param {'auto'|'webgpu'|'wasm'} [device]
   */
  static async estimate(opts = {}, device = 'auto') {
    return estimate(opts, device);
  }
}

/** See `Ocr.estimate`. */
export async function estimate({ store, registry, model } = {}, device = 'auto') {
  const reg = registry || await loadRegistry();
  const m = getModel(reg, model || defaultModelId(reg, 'ocr'));
  const probe = await probeWebGPU();
  let choice;
  try { choice = chooseVariant(m, device, probe); } catch (err) {
    const all = Object.values(m.devices).flat().map((v) => v.bytes);
    return { fits: false, reason: toAiError(err).code, device: null, downloadBytes: Math.min(...all), missingBytes: Math.min(...all) };
  }
  const files = variantFiles(m, choice.variant);
  const downloadBytes = files.reduce((s, f) => s + f.size, 0);
  let missingBytes = downloadBytes;
  if (store) {
    try {
      const has = await Promise.all(files.map((f) => store.has(f.url, f.size)));
      missingBytes = files.reduce((s, f, i) => s + (has[i] ? 0 : f.size), 0);
    } catch { /* the store did not answer: count everything */ }
  }
  return { fits: true, reason: null, device: choice.device, downloadBytes, missingBytes };
}

/**
 * Read one image: load, run once, dispose. Options of the task (`device`,
 * `onProgress`, `signal`…) and of the run (`maxSide`, `minScore`) in one object.
 * @type {(input: Blob|ImageBitmap|ImageData, options?: import('../core/task.js').TaskOptions & OcrRunOptions) => Promise<OcrResult>}
 */
export const ocr = oneShot(Ocr);

/**
 * Helpers to compare a result with a reference: `normalizeText(s)` (NFC, single
 * spaces, trimmed lines) and `characterErrorRate(hypothesis, reference)`.
 */
export { normalizeText, characterErrorRate } from './order.js';

/** The Markdown of a page from its lines (what `run` gives as `markdown`), for lines kept or edited apart. */
export { pageMarkdown } from './markdown.js';
