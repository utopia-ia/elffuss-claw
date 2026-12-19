// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
//
// The OCR task where the model runs (a Worker): PP-OCR detection and
// recognition used directly with ONNX Runtime Web. Both models and both
// settings files come from the store through the task context, checked
// against the registry; the dictionary and the decoder are checked against the
// recogniser's outputs before anything is read. No fetch, no DOM.

import { AiError } from '../core/errors.js';
import { decodeImage, checkPixelBudget } from '../core/image-input.js';
import { createSession, releaseSession } from '../core/ort-env.js';
import { parseDetConfig, parseRecConfig } from './config.js';
import { parseCharacterDict, ctcVocabulary, checkClasses } from './dict.js';
import { ocrPage, ocrTiles } from './pipeline.js';
import { detInputSize } from './det.js';
import { TILE_SIDE } from './tiles.js';
import { pageMarkdown } from './markdown.js';

export const task = 'ocr';

/** Largest side, in pixels, the detector reads (its own limit). */
export const MAX_SIDE = 4000;

/**
 * The most pixels an image may have to be read (12000 × 12000): more than the
 * other tasks take, for large scans and posters (it is read at MAX_SIDE anyway),
 * and still a refusal (too-large) for a picture that would only exhaust memory.
 */
export const MAX_PIXELS = 12000 * 12000;

/** Below this mean score of a page's characters, its result says it was read with low confidence. */
export const LOW_CONFIDENCE = 0.8;

/**
 * A page longer than MAX_SIDE is read in tiles at its own resolution (tiles.js), up to this long side and this many
 * pixels (a long screenshot, a scroll of a letter): past them it is brought down to fit, never below MAX_SIDE.
 */
export const MAX_TILED_SIDE = 20000;
export const MAX_TILED_PIXELS = 24e6;

/** The detector's resize rule (config.js parseDetConfig), for planning before the model's settings are read. */
const DET_SIZES = Object.freeze({ limitSideLen: 736, maxSideLimit: 4000, multiple: 32 });
/** A page at least this many times longer than wide is cut into tiles when its detector input is over budget. */
export const LONG_PAGE = 2;

/**
 * The longest tile (along the long side, from TILE_SIDE down in steps of 64) whose detector input fits `maxDetPixels`
 * for a page `short` pixels across.
 */
export function tileLength(short, maxDetPixels, det = DET_SIZES) {
  let len = TILE_SIDE;
  while (len > 768) {
    const s = detInputSize(short, len, det);
    if (!(maxDetPixels > 0) || s.width * s.height <= maxDetPixels) break;
    len -= 64;
  }
  return len;
}

/**
 * How to read an input of `width` × `height`: the long side to decode it at, whether in tiles, and how long a tile.
 * A caller's `maxSide`, or `tiles: false`, reads it in one piece as before; so does a page whose short side is over
 * MAX_SIDE, and any page that is not long (at least LONG_PAGE times longer than wide): a photo is read in one piece.
 * With `maxDetPixels` (a budget for the detector's input, which is what fills a phone's memory), a long page over
 * budget is cut into shorter tiles; any other page over budget is read in one piece with a smaller detector input
 * (its lines are still cut from the picture at full size).
 * @param {number} width
 * @param {number} height
 * @param {{ maxSide?: number, tiles?: boolean, maxDetPixels?: number }} [opts]
 * @returns {{ maxSide: number, tiled: boolean, tile?: number }}
 */
export function readingPlan(width, height, opts = {}) {
  if (opts.maxSide) return { maxSide: Math.min(MAX_SIDE, Math.max(32, Math.round(opts.maxSide))), tiled: false };
  const long = Math.max(width, height), short = Math.min(width, height);
  const budget = opts.maxDetPixels > 0 ? opts.maxDetPixels : 0;
  const one = { maxSide: MAX_SIDE, tiled: false };
  // Only a long page is cut (a screenshot, a scroll of a letter): a photo or a page of ordinary shape is read in one
  // piece, shrunk to MAX_SIDE as before, its detector input within the budget.
  if (opts.tiles === false || short > MAX_SIDE || !(short > 0) || long < LONG_PAGE * short) return one;
  const det = height >= width ? detInputSize(width, Math.min(height, MAX_SIDE), DET_SIZES) : detInputSize(Math.min(width, MAX_SIDE), height, DET_SIZES);
  if (long <= MAX_SIDE && !(budget && det.width * det.height > budget)) return one;
  const k = Math.min(1, MAX_TILED_SIDE / long, Math.sqrt(MAX_TILED_PIXELS / (long * short)));
  const side = Math.floor(long * k);
  const tile = budget ? tileLength(Math.round(short * k), budget) : TILE_SIDE;
  return side > tile ? { maxSide: side, tiled: true, ...(budget ? { tile } : {}) } : one;
}

