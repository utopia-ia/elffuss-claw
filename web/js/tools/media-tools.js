// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 UtopiaIA
// The media tools of the Elffuss assistants: pictures, music, sound effects, speech and video made in this browser by
// the elffuss-ai SDK (copied by pin into <docroot>/vendor/elffuss-ai/ with ai-sync.mjs). The same file is in the chat
// (elffuss-home site-chat/chat/), Claw and Code (web/js/tools/); each product paints its own cards and asks its own
// questions through the hooks it passes to createMediaTools().
//
//   image.generate(prompt, aspect?)        TextToImage    → a PNG            id img-…
//   image.markdown(image)                  Ocr            → the picture's text as Markdown, kept with it (and, when it
//                                                           is a page of text, as a document doc-… of the chat)
//   image.describe(image, question?)       ImageToText    → what a picture shows, in English (Florence-2)
//   audio.music(prompt, seconds?)          Music          → a WAV            id aud-…
//   audio.sfx(prompt, seconds?)            Sfx            → a WAV            id aud-…
//   audio.speak(text, lang?)               Speech         → a WAV            id aud-…
//   video.animate(image, preset?, …)       Video          → an MP4 or WebM   id vid-…   (image: an img-… of the chat)
//   video.generate(prompt, seconds?)       TextToVideo    → an MP4 or WebM   id vid-…
//
// A run: estimate() first (nothing downloaded; a device that cannot run it gets the reason, never a crash), the
// product's consent for what is still to download, the chat model unloaded (the graphics memory is the task's while
// it runs; a phone tab has about 2 GB), the task, dispose(), and the chat model loaded again. The result is kept in
// this browser (IndexedDB «elffuss-media», shared by the products of one origin) under an id the model can pass back
// later. Stopping aborts through the turn's signal: the SDK ends its Worker and every GPU buffer goes with it.

const DB = 'elffuss-media';
const STORE = 'media';

// ---------- The tools, as the model reads them ----------
// Image and audio models follow English best: the description is written in English whatever the user's language,
// except speech, which reads the user's own words.
// The audio tools (audio.music, audio.sfx, audio.speak) wait for their Spanish voice. While this is false they are
// not offered: not in MEDIA_TOOL_NAMES, not in the tool lines of the prompt, and their aliases go nowhere, so a call
// to one is an unknown tool. Voice notes (transcribe) do not depend on it.
export const AUDIO_TOOLS = true;
const isAudioTool = (name) => name.startsWith('audio.');
const offered = (name) => AUDIO_TOOLS || !isAudioTool(name);
export const MEDIA_TOOL_NAMES = ['image.generate', 'image.markdown', 'image.describe', 'audio.music', 'audio.sfx', 'audio.speak', 'video.animate', 'video.generate'].filter(offered);

const CATALOG = {
  en: [
    '- image.generate(prompt, aspect?, image?, strength?): make a picture. Write `prompt` in ENGLISH (translate the user\'s request): subject, style, light, colours. aspect: "1:1", "16:9" or "9:16". To change a picture of this chat («as a watercolour», «at night»), pass its id as image (img-…) and the change as prompt; strength 0.3 keeps it close, 0.9 almost a new one (0.7 by default)',
    '- image.markdown(image): read the text written in a picture of this chat (its id, img-…) at full resolution, as Markdown: every line in reading order, with headings, lists and tables. For a letter, a page, a screenshot, a receipt or a sign: what it SAYS. Quote it as read; do not make up what it does not say',
    '- image.describe(image, question?): look at a picture of this chat again (its id, img-…): what it shows, an automatic description in English. For the text written in it, image.markdown',
    '- audio.music(prompt, seconds?): make music. `prompt` in ENGLISH: genre, instruments, mood, tempo. seconds 5 to 60',
    '- audio.sfx(prompt, seconds?): make a sound effect. `prompt` in ENGLISH. seconds 1 to 20',
    '- audio.speak(text, lang?): read a text aloud. `text` in the user\'s language, as it should be heard; lang "es" or "en"',
    '- video.animate(image, preset?, seconds?): turn a picture of this chat into a short video with a camera move. image: its id (img-…); preset: "dolly-in", "orbit", "swing", "zoom-pan" or "vertigo"',
    '- video.generate(prompt, seconds?, start?, end?): make a video from a description. `prompt` in ENGLISH. seconds 1 to 5 is one shot; 6 to 9 tells a story (a keyframe every 3 seconds, then the moves between them): use it for «a video of 9 seconds», «tell a story», or when there is a start or end picture (start, end: img-… ids of this chat)',
  ],
  es: [
    '- image.generate(prompt, aspect?, image?, strength?): hacer una imagen. Escribe `prompt` en INGLÉS (traduce lo que pide el usuario): tema, estilo, luz, colores. aspect: "1:1", "16:9" o "9:16". Para cambiar una imagen de esta conversación («en acuarela», «de noche»), pasa su id en image (img-…) y el cambio en prompt; strength 0.3 la deja parecida, 0.9 casi nueva (0,7 por defecto)',
    '- image.markdown(image): leer el texto escrito en una imagen de esta conversación (su id, img-…) a resolución completa, en Markdown: cada línea en orden de lectura, con títulos, listas y tablas. Para una carta, una página, una captura, un tique o un cartel: lo que PONE. Cítalo tal como se lee; no inventes lo que no pone',
    '- image.describe(image, question?): volver a mirar una imagen de esta conversación (su id, img-…): lo que muestra, una descripción automática en inglés. Para el texto escrito en ella, image.markdown',
    '- audio.music(prompt, seconds?): hacer música. `prompt` en INGLÉS: género, instrumentos, ánimo, tempo. seconds de 5 a 60',
    '- audio.sfx(prompt, seconds?): hacer un efecto de sonido. `prompt` en INGLÉS. seconds de 1 a 20',
    '- audio.speak(text, lang?): leer un texto en voz alta. `text` en el idioma del usuario, tal como debe sonar; lang "es" o "en"',
    '- video.animate(image, preset?, seconds?): convertir una imagen de esta conversación en un vídeo corto con movimiento de cámara. image: su id (img-…); preset: "dolly-in", "orbit", "swing", "zoom-pan" o "vertigo"',
    '- video.generate(prompt, seconds?, start?, end?): hacer un vídeo a partir de una descripción. `prompt` en INGLÉS. seconds de 1 a 5 es un plano; de 6 a 9 cuenta una historia (un fotograma clave cada 3 segundos y el movimiento entre ellos): úsalo para «un vídeo de 9 segundos», «cuenta una historia» o si hay una imagen de inicio o de final (start, end: ids img-… de esta conversación)',
  ],
};

