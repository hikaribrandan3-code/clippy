import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, HOME, ffmpeg, findBin, readJson, round3, run, writeJson } from './util.js';
import * as store from './store.js';
import { workAudio } from './media.js';
import { envelope, tightenWords } from './audio.js';

export const MODEL = process.env.CLIPPY_WHISPER_MODEL || path.join(HOME, 'models', 'ggml-large-v3-turbo-q5_0.bin');

/** Names speech recognition should spell right: ours, then one per line in data/words.txt. */
export const names = () => { let own = []; try { own = fs.readFileSync(path.join(HOME, 'words.txt'), 'utf8').split('\n').map((w) => w.trim()).filter(Boolean).slice(0, 40); } catch { /* none yet */ } return [...new Set(['ChatGPT', 'Clippy', 'Watch Hikari', ...own])]; };
export const transcript = (pid, mediaId) => readJson(store.dir(pid, 'transcripts', `${mediaId}.json`), null);
export const levelsOf = (pid, mediaId) => readJson(store.dir(pid, 'transcripts', `${mediaId}.levels.json`), []);

/** Whisper tokens to words. A token that starts with a space starts a word. */
export function wordsFromWhisper(json) {
  const words = [];
  for (const seg of json.transcription || []) for (const t of seg.tokens || []) {
    if (/^\[_.*\]$/.test(t.text) || !t.text) continue;
    const start = (t.t_dtw >= 0 ? t.t_dtw * 10 : t.offsets.from) / 1000;
    const end = t.offsets.to / 1000;
    const w = words.at(-1);
    if (w && !/^\s/.test(t.text) && !/^\p{Script=Han}|^\p{Script=Hiragana}|^\p{Script=Katakana}/u.test(t.text)) { w.text += t.text; w.end = Math.max(w.end, end); }
    else words.push({ text: t.text.trimStart(), start, end });
  }
  // Sound notes such as [Music] or (laughs) are not speech.
  let depth = 0;
  const spoken = words.filter((w) => {
    const open = /^[\[(♪*]/.test(w.text); if (open) depth = 1;
    const keep = !depth; if (/[\])♪*][.,]?$/.test(w.text)) depth = 0;
    return keep && /[\p{L}\p{N}]/u.test(w.text);
  });
  for (let i = 1; i < spoken.length; i++) spoken[i].start = Math.max(spoken[i].start, spoken[i - 1].start + 0.02);
  return spoken.map((w, i) => {
    const next = spoken[i + 1]?.start ?? Infinity;
    return { text: w.text, start: round3(w.start), end: round3(Math.max(w.start + 0.05, Math.min(next, Math.max(w.end, w.start + 0.12)))) };
  });
}

/** Speech to words, on this Mac. Cached per source: the footage never changes, so neither does its transcript. */
export async function transcribe(pid, m, onProgress) {
  const file = store.dir(pid, 'transcripts', `${m.id}.json`);
  if (m.kind === 'photo' || m.role === 'music' || fs.existsSync(file)) return;
  if (!m.hasAudio) { writeJson(file, { media: m.id, language: null, words: [] }); return; }
  if (!fs.existsSync(MODEL)) throw new ClippyError('model_missing', 'The speech model is missing from this Mac, so Clippy cannot hear the video.', `Expected at ${MODEL}`);
  const base = store.dir(pid, 'work', `${m.id}.whisper`);
  const wav = `${base}.wav`;
  await ffmpeg(['-i', workAudio(pid, m), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  try {
    const env = await envelope(wav);
    const args = ['-m', MODEL, '-f', wav, '-l', 'auto', '-ojf', '-of', base, '-np', '-pp', '-sns',
      // Whisper tidies speech up unless it sees hesitations in its prompt; Clippy needs to know where they are.
      // It also spells names the way it has just seen them, so "Hey ChatGPT" is heard as that and not as a guess.
      '--prompt', `Um, uh, so, like, you know... hmm. Okay, um, yeah. Hey ${names().slice(0, 14).join(', ')}.`, '-mc', '64', '--carry-initial-prompt'];
    if (/large-v3-turbo/.test(MODEL)) args.push('-dtw', 'large.v3.turbo', '-nfa');
    await run(findBin('whisper-cli', 'CLIPPY_WHISPER'), args, { timeout: 30 * 60_000 });
    const raw = readJson(`${base}.json`);
    const words = tightenWords(wordsFromWhisper(raw), env).filter((w) => w.start < m.duration);
    writeJson(store.dir(pid, 'transcripts', `${m.id}.levels.json`), env);
    writeJson(file, { media: m.id, language: raw.result?.language ?? null, model: path.basename(MODEL), words });
    onProgress?.(1);
  } finally { for (const f of [wav, `${base}.json`]) fs.rmSync(f, { force: true }); }
}
