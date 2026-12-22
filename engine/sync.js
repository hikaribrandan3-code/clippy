// Lining up cameras that filmed the same moment. The recording clocks say roughly where; the sound says exactly.
import { findBin, round3, run } from './util.js';

const RATE = 8000, HOP = 80, SIZE = 256; const BANDS = [[5, 9], [9, 14], [14, 20], [20, 28], [28, 40], [40, 56], [56, 80], [80, 120]];

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
    const a = (-2 * Math.PI * k) / len; const [c, s] = [Math.cos(a), Math.sin(a)]; const [p, q] = [i + k, i + k + len / 2];
    const [x, y] = [re[q] * c - im[q] * s, re[q] * s + im[q] * c]; re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y;
  }
}
/** Sudden rises in eight pitch bands, every 10 ms. Two microphones disagree on loudness but agree on these. */
export function onsets(samples) {
  const n = Math.max(0, Math.floor((samples.length - SIZE) / HOP)); const level = BANDS.map(() => new Float32Array(n));
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  for (let f = 0; f < n; f++) {
    for (let i = 0; i < SIZE; i++) { re[i] = samples[f * HOP + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE)); im[i] = 0; }
    fft(re, im); BANDS.forEach(([a, b], k) => { let e = 0; for (let i = a; i < b; i++) e += re[i] * re[i] + im[i] * im[i]; level[k][f] = Math.log(e / (b - a) + 1); });
  }
  return level.map((l) => { const d = new Float32Array(Math.max(0, n - 5)); let mean = 0; for (let i = 0; i < d.length; i++) mean += d[i] = Math.max(0, l[i + 5] - l[i]); mean /= d.length || 1; return d.map((v) => v - mean); });
}
export async function listenFor(audio) {
  const { stdout } = await run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-nostdin', '-i', audio, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { binary: true });
  return onsets(new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1));
}
/** b starts `offset` seconds after a. `near` is what the clocks say, or null when they are missing. */
export function match(a, b, near = null, within = 5) {
  const [n, m] = [a[0].length, b[0].length]; const least = 400;
  const [lo, hi] = near === null ? [least - m, n - least] : [Math.max(least - m, Math.round((near - within) * 100)), Math.min(n - least, Math.round((near + within) * 100))];
  const all = [];
  for (let lag = lo; lag <= hi; lag++) {
    const [from, to] = [Math.max(0, lag), Math.min(n, m + lag)]; let sum = 0;
    for (let k = 0; k < BANDS.length; k++) { let xy = 0, xx = 0, yy = 0; for (let i = from; i < to; i++) { const [p, q] = [a[k][i], b[k][i - lag]]; xy += p * q; xx += p * p; yy += q * q; } sum += xy / Math.sqrt(xx * yy || 1); }
    all.push([lag, (sum / BANDS.length) * Math.min(1, Math.sqrt((to - from) / 1000))]);
  }
  if (all.length < 10) return null;
  const best = all.reduce((x, y) => (y[1] > x[1] ? y : x)); const rest = all.filter(([l]) => Math.abs(l - best[0]) > 25).map(([, s]) => s);
  const mean = rest.reduce((x, y) => x + y, 0) / rest.length; const dev = Math.sqrt(rest.reduce((x, y) => x + (y - mean) ** 2, 0) / rest.length);
  return { offset: round3(best[0] / 100), stands: round3((best[1] - mean) / (dev || 1)), score: round3(best[1]) };
}
