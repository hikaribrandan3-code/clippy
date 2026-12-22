// "Hey ChatGPT, change the color to yellow": the glass bar that hears it, and what then happens in the picture.
import { createCanvas } from '@napi-rs/canvas';
import './draw.js'; // registers the fonts
import { CAR_ACTIONS } from './car.js';
import { SCREEN_ACTIONS } from './room.js';

const cl = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)); const ease = (v) => 1 - (1 - cl(v)) ** 3; const back = (v) => { v = cl(v); const c = 1.9; return 1 + (c + 1) * (v - 1) ** 3 + c * (v - 1) ** 2; };
const ss = (a, b, v) => { const t = cl((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const pill = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2)); };
export const TAXI = '#f6ba06';

/** Commands close together share one bar; it leaves when nothing more is asked for a while. */
export function sessions(list, fps, frames) {
  const out = [];
  for (const c of list) { const end = Math.min(frames, Math.max(c.to + Math.round(0.7 * fps), c.done === null ? 0 : c.done + Math.round(1.5 * fps))); const s = out.at(-1); if (s && c.from - s.end < 2.5 * fps) { s.end = Math.max(s.end, end); s.list.push(c); } else out.push({ from: c.from, end, list: [c] }); } return out;
}
/** Sounds that belong to the bar and the changes. */
export function commandSounds(list, fps, frames) {
  const out = []; for (const s of sessions(list, fps, frames)) { out.push({ name: 'bar_open', at: s.from, volume: 0.9 }); if (s.end < frames - 4) out.push({ name: 'bar_close', at: Math.max(0, s.end - 8), volume: 0.8 }); }
  for (const c of list) if (c.done !== null && !SCREEN_ACTIONS.includes(c.action)) { out.push({ name: 'bar_done', at: c.done, volume: 0.9 }); if (['paint', 'taxi', 'original'].includes(c.action)) out.push({ name: 'sweep', at: Math.max(0, c.done - 1), volume: 0.8 }); if (c.action === 'taxi') out.push({ name: 'car_horn', at: Math.min(frames - 1, c.done + Math.round(0.33 * fps)), volume: 0.8 }); } return out;
}
/** What the car in one video looks like at an output frame. null when nothing about it has changed yet. */
export function carState(list, media, n, fps) {
  const mine = list.filter((c) => c.media === media && CAR_ACTIONS.includes(c.action) && c.done !== null); if (!mine.length) return null; const past = mine.filter((c) => c.done <= n); const secs = (c) => (n - c.done) / fps;
  const paints = past.filter((c) => c.action !== 'banner').map((c) => ({ color: c.action === 'taxi' ? TAXI : c.color || '#000000', secs: secs(c), taxi: c.action === 'taxi', off: c.action === 'original' })); const b = past.findLast((c) => c.action === 'banner'); const last = past.findLast((c) => c.action !== 'banner'); const t = last?.action === 'taxi' ? last : null;
  let scan = null; for (const c of mine) if (c.action !== 'banner' && c.action !== 'original') { const k = Math.min(ss(c.from, c.from + 0.3 * fps, n), 1 - ss(c.done + 0.06 * fps, c.done + 0.36 * fps, n)); if (k > 0.01 && n >= c.from) scan = { secs: (n - c.from) / fps, k }; }
  return past.length || scan ? { paints, banner: b ? { text: b.text, color: b.color || '#e01224', secs: secs(b) } : null, taxi: t ? secs(t) : null, scan } : null;
}

