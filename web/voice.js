// Talking to Clippy. Sound is kept on the phone every second while recording, so a call, a crash or a closed tab
// loses nothing, and is only let go once it has become text. That copy is a safety net: the phone's storage can
// stall without ever answering (Safari does), so nothing the person is waiting for may depend on it.
import { $, api, calm, clock, el, icon, tap, toast, uid } from './ui.js';

/** The value, or `otherwise` if it takes too long or fails. */
const within = (promise, ms, otherwise) => Promise.race([Promise.resolve(promise).catch(() => otherwise), new Promise((ok) => setTimeout(ok, ms, otherwise))]);
const DB = () => new Promise((ok, no) => { const r = indexedDB.open('clippy', 1); r.onupgradeneeded = () => { r.result.createObjectStore('takes', { keyPath: 'id' }); r.result.createObjectStore('chunks', { autoIncrement: true }).createIndex('take', 'take'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async (mode, fn) => { const db = await DB(); return new Promise((ok, no) => { const t = db.transaction(['takes', 'chunks'], mode); let out; fn(t, (v) => { out = v; }); t.oncomplete = () => { db.close(); ok(out); }; t.onerror = t.onabort = () => { db.close(); no(t.error); }; }); };
const keep = (take, blob) => run('readwrite', (t) => { t.objectStore('takes').put(take); if (blob) t.objectStore('chunks').add({ take: take.id, blob }); });
const discard = (id) => run('readwrite', (t) => { t.objectStore('takes').delete(id); t.objectStore('chunks').index('take').openCursor(IDBKeyRange.only(id)).onsuccess = (e) => { const c = e.target.result; if (c) { c.delete(); c.continue(); } }; });
const load = (id) => run('readonly', (t, set) => { t.objectStore('chunks').index('take').getAll(id).onsuccess = (e) => set(e.target.result.map((x) => x.blob)); });
const takes = () => run('readonly', (t, set) => { t.objectStore('takes').getAll().onsuccess = (e) => set(e.target.result); });

let live = null;
export const recording = () => !!live;
export async function start({ purpose = 'prompt', onText, onFile }) {
  if (live) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return toast('The microphone needs the secure address or the Clippy app. You can use the mic on your keyboard for now.');
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: purpose === 'prompt', noiseSuppression: purpose === 'prompt', autoGainControl: true } }); }
  catch (e) { return toast(e.name === 'NotAllowedError' ? 'Clippy is not allowed to use the microphone. Allow it in your phone’s settings for this site.' : 'No microphone was found.'); }
  const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || ''; const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: purpose === 'prompt' ? 48_000 : 160_000 });
  const take = { id: uid(), purpose, type: rec.mimeType || type, at: Date.now(), seconds: 0 }; const ctx = new (window.AudioContext || window.webkitAudioContext)(); const meter = ctx.createAnalyser(); meter.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(meter); ctx.resume?.();
  live = { rec, take, stream, ctx, meter, onText, onFile, levels: [], chunks: [], spoken: 0, since: performance.now(), saves: Promise.resolve() };
  rec.ondataavailable = (e) => { if (e.data.size && live?.take === take) { take.seconds = seconds(); live.chunks.push(e.data); live.saves = live.saves.then(() => keep({ ...take }, e.data)).catch(() => {}); } else if (e.data.size) { /* cancelled */ } };
  stream.getAudioTracks()[0].onended = () => { if (live?.take === take) finish(); }; // a phone call takes the microphone away
  await within(keep(take), 1500); rec.start(1000); tap(); show();
}
const seconds = () => (live ? live.spoken + (live.rec.state === 'recording' ? (performance.now() - live.since) / 1000 : 0) : 0);
function hold() { const l = live; if (!l) return; if (l.rec.state === 'recording') { l.spoken = seconds(); l.rec.pause(); } else { l.since = performance.now(); l.rec.resume(); } tap(); drawState(); }
async function stop() { const l = live; if (l.rec.state !== 'inactive') { if (l.rec.state === 'recording') l.spoken = seconds(); await within(new Promise((ok) => { l.rec.addEventListener('stop', ok, { once: true }); l.rec.stop(); }), 3000); } l.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); await within(l.saves, 1500); l.ctx.close().catch(() => {}); live = null; return l; }
async function cancel() { const l = await stop(); hide(); await within(discard(l.take.id), 1500); }
async function finish() { if (!live || live.busy) return; live.busy = true; writing(); tap(); const l = await stop(); await use(l.take, l, l.chunks); }