/** The tool lines for the system prompt. */
export function mediaToolLines(lang) { return CATALOG[lang === 'es' ? 'es' : 'en'].filter((l) => offered(/^- ([\w.]+)\(/.exec(l)[1])); }

/** The rule that goes with them: what the ids are for. */
export function mediaRule(lang) {
  return lang === 'es'
    ? 'Las imágenes, audios y vídeos de la conversación (los que haces y los que adjunta el usuario) tienen un id como img-k3x9, aud-… o vid-…: para usar uno, pasa su id. Tras hacer uno, no lo describas entero: ya se ve en la tarjeta.'
    : 'Pictures, audio and videos in the conversation (the ones you make and the ones the user attaches) have an id like img-k3x9, aud-… or vid-…: to use one, pass its id. After making one, do not describe it at length: the card shows it.';
}

/** Other names a model may use for the same tools (only those of the tools on offer). */
export const MEDIA_ALIASES = Object.fromEntries(Object.entries({
  generate_image: 'image.generate', image_generate: 'image.generate', make_image: 'image.generate', create_image: 'image.generate',
  text_to_image: 'image.generate', 'image.create': 'image.generate', 'image.make': 'image.generate', draw: 'image.generate',
  music: 'audio.music', make_music: 'audio.music', generate_music: 'audio.music', 'audio.generate_music': 'audio.music',
  sfx: 'audio.sfx', sound_effect: 'audio.sfx', make_sound: 'audio.sfx', 'audio.sound': 'audio.sfx',
  speak: 'audio.speak', tts: 'audio.speak', text_to_speech: 'audio.speak', say: 'audio.speak', 'audio.tts': 'audio.speak',
  describe_image: 'image.describe', image_describe: 'image.describe', 'image.look': 'image.describe', look_at_image: 'image.describe', see_image: 'image.describe', 'image.see': 'image.describe',
  'image.read': 'image.markdown', read_image: 'image.markdown', image_read: 'image.markdown', 'image.ocr': 'image.markdown', ocr: 'image.markdown',
  image_to_markdown: 'image.markdown', image_markdown: 'image.markdown', 'image.text': 'image.markdown', read_text: 'image.markdown', 'image.to_markdown': 'image.markdown',
  animate: 'video.animate', animate_image: 'video.animate', image_to_video: 'video.animate', 'image.animate': 'video.animate',
  generate_video: 'video.generate', make_video: 'video.generate', text_to_video: 'video.generate', 'video.create': 'video.generate',
}).filter(([, tool]) => offered(tool)));

/** The argument keys of the media tools, for parsers that read loose JSON by key. */
export const MEDIA_KEYS = ['prompt', 'text', 'image', 'aspect', 'preset', 'lang', 'size', 'voice', 'path', 'question', 'strength', 'start', 'end', 'seconds'];

export const isMediaTool = (name) => MEDIA_TOOL_NAMES.includes(name);

// ---------- What each tool runs ----------
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
const clamp = (v, lo, hi) => (v == null ? undefined : Math.min(hi, Math.max(lo, v)));
const str = (v) => (v == null ? '' : String(v)).trim();
const ASPECT_OK = ['1:1', '4:3', '3:2', '16:9', '3:4', '2:3', '9:16'];
const PRESET_OK = ['dolly-in', 'orbit', 'swing', 'zoom-pan', 'vertigo'];
const VIDEO_ASPECT = { '16:9': '16:9', '9:16': '9:16', '1:1': '1:1' };
const GEN_SIZE = { '16:9': '832x480', '9:16': '480x832' };

const SPEC = {
  'image.generate': {
    module: 'text-to-image', cls: 'TextToImage', kind: 'image', prefix: 'img',
    // `image`: a picture of the chat to start from (SANA from a picture); its prompt then leads with what the picture
    // shows (its description, image.describe) when the text is only a change («as a watercolour»): pics.caption.
    args: (a) => ({ prompt: str(a.prompt ?? a.text ?? a.description), aspect: ASPECT_OK.includes(str(a.aspect)) ? str(a.aspect) : undefined, seed: num(a.seed),
      image: /^img-/.test(str(a.image ?? a.source ?? a.from)) ? str(a.image ?? a.source ?? a.from) : undefined, strength: clamp(num(a.strength), 0.1, 1) }),
    need: (o) => (o.prompt ? null : 'prompt'),
    images: (o) => (o.image ? { image: o.image } : {}),
    estimate: (mod, o, env) => mod.TextToImage.estimate(env),
    exec: (task, o, _img, signal, mod, pics) => {
      if (!pics.image) return task.generate({ prompt: o.prompt, ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.seed != null ? { seed: o.seed } : {}) }, { signal });
      const prompt = pics.caption && mod.composePrompt ? mod.composePrompt(pics.caption, o.prompt).prompt : o.prompt;
      return task.generate({ prompt, image: pics.image.blob, ...(o.strength != null ? { strength: o.strength } : {}), ...(o.seed != null ? { seed: o.seed } : {}) }, { signal });
    },
  },
  // Reading the text of a picture: the SDK's OCR at full resolution, as Markdown, kept with the picture (read()).
  'image.markdown': {
    module: 'ocr', cls: 'Ocr', kind: 'image', prefix: 'img', image: true, markdown: true,
    args: (a) => ({ image: str(a.image ?? a.id ?? a.media) }),
    need: () => null,
  },
  // Looking again at a picture: Florence-2 (elffuss-ai image-to-text), its description kept with the picture (describe()).
  'image.describe': {
    module: 'image-to-text', cls: 'ImageToText', kind: 'image', prefix: 'img', image: true, describe: true,
    args: (a) => ({ image: str(a.image ?? a.id ?? a.media), question: str(a.question ?? a.q) }),
    need: () => null,
  },
  'audio.music': {
    module: 'audio', cls: 'Music', kind: 'audio', prefix: 'aud',
    args: (a) => ({ prompt: str(a.prompt ?? a.text ?? a.description), seconds: clamp(num(a.seconds ?? a.duration), 5, 60) ?? 20, seed: num(a.seed) }),
    need: (o) => (o.prompt ? null : 'prompt'),
    estimate: (mod, o, env) => mod.Music.estimate(env),
    exec: (task, o, _img, signal) => task.run({ prompt: o.prompt, seconds: o.seconds, ...(o.seed != null ? { seed: o.seed } : {}) }, { signal }),
  },
  'audio.sfx': {
    module: 'audio', cls: 'Sfx', kind: 'audio', prefix: 'aud',
    args: (a) => ({ prompt: str(a.prompt ?? a.text ?? a.description), seconds: clamp(num(a.seconds ?? a.duration), 1, 20) ?? 5, seed: num(a.seed) }),
    need: (o) => (o.prompt ? null : 'prompt'),
    estimate: (mod, o, env) => mod.Sfx.estimate(env),
    exec: (task, o, _img, signal) => task.run({ prompt: o.prompt, seconds: o.seconds, ...(o.seed != null ? { seed: o.seed } : {}) }, { signal }),
  },
  'audio.speak': {
    module: 'audio', cls: 'Speech', kind: 'audio', prefix: 'aud',
    // The language of the chat when the model leaves it out: in Spanish the SDK reads with a voice from Spain.
    args: (a, lang) => ({ text: str(a.text ?? a.prompt), lang: ['es', 'en'].includes(str(a.lang)) ? str(a.lang) : lang }),
    need: (o) => (o.text ? null : 'text'),
    // The language picks the model (Elffuss's own voice in Spanish, Kokoro in English): the estimate is that model's.
    estimate: (mod, o, env) => mod.Speech.estimate({ ...env, lang: o.lang }),
    exec: (task, o, _img, signal) => task.run({ text: o.text, lang: o.lang }, { signal }),
  },
  'video.animate': {
    module: 'video', cls: 'Video', kind: 'video', prefix: 'vid', image: true,
    args: (a) => ({ image: str(a.image ?? a.id ?? a.media), preset: PRESET_OK.includes(str(a.preset)) ? str(a.preset) : undefined,
      seconds: clamp(num(a.seconds ?? a.duration), 2, 15), aspect: VIDEO_ASPECT[str(a.aspect)] }),
    need: () => null,
    estimate: (mod, o, env) => mod.Video.estimate({ ...env, ...(o.seconds ? { seconds: o.seconds } : {}), ...(o.aspect ? { aspect: o.aspect } : {}) }),
    exec: (task, o, img, signal) => task.run(img, { ...(o.preset ? { preset: o.preset } : {}), ...(o.seconds ? { seconds: o.seconds } : {}), ...(o.aspect ? { aspect: o.aspect } : {}), signal }),
  },
  'video.generate': {
    module: 'video-gen', cls: 'TextToVideo', kind: 'video', prefix: 'vid',
    // One shot (1 to 5 s, Wan 2.1) or a story (6 to 9 s, or a start or end picture: keyframes every 3 s with SANA and
    // the moves between them with Wan 2.1 VACE, video-gen's StoryVideo).
    args: (a) => {
      const secs = clamp(num(a.seconds ?? a.duration), 1, 9);
      const start = /^img-/.test(str(a.start)) ? str(a.start) : undefined, end = /^img-/.test(str(a.end)) ? str(a.end) : undefined;
      const story = (secs != null && secs > 5) || !!start || !!end;
      return { prompt: str(a.prompt ?? a.text ?? a.description), seconds: story ? (secs != null && secs > 5 ? secs : 9) : clamp(secs, 1, 5), story, start, end,
        aspect: VIDEO_ASPECT[str(a.aspect)], size: GEN_SIZE[str(a.aspect)] || (/^\d+x\d+$/.test(str(a.size)) ? str(a.size) : undefined), seed: num(a.seed) };
    },
    need: (o) => (o.prompt || (o.start && o.end) ? null : 'prompt'),
    images: (o) => ({ ...(o.start ? { start: o.start } : {}), ...(o.end ? { end: o.end } : {}) }),
    storyCls: 'StoryVideo',
    // video-gen's estimates are functions of the module: estimate(opts, env), estimateStory(opts, env).
    estimate: (mod, o, env) => (o.story
      ? mod.estimateStory({ seconds: o.seconds, size: o.size || mod.STORY_SIZES[o.aspect || '16:9'] }, env)
      : mod.estimate({ ...(o.seconds ? { seconds: o.seconds } : {}), ...(o.size ? { size: o.size } : {}) }, env)),
    exec: async (task, o, _img, signal, mod, pics) => {
      if (!o.story) return task.run(null, { prompt: o.prompt, ...(o.seconds ? { seconds: o.seconds } : {}), ...(o.size ? { size: o.size } : {}), ...(o.seed != null ? { seed: o.seed } : {}), signal });
      const photos = {};
      let size = o.size || mod.STORY_SIZES[o.aspect || '16:9'];
      for (const k of ['start', 'end']) if (pics[k]) { const r = await mod.readPhoto(pics[k].blob); photos[k] = r.picture; size = r.size; }
      const seed = o.seed ?? (crypto.getRandomValues(new Uint32Array(1))[0] >>> 1);
      const plan = mod.planStory({ prompt: o.prompt, seconds: o.seconds, start: !!photos.start, end: !!photos.end, seed, lang: 'en' });
      if (!plan.style && pics.caption) plan.style = pics.caption.slice(0, 240);
      const kf = await task.keyframes({ plan, size, ...photos, signal });
      return task.clips({ plan, size, keyframes: kf.keyframes, ...photos, signal });
    },
  },
};

