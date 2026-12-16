// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
//
// The lines of one page as Markdown, built only from what the recogniser read
// and where: one line of text per row, in reading order; a blank line where the
// page leaves a clearly wider gap than between its other rows (a new
// paragraph); a row much taller than the others as a heading; a row that starts
// with a bullet sign (•, ★, ✓, a dash…) as a list item, and a ticked or empty
// box as a task; rows split into the same number of cells in the same columns,
// two or more in a row, as a table. The words are those of the page text:
// only a bullet sign becomes the list mark it stands for.

import { readingRows } from './order.js';

/** A row at least this many times taller than the page's usual row is a heading. */
export const HEADING_RATIO = 1.45;
/** Two boxes of a row further apart than this many row heights are two cells. */
export const CELL_GAP = 1.2;
/** A gap between rows this many times the usual one (and at least PARAGRAPH_MIN row heights) starts a paragraph. */
export const PARAGRAPH_RATIO = 1.6;
export const PARAGRAPH_MIN = 0.8;

const BULLET = /^([•●○◦▪■□▫◆◇★☆✓✔✗✘➤►▶▸‣⁃·*–—-])\s+(?=\S)/u;
const TASK = /^([☐☑☒✅])\s+(?=\S)/u;

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Escape what would turn read text into markup at the start of a line (a `#`, a `>`, a `+ `). */
export function escapeStart(text) {
  return String(text).replace(/^([#>])/, '\\$1').replace(/^\+(\s)/, '\\+$1');
}

/** A cell's text inside a table row: its bars escaped. */
const cell = (s) => escapeStart(s).replace(/\|/g, '\\|');

/**
 * One row of a page: its boxes left to right, grouped into cells where they
 * stand clearly apart.
 * @param {{ text: string, box: { xmin: number, ymin: number, xmax: number, ymax: number } }[]} row
 */
export function rowShape(row) {
  const h = median(row.map((l) => l.box.ymax - l.box.ymin)) || 1;
  const cells = [];
  for (const l of row) {
    const last = cells[cells.length - 1];
    if (last && l.box.xmin - last.xmax <= CELL_GAP * h) { last.text += ' ' + l.text; last.xmax = Math.max(last.xmax, l.box.xmax); continue; }
    cells.push({ text: l.text, xmin: l.box.xmin, xmax: l.box.xmax });
  }
  return {
    text: row.map((l) => l.text).join(' '), cells, height: h,
    top: Math.min(...row.map((l) => l.box.ymin)), bottom: Math.max(...row.map((l) => l.box.ymax)),
  };
}

/** Two rows split into the same columns: as many cells, each starting under the other's (within one row height). */
function sameColumns(a, b, h) {
  return a.cells.length === b.cells.length && a.cells.every((c, i) => Math.abs(c.xmin - b.cells[i].xmin) <= h || (c.xmin < b.cells[i].xmax && b.cells[i].xmin < c.xmax));
}

/** A row as one line of Markdown (not a table row). */
function rowLine(r, heading) {
  if (heading) return '## ' + r.text.replace(/^#+\s*/, '');
  let m;
  if ((m = TASK.exec(r.text))) return `- [${m[1] === '☐' ? ' ' : 'x'}] ` + escapeStart(r.text.slice(m[0].length));
  if ((m = BULLET.exec(r.text))) return '- ' + escapeStart(r.text.slice(m[0].length));
  return escapeStart(r.text);
}

/**
 * The page as Markdown.
 * @param {{ text: string, box: { xmin: number, ymin: number, xmax: number, ymax: number } }[]} lines the page's
 *   lines (an OcrResult's `lines`), in any order
 * @returns {string} empty for a page without text
 */
export function pageMarkdown(lines) {
  const rows = readingRows((lines || []).filter((l) => l && String(l.text || '').trim())).map(rowShape);
  if (!rows.length) return '';
  const h = median(rows.map((r) => r.height)) || 1;
  const gaps = rows.slice(1).map((r, i) => r.top - rows[i].bottom);
  const usual = Math.max(median(gaps.filter((g) => g > 0)), 0.15 * h);
  const breakBefore = rows.map((r, i) => i > 0 && gaps[i - 1] > Math.max(PARAGRAPH_RATIO * usual, PARAGRAPH_MIN * h));
  const isHeading = (r) => rows.length >= 3 && r.height >= HEADING_RATIO * h && r.cells.length === 1 && r.text.length <= 80;

  // Blocks: runs of table rows, and single rows.
  const blocks = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.cells.length >= 2) {
      let j = i + 1;
      while (j < rows.length && !breakBefore[j] && sameColumns(r, rows[j], h)) j++;
      if (j - i >= 2) { blocks.push({ table: rows.slice(i, j), brk: breakBefore[i] }); i = j - 1; continue; }
    }
    blocks.push({ row: r, heading: isHeading(r), brk: breakBefore[i] });
  }

  const out = [];
  const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
  for (const b of blocks) {
    if (b.table) {
      blank();
      const n = b.table[0].cells.length;
      b.table.forEach((r, k) => {
        out.push('| ' + r.cells.map((c) => cell(c.text)).join(' | ') + ' |');
        if (k === 0) out.push('|' + ' --- |'.repeat(n));
      });
      out.push('');
      continue;
    }
    if (b.heading) { blank(); out.push(rowLine(b.row, true), ''); continue; }
    if (b.brk) blank();
    out.push(rowLine(b.row, false));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}
