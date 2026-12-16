// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
// A PDF's text by pages (attach.js joinPages, splitPages, mergeScans): the text read from its scanned pages goes in
// place of their empty text, the other pages untouched, in order. No browser. The same test is in the chat, Claw
// and Code.
//
//   node tests/attach-pages.test.mjs
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = ['site-chat/chat/attach.js', 'web/js/tools/attach.js'].map((p) => join(ROOT, p)).find(existsSync);
const { joinPages, splitPages, mergeScans } = await import(pathToFileURL(file).href);
let fails = 0, n = 0;
const eq = (name, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log('FAIL', name, JSON.stringify(got), '!=', JSON.stringify(want)); } };

const three = joinPages(['Primera página', '', 'Tercera\n\ncon un párrafo'], 3);
eq('three pages joined with their marks', three, '[page 1]\nPrimera página\n\n[page 2]\n\n\n[page 3]\nTercera\n\ncon un párrafo');
eq('…and split back, page by page', splitPages(three, 3), ['Primera página', '', 'Tercera\n\ncon un párrafo']);
eq('the scanned page read goes in its place', mergeScans(three, 3, [{ n: 2, markdown: '## ACTA\n- punto uno' }]),
  '[page 1]\nPrimera página\n\n[page 2]\n## ACTA\n- punto uno\n\n[page 3]\nTercera\n\ncon un párrafo');
eq('one page: no marks, the text is the page', mergeScans('', 1, [{ n: 1, markdown: 'ACTA DE LA REUNION' }]), 'ACTA DE LA REUNION');
eq('a page written «[page 9]» inside a page does not split it', splitPages(joinPages(['ver [page 9] abajo', 'b'], 2), 2), ['ver [page 9] abajo', 'b']);
console.log(`${n} cases: ${fails ? fails + ' wrong' : 'all right'}`);
process.exit(fails ? 1 : 0);