/** The kind of media a tool makes ('image', 'audio', 'video'). */
export const mediaKindOf = (tool) => SPEC[tool]?.kind || null;

// ---------- Words ----------
const W = {
  en: {
    needs: (k) => `Missing ${k}`,
    noImage: 'No picture to animate: make one with image.generate or ask the user to attach one, then pass its id.',
    notImage: (id) => `${id} is not a picture of this chat.`,
    stopped: 'Stopped',
    denied: 'The user did not allow the download, so nothing was made. Say so and do not try again.',
    made: { image: 'Picture', audio: 'Audio', video: 'Video' },
    seen: (id, d) => describedLine({ id, described: d }, 'en'),
    unseen: (r) => `(the picture could not be looked at${r ? `: ${r}` : ''}; say so if asked what it shows, and do not guess)`,
    unread: (r) => `(the text of the picture could not be read${r ? `: ${r}` : ''}; say so if asked what it says, and do not guess)`,
    done: (kind, id, extra) => `${W.en.made[kind]} ${id} made${extra ? ` (${extra})` : ''} and shown to the user, with a download button. To use it later, pass "${id}".`,
    failed: (m) => `It could not be made: ${m}`,
    reasons: {
      'webgpu-unavailable': 'this browser has no usable WebGPU', 'no-webgpu': 'this browser has no usable WebGPU', 'no-adapter': 'this browser offers no graphics adapter',
      'software-adapter': 'WebGPU only has a software adapter here', 'shader-f16': 'the graphics card lacks 16-bit shaders (shader-f16)',
      'no-shader-f16': 'the graphics card lacks 16-bit shaders (shader-f16)', memory: 'this device does not have enough memory for this model',
      'not-enough-memory': 'the graphics card does not have enough memory for this model', 'gpu-limits': 'the graphics card does not allow buffers this large',
      'buffers-too-small': 'the graphics card does not allow buffers this large', 'store-unavailable': 'the Elffuss model store does not answer right now',
      'webcodecs-unavailable': 'this browser cannot encode video (no WebCodecs)', 'offscreencanvas-unavailable': 'this browser cannot draw off screen',
      'webgl2-unavailable': 'this browser has no WebGL 2', 'device-unsupported': 'this device cannot run this model', 'no-webgpu-variant': 'this model has no WebGPU version',
      'not-in-registry': 'this model is not available yet', 'sdk-unavailable': 'the media tools did not load on this page',
    },
    cannot: (r) => `It cannot be made on this device: ${r}.`,
    stage: {
      checking: 'Checking the model…', loading: 'Loading the model…', ready: 'Model ready', done: 'Done',
      downloading: (a, b, p) => `Downloading the model · ${a} of ${b} · ${p} %`,
      encode: 'Reading the description…', step: (i, n) => `Step ${i} of ${n}`, decode: 'Decoding…', 'encode-png': 'Saving the picture…',
      depth: 'Measuring the depth…', inpaint: 'Painting behind what is near…', render: (i, n) => `Frame ${i} of ${n}`, mux: 'Writing the video file…',
      phonemes: 'Reading the text…', chunk: (i, n) => `Sentence ${i} of ${n}`, load: 'Loading the model…', download: 'Downloading the model…',
      unload: 'Freeing the graphics card…', working: 'Working…', running: 'Looking at the picture…', reading: 'Reading the text…',
      page: (i, n) => `Reading scanned page ${i} of ${n}…`,
      keyframe: (i, n) => `Keyframe ${i} of ${n}`, clip: (i, n) => `Shot ${i} of ${n}`,
    },
  },
  es: {
    needs: (k) => `Falta ${k}`,
    noImage: 'No hay imagen que animar: haz una con image.generate o pide al usuario que adjunte una, y pasa su id.',
    notImage: (id) => `${id} no es una imagen de esta conversación.`,
    stopped: 'Parado',
    denied: 'El usuario no ha permitido la descarga, así que no se ha hecho nada. Dilo y no vuelvas a intentarlo.',
    made: { image: 'Imagen', audio: 'Audio', video: 'Vídeo' },
    seen: (id, d) => describedLine({ id, described: d }, 'es'),
    unseen: (r) => `(no se pudo describir la imagen${r ? `: ${r}` : ''}; si te preguntan qué muestra, dilo así y no lo inventes)`,
    unread: (r) => `(no se pudo leer el texto de la imagen${r ? `: ${r}` : ''}; si te preguntan qué pone, dilo así y no lo inventes)`,
    done: (kind, id, extra) => `${W.es.made[kind]} ${id} hecho${extra ? ` (${extra})` : ''} y mostrado al usuario, con un botón para descargarlo. Para usarlo después, pasa "${id}".`,
    failed: (m) => `No se ha podido hacer: ${m}`,
    reasons: {
      'webgpu-unavailable': 'este navegador no tiene WebGPU utilizable', 'no-webgpu': 'este navegador no tiene WebGPU utilizable', 'no-adapter': 'este navegador no ofrece ningún adaptador gráfico',
      'software-adapter': 'aquí WebGPU solo tiene un adaptador por software', 'shader-f16': 'la tarjeta gráfica no admite shaders de 16 bits (shader-f16)',
      'no-shader-f16': 'la tarjeta gráfica no admite shaders de 16 bits (shader-f16)', memory: 'este dispositivo no tiene memoria suficiente para este modelo',
      'not-enough-memory': 'la tarjeta gráfica no tiene memoria suficiente para este modelo', 'gpu-limits': 'la tarjeta gráfica no permite búferes tan grandes',
      'buffers-too-small': 'la tarjeta gráfica no permite búferes tan grandes', 'store-unavailable': 'el almacén de modelos de Elffuss no responde ahora',
      'webcodecs-unavailable': 'este navegador no puede codificar vídeo (no tiene WebCodecs)', 'offscreencanvas-unavailable': 'este navegador no puede dibujar fuera de pantalla',
      'webgl2-unavailable': 'este navegador no tiene WebGL 2', 'device-unsupported': 'este dispositivo no puede ejecutar este modelo', 'no-webgpu-variant': 'este modelo no tiene versión para WebGPU',
      'not-in-registry': 'este modelo aún no está disponible', 'sdk-unavailable': 'las herramientas de imagen, audio y vídeo no han cargado en esta página',
    },
    cannot: (r) => `No se puede hacer en este dispositivo: ${r}.`,
    stage: {
      checking: 'Comprobando el modelo…', loading: 'Cargando el modelo…', ready: 'Modelo listo', done: 'Hecho',
      downloading: (a, b, p) => `Descargando el modelo · ${a} de ${b} · ${p} %`,
      encode: 'Leyendo la descripción…', step: (i, n) => `Paso ${i} de ${n}`, decode: 'Decodificando…', 'encode-png': 'Guardando la imagen…',
      depth: 'Midiendo la profundidad…', inpaint: 'Pintando lo que queda detrás…', render: (i, n) => `Fotograma ${i} de ${n}`, mux: 'Escribiendo el vídeo…',
      phonemes: 'Leyendo el texto…', chunk: (i, n) => `Frase ${i} de ${n}`, load: 'Cargando el modelo…', download: 'Descargando el modelo…',
      unload: 'Liberando la tarjeta gráfica…', working: 'Trabajando…', running: 'Mirando la imagen…', reading: 'Leyendo el texto…',
      page: (i, n) => `Leyendo la página escaneada ${i} de ${n}…`,
      keyframe: (i, n) => `Fotograma clave ${i} de ${n}`, clip: (i, n) => `Plano ${i} de ${n}`,
    },
  },
};
const words = (lang) => W[lang === 'es' ? 'es' : 'en'];

