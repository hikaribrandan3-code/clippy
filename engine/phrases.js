// Words to caption phrases. The rules follow Montaj's lib/caption_group.py (MIT, see NOTICE).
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
    return { text: x.map((w) => w.text).join(' '), words: x, start: x[0].start, end: Math.min(limit, limit - end < HOLD ? limit : Math.max(end + 0.15, x[0].start + MIN_SHOWN)) };
  });
}
