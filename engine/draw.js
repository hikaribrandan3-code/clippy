// Everything drawn over the picture: captions, the badge and timer, comments, reactions and titles.
// Sizes are for a 1080 pixel wide phone video and scale from there.
import fs from 'node:fs';
import { GlobalFonts } from '@napi-rs/canvas';
import { round3 } from './util.js';

const SYS = '/System/Library/Fonts/'; const register = (file, name) => { if (fs.existsSync(file)) GlobalFonts.registerFromPath(file, name); };
register(`${SYS}SFNS.ttf`, 'Clippy Sans'); register(`${SYS}SFNSRounded.ttf`, 'Clippy Rounded'); register(`${SYS}SFNSMono.ttf`, 'Clippy Mono');
register(`${SYS}Supplemental/Impact.ttf`, 'Clippy Impact'); register(`${SYS}NewYork.ttf`, 'Clippy Serif'); register(`${SYS}Apple Color Emoji.ttc`, 'Apple Color Emoji');
const FAMILY = { clean: ['"Clippy Sans"', 750], impact: ['"Clippy Impact"', 400], rounded: ['"Clippy Rounded"', 800], serif: ['"Clippy Serif"', 700], mono: ['"Clippy Mono"', 700] };
export function useFont(id, file) { register(file, id); FAMILY[id] = [`"${id}"`, 400]; }
const font = (name, px) => { const [f, w] = FAMILY[name] || FAMILY.clean; return `${w} ${px}px ${f}, "Apple Color Emoji", "Helvetica Neue", Arial, sans-serif`; };

export const SIZE = { small: 0.04, medium: 0.056, large: 0.082 };
export const CENTER = { top: 0.17, middle: 0.5, lower_middle: 0.675, bottom: 0.79 };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)); const ease = (p) => 1 - (1 - clamp(p, 0, 1)) ** 3;

/** Words set in at most `most` centred rows inside `max` pixels, shrinking the type if it must. */
function setRows(ctx, words, name, px, max, most) {
  for (let size = px; ; size -= 2) {
    ctx.font = font(name, size); const gap = ctx.measureText(' ').width; const w = words.map((x) => ctx.measureText(x.text).width); const whole = w.reduce((a, b) => a + b, 0) + gap * (words.length - 1);
    const count = whole <= max ? 1 : Math.min(most, words.length); let rows = [words.map((_, i) => i)];
    if (count === 2) { let best = Infinity; for (let i = 1; i < words.length; i++) { const wide = (a, b) => w.slice(a, b).reduce((x, y) => x + y, 0) + gap * (b - a - 1); const m = Math.max(wide(0, i), wide(i, words.length)); if (m < best) { best = m; rows = [[...Array(i).keys()], [...Array(words.length - i).keys()].map((k) => k + i)]; } } }
    const widths = rows.map((r) => r.reduce((n, i) => n + w[i], 0) + gap * (r.length - 1));
    if (Math.max(...widths) <= max || size <= 16) return { size, rows, widths, w, gap, height: rows.length * size * 1.2 };
  }
}