const fmtBytes = (n, lang) => {
  const loc = lang === 'es' ? 'es-ES' : 'en-US';
  return n >= 1e9 ? new Intl.NumberFormat(loc, { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(n / 1e9) + ' GB'
    : new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(Math.max(1, n / 1e6)) + ' MB';
};
export { fmtBytes as formatBytes };

/**
 * One progress event of a task, in the user's words: { text, pct } (pct null when there is no measure).
 * Events: { status: checking|downloading|loading|ready|running|done, loaded, total, stage, step, steps, frame, frames, index, count, chunk, chunks }.
 */
/**
 * What a story's progress event says for a product that draws it: { stage: 'keyframe'|'clip'|…, index, count,
 * done, image? } with a keyframe made as `image` ({ width, height, rgba }), and for a clip its number and count.
 */
export function storyEvent(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.stage === 'keyframe') return { stage: 'keyframe', index: p.index, count: p.count, done: !!p.done, ...(p.done && p.image ? { image: p.image } : {}) };
  if (p.stage === 'clip') return { stage: 'clip', index: p.clip, count: p.clips, done: !!p.done, step: p.index, steps: p.count };
  return p.stage ? { stage: p.stage } : null;
}

export function progressWords(p, lang) {
  const s = words(lang).stage;
  if (!p || typeof p !== 'object') return { text: s.working, pct: null };
  if (p.phase === 'unload') return { text: s.unload, pct: null };
  if (p.status === 'downloading' && p.total) {
    const pct = Math.min(100, Math.floor((p.loaded / p.total) * 100));
    return { text: s.downloading(fmtBytes(p.loaded || 0, lang), fmtBytes(p.total, lang), pct), pct };
  }
  const st = p.stage;
  if (st === 'keyframe' && Number.isFinite(p.index) && p.count > 0) return { text: s.keyframe(p.index + 1, p.count), pct: Math.round(((p.index + (p.done ? 1 : 0.5)) / p.count) * 30) };
  if (st === 'clip' && Number.isFinite(p.clip) && p.clips > 0) {
    const part = p.done ? 1 : Number.isFinite(p.index) && p.count > 0 ? (p.index + 1) / p.count : 0;
    return { text: s.clip(p.clip + 1, p.clips) + (p.done ? '' : Number.isFinite(p.index) && p.count > 0 ? ` · ${p.index + 1}/${p.count}` : ''), pct: 30 + Math.round(((p.clip + part) / p.clips) * 70) };
  }
  const of = (i, n) => (Number.isFinite(i) && Number.isFinite(n) && n > 0 ? [i, n] : null);
  const pair = of(p.step, p.steps) || of(p.frame, p.frames) || of(p.chunk, p.chunks) || (Number.isFinite(p.index) && p.count > 1 ? [p.index + 1, p.count] : null);
  if (p.status === 'running' && st && s[st]) {
    const v = s[st];
    if (typeof v === 'function') return pair ? { text: v(...pair), pct: Math.round((pair[0] / pair[1]) * 100) } : { text: s.working, pct: null };
    return { text: v, pct: null };
  }
  if (st && typeof s[st] === 'string') return { text: s[st], pct: null };
  if (typeof s[p.status] === 'string') return { text: s[p.status], pct: p.status === 'done' ? 100 : null };
  return { text: s.working, pct: null };
}

// ---------- The media store (IndexedDB) ----------
// The connection is forgotten when the browser closes it (Safari does it on its own: a tab asleep in the background,
// memory pressure, storage evicted; every later transaction() threw «The database connection is closing») or when
// another tab asks for a new version, and a transaction that could not start or that the browser aborted runs ONCE
// more on a new connection. An aborted transaction wrote nothing, so nothing is written twice.
let dbp = null;
const mem = new Map();          // when the browser refuses IndexedDB: this visit only
function openDb() {
  if (dbp) return dbp;
  const p = dbp = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'id' });
      s.createIndex('chat', 'chat', { unique: false });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { if (dbp === p) dbp = null; };
      db.onversionchange = () => { db.close(); if (dbp === p) dbp = null; };
      resolve(db);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return p;
}
const CONNECTION_LOST = new Set(['InvalidStateError', 'AbortError', 'UnknownError']);
async function tx(mode, fn) {
  for (let retried = false; ; retried = true) {
    const p = openDb();
    const db = await p;
    if (!db) { const out = fn(null); return out && 'result' in out ? out.result : out; }
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const out = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      });
    } catch (e) {
      if (retried || !CONNECTION_LOST.has(e?.name)) throw e;
      if (dbp === p) dbp = null;
      try { db.close(); } catch { /* already closing */ }
    }
  }
}
const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
function newMediaId(prefix) {
  const r = crypto.getRandomValues(new Uint8Array(4));
  return prefix + '-' + [...r].map((b) => ID_CHARS[b % ID_CHARS.length]).join('');
}
export const PREFIX = { image: 'img', audio: 'aud', video: 'vid', doc: 'doc' };

/** How much of a picture's text the model reads with the message (characters, whole lines); the rest is cut and said. */
export const TEXT_BUDGET = 6000;

/**
 * A picture's text as the model reads it: a head that says it was read at full resolution, the Markdown (at most
 * TEXT_BUDGET characters, whole lines) and an end line, so where it stops is never in doubt.
 */
export function textBlock(id, read, lang) {
  const es = lang === 'es';
  const md = String(read?.markdown || '').trim();
  const lines = md.split('\n');
  let kept = lines, cut = false;
  if (md.length > TEXT_BUDGET) {
    kept = [];
    let n = 0;
    for (const l of lines) { if (n + l.length + 1 > TEXT_BUDGET) break; kept.push(l); n += l.length + 1; }
    cut = true;
  }
  const total = lines.filter((l) => l.trim()).length, shown = kept.filter((l) => l.trim()).length;
  const doubt = read?.lowConfidence ? (es ? ' (lectura dudosa: puede tener errores)' : ' (an uncertain reading: it may have mistakes)') : '';
  const part = cut ? (es ? `; solo las primeras ${shown} líneas de ${total}` : `; only the first ${shown} of ${total} lines`) : '';
  return es
    ? `[${id}] Texto leído en la imagen, a resolución completa y en orden de lectura${doubt}${part}:\n${kept.join('\n')}\n[fin del texto de ${id}]`
    : `[${id}] Text read in the picture, at full resolution, in reading order${doubt}${part}:\n${kept.join('\n')}\n[end of the text of ${id}]`;
}

