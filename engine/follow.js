// Locks every picture of a car to one reference picture. Runs as its own process, so the phone screens stay quick.
//   node follow.js <folder> <job.json> <from> <to>     writes folder/h<to>.json
// Robust Gauss-Newton on a homography, coarse to fine, using only the car's own pixels and never a hand in front of it.
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

/** Where a reference point lands under p. Points are centred on the car and scaled, so the numbers behave. */
export const project = (p, { cx, cy, k }, X, Y) => { const x = (X - cx) / k, y = (Y - cy) / k; const w = 1 + p[6] * x + p[7] * y; return [((1 + p[0]) * x + p[1] * y + p[2]) / w * k + cx, (p[3] * x + (1 + p[4]) * y + p[5]) / w * k + cy]; };
export const isSkin = (r, g, b) => r > 95 && r - b > 32 && r - g > 10 && g > b - 6;

function solve(M, v) {
  const n = 8;
  for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; [v[i], v[p]] = [v[p], v[i]]; for (let r = i + 1; r < n; r++) { const f = M[r][i] / M[i][i]; for (let c = i; c < n; c++) M[r][c] -= f * M[i][c]; v[r] -= f * v[i]; } }
  const x = Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { let t = v[i]; for (let c = i + 1; c < n; c++) t -= M[i][c] * x[c]; x[i] = t / M[i][i]; } return x;
}