export function painter(t, plan, { logo = null } = {}) {
  const { width: W, height: H, fps } = t; const u = Math.min(W, H) / 1080; const look = plan.captions; const g = plan.graphics; const cache = new Map();
  const words = (list) => list.map((w) => (look.uppercase ? { ...w, text: w.text.toLocaleUpperCase() } : w));
  /** Measured once per caption, drawn every frame. */
  const layout = (ctx, c, i) => {
    if (cache.has(i)) return cache.get(i);
    const main = words(c.words || c.text.split(' ').map((text) => ({ text, from: c.from })));
    const px = Math.round(Math.min(W, H) * SIZE[look.size]); const a = setRows(ctx, main, look.font, px, W * 0.885, 2);
    const other = c.second ? words(c.second) : null; const b = other && setRows(ctx, other, look.font, Math.round(px * 0.78), W * 0.885, 2);
    const it = { main, a, other, b }; cache.set(i, it); return it;
  };
  const line = (ctx, list, set, cy, paint) => { ctx.font = font(look.font, set.size); set.rows.forEach((row, r) => { let x = W / 2 - set.widths[r] / 2; const y = cy + (r - (set.rows.length - 1) / 2) * set.size * 1.2; for (const i of row) { paint(list[i], x, y, set.size, set.w[i]); x += set.w[i] + set.gap; } }); };

  function caption(ctx, c, i, n) {
    const { main, a, other, b } = layout(ctx, c, i); const y = H * (c.y ?? CENTER[look.position] ?? CENTER.lower_middle); const secs = (n - c.from) / fps;
    ctx.save(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
    if (look.animation === 'pop') { const s = secs < 0.075 ? 0.91 + 0.13 * (secs / 0.075) : secs < 0.145 ? 1.04 - 0.04 * ((secs - 0.075) / 0.07) : 1; ctx.translate(W / 2, y); ctx.scale(s, s); ctx.translate(-W / 2, -y); }
    if (look.animation === 'rise') { const p = ease(secs / 0.22); ctx.globalAlpha = p; ctx.translate(0, (1 - p) * 34 * u); }
    const base = c.color || look.color; const active = main.findLastIndex((w) => (w.from ?? c.from) <= n);
    if (look.style === 'box') { const w = Math.max(...a.widths, ...(b?.widths || [0])) + a.size * 1.1; const h = a.height + (b ? b.height + a.size * 0.15 : 0) + a.size * 0.45; ctx.fillStyle = 'rgba(20,20,20,.68)'; ctx.beginPath(); ctx.roundRect((W - w) / 2, y - a.height / 2 - a.size * 0.22, w, h, a.size * 0.38); ctx.fill(); }
    const stroke = (x) => { if (look.style === 'shadow') { ctx.shadowColor = 'rgba(0,0,0,.75)'; ctx.shadowBlur = x * 0.22; ctx.shadowOffsetY = x * 0.05; } };
    const words2 = (list, set, cy, colourOf) => { if (look.style === 'outline') line(ctx, list, set, cy, (w, x, yy, size) => { if (hidden(w)) return; ctx.strokeStyle = '#101010'; ctx.lineWidth = size * 0.17; ctx.strokeText(w.text, x, yy); }); line(ctx, list, set, cy, (w, x, yy, size, wide) => { if (hidden(w)) return; stroke(size); const [col, part] = colourOf(w); ctx.fillStyle = col; ctx.fillText(w.text, x, yy); if (part > 0) { ctx.save(); ctx.beginPath(); ctx.rect(x, yy - size, wide * part, size * 2); ctx.clip(); ctx.fillStyle = look.emphasis; ctx.fillText(w.text, x, yy); ctx.restore(); } }); };
    const hidden = (w) => look.animation === 'word_by_word' && w.from !== undefined && w.from > n;
    words2(main, a, y, (w) => { const k = main.indexOf(w); if (look.animation === 'highlight') return [k === active || w.hot ? look.emphasis : base, 0]; if (look.animation === 'karaoke') { const end = main[k + 1]?.from ?? c.to; return [base, clamp((n - w.from) / Math.max(1, end - w.from), 0, 1)]; } return [w.hot ? look.emphasis : base, 0]; });
    if (b) words2(other, b, y + a.height / 2 + b.height / 2 + a.size * 0.12, (w) => [w.hot ? look.secondColor : base, 0]);
    ctx.restore();
  }

  function block(ctx, x, y, w, h, fill, text) { const s = 12 * u; ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(x + s, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - s, y + h); ctx.lineTo(x, y + h); ctx.fill(); ctx.save(); ctx.translate(x + w / 2, y + h / 2 + 2 * u); ctx.transform(1, 0, -0.14, 1, 0, 0); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 0, 0); ctx.restore(); }
  const [left, top] = [53 * u, H * 0.0594];
  function frame(ctx, n, label) {
    const h = 68 * u;
    if (g.badge) { ctx.font = font('impact', 46 * u); let x = left; g.badge.toLocaleUpperCase().split(/\s+/).forEach((w, i) => { const wide = ctx.measureText(w).width + 52 * u; block(ctx, x, top, wide, h, i ? '#101010' : g.badgeColor, w); x += wide - 12 * u; }); }
    if (label) edged(ctx, label.toLocaleUpperCase(), left + 6 * u, top + (g.badge ? h + 36 * u : 34 * u), 37 * u, 'left');
    if (g.recTimer) { const s = Math.floor(n / fps); const text = `REC  ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; ctx.font = font('impact', 41 * u); const wide = ctx.measureText('REC  00:00').width; const x = W - left - wide; edged(ctx, text, x, top + h / 2, 41 * u, 'left'); if ((n / fps) % 1 < 0.68) { ctx.fillStyle = '#ff2024'; ctx.beginPath(); ctx.arc(x - 34 * u, top + h / 2, 15 * u, 0, 7); ctx.fill(); } }
    if (logo) { const s = 104 * u; const k = Math.min(s / logo.width, s / logo.height); const [lw, lh] = [logo.width * k, logo.height * k]; ctx.globalAlpha = 0.92; ctx.drawImage(logo, g.recTimer ? left : W - left - lw, g.recTimer ? H - H * 0.17 - lh : top, lw, lh); ctx.globalAlpha = 1; }
  }
  function edged(ctx, text, x, y, px, align = 'center', name = 'impact', fill = '#fff') { ctx.font = font(name, px); ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#101010'; ctx.lineWidth = px * 0.15; ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y); }

  const comments = t.texts.filter((x) => x.kind === 'comment').sort((a, b) => a.from - b.from); const base = H * 0.7734;
  function comment(ctx, n) {
    const live = comments.filter((c) => n >= c.from && n < c.to).slice(-3);
    live.forEach((c, i) => {
      const [a, z] = [(n - c.from) / fps, (c.to - n) / fps]; ctx.save(); ctx.globalAlpha = Math.min(1, a / 0.09, z / 0.17); const y = (c.y ? H * c.y : base) + i * 86 * u + (1 - ease(a / 0.18)) * 16 * u; const x = 56 * u;
      let px = 38 * u; const tag = 34 * u; ctx.font = font('impact', tag); const lead = ctx.measureText('CHAT').width + 54 * u; ctx.font = `700 ${px}px "Helvetica Neue", "Apple Color Emoji", Arial, sans-serif`; let wide = ctx.measureText(c.text).width; const max = W - x * 2 - 170 * u - lead; if (wide > max) { px *= max / wide; wide = max; }
      ctx.fillStyle = 'rgba(17,17,17,.78)'; ctx.beginPath(); ctx.roundRect(x, y, Math.max(420 * u, lead + wide + 34 * u), 76 * u, 32 * u); ctx.fill(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.font = font('impact', tag); ctx.fillStyle = look.emphasis; ctx.fillText('CHAT', x + 32 * u, y + 39 * u); ctx.font = `700 ${px}px "Helvetica Neue", "Apple Color Emoji", Arial, sans-serif`; ctx.fillStyle = '#fff'; ctx.fillText(c.text, x + lead, y + 39 * u); ctx.restore();
    });
  }
  function title(ctx, x, n) {
    const a = (n - x.from) / fps, z = (x.to - n) / fps; const y = H * { top: 0.24, middle: 0.46, bottom: 0.84 }[x.position]; ctx.save(); ctx.globalAlpha = Math.min(1, a / 0.12, z / 0.15);
    if (x.kind === 'label') { ctx.font = font('clean', 38 * u); const w = ctx.measureText(x.text).width + 52 * u; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(W / 2 - w / 2, y - 34 * u, w, 68 * u, 20 * u); ctx.fill(); ctx.fillStyle = '#000'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(x.text, W / 2, y); }
    else { const s = 0.86 + 0.14 * ease(a / 0.24); ctx.translate(W / 2, y); ctx.scale(s, s); const list = x.text.split(/\s+/).map((text) => ({ text: look.uppercase ? text.toLocaleUpperCase() : text })); const set = setRows(ctx, list, look.font, 118 * u, W * 0.86, 2); set.rows.forEach((r, i) => edged(ctx, r.map((k) => list[k].text).join(' '), 0, (i - (set.rows.length - 1) / 2) * set.size * 1.15, set.size, 'center', look.font)); }
    ctx.restore();
  }
  const FACE = { laughs: '😂', fire: '🔥' };
  function reaction(ctx, r, n) {
    for (let i = 0; i < r.count; i++) {
      const p = ((n - r.at) / fps - i * 0.23) / 1.33; if (p < 0 || p >= 1) continue; const x = (984 - (i % 3) * 32 + (i % 2 ? -44 : 44) * p * 0.7) * u + (W - 1080 * u); const y = H * (0.81 - 0.245 * p); ctx.save(); ctx.globalAlpha = Math.min(1, (p * 1.33) / 0.1, ((1 - p) * 1.33) / 0.34); ctx.translate(x, y); ctx.scale(u, u);
      if (FACE[r.kind]) { ctx.font = '64px "Apple Color Emoji"'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(FACE[r.kind], 0, 0); }
      else { const like = r.kind === 'hearts_and_likes' && i % 2; ctx.fillStyle = like ? '#2178ff' : '#f53142'; ctx.beginPath(); ctx.arc(0, 0, 36, 0, 7); ctx.fill(); ctx.fillStyle = '#fff'; ctx.beginPath(); if (like) { ctx.roundRect(-20, -3, 9, 23, 2); ctx.fill(); ctx.beginPath(); ctx.moveTo(-8, -3); ctx.bezierCurveTo(-1, -9, 1, -14, 1, -21); ctx.bezierCurveTo(10, -23, 11, -12, 7, -5); ctx.lineTo(18, -5); ctx.bezierCurveTo(24, -4, 22, 4, 20, 8); ctx.lineTo(15, 18); ctx.lineTo(-8, 18); } else { ctx.moveTo(0, 21); ctx.bezierCurveTo(-46, -9, -14, -30, 0, -10); ctx.bezierCurveTo(14, -30, 46, -9, 0, 21); } ctx.fill(); }
      ctx.restore();
    }
  }
  return function paint(ctx, n, segment) {
    frame(ctx, n, segment.label); for (const r of t.reactions) if (n >= r.at && n < r.at + (r.count * 0.23 + 1.4) * fps) reaction(ctx, r, n);
    for (let i = 0; i < t.captions.length; i++) if (n >= t.captions[i].from && n < t.captions[i].to) caption(ctx, t.captions[i], i, n);
    for (const x of t.texts) if (x.kind !== 'comment' && n >= x.from && n < x.to) title(ctx, x, n); comment(ctx, n);
  };
}

/** For captions set to auto: two thirds down, or near the top while a face fills that band. */
export function keepOffFaces(t, facesAt) {
  let y = null; let seg = null;
  for (const c of t.captions) {
    const s = t.segments.findLast((x) => x.at <= c.from); const boxes = facesAt(Math.round((c.from + c.to) / 2)); const hit = (at) => boxes.some(([, top, , h]) => top < at + 0.05 && top + h > at - 0.05);
    if (y === null || seg !== s || hit(y)) y = [CENTER.lower_middle, CENTER.bottom, 0.27].find((at) => !hit(at)) ?? CENTER.lower_middle; // stays put inside a shot
    seg = s; c.y = round3(y);
  }
}
/** Chat comments sit at the lower left, or wherever is free of faces and of the caption on screen. */
export function commentsOffFaces(t, facesAt) {
  for (const c of t.texts.filter((x) => x.kind === 'comment')) {
    const boxes = [0.15, 0.5, 0.85].flatMap((k) => facesAt(Math.round(c.from + (c.to - 1 - c.from) * k))); const spoken = t.captions.filter((x) => x.from < c.to && x.to > c.from).map((x) => x.y ?? CENTER.lower_middle);
    const free = (y) => !boxes.some(([x, top, , h]) => x < 0.7 && top < y + 0.05 && top + h > y - 0.01) && !spoken.some((s) => Math.abs(s - (y + 0.02)) < 0.09);
    c.y = [0.7734, 0.84, 0.14, 0.2, 0.32, 0.45].find(free) ?? 0.7734;
  }
}
