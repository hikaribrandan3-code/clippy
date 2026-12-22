// Where the speech is. The speech-relative threshold, breath padding and expected word length are
// adapted from Montaj's lib/speech_energy.py (MIT, see NOTICE).
import { findBin, round3, run } from './util.js';

export const FRAME = 0.01;
const SILENT = -120;

/** RMS level in dB for every 10 ms. */
export async function envelope(wav) {
  const { stdout } = await run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-nostdin', '-i', wav, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { binary: true });
  return levels(new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1));
}
export function levels(samples, hop = 160) {
  const env = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let sum = 0;
    for (let j = i; j < i + hop; j++) sum += samples[j] * samples[j];
    env.push(sum ? Math.round(200 * Math.log10(Math.sqrt(sum / hop) / 32768)) / 10 : SILENT);
  }
  return env;
}

/**
 * The level under which a frame counts as quiet. In a quiet room that is 30 dB under the speech. Outdoors the
 * background never gets that low, so the line moves up to sit between the background and the speech.
 */
export function quietLine(env) {
  const heard = env.filter((v) => v > SILENT).sort((a, b) => a - b);
  if (!heard.length) return SILENT + 1;
  const speech = heard[Math.floor((heard.length - 1) * 0.95)];
  const room = heard[Math.floor((heard.length - 1) * 0.1)];
  return speech - Math.min(30, Math.max(8, (speech - room) * 0.65));
}

const expected = (text) => 0.2 + 0.09 * text.replace(/[^\p{L}\p{N}]/gu, '').length;

/** Whisper stretches a word over the pause next to it. Pull each word back onto its own sound. */
export function tightenWords(words, env, line = quietLine(env)) {
  const loud = (t) => (env[Math.floor(t / FRAME + 1e-6)] ?? SILENT) >= line;
  return words.map((w, i) => {
    let { start, end } = w;
    const next = words[i + 1]?.start ?? Infinity;
    end = Math.min(end, next);
    const longest = expected(w.text) * 1.5;
    while (end - start > 0.08 && !loud(start)) start += FRAME;
    while (end - start > 0.08 && !loud(end - FRAME)) end -= FRAME;
    if (end - start > longest) end = start + longest;
    if (end - start < 0.05) { start = w.start; end = Math.min(w.start + 0.15, Math.max(next, w.start + 0.05)); }
    return { ...w, start: round3(start), end: round3(end) };
  });
}

/** Stretches with no words. `quiet` is the part of each that is actually quiet, longest first run by run. */
export function gaps(words, env, duration, min = 0.3) {
  const line = quietLine(env);
  const edges = [{ end: 0 }, ...words, { start: duration }];
  const out = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [start, end] = [edges[i].end, edges[i + 1].start];
    if (end - start < min) continue;
    const quiet = [];
    let from = null;
    const [a, b] = [Math.ceil(start / FRAME - 1e-6), Math.floor(end / FRAME + 1e-6)];
    for (let f = a; f <= b; f++) {
      const isQuiet = f < b && (env[f] ?? SILENT) < line;
      if (isQuiet && from === null) from = f;
      if (!isQuiet && from !== null) {
        const last = quiet.at(-1);
        // A click or bump under 60 ms does not end a pause.
        if (last && from * FRAME - last[1] < 0.06) last[1] = round3(f * FRAME); else quiet.push([round3(from * FRAME), round3(f * FRAME)]);
        from = null;
      }
    }
    out.push({ start: round3(start), end: round3(end), quiet: quiet.filter(([s, e]) => e - s >= 0.1) });
  }
  return out;
}