async function main([dir, jobFile, A, B]) {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8')); const { W, H, cx, cy, k, ref } = job; const at = { cx, cy, k }; A = Number(A); B = Number(B);
  /** One picture at a scale: soft grey, and where skin is. */
  const gray = (im, s) => {
    const w = Math.round(W / s), h = Math.round(H / s); const c = createCanvas(w, h); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, w, h); const d = x.getImageData(0, 0, w, h).data; const g = new Float32Array(w * h);
    for (let i = 0; i < g.length; i++) g[i] = 0.3 * d[4 * i] + 0.59 * d[4 * i + 1] + 0.11 * d[4 * i + 2];
    const b = new Float32Array(g.length); for (let y = 1; y < h - 1; y++) for (let i = 1; i < w - 1; i++) { let v = 0; for (let j = -1; j <= 1; j++) for (let q = -1; q <= 1; q++) v += g[(y + j) * w + i + q] * (j ? 1 : 2) * (q ? 1 : 2); b[y * w + i] = v / 16; }
    const sk = new Uint8Array(w * h), R = Math.max(1, Math.round(14 / s));
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) { const o = 4 * (y * w + i); if (isSkin(d[o], d[o + 1], d[o + 2])) for (let j = -R; j <= R; j++) for (let q = -R; q <= R; q++) { const yy = y + j, xx = i + q; if (yy >= 0 && xx >= 0 && yy < h && xx < w) sk[yy * w + xx] = 1; } }
    return { g: b, w, h, sk };
  };
  const open = (n) => loadImage(path.join(dir, `${n}.jpg`)); const first = await open(ref); const mask = await loadImage(path.join(dir, `${ref}.png`)); const refs = {};
  for (const s of [8, 4, 2]) { const r = gray(first, s); const c = createCanvas(r.w, r.h); const x = c.getContext('2d'); x.filter = `blur(${8 / s}px)`; x.drawImage(mask, 0, 0, r.w, r.h); const d = x.getImageData(0, 0, r.w, r.h).data; r.car = new Uint8Array(r.w * r.h); for (let i = 0; i < r.car.length; i++) r.car[i] = d[4 * i] * d[4 * i + 3] / 255 > 215 && !r.sk[i] ? 1 : 0; refs[s] = r; }
  function fit(cur, s, p, turns) {
    const r = refs[s]; let err = 0; const st = s === 2 ? 2 : 1;
    for (let it = 0; it < turns; it++) {
      let sr = 0, sc = 0, srr = 0, src = 0, n = 0; const pts = [];
      for (let y = 2; y < r.h - 2; y += st) for (let x = 2; x < r.w - 2; x += st) {
        if (!r.car[y * r.w + x]) continue; const X = x * s, Y = y * s; const [U, V] = project(p, at, X, Y); const u = U / s, v = V / s; if (!(u >= 2 && v >= 2 && u <= r.w - 3 && v <= r.h - 3)) continue;
        const ui = u | 0, vi = v | 0; if (cur.sk[vi * r.w + ui]) continue; const fu = u - ui, fv = v - vi, o = vi * r.w + ui, g = cur.g;
        const val = (g[o] * (1 - fu) + g[o + 1] * fu) * (1 - fv) + (g[o + r.w] * (1 - fu) + g[o + r.w + 1] * fu) * fv; const gx = ((g[o + 1] - g[o - 1]) * (1 - fv) + (g[o + r.w + 1] - g[o + r.w - 1]) * fv) / 2, gy = ((g[o + r.w] - g[o - r.w]) * (1 - fu) + (g[o + r.w + 1] - g[o - r.w + 1]) * fu) / 2;
        const q = r.g[y * r.w + x]; pts.push(X, Y, U, V, val, gx / s, gy / s, q); sr += q; sc += val; srr += q * val; src += val * val; n++;
      }
      if (n < 120) return { p, err: 99 };
      const gain = Math.max(0.7, Math.min(1.4, (srr - sr * sc / n) / (src - sc * sc / n))), bias = (sr - gain * sc) / n; const M = Array.from({ length: 8 }, () => Array(8).fill(0)), b = Array(8).fill(0); err = 0; let sw = 0;
      for (let i = 0; i < pts.length; i += 8) {
        const X = (pts[i] - cx) / k, Y = (pts[i + 1] - cy) / k, U = (pts[i + 2] - cx) / k, V = (pts[i + 3] - cy) / k; const e = pts[i + 7] - (gain * pts[i + 4] + bias); const w = 1 / (1 + (e / 9) ** 2); const gx = gain * pts[i + 5] * k, gy = gain * pts[i + 6] * k; const d = 1 + p[6] * X + p[7] * Y;
        const J = [gx * X / d, gx * Y / d, gx / d, gy * X / d, gy * Y / d, gy / d, -(gx * U + gy * V) * X / d, -(gx * U + gy * V) * Y / d];
        for (let a = 0; a < 8; a++) { b[a] += w * w * J[a] * e; for (let c = 0; c < 8; c++) M[a][c] += w * w * J[a] * J[c]; } err += w * Math.abs(e); sw += w;
      }
      for (let a = 0; a < 8; a++) M[a][a] = M[a][a] * 1.0005 + 1e-6; const dp = solve(M, b); if (dp.some((x) => !Number.isFinite(x))) return { p, err: 99 }; p = p.map((x, i) => x + dp[i]); err /= sw; if (Math.hypot(...dp) < 1e-5) break;
    }
    return { p, err };
  }
  const out = {}; let p = Array(8).fill(0), prev = p; const step = B >= A ? 1 : -1;
  for (let n = A; step > 0 ? n <= B : n >= B; n += step) {
    if (!fs.existsSync(path.join(dir, `${n}.jpg`))) break; const im = await open(n); const small = gray(im, 8); const guess = p.map((x, i) => (i < 6 ? x + (x - prev[i]) * 0.7 : x)); let r = fit(small, 8, guess, 12); const plain = fit(small, 8, p, 12); if (plain.err < r.err) r = plain;
    r = fit(gray(im, 4), 4, r.p, 8); r = fit(gray(im, 2), 2, r.p, 4); if (r.err > 16) break; // lost it: stop here and say so, never guess
    prev = p; p = r.p; out[n] = { p: p.map((x) => Math.round(x * 1e6) / 1e6), err: Math.round(r.err * 100) / 100 };
  }
  fs.writeFileSync(path.join(dir, `h${B}.json`), JSON.stringify(out));
}
if (process.argv[1]?.endsWith('follow.js')) await main(process.argv.slice(2));