/**
 * What the model reads about a picture it has looked at, or null when it has not: its text as read (rec.read, from
 * image.markdown) and what it shows (rec.described.caption, from image.describe). The caption is Florence-2's, always
 * in English and sometimes wrong: it says so. A picture looked at before the text reader existed keeps the text
 * Florence-2 read at low resolution, said as such.
 */
export function describedLine(rec, lang) {
  const es = lang === 'es';
  const d = rec?.described, r = rec?.read;
  const cap = String(d?.caption || '').trim();
  const out = [];
  if (cap) out.push(es ? `[${rec.id}] Descripción automática de lo que se ve (en inglés; puede equivocarse): ${cap}` : `[${rec.id}] Automatic description of what it shows (it may be wrong): ${cap}`);
  if (r && String(r.markdown || '').trim()) out.push(textBlock(rec.id, r, lang));
  else if (r) out.push(es ? `[${rec.id}] No tiene texto escrito.` : `[${rec.id}] There is no written text in it.`);
  else if (String(d?.text || '').trim()) {
    const txt = String(d.text).trim();
    out.push(es ? `[${rec.id}] Texto visible (leído a baja resolución, puede estar mal): «${txt}»` : `[${rec.id}] Visible text (read at low resolution, it may be wrong): "${txt}"`);
  } else if (cap) out[0] += es ? ' · Sin texto visible.' : ' · No visible text.';
  return out.length ? out.join('\n') : null;
}

/** Share of a picture covered by the boxes of its lines (0-1). */
export function textCoverage(out) {
  const area = (out?.width || 0) * (out?.height || 0);
  if (!(area > 0)) return 0;
  let s = 0;
  for (const l of out.lines || []) { const b = l.box; if (b) s += Math.max(0, b.xmax - b.xmin) * Math.max(0, b.ymax - b.ymin); }
  return Math.min(1, s / area);
}

/**
 * A picture that is a page of text (a letter, a screenshot, a receipt): what it says is all there is to it, so it is
 * not described (Florence-2's caption of a page is «a page of text» at best, and invents at worst).
 */
export const isTextPage = (read) => !!read && ((read.lines >= 8 && read.coverage >= 0.06) || read.coverage >= 0.2);

/**
 * How the text reader runs on a phone or tablet (a coarse pointer), measured on a phone on 19-dic-2026: on WebGPU a
 * long screenshot (180 wide lines) took the tab over its memory limit and the browser closed it, while on WebAssembly
 * the same page, the child's letter and a 4000 × 3000 photo all read, one after the other in the same tab. The
 * detector's input is also kept within a budget there (the SDK's maxDetPixels), as measured.
 */
export const PHONE_OCR = Object.freeze({ device: 'wasm', maxDetPixels: 2.4e6 });
const onPhone = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;

/**
 * How long a phone waits after a picture model's Worker ends before the next model loads, measured on a phone on
 * 19-dic-2026: the browser gives an ended Worker's memory back a moment after terminate(), and the chat model loading
 * at once after the text reader took the tab over its memory limit (three tries out of three); a few seconds later it
 * loaded and answered.
 */
export const PHONE_SETTLE_MS = 6000;

/** Fewest lines of text for the Markdown to be kept as a document of the chat too (Mis documentos). */
export const DOC_MIN_LINES = 3;

/**
 * Keep a media item: { kind: image|audio|video|doc, mime, blob, name?, chat?, source: 'made'|'attached'|'voice', meta? }.
 * Returns the stored record without its blob ({ id, kind, mime, name, size, created, … }).
 */
export async function putMedia(item) {
  let id;
  for (let k = 0; k < 5; k++) { id = newMediaId(PREFIX[item.kind] || 'med'); if (!(await getMedia(id))) break; }
  const rec = { id, kind: item.kind, mime: item.mime || item.blob?.type || '', name: item.name || id, size: item.blob?.size || 0,
    created: Date.now(), chat: item.chat || null, source: item.source || 'made', meta: item.meta || {}, blob: item.blob, text: item.text };
  await tx('readwrite', (s) => (s ? s.put(rec) : (mem.set(id, rec), null)));
  const { blob, text, ...head } = rec;
  return head;
}

/** A stored media item with its blob, or null. */
export async function getMedia(id) {
  if (!id) return null;
  const r = await tx('readonly', (s) => (s ? s.get(String(id)) : { result: mem.get(String(id)) })).catch(() => null);
  return r || null;
}

/** The newest item of a kind in a chat (what a model that leaves the id out means), or null. */
export async function latestMedia(kind, chat) {
  const all = await tx('readonly', (s) => (s ? (chat ? s.index('chat').getAll(chat) : s.getAll()) : { result: [...mem.values()].filter((r) => !chat || r.chat === chat) })).catch(() => []);
  return (all || []).filter((r) => r.kind === kind).sort((a, b) => b.created - a.created)[0] || null;
}

/** Give items attached before their chat existed to that chat. */
export async function setMediaChat(ids, chat) {
  for (const id of ids || []) {
    const r = await getMedia(id);
    if (r && r.chat !== chat) { r.chat = chat; await tx('readwrite', (s) => (s ? s.put(r) : (mem.set(id, r), null))).catch(() => {}); }
  }
}

/** Remove the items of a chat (when the chat is deleted). */
export async function removeChatMedia(chat) {
  if (!chat) return;
  const all = await tx('readonly', (s) => (s ? s.index('chat').getAllKeys(chat) : { result: [...mem.values()].filter((r) => r.chat === chat).map((r) => r.id) })).catch(() => []);
  for (const id of all || []) await tx('readwrite', (s) => (s ? s.delete(id) : (mem.delete(id), null))).catch(() => {});
}

const urls = new Map();
/** An object URL of a stored item (made once per visit), or null. */
export async function mediaUrl(id) {
  if (urls.has(id)) return urls.get(id);
  const r = await getMedia(id);
  if (!r?.blob) return null;
  const u = URL.createObjectURL(r.blob);
  urls.set(id, u);
  return u;
}

/** A file name to download a stored item with. */
export function downloadName(rec) {
  const ext = /png/.test(rec.mime) ? 'png' : /jpe?g/.test(rec.mime) ? 'jpg' : /webp/.test(rec.mime) ? 'webp' : /wav/.test(rec.mime) ? 'wav'
    : /mp4/.test(rec.mime) ? 'mp4' : /webm/.test(rec.mime) ? 'webm' : /ogg/.test(rec.mime) ? 'ogg' : /mpeg/.test(rec.mime) ? 'mp3' : 'bin';
  const base = String(rec.name || rec.id).replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || rec.id;
  return `${base}.${ext}`;
}

// ---------- Running a tool ----------
/**
 * @param {{ base: string|URL, lang: () => 'es'|'en',
 *   unloadLlm: () => Promise<void>, reloadLlm: () => Promise<void>|void,
 *   consent: (q: { tool: string, kind: string, bytes: number, total: number }) => Promise<boolean>,
 *   load?: (module: string) => Promise<any> }} hooks
 *   `base`: the URL of vendor/elffuss-ai/ (ends with /). `load` replaces the SDK import (tests).
 */