export function commandPainter(t, { loud = () => 0 } = {}) {
  const { width: W, height: H, fps } = t; const list = t.commands || []; if (!list.length) return () => {}; const u = Math.min(W, H) / 1080; const groups = sessions(list, fps, t.frames); const blur = createCanvas(Math.round(W / 8), Math.round(H / 8)); const bx = blur.getContext('2d'); const font = (w, px) => `${w} ${px}px "Clippy Sans", "Apple Color Emoji", "Helvetica Neue", Arial, sans-serif`;
  function glass(o, x, y, w, h, r) {
    o.save(); pill(o, x, y, w, h, r); o.shadowColor = 'rgba(0,0,0,.35)'; o.shadowBlur = 34 * u; o.shadowOffsetY = 12 * u; o.fillStyle = 'rgba(0,0,0,.5)'; o.fill(); o.restore(); o.save(); pill(o, x, y, w, h, r); o.clip(); o.drawImage(blur, 0, 0, W, H); o.fillStyle = 'rgba(12,12,16,.46)'; o.fillRect(x, y, w, h);
    const g = o.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, 'rgba(255,255,255,.30)'); g.addColorStop(0.35, 'rgba(255,255,255,.04)'); g.addColorStop(1, 'rgba(255,255,255,.10)'); o.fillStyle = g; o.fillRect(x, y, w, h); o.restore(); pill(o, x + 1, y + 1, w - 2, h - 2, r); o.lineWidth = 2 * u; o.strokeStyle = 'rgba(255,255,255,.55)'; o.stroke();
  }
  function bar(o, s, n, dx, dy) {
    const T = n / fps; const open = (n - s.from) / fps; const left = (s.end - n) / fps; const gone = s.end >= t.frames ? 0 : 1 - ss(0, 0.26, left); const v = back((open + 1 / fps) / 0.5) * (1 - gone); if (v <= 0.01) return;
    const wide = ease((open - 0.2) / 0.45) * (1 - gone); const h = 136 * u, w = h + (884 * u - h) * wide, x = W / 2 - w / 2 + dx, y = H * 0.152 + dy + Math.sin(T * 1.7) * 5 * u; let c = s.list[0]; for (const k of s.list) if (n >= k.from) c = k; const did = c.done !== null && n >= c.done; const age = (n - (did ? c.done : c.from)) / fps; const L = loud(n);
    o.save(); o.translate(W / 2 + dx, y + h / 2); o.scale(v, v); o.transform(1, Math.sin(T * 0.9) * 0.006, Math.sin(T * 1.1) * 0.012, 1, 0, 0); o.translate(-W / 2 - dx, -y - h / 2); glass(o, x, y, w, h, 68 * u);
    const ox = x + 68 * u, oy = y + 68 * u; const tint = c.action === 'taxi' ? '#ffd21f' : c.action === 'paint' && c.color ? c.color : '#ffffff'; o.save(); o.shadowColor = 'rgba(255,255,255,.9)'; o.shadowBlur = (16 + 26 * L) * u; const g = o.createRadialGradient(ox - 10 * u, oy - 12 * u, 3 * u, ox, oy, 40 * u); g.addColorStop(0, '#fff'); if (did) g.addColorStop(1, tint); else { g.addColorStop(0.55, '#dfe3ea'); g.addColorStop(1, '#8d95a5'); } o.fillStyle = g; o.beginPath(); o.arc(ox, oy, (did ? 36 * Math.max(0.6, back(age / 0.3)) : 28 + 12 * L) * u, 0, 7); o.fill(); o.restore();
    if (!did) for (let r = 0; r < 2; r++) { const q = (T * 1.1 + r * 0.5) % 1; o.strokeStyle = `rgba(255,255,255,${0.5 * (1 - q) * (0.3 + L)})`; o.lineWidth = 2.5 * u; o.beginPath(); o.arc(ox, oy, (38 + 24 * q) * u, 0, 7); o.stroke(); }
    else { const q = cl((age - 0.08) / 0.22); if (q) { o.strokeStyle = '#111'; o.lineWidth = 8 * u; o.lineCap = o.lineJoin = 'round'; o.beginPath(); o.moveTo(ox - 15 * u, oy + u); const a = cl(q * 2), z = cl(q * 2 - 1); o.lineTo(ox + (-15 + 11 * a) * u, oy + (1 + 11 * a) * u); if (z) o.lineTo(ox + (-4 + 21 * z) * u, oy + (12 - 23 * z) * u); o.stroke(); } }
    if (wide > 0.75) {
      const show = cl((wide - 0.75) * 4); o.globalAlpha = show; const tx = x + 136 * u; o.textBaseline = 'alphabetic'; o.textAlign = 'left'; const fit = (text, px, max) => { do o.font = font(700, px); while (o.measureText(text).width > max && (px -= u) > 20 * u); };
      if (did) { fit(c.doneText, 50 * u, 570 * u); o.fillStyle = '#fff'; o.fillText(c.doneText, tx, y + 85 * u); }
      else { fit(c.words.map((q) => q.text).join(' '), 50 * u, 560 * u); let X = tx; const mid = c.second ? 66 : 85; for (const q of c.words) { const a = cl((n - q.from + 1) / (0.12 * fps)); if (a > 0) { o.globalAlpha = show * a; o.fillStyle = q.hot ? (c.action === 'paint' || c.action === 'taxi') && !/^#0|^#1/.test(tint) ? lighter(tint) : '#ffd21f' : '#fff'; o.fillText(q.text, X, y + (mid + 8 * (1 - a)) * u); } X += o.measureText(`${q.text} `).width; } if (c.second) { o.globalAlpha = show * cl((age - 0.1) / 0.25); o.font = font(500, 29 * u); while (o.measureText(c.second).width > 570 * u) o.font = font(500, parseFloat(o.font.split(' ')[1]) - 1); o.fillStyle = 'rgba(255,255,255,.78)'; o.fillText(c.second, tx, y + 107 * u); } }
      o.globalAlpha = show; for (let k = 0; k < 13; k++) { const bh = (6 + loud(n - (12 - k) * 0.028 * fps) * 62 * (did ? 0.25 : 1)) * u; o.fillStyle = 'rgba(255,255,255,.92)'; pill(o, x + w - 158 * u + k * 9.6 * u, y + 68 * u - bh / 2, 5 * u, bh, 3 * u); o.fill(); }
    }
    o.restore();
  }
  /** The colours on offer, tied to the car's roof while a paint change is being asked for. */
  function swatches(o, s, n, dx, dy, roof) {
    const paints = s.list.filter((c) => c.action === 'paint' && c.done !== null); if (!paints.length || !roof) return; const first = paints[0], last = paints.at(-1); const v = back((n - first.from - 0.4 * fps) / (0.4 * fps)) * (1 - ss(last.done + 0.45 * fps, last.done + 0.7 * fps, n)); if (v <= 0.01) return;
    const extra = ['#f4f4f6', '#1f6fe0']; const cs = ['#0d0d10', ...new Set(paints.map((c) => c.color))].slice(0, 5); for (const e of extra) if (cs.length < 4) cs.splice(1, 0, e); const now = paints.findLast((c) => n >= (c.words.findLast((q) => q.hot)?.from ?? c.done)); const since = now ? now.words.findLast((q) => q.hot)?.from ?? now.done : first.from; const pick = now ? cs.indexOf(now.color) : 0;
    const w = (128 + (cs.length - 1) * 100.6) * u, h = 104 * u, x = W / 2 - w / 2 + dx * 1.3, y = H * 0.24 + dy * 1.3; o.save(); o.globalAlpha = cl(v); o.translate(W / 2, y + h / 2); o.scale(v, v); o.translate(-W / 2, -y - h / 2); if (roof[1] > y + h + 10 * u) { o.strokeStyle = 'rgba(255,255,255,.8)'; o.lineWidth = 2.5 * u; o.beginPath(); o.moveTo(x + w / 2, y + h); o.lineTo(...roof); o.stroke(); o.fillStyle = '#fff'; o.beginPath(); o.arc(...roof, 8 * u, 0, 7); o.fill(); } glass(o, x, y, w, h, 52 * u);
    cs.forEach((c, i) => { const X = x + (64 + i * 100.6) * u, Y = y + 52 * u, q = i === pick ? back((n - since) / (0.3 * fps)) : 0; o.fillStyle = c; o.beginPath(); o.arc(X, Y, (28 + 4 * q) * u, 0, 7); o.fill(); o.lineWidth = 2 * u; o.strokeStyle = 'rgba(255,255,255,.5)'; o.stroke(); if (q > 0) { o.lineWidth = 5 * u; o.strokeStyle = '#fff'; o.beginPath(); o.arc(X, Y, 41 * q * u, 0, 7); o.stroke(); } }); o.restore();
  }
  function cursor(o, n, tip) { const [x, y, a] = tip; o.save(); o.globalAlpha = a; o.shadowColor = 'rgba(255,255,255,.9)'; o.shadowBlur = 20 * u; o.strokeStyle = '#fff'; o.lineWidth = 5 * u; o.beginPath(); o.arc(x, y, 34 * u, 0, 7); o.stroke(); o.fillStyle = 'rgba(255,255,255,.28)'; o.fill(); const q = (n / fps * 1.6) % 1; o.globalAlpha = a * (1 - q) * 0.7; o.lineWidth = 3 * u; o.beginPath(); o.arc(x, y, (34 + 44 * q) * u, 0, 7); o.stroke(); o.restore(); }
  /** `scene` may bring the roof point, the fingertip and a drift, all in output pixels. */
  return function paint(o, n, scene = {}) {
    const s = groups.find((g) => n >= g.from && n < g.end); if (s) { const [dx, dy] = scene.drift || [0, 0]; bx.filter = 'blur(3px)'; bx.drawImage(o.canvas, 0, 0, blur.width, blur.height); swatches(o, s, n, dx, dy, scene.roof); bar(o, s, n, dx, dy); if (scene.tip) cursor(o, n, scene.tip); }
    for (const c of list) if (c.done !== null && CAR_ACTIONS.includes(c.action)) { const a = 1 - (n - c.done) / (0.16 * fps); if (n >= c.done && a > 0) { o.fillStyle = `rgba(255,255,255,${a * 0.38})`; o.fillRect(0, 0, W, H); } }
  };
}
const lighter = (c) => { const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); const lum = 0.3 * v[0] + 0.59 * v[1] + 0.11 * v[2]; const k = lum < 130 ? 0.3 : 0.1; return `rgb(${v.map((x) => Math.round(x + (255 - x) * k)).join(',')})`; };
