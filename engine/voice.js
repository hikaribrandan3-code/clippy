// Spoken instructions to text, on this Mac. People mix languages, so each stretch of speech is recognised by itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClippyError, ffmpeg, findBin, readJson, run } from './util.js';
import { envelope, quietLine } from './audio.js';
import { MODEL } from './transcribe.js';

const WANTED = ['en', 'pt', 'es'];
/** Cut points in seconds: at pauses, so no word is split, with pieces of 4 to 20 seconds. */
export function pieces(env, longest = 20, shortest = 4) {
  const total = env.length / 100; const line = quietLine(env); const pauses = []; let from = null;
  env.forEach((v, i) => { if (v < line) from ??= i; else { if (from !== null && i - from > 30) pauses.push([(from + i) / 200, i - from]); from = null; } });
  const out = []; let start = 0;
  while (total - start > longest) { const fit = pauses.filter(([t]) => t > start + shortest && t < start + longest); const cut = fit.length ? (fit.filter(([, w]) => w > 60).at(-1) ?? fit.reduce((a, b) => (b[1] > a[1] ? b : a)))[0] : start + longest; out.push([start, cut]); start = cut; }
  out.push([start, total]); return out;
}
/** Names Clippy should spell right, one per line in data/words.txt. */
const ownWords = () => { try { return fs.readFileSync(path.join(HOME, 'words.txt'), 'utf8').split('\n').map((w) => w.trim()).filter(Boolean).slice(0, 40).join(', '); } catch { return ''; } };
export async function hear(file, { hint = '' } = {}) {
  if (!fs.existsSync(MODEL)) throw new ClippyError('model_missing', 'The speech model is missing from this Mac, so Clippy cannot listen.', `Expected at ${MODEL}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-voice-'));
  try {
    const wav = path.join(tmp, 'all.wav'); try { await ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]); } catch (e) { throw new ClippyError('bad_recording', 'That recording could not be read. It is still saved on your phone.', e.detail); }
    const env = await envelope(wav); if (env.length < 30 || Math.max(...env) < -55) throw new ClippyError('silent', 'Clippy could not hear anything in that recording.');
    const parts = pieces(env); const files = []; for (const [i, [a, b]] of parts.entries()) { const f = path.join(tmp, `p${i}.wav`); await ffmpeg(['-ss', String(a), '-t', String(b - a), '-i', wav, '-c:a', 'pcm_s16le', f]); files.push(f); }
    const prompt = `Clippy, Watch Hikari, Reels, B-roll, POV, zoom. ${ownWords()} ${hint}`.slice(0, 600);
    const listen = async (list, language) => { const args = ['-m', MODEL, '-l', language, '-oj', '-np', '-sns', '--prompt', prompt]; for (const f of list) args.push('-f', f, '-of', f.slice(0, -4)); await run(findBin('whisper-cli', 'CLIPPY_WHISPER'), args, { timeout: 15 * 60_000 }); return list.map((f) => readJson(`${f.slice(0, -4)}.json`)); };
    const read = (j) => ({ language: j.result?.language, text: (j.transcription || []).map((s) => s.text).join('').replace(/[\[(][^\])]*[\])]/g, '').trim() });
    let heard = (await listen(files, 'auto')).map(read); const odd = heard.map((h, i) => (WANTED.includes(h.language) ? -1 : i)).filter((i) => i >= 0);
    if (odd.length) { const main = heard.find((h) => WANTED.includes(h.language))?.language || 'en'; const again = (await listen(odd.map((i) => files[i]), main)).map(read); odd.forEach((i, k) => { heard[i] = again[k]; }); }
    heard = heard.filter((h) => h.text); if (!heard.length) throw new ClippyError('silent', 'Clippy could not hear any words in that recording.');
    return { text: heard.map((h) => h.text).join(' ').replace(/\s+/g, ' '), languages: [...new Set(heard.map((h) => h.language))], seconds: env.length / 100 };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