export function createMediaTools(hooks) {
  const base = new URL(String(hooks.base), globalThis.location?.href).href;
  const mods = new Map();
  const load = hooks.load || ((m) => import(new URL(`sdk/${m}/index.js`, base).href));
  const module = (m) => { if (!mods.has(m)) { const p = load(m); p.catch(() => mods.delete(m)); mods.set(m, p); } return mods.get(m); };
  let store = null, runtime = null;
  const env = async () => {
    if (!store) store = (await import(new URL('sdk/core/store-client.js', base).href)).createStoreClient();
    if (!runtime) runtime = (await import(new URL('sdk/core/runtimes.js', base).href)).runtimeUrls({ variant: 'webgpu', base: new URL('runtimes/', base).href });
    return { store, runtime };
  };
  let busy = null;   // one media task at a time: they all want the whole graphics card
  // After a picture model on a phone, the next model waits until the ended Worker's memory is back (PHONE_SETTLE_MS).
  const settle = (task) => (task && onPhone() ? new Promise((r) => setTimeout(r, hooks.settleMs?.() ?? PHONE_SETTLE_MS)) : null);

  /**
   * Run one call. Returns what the product's dispatcher returns: { text (what the model reads), result (what the card
   * shows and the chat stores), end (the turn is over), say? (what the user reads if the turn closes on it) }.
   * `onProgress({ text, pct })` paints the card while it runs. Throws an AbortError when `signal` stops it.
   */
  async function run(call, { signal, onProgress = () => {}, chat = null, lang = hooks.lang() } = {}) {
    const w = words(lang);
    const spec = SPEC[call.tool];
    if (!spec) return { text: 'ERROR: unknown tool ' + call.tool, result: { error: call.tool } };
    const o = spec.args(call.args || {}, lang);
    const summary = { tool: call.tool, ...(o.prompt ? { prompt: o.prompt.slice(0, 300) } : {}), ...(o.text ? { text: o.text.slice(0, 300) } : {}), ...(o.image ? { image: o.image } : {}) };
    const missing = spec.need(o);
    if (missing) return { text: 'ERROR: ' + w.needs(missing), result: { ...summary, error: w.needs(missing) } };
    let img = null;
    if (spec.image) {
      const rec = o.image ? await getMedia(o.image) : await latestMedia('image', chat);
      if (!rec) return { text: 'ERROR: ' + (o.image ? w.notImage(o.image) : w.noImage), result: { ...summary, error: o.image ? w.notImage(o.image) : w.noImage } };
      if (rec.kind !== 'image') return { text: 'ERROR: ' + w.notImage(rec.id), result: { ...summary, error: w.notImage(rec.id) } };
      img = rec.blob; summary.image = rec.id;
    }
    // The pictures a call names besides `image` (image.generate's picture to start from, a story's start and end):
    // each read here, and the first one's description (looked at once, kept with it) for the prompt.
    const pics = {};
    for (const [k, id] of Object.entries(spec.images ? spec.images(o) : {})) {
      const rec = await getMedia(id);
      if (!rec || rec.kind !== 'image') return { text: 'ERROR: ' + w.notImage(id), result: { ...summary, error: w.notImage(id) } };
      pics[k] = rec; summary[k] = id;
    }
    const first = pics.image || pics.start || pics.end;
    if (first) {
      const d = first.described || (await describe(first.id, { signal, onProgress, lang }).catch(() => null));
      if (d && !d.reason && d.caption) pics.caption = d.caption;
    }
    const stop = () => Object.assign(new Error('stopped'), { name: 'AbortError' });
    if (signal?.aborted) throw stop();
    // Reading a picture's text: the Markdown, kept with it, is what the model reads; the turn goes on.
    if (spec.markdown) {
      const r = await read(summary.image, { signal, onProgress, lang, chat });
      if (r.error != null || r.reason) {
        const say = r.reason === 'denied' ? w.unread('') : w.unread(r.error || '');
        return { text: say, say: '', result: { ...summary, error: r.reason === 'denied' ? '' : r.error, denied: r.reason === 'denied', need: r.bytes || null, kindNeeded: 'vision' } };
      }
      return { text: describedLine({ id: summary.image, read: r }, lang), result: { ...summary, read: { lines: r.lines, chars: r.markdown.length, lowConfidence: !!r.lowConfidence, doc: r.doc || null } } };
    }
    // Looking again at a picture: the description, kept with it, is what the model reads; the turn goes on.
    if (spec.describe) {
      const d = await describe(summary.image, { signal, onProgress, lang, fresh: !!o.question && !(await getMedia(summary.image))?.described?.text });
      if (d.error != null || d.reason) {
        const say = d.reason === 'denied' ? w.unseen('') : w.unseen(d.error || '');
        return { text: say, say: '', result: { ...summary, error: d.reason === 'denied' ? '' : d.error, denied: d.reason === 'denied', need: d.bytes || null, kindNeeded: 'vision' } };
      }
      return { text: w.seen(summary.image, d), result: { ...summary, described: { caption: d.caption, text: d.text } } };
    }
    while (busy) { try { await busy; } catch { /* the previous one reported its own end */ } }
    let release;
    busy = new Promise((r) => { release = r; });
    let unloaded = false, task = null;
    try {
      onProgress({ text: w.stage.checking, pct: null });
      let mod, e;
      try { mod = await module(spec.module); e = await env(); } catch (err) { console.warn('[media] the SDK did not load', err); }
      // 1. Can it run here, and what is still to download? Nothing is downloaded to know.
      let est;
      if (!mod || !e) est = { fits: false, reason: 'sdk-unavailable' };
      else try { est = await spec.estimate(mod, o, { store: e.store }); } catch (err) { est = { fits: false, reason: err?.code || 'device-unsupported' }; }
      if (!est.fits) {
        const why = w.reasons[est.reason] || est.reason || w.reasons['device-unsupported'];
        const say = w.cannot(why);
        return { text: say, say, result: { ...summary, cannot: true, reason: est.reason, error: say }, end: true };
      }
      // 2. The first time, the user agrees to what is missing.
      const toGet = est.missingBytes == null ? est.downloadBytes : est.missingBytes;
      if (toGet > 0) {
        const ok = await hooks.consent({ tool: call.tool, kind: spec.kind, bytes: toGet, total: est.downloadBytes || toGet });
        if (signal?.aborted) throw stop();
        if (!ok) return { text: w.denied, say: '', result: { ...summary, denied: true, need: toGet, kindNeeded: spec.kind }, end: true };
      }
      // 3. The chat model leaves the graphics card to the task.
      onProgress({ text: w.stage.unload, pct: null });
      await hooks.unloadLlm();
      unloaded = true;
      if (signal?.aborted) throw stop();
      const Cls = mod[o.story && spec.storyCls ? spec.storyCls : spec.cls];
      // A story's progress also carries its pictures (keyframes made, a clip's previews) for a product that draws them.
      task = new Cls({ store: e.store, runtime: e.runtime, onProgress: (p) => { try { onProgress({ ...progressWords(p, lang), ...(o.story ? { story: storyEvent(p) } : {}) }); } catch { /* painting */ } } });
      let out;
      try {
        out = await spec.exec(task, o, img, signal, mod, pics);
      } catch (err) {
        if (signal?.aborted || err?.code === 'aborted' || err?.name === 'AbortError') throw stop();
        const m = err?.message || String(err);
        return { text: 'ERROR: ' + w.failed(m), say: w.failed(m), result: { ...summary, error: w.failed(m) }, end: true };
      }
      // 4. Kept in this browser, under an id the model can pass back.
      const mime = out.mime || out.blob?.type || (spec.kind === 'image' ? 'image/png' : spec.kind === 'audio' ? 'audio/wav' : 'video/mp4');
      const meta = { width: out.width, height: out.height, seconds: out.seconds, seed: out.seed, model: out.model, prompt: o.prompt || o.text, ...(out.device ? { device: out.device } : {}), ...(o.story ? { story: true } : {}), ...(o.image ? { from: o.image } : {}) };
      const rec = await putMedia({ kind: spec.kind, mime, blob: out.blob, chat, source: 'made', name: (o.prompt || o.text || '').slice(0, 60), meta });
      const extra = out.width && out.height ? `${out.width}×${out.height}${out.seconds ? `, ${Math.round(out.seconds * 10) / 10} s` : ''}` : out.seconds ? `${Math.round(out.seconds * 10) / 10} s` : '';
      onProgress({ text: w.stage.done, pct: 100 });
      return { text: w.done(spec.kind, rec.id, extra), result: { ...summary, media: { id: rec.id, kind: rec.kind, mime: rec.mime, name: rec.name, width: out.width, height: out.height, seconds: out.seconds } }, end: true };
    } finally {
      // 5. Everything the task held goes, and the chat model comes back.
      try { await task?.dispose(); } catch { /* releasing */ }
      release(); busy = null;
      // Not awaited: the card is the answer and shows at once; the model loads again meanwhile (from this browser).
      if (unloaded) Promise.resolve().then(() => hooks.reloadLlm()).catch(() => { /* the next message loads it */ });
    }
  }

  /**
   * What a picture of this browser shows, in words: { caption, text } (English; `text` the lines written in it, joined
   * with « · »), kept with the picture so it is looked at once. The first time, the product's consent for the
   * download (kind 'vision'); on a phone the chat model steps aside while it runs. Returns { caption, text } or
   * { error, reason, bytes? } (reason 'denied' when the user said no). Throws an AbortError when `signal` stops it.
   */
  async function describe(id, { signal, onProgress = () => {}, lang = hooks.lang(), fresh = false, want = 'all' } = {}) {
    const w = words(lang);
    const stop = () => Object.assign(new Error('stopped'), { name: 'AbortError' });
    const rec = await getMedia(id);
    if (!rec || rec.kind !== 'image') return { error: w.notImage(id), reason: 'not-image' };
    if (rec.described && !fresh) return { caption: rec.described.caption || '', text: rec.described.text || '', cached: true };
    while (busy) { try { await busy; } catch { /* the previous one reported its own end */ } }
    let release;
    busy = new Promise((r) => { release = r; });
    let unloaded = false, task = null;
    try {
      let mod, e;
      try { mod = await module('image-to-text'); e = await env(); } catch (err) { console.warn('[media] image-to-text did not load', err); }
      if (!mod || !e) return { error: w.reasons['sdk-unavailable'], reason: 'sdk-unavailable' };
      const est = await mod.ImageToText.estimate({ store: e.store }).catch(() => ({ fits: false, reason: 'device-unsupported' }));
      if (!est.fits) return { error: w.reasons[est.reason] || est.reason || w.reasons['device-unsupported'], reason: est.reason || 'device-unsupported' };
      const toGet = est.missingBytes == null ? est.downloadBytes : est.missingBytes;
      if (toGet > 0) {
        const ok = await hooks.consent({ tool: 'image.describe', kind: 'vision', bytes: toGet, total: est.downloadBytes || toGet });
        if (signal?.aborted) throw stop();
        if (!ok) return { error: '', reason: 'denied', bytes: toGet };
      }
      // On a phone the tab's memory is the chat model's: it steps aside while the picture is looked at.
      if (globalThis.matchMedia?.('(pointer: coarse)').matches) { onProgress({ text: w.stage.unload, pct: null }); await hooks.unloadLlm(); unloaded = true; }
      task = new mod.ImageToText({ store: e.store, runtime: e.runtime, onProgress: (p) => { try { onProgress(progressWords(p, lang)); } catch { /* painting */ } } });
      let out;
      try { out = await task.run(rec.blob, { signal, ...(want !== 'all' ? { want } : {}) }); } catch (err) {
        if (signal?.aborted || err?.code === 'aborted' || err?.name === 'AbortError') throw stop();
        return { error: err?.message || String(err), reason: 'failed' };
      }
      const described = { caption: String(out?.caption || '').trim(), text: String(out?.text || '').trim(), at: Date.now() };
      const fresh2 = await getMedia(id);
      if (fresh2) { fresh2.described = described; await tx('readwrite', (s) => (s ? s.put(fresh2) : (mem.set(id, fresh2), null))).catch(() => {}); }
      return described;
    } finally {
      try { await task?.dispose(); } catch { /* releasing */ }
      await settle(task);
      release(); busy = null;
      if (unloaded) Promise.resolve().then(() => hooks.reloadLlm()).catch(() => {});
    }
  }

  /**
   * The text of a picture of this browser, read at full resolution by the SDK's OCR, as Markdown: { markdown, lines,
   * lowConfidence, coverage, width, height, doc? }, kept with the picture (rec.read) so it is read once. A picture whose
   * text has DOC_MIN_LINES lines or more is kept as a document of the chat too (kind 'doc', text/markdown, meta.from:
   * the picture), and `doc` is its id. The first time, the product's consent for the download (kind 'vision'); on a
   * phone the chat model steps aside while it runs. Returns that, or { error, reason, bytes? } (reason 'denied' when
   * the user said no). Throws an AbortError when `signal` stops it.
   */
  async function read(id, { signal, onProgress = () => {}, lang = hooks.lang(), fresh = false, chat = null } = {}) {
    const w = words(lang);
    const stop = () => Object.assign(new Error('stopped'), { name: 'AbortError' });
    const rec = await getMedia(id);
    if (!rec || rec.kind !== 'image') return { error: w.notImage(id), reason: 'not-image' };
    if (rec.read && !fresh) return { ...rec.read, cached: true };
    while (busy) { try { await busy; } catch { /* the previous one reported its own end */ } }
    let release;
    busy = new Promise((r) => { release = r; });
    let unloaded = false, task = null;
    try {
      let mod, e;
      try { mod = await module('ocr'); e = await env(); } catch (err) { console.warn('[media] ocr did not load', err); }
      if (!mod || !e) return { error: w.reasons['sdk-unavailable'], reason: 'sdk-unavailable' };
      const phone = onPhone();
      const est = await mod.Ocr.estimate({ store: e.store }, phone ? PHONE_OCR.device : 'auto').catch(() => ({ fits: false, reason: 'device-unsupported' }));
      if (!est.fits) return { error: w.reasons[est.reason] || est.reason || w.reasons['device-unsupported'], reason: est.reason || 'device-unsupported' };
      const toGet = est.missingBytes == null ? est.downloadBytes : est.missingBytes;
      if (toGet > 0) {
        const ok = await hooks.consent({ tool: 'image.markdown', kind: 'vision', bytes: toGet, total: est.downloadBytes || toGet });
        if (signal?.aborted) throw stop();
        if (!ok) return { error: '', reason: 'denied', bytes: toGet };
      }
      if (phone) { onProgress({ text: w.stage.unload, pct: null }); await hooks.unloadLlm(); unloaded = true; }
      task = new mod.Ocr({ store: e.store, runtime: e.runtime, ...(phone ? { device: PHONE_OCR.device } : {}), onProgress: (p) => {
        try { onProgress(p?.status === 'running' ? { text: w.stage.reading, pct: null } : progressWords(p, lang)); } catch { /* painting */ }
      } });
      let out;
      try { out = await task.run(rec.blob, { signal, ...(phone ? { maxDetPixels: PHONE_OCR.maxDetPixels } : {}) }); } catch (err) {
        if (signal?.aborted || err?.code === 'aborted' || err?.name === 'AbortError') throw stop();
        return { error: err?.message || String(err), reason: 'failed' };
      }
      // A line with no letter or digit is not text: a drawing of two trees was read as «_» (16-dic-2026).
      const words = (l) => /[\p{L}\p{N}]/u.test(l);
      const lines = (out?.lines || []).filter((l) => words(String(l.text || '')));
      const markdown = String(out?.markdown || '').split('\n').filter((l) => !l.trim() || words(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      const got = { markdown, lines: lines.length, lowConfidence: lines.length > 0 && !!out?.lowConfidence, coverage: Math.round(textCoverage({ ...out, lines }) * 1000) / 1000,
        width: out?.width || 0, height: out?.height || 0, at: Date.now() };
      if (got.lines >= DOC_MIN_LINES) {
        const name = String(rec.name || id).replace(/\.[a-z0-9]{2,4}$/i, '') + '.md';
        const doc = await putMedia({ kind: 'doc', source: 'made', mime: 'text/markdown', name, blob: new Blob([markdown + '\n'], { type: 'text/markdown' }), text: markdown,
          chat: chat || rec.chat || null, meta: { from: id, lines: got.lines, ...(got.lowConfidence ? { lowConfidence: true } : {}) } }).catch(() => null);
        if (doc) got.doc = doc.id;
      }
      const fresh2 = await getMedia(id);
      if (fresh2) { fresh2.read = got; await tx('readwrite', (s) => (s ? s.put(fresh2) : (mem.set(id, fresh2), null))).catch(() => {}); }
      return got;
    } finally {
      try { await task?.dispose(); } catch { /* releasing */ }
      await settle(task);
      release(); busy = null;
      if (unloaded) Promise.resolve().then(() => hooks.reloadLlm()).catch(() => {});
    }
  }

  /**
   * The scanned pages of a PDF of this browser (attach.js lists them in meta.scanned), read like pictures: each page
   * drawn by `render(blob, n)` (attach.js renderPdfPage) and read by the SDK's OCR, its Markdown put in place of the
   * page's empty text by `merge(text, pages, read)` (attach.js mergeScans). Kept with the document (its text, and
   * meta.scansRead), so it is read once. The first time, the product's consent for the download (kind 'vision'); on a
   * phone the chat model steps aside while it runs. Returns { text, read: [page numbers], lowConfidence } or
   * { error, reason, bytes? }. Throws an AbortError when `signal` stops it.
   */
  async function readScans(id, { render, merge, signal, onProgress = () => {}, lang = hooks.lang() } = {}) {
    const w = words(lang);
    const stop = () => Object.assign(new Error('stopped'), { name: 'AbortError' });
    const rec = await getMedia(id);
    if (!rec || rec.kind !== 'doc') return { error: `${id} is not a document`, reason: 'not-doc' };
    if (rec.meta?.scansRead) return { text: rec.text || '', read: rec.meta.scansRead, lowConfidence: !!rec.meta.scansLow, cached: true };
    const pages = (rec.meta?.scanned || []).filter((n) => Number.isInteger(n) && n > 0);
    if (!pages.length) return { text: rec.text || '', read: [] };
    while (busy) { try { await busy; } catch { /* the previous one reported its own end */ } }
    let release;
    busy = new Promise((r) => { release = r; });
    let unloaded = false, task = null;
    try {
      let mod, e;
      try { mod = await module('ocr'); e = await env(); } catch (err) { console.warn('[media] ocr did not load', err); }
      if (!mod || !e) return { error: w.reasons['sdk-unavailable'], reason: 'sdk-unavailable' };
      const phone = onPhone();
      const est = await mod.Ocr.estimate({ store: e.store }, phone ? PHONE_OCR.device : 'auto').catch(() => ({ fits: false, reason: 'device-unsupported' }));
      if (!est.fits) return { error: w.reasons[est.reason] || est.reason || w.reasons['device-unsupported'], reason: est.reason || 'device-unsupported' };
      const toGet = est.missingBytes == null ? est.downloadBytes : est.missingBytes;
      if (toGet > 0) {
        const ok = await hooks.consent({ tool: 'image.markdown', kind: 'vision', bytes: toGet, total: est.downloadBytes || toGet });
        if (signal?.aborted) throw stop();
        if (!ok) return { error: '', reason: 'denied', bytes: toGet };
      }
      if (phone) { onProgress({ text: w.stage.unload, pct: null }); await hooks.unloadLlm(); unloaded = true; }
      task = new mod.Ocr({ store: e.store, runtime: e.runtime, ...(phone ? { device: PHONE_OCR.device } : {}) });
      const read = [];
      let low = false;
      for (const [i, n] of pages.entries()) {
        if (signal?.aborted) throw stop();
        onProgress({ text: w.stage.page(i + 1, pages.length), pct: Math.round((i / pages.length) * 100) });
        let out;
        try { out = await task.run(await render(rec.blob, n), { signal, ...(phone ? { maxDetPixels: PHONE_OCR.maxDetPixels } : {}) }); } catch (err) {
          if (signal?.aborted || err?.code === 'aborted' || err?.name === 'AbortError') throw stop();
          return { error: err?.message || String(err), reason: 'failed' };
        }
        // A line with no letter or digit is not text (as in read()).
        const md = String(out?.markdown || '').split('\n').filter((l) => !l.trim() || /[\p{L}\p{N}]/u.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        read.push({ n, markdown: md });
        low = low || (!!out?.lowConfidence && !!md);
      }
      const text = merge(rec.text || '', rec.meta?.pages || 1, read);
      const fresh = await getMedia(id);
      if (fresh) {
        fresh.text = text;
        fresh.meta = { ...(fresh.meta || {}), scansRead: pages, chars: text.length, ...(low ? { scansLow: true } : {}) };
        await tx('readwrite', (s) => (s ? s.put(fresh) : (mem.set(id, fresh), null))).catch(() => {});
      }
      return { text, read: pages, lowConfidence: low };
    } finally {
      try { await task?.dispose(); } catch { /* releasing */ }
      await settle(task);
      release(); busy = null;
      if (unloaded) Promise.resolve().then(() => hooks.reloadLlm()).catch(() => {});
    }
  }

  /**
   * Write down a voice note in this browser (Whisper, vendor/elffuss-asr/ next to the SDK copy). `samples`: mono at
   * 16 kHz. The language is always given (Whisper without one writes English). The first time, the product's consent
   * for the download (kind 'voice'). On a phone the chat model steps aside while it runs, as for the media tasks.
   * Returns { text } or { error, reason }; throws an AbortError when `signal` stops it.
   */
  async function transcribe(samples, { signal, onProgress = () => {}, lang = hooks.lang(), language = lang } = {}) {
    const w = words(lang);
    const stop = () => Object.assign(new Error('stopped'), { name: 'AbortError' });
    while (busy) { try { await busy; } catch { /* the previous one reported its own end */ } }
    let release;
    busy = new Promise((r) => { release = r; });
    let unloaded = false, task = null;
    try {
      let mod, e;
      try { mod = await (hooks.loadAsr || ((u) => import(u)))(new URL('../elffuss-asr/index.js', base).href); e = await env(); } catch (err) { console.warn('[media] speech-to-text did not load', err); }
      if (!mod || !e) return { error: w.cannot(w.reasons['sdk-unavailable']), reason: 'sdk-unavailable' };
      const est = await mod.SpeechToText.estimate({ store: e.store }).catch(() => ({ fits: false, reason: 'device-unsupported' }));
      if (!est.fits) return { error: w.cannot(w.reasons[est.reason] || est.reason), reason: est.reason };
      const toGet = est.missingBytes == null ? est.downloadBytes : est.missingBytes;
      if (toGet > 0) {
        const ok = await hooks.consent({ tool: 'voice', kind: 'voice', bytes: toGet, total: est.downloadBytes || toGet });
        if (signal?.aborted) throw stop();
        if (!ok) return { error: '', reason: 'denied' };
      }
      if (globalThis.matchMedia?.('(pointer: coarse)').matches) { await hooks.unloadLlm(); unloaded = true; }
      task = new mod.SpeechToText({ store: e.store, runtime: e.runtime, registry: await mod.registry(), onProgress: (p) => { try { onProgress(progressWords(p, lang)); } catch { /* painting */ } } });
      try {
        const out = await task.run(samples, { language, signal });
        return { text: String(out?.text || '').trim() };
      } catch (err) {
        if (signal?.aborted || err?.code === 'aborted') throw stop();
        return { error: w.failed(err?.message || String(err)), reason: 'run-failed' };
      }
    } finally {
      try { await task?.dispose(); } catch { /* releasing */ }
      release(); busy = null;
      if (unloaded) Promise.resolve().then(() => hooks.reloadLlm()).catch(() => {});
    }
  }

  return { run, transcribe, describe, read, readScans, base, isMediaTool, lines: mediaToolLines, rule: mediaRule };
}