/** The size of an input before decoding it, when it can be known (a file's header, a bitmap, pixels). */
async function sizeOf(input) {
  if (typeof Blob !== 'undefined' && input instanceof Blob) return checkPixelBudget(input, MAX_PIXELS).catch(() => null);
  if (input && Number.isFinite(input.width) && Number.isFinite(input.height)) return { width: input.width, height: input.height };
  return null;
}

/** @param {import('../core/task-runtime.js').TaskContext} ctx */
export async function load(ctx) {
  const ort = await ctx.ort();
  if (ctx.test?.failLoad) await ort.InferenceSession.create(new Uint8Array([1, 2, 3, 4]));
  const [detBytes, recBytes, detYml, recYml] = await Promise.all([
    ctx.bytes('det:inference.onnx'), ctx.bytes('rec:inference.onnx'), ctx.text('det:inference.yml'), ctx.text('rec:inference.yml'),
  ]);
  const cfg = { det: parseDetConfig(detYml), rec: parseRecConfig(recYml) };
  const vocab = ctcVocabulary(parseCharacterDict(recYml));
  ctx.report('loading');
  // One after the other: a WebGPU device is set up once, by the first session.
  const det = await createSession(ort, detBytes, ctx.device);
  let rec;
  try {
    rec = await createSession(ort, recBytes, ctx.device);
  } catch (err) {
    await releaseSession(det);
    throw err;
  }
  const classes = rec.outputMetadata?.[0]?.shape?.at?.(-1);
  if (typeof classes === 'number') checkClasses(classes, vocab);
  return { ort, det, rec, cfg, vocab };
}

/**
 * @param {{ ort: any, det: any, rec: any, cfg: object, vocab: string[] }} state
 * @param {Blob|ImageBitmap|ImageData} input
 * @param {{ maxSide?: number, minScore?: number, orient?: boolean, tiles?: boolean, maxDetPixels?: number, test?: { failRun?: boolean } | null }} opts
 * @param {import('../core/task-runtime.js').TaskContext} ctx
 */
export async function run(state, input, opts = {}, ctx) {
  if (opts.test?.failRun) {
    const s = state.det;
    await s.run({ [s.inputNames[0]]: new state.ort.Tensor('float32', new Float32Array(3), [1, 3, 1, 1]) });
  }
  const minScore = opts.minScore == null ? 0.5 : Number(opts.minScore);
  if (!(minScore >= 0 && minScore <= 1)) throw new AiError('run-failed', 'minScore must be between 0 and 1');
  const size = await sizeOf(input);
  const plan = size ? readingPlan(size.width, size.height, opts) : readingPlan(0, 0, opts);
  const img = await decodeImage(input, { maxSide: plan.maxSide, maxPixels: MAX_PIXELS });
  ctx.report('running');
  const scale = img.scaled ? img.sourceWidth / img.width : 1;
  const budget = opts.maxDetPixels > 0 ? Math.max(32 * 32 * 64, Math.round(opts.maxDetPixels)) : 0;
  const cfg = budget ? { ...state.cfg, det: { ...state.cfg.det, maxPixels: budget } } : state.cfg;
  const models = { det: state.det, rec: state.rec, Tensor: state.ort.Tensor, cfg, vocab: state.vocab };
  const page = plan.tiled ? await ocrTiles(models, img, { minScore, scale, ...(plan.tile ? { tile: plan.tile } : {}) }) : await ocrPage(models, img, { minScore, scale, orient: opts.orient !== false });
  ctx.report('done');
  return {
    value: {
      text: page.text, lines: page.lines, width: img.sourceWidth, height: img.sourceHeight, device: ctx.device,
      orientation: page.orientation, lowConfidence: page.lines.length > 0 && page.meanScore < LOW_CONFIDENCE,
      markdown: pageMarkdown(page.lines), tiles: page.tiles || 1,
    },
    transfer: [],
  };
}

export async function dispose(state) {
  await releaseSession(state?.det);
  await releaseSession(state?.rec);
}
