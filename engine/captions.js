// Caption phrases and their pictures. Phrase rules follow Montaj's lib/caption_group.py (MIT, see NOTICE).
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

const GAP = 0.4, MAX_WORDS = 5, MAX_CHARS = 30, MIN_SHOWN = 0.3, HOLD = 0.6;
const endsSentence = (w) => /[.?!…]+["'”’)\]]*$/.test(w) && !/^(?:\p{L}\.){2,}$/u.test(w);
const endsClause = (w) => /(?:[,;:]|—)["'”’)\]]*$/.test(w);

/** Words in output seconds to short on-screen phrases that never overlap. */
export function groupWords(words, duration = Infinity) {
  const groups = [];
  let g = null;
  words.forEach((w, i) => {
    g ??= groups[groups.push([]) - 1];
    g.push(w);
    const next = words[i + 1];
    // One word left in the sentence stays with it instead of flashing up alone.
    const room = next && endsSentence(next.text) && !endsSentence(w.text) ? 1 : 0;
    const chars = g.reduce((n, x) => n + x.text.length + 1, 0);
    if (!next || endsSentence(w.text) || next.start - w.end > GAP || g.length >= MAX_WORDS + room || chars + next.text.length > MAX_CHARS + room * 8 || (g.length >= 3 && !room && endsClause(w.text))) g = null;
  });
  // A phrase too short to read joins the one before it when they run together.
  for (let i = groups.length - 1; i > 0; i--) {
    const [a, b] = [groups[i - 1], groups[i]];
    if (b.at(-1).end - b[0].start < MIN_SHOWN && b[0].start - a.at(-1).end <= GAP && !endsSentence(a.at(-1).text) && a.length + b.length <= MAX_WORDS + 2) { a.push(...b); groups.splice(i, 1); }
  }
  return groups.map((x, i) => {
    const limit = groups[i + 1]?.[0].start ?? duration;
    const end = x.at(-1).end;
    return { text: x.map((w) => w.text).join(' '), start: x[0].start, end: Math.min(limit, limit - end < HOLD ? limit : Math.max(end + 0.15, x[0].start + MIN_SHOWN)) };
  });
}

const SF = '/System/Library/Fonts/SFNS.ttf';
if (fs.existsSync(SF)) GlobalFonts.registerFromPath(SF, 'Clippy Sans');
const FONT = '"Clippy Sans", "Helvetica Neue", Arial, sans-serif';
const SIZE = { small: 0.04, medium: 0.056, large: 0.078 };
const CENTER = { top: 0.16, middle: 0.5, bottom: 0.79 };

function lines(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return [text];
  const words = text.split(' ');
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const wide = Math.max(...pair.map((l) => ctx.measureText(l).width));
    if (!best || wide < best.wide) best = { pair, wide };
  }
  return best ? best.pair : [text];
}

/** Draw every caption as a transparent strip and list them, with blanks between, for ffmpeg's concat reader. */
export function drawCaptions(timeline, look, outDir) {
  const { width, height, fps, frames, captions } = timeline;
  fs.mkdirSync(outDir, { recursive: true });
  const base = Math.min(width, height);
  const px = Math.round(base * SIZE[look.size]);
  const stripHeight = Math.ceil((px * 3.6) / 2) * 2;
  const strip = (text) => {
    const c = createCanvas(width, stripHeight); const ctx = c.getContext('2d');
    if (!text) return c.toBuffer('image/png');
    let size = px;
    const font = () => { ctx.font = `700 ${size}px ${FONT}`; };
    font();
    const max = width * 0.84;
    let rows = lines(ctx, text, max);
    while (size > 14 && Math.max(...rows.map((r) => ctx.measureText(r).width)) > max) { size -= 2; font(); rows = lines(ctx, text, max); }
    const lead = size * 1.24; const mid = stripHeight / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    if (look.style === 'box') {
      const w = Math.max(...rows.map((r) => ctx.measureText(r).width)) + size * 1.1;
      const h = rows.length * lead + size * 0.55;
      ctx.fillStyle = 'rgba(20,20,20,0.68)';
      ctx.beginPath(); ctx.roundRect((width - w) / 2, mid - h / 2, w, h, size * 0.38); ctx.fill();
    }
    rows.forEach((r, i) => {
      const y = mid + (i - (rows.length - 1) / 2) * lead;
      if (look.style === 'outline') { ctx.strokeStyle = '#000'; ctx.lineWidth = size * 0.2; ctx.strokeText(r, width / 2, y); }
      ctx.fillStyle = '#fff'; ctx.fillText(r, width / 2, y);
    });
    return c.toBuffer('image/png');
  };
  fs.writeFileSync(path.join(outDir, 'blank.png'), strip(''));
  const list = ['ffconcat version 1.0'];
  const add = (file, n) => { if (n > 0) list.push(`file ${file}`, `duration ${(n / fps).toFixed(6)}`); };
  let at = 0;
  captions.forEach((c, i) => {
    add('blank.png', c.from - at);
    fs.writeFileSync(path.join(outDir, `c${i}.png`), strip(c.text));
    add(`c${i}.png`, c.to - c.from); at = c.to;
  });
  add('blank.png', frames - at + fps); list.push('file blank.png');
  const file = path.join(outDir, 'captions.ffconcat');
  fs.writeFileSync(file, list.join('\n') + '\n');
  const y = Math.round(height * CENTER[look.position] - stripHeight / 2);
  return { file, y: Math.max(0, Math.min(height - stripHeight, y)) };
}