async function use(take, { onText, onFile }, chunks) {
  writing();
  const blobs = chunks?.length ? chunks : await within(load(take.id), 5000, []); const blob = new Blob(blobs, { type: take.type || 'audio/mp4' });
  if (take.purpose !== 'prompt') { hide(); onFile(new File([blob], `Voiceover ${clock(take.seconds)}.${/webm/.test(blob.type) ? 'webm' : 'm4a'}`, { type: blob.type })); return within(discard(take.id), 1500); }
  const giveUp = new AbortController(); const timer = setTimeout(() => giveUp.abort(), 120_000);
  try {
    // Sent as plain bytes: Safari can stall on sending a recording straight from its storage.
    const raw = await within(blob.arrayBuffer(), 10_000);
    if (!raw?.byteLength) throw new Error('The phone did not hand over the recording.');
    const { text } = await api('voice', { method: 'POST', raw, signal: giveUp.signal }); hide(); onText(text); tap('done'); await within(discard(take.id), 1500);
  } catch (e) {
    hide(); if (e.code === 'silent') { toast(e.message); return within(discard(take.id), 1500); }
    offer(take, { onText, onFile }, giveUp.signal.aborted ? 'Your Mac took too long to answer.' : e.message, chunks);
  } finally { clearTimeout(timer); }
}
/** Something recorded earlier that never became text. */
export async function recover(handlers) { try { const old = (await takes()).filter((t) => t.id !== live?.take.id).sort((a, b) => b.at - a.at); for (const t of old.slice(1).filter((x) => Date.now() - x.at > 7 * 86400_000)) await discard(t.id); if (old[0]?.seconds > 0.5) offer(old[0], handlers); else if (old[0]) await discard(old[0].id); } catch { /* no storage in private mode */ } }
function offer(take, handlers, why, chunks) {
  $('kept').hidden = false; $('kept').replaceChildren(el('span', { textContent: `${why ? `${why} ` : ''}Your recording is safe, ${clock(take.seconds)}.` }), el('button', { type: 'button', className: 'pill', textContent: why ? 'Try again' : 'Use it', onclick: () => { $('kept').hidden = true; use(take, handlers, chunks); } }), el('button', { type: 'button', className: 'icon', aria: { label: 'Discard the recording' }, onclick: () => { $('kept').hidden = true; discard(take.id); } }, icon('x')));
}

// ── the bar that replaces the composer while recording ──
let raf = 0;
function show() {
  const box = $('recorder'); box.hidden = false; $('row').hidden = true; const canvas = el('canvas', { aria: { hidden: true } }); const time = el('time', { textContent: '0:00' });
  const pause = el('button', { type: 'button', className: 'icon', id: 'rec-pause', aria: { label: 'Pause' }, onclick: hold }, icon('pause'));
  box.replaceChildren(el('button', { type: 'button', className: 'icon', aria: { label: 'Cancel recording' }, onclick: cancel }, icon('x')), canvas, time, pause, el('button', { type: 'button', className: 'icon solid', id: 'rec-done', aria: { label: 'Finish recording' }, onclick: finish }, icon('check')));
  const data = new Uint8Array(1024); let last = 0;
  const loop = (now) => {
    if (!live) return; raf = requestAnimationFrame(loop); time.textContent = clock(Math.floor(seconds()));
    if (now - last < (calm() ? 250 : 55)) return; last = now;
    if (live.rec.state === 'recording') { live.meter.getByteTimeDomainData(data); let sum = 0; for (const v of data) sum += (v - 128) ** 2; live.levels.push(Math.min(1, Math.sqrt(sum / data.length) / 34)); }
    const r = devicePixelRatio || 1; const [w, h] = [canvas.clientWidth, canvas.clientHeight]; if (canvas.width !== w * r) { canvas.width = w * r; canvas.height = h * r; } const x = canvas.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0); x.clearRect(0, 0, w, h); x.fillStyle = getComputedStyle(canvas).color; const n = Math.floor(w / 5);
    for (let i = 0; i < n; i++) { const v = live.levels[live.levels.length - n + i] ?? 0; const bar = Math.max(2.5, v * h); x.globalAlpha = v ? 1 : 0.25; x.beginPath(); x.roundRect(i * 5, (h - bar) / 2, 3, bar, 1.5); x.fill(); }
  };
  raf = requestAnimationFrame(loop);
}
function drawState() { const on = live.rec.state === 'recording'; const b = $('rec-pause'); b.replaceChildren(icon(on ? 'pause' : 'mic')); b.setAttribute('aria-label', on ? 'Pause' : 'Resume'); $('recorder').classList.toggle('held', !on); }
function writing() { cancelAnimationFrame(raf); $('row').hidden = true; $('recorder').hidden = false; $('recorder').replaceChildren(el('p', { className: 'writing', aria: { role: 'status' } }, el('i', {}, icon('wave')), 'Writing down what you said')); }
function hide() { cancelAnimationFrame(raf); $('recorder').hidden = true; $('recorder').classList.remove('held'); $('recorder').replaceChildren(); $('row').hidden = false; }
