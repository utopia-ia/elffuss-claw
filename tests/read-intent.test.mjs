// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
// Whether a message asks for the TEXT of a picture (media-intent.js asksForText): «léela», «¿qué pone?», «read it»…
// With a picture whose text was read, the turn is told to write that text out whole, as read (6-dic-2026: «leela» on a
// child's letter got a summary in tables, addressed to the child). Reading aloud is another thing (audio.speak). No
// browser, no model. The same test is in the chat, Claw and Code.
//
//   node tests/read-intent.test.mjs
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = ['site-chat/chat/media-intent.js', 'web/js/tools/media-intent.js'].map((p) => join(ROOT, p)).find(existsSync);
const { asksForText } = await import(pathToFileURL(file).href);

const POSITIVE = ['leela', 'léela', 'Léela por favor', 'léelo', 'lee la carta', 'lee lo que pone', 'léemela', '¿qué pone?', 'que pone en la imagen',
  '¿qué dice la carta?', 'qué hay escrito', 'transcríbela', 'transcribe el texto', 'pásala a texto', 'cópiame el texto', 'dame el texto de la foto',
  'read it', 'read this', 'can you read it?', 'what does it say?', "what's written on it", 'transcribe it', 'give me the text', 'copy the text'];
const NEGATIVE = ['léemela en voz alta', 'read it aloud', 'read it out loud', 'léelo en voz alta por favor', 'anímala', 'hazla en acuarela',
  '¿qué se ve?', 'what is in the picture?', 'describe it', 'hola', '', 'me gusta leer', 'I already read the book', 'el texto es largo',
  'lee el fichero main.js con el agente'];

let fails = 0;
for (const t of POSITIVE) if (!asksForText(t)) { fails++; console.log('FAIL positive:', JSON.stringify(t)); }
for (const t of NEGATIVE) if (asksForText(t)) { fails++; console.log('FAIL negative:', JSON.stringify(t)); }
console.log(`${POSITIVE.length} positives, ${NEGATIVE.length} negatives: ${fails ? fails + ' wrong' : 'all right'}`);
process.exit(fails ? 1 : 0);
