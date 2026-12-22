// Every operation the phone app and the CLI share. Neither has its own path to a project or a render.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ClippyError, diskFull, ffmpeg, newId, now, outOfSpace, pidAlive, readJson, round3, writeJson } from './util.js';
import * as store from './store.js';
import * as disk from './disk.js';
import * as styles from './styles.js';
import * as references from './references.js';
import { importFile, prepare, workVideo } from './media.js';
import { levelsOf, names, transcribe, transcript } from './transcribe.js';
import { compile, isFiller, upgrade, validate } from './plan.js';
import { analysisOf, analyze, moments, proxy, sheet, syncOf } from './analyze.js';
import { gaps } from './audio.js';
import { render } from './render.js';
import { carMap, mapPicture, MAP_SCHEMA, saveMap } from './car.js';
import { measure, proofSheet, saveReview } from './review.js';
import { provider } from '../assistant/index.js';
import { buildCarMap, buildPrompt, buildReview, PROPOSAL_SCHEMA, REVIEW_SCHEMA } from '../assistant/prompt.js';

export { importFile, store, styles, references };

const spoken = (pid, media) => ({
  transcripts: Object.fromEntries(media.map((m) => [m.id, transcript(pid, m.id)]).filter(([, t]) => t)),
  levels: Object.fromEntries(media.map((m) => [m.id, levelsOf(pid, m.id)])),
});
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Make sure every source has a working copy, a transcript and an analysis. Finished work is reused. */
export async function ready(pid, onStage = () => {}, onStep = () => {}) {
  for (const d of ['work', 'transcripts', 'analysis', 'exports']) fs.mkdirSync(store.dir(pid, d), { recursive: true }); // work/ may have been deleted by hand
  const media = store.get(pid).media; const videos = media.filter((m) => m.kind === 'video');
  if (!videos.length) throw new ClippyError('need_video', 'Add a video first. Photos can go over it, but Clippy needs footage to cut.');
  const moving = media.filter((m) => m.kind !== 'photo'); const fresh = videos.filter((m) => !fs.existsSync(workVideo(pid, m))); if (fresh.length) disk.forEdit(fresh, fresh);
  for (const [i, m] of moving.entries()) await prepare(pid, m, (p) => onStage('preparing', (i + p) / moving.length));
  onStep('prepared', `Prepared ${plural(videos.length, 'video')}`);
  const todo = moving.filter((m) => !transcript(pid, m.id));
  for (const [i, m] of todo.entries()) { onStage('transcribing', todo.length > 1 ? i / todo.length : null); await transcribe(pid, m); }
  const words = moving.reduce((n, m) => n + (transcript(pid, m.id)?.words.length || 0), 0); onStep('heard', words ? `Heard ${plural(words, 'word')}` : 'No speech found');
  const blind = videos.filter((m) => !analysisOf(pid, m.id));
  for (const [i, m] of blind.entries()) { onStage('watching', blind.length > 1 ? i / blind.length : null); await analyze(pid, m); }
  const pairs = videos.length > 1 ? await syncOf(pid) : [];
  onStep('watched', `Watched ${plural(videos.length, 'video')}`); if (pairs.length) onStep('matched', `Matched ${plural(pairs.length, 'camera angle')}`);
}

const children = (pid) => store.list().filter((p) => p.parent === pid).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** What an assistant needs to edit: footage, words with times, what happens when, styles, the current plan, the chat. */
export async function context(pid) {
  const p = store.get(pid); const { transcripts, levels } = spoken(pid, p.media);
  const media = p.media.map((m) => {
    const base = { id: m.id, kind: m.kind, use: m.role || 'footage', name: m.name, duration: m.duration, width: m.width, height: m.height, ...(m.recordedAt ? { recordedAt: m.recordedAt } : {}) };
    const t = transcripts[m.id]; const a = analysisOf(pid, m.id); const seen = a ? { shots: a.shots, sounds: a.sounds.map((s) => `${s.kind} ${s.from}-${s.to}`), smilesAt: a.smiles, camera: a.movement.map((x) => `${x.kind} ${x.from}-${round3(x.to)}`), visibleText: a.text.slice(0, 15).map((x) => `${x.at}: ${x.text}`), showsOften: a.labels, facesSeconds: round3(a.faces.length / 4) } : {};
    if (!t) return { ...base, ...seen };
    const lines = []; let line = null;
    t.words.forEach((w, i) => {
      if (!line || w.start - line.to > 0.6 || i - line.first >= 14) { line = { first: i, from: w.start, to: w.end, text: '' }; lines.push(line); }
      line.text += (line.text ? ' ' : '') + w.text; line.to = w.end; line.last = i;
    });
    return { ...base, language: t.language, transcript: lines.map((l) => `[${l.from.toFixed(2)}-${l.to.toFixed(2)}] words ${l.first}-${l.last}: ${l.text}`), ...seen,
      wordless: gaps(t.words, levels[m.id], m.duration, 0.45).map((g) => ({ from: g.start, to: g.end, quietSeconds: round3(g.quiet.reduce((n, [x, y]) => n + y - x, 0)) })),
      fillers: t.words.filter((w) => isFiller(w.text, t.language)).length };
  });
  const v = store.currentVersion(pid); const current = v && store.plan(pid, v); const chat = store.chat(pid); const asked = chat.filter((m) => m.role === 'user').at(-1)?.text?.toLowerCase() || '';
  const all = styles.list(); const near = (s) => s.id === p.style || all.length <= 3 || s.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && asked.includes(w));
  const open = (s) => { const { versions: _, updatedAt: __, createdAt: ___, why: ____, version: _____, ...rest } = s; return { ...rest, assets: s.assets.map(({ id, name, kind }) => ({ id, name, kind })) }; };
  return { project: pid, media, sameMoment: (await syncOf(pid)).map((s) => ({ ...s, meaning: `second t in ${s.b} is second t + ${s.offset} in ${s.a}` })),
    currentVersion: v, currentPlan: current ? upgrade(current.edit) : null, currentResult: current ? { duration: current.timeline.duration, removedSeconds: current.timeline.removed } : null,
    videosMadeFromThis: children(pid).map((c) => { const cv = store.currentVersion(c.id); return { id: c.id, title: c.title, ...(cv ? { currentPlan: upgrade(store.plan(c.id, cv).edit) } : {}) }; }),
    namesToSpellRight: names(), projectStyle: p.style || null, savedStyles: all.map((s) => (near(s) ? open(s) : { id: s.id, name: s.name, description: s.description })), rememberedPreferences: styles.memory().map((m) => m.text),
    references: references.list(pid).filter((r) => r.studied || r.kind === 'photo').map((r) => ({ id: r.id, name: r.name, kind: r.kind, measured: r.rhythm })),
    chat: chat.filter((m) => m.text).slice(-14).map((m) => ({ role: m.role, text: m.ideas?.length ? `${m.text}\n${m.ideas.map((x, i) => `${i + 1}. ${x.title}: ${x.request}`).join('\n')}` : m.text, ...(m.media?.length ? { attached: m.media } : {}), ...(m.references?.length ? { references: m.references, referencesFor: m.referenceMode } : {}) })) };
}

const styleAssets = (pid) => styles.assetsOf(store.get(pid).style);
export function check(pid, edit) {
  const { media } = store.get(pid); const s = spoken(pid, media); edit = upgrade(edit);
  const problems = validate(edit, media, s.transcripts, styleAssets(pid));
  if (problems.length) return { ok: false, problems };
  const sync = readJson(store.dir(pid, 'analysis', 'sync.json'), { pairs: [] }).pairs;
  try { return { ok: true, problems: [], edit, timeline: compile(edit, media, s.transcripts, s.levels, { sync }) }; }
  catch (e) { if (e instanceof ClippyError) return { ok: false, problems: [e.message] }; throw e; }
}

/** Save a checked edit as a new version. Nothing unchecked can reach the renderer. */
export function savePlan(pid, edit, { by, request = null, reply = null, ...more } = {}) {
  const r = check(pid, edit);
  if (!r.ok) throw new ClippyError('bad_plan', 'That edit plan has problems.', r.problems.join('\n'));
  return store.addPlan(pid, { basedOn: store.currentVersion(pid), by, request, reply, ...more, edit: r.edit, timeline: r.timeline });
}

export async function renderVersion(pid, version, onProgress, { onCar, markCar } = {}) {
  const plan = store.plan(pid, version); disk.forEdit([], [plan.timeline]);
  await ready(pid);
  const result = await render(pid, plan, store.get(pid).media, { onProgress, onCar, markCar, assets: styleAssets(pid) });
  store.update(pid, () => {});
  return result;
}

/** Mark a car by hand: without marks, a gridded picture of one frame and what to fill in; with marks, they are saved. */
export async function car(pid, id, { frame = null, map = null } = {}) {
  const m = store.media(pid, id); if (map) return saveMap(pid, m, frame ?? map.frame, map, 'by hand'); const f = frame ?? Math.round((m.duration * m.fps) / 2); const base = store.dir(pid, 'work', `${id}.car`);
  await ffmpeg(['-ss', String(Math.max(0, (f - 0.25) / m.fps)), '-i', workVideo(pid, m), '-frames:v', '1', '-q:v', '2', '-update', '1', `${base}.jpg`]); await mapPicture(`${base}.jpg`, `${base}.grid.jpg`); return { frame: f, picture: `${base}.grid.jpg`, saved: carMap(pid, id), fillIn: MAP_SCHEMA };
}

/** A separate video from the same footage: its own versions, name and chat. The files are shared, not copied. */
export function branch(pid, { title, used = null, style = null, parent = pid } = {}) {
  const from = store.get(pid); const to = store.create(String(title || `${from.title} copy`).slice(0, 80)); const media = from.media.filter((m) => !used || used.has(m.id)); const ids = new Set(media.map((m) => m.id));
  for (const d of ['media', 'transcripts', 'analysis', 'work']) { const src = store.dir(pid, d); if (!fs.existsSync(src)) continue; fs.mkdirSync(store.dir(to.id, d), { recursive: true }); for (const f of fs.readdirSync(src)) if (ids.has(f.split('.')[0]) && !f.includes('.part.')) link(path.join(src, f), store.dir(to.id, d, f)); }
  return store.update(to.id, (p) => { p.media = media; p.parent = parent; p.style = style ?? from.style ?? null; });
}
const link = (a, b) => { try { fs.linkSync(a, b); } catch { fs.copyFileSync(a, b, fs.constants.COPYFILE_FICLONE); } };
export function duplicate(pid) {
  const p = store.get(pid); const to = branch(pid, { title: `${p.title} copy`, parent: null });
  for (const d of ['plans', 'exports']) for (const f of fs.readdirSync(store.dir(pid, d))) link(store.dir(pid, d, f), store.dir(to.id, d, f));
  writeJson(store.dir(to.id, 'chat.json'), store.chat(pid).filter((m) => m.text || m.version).map(({ jobId, clientId, videos, references: _, ...m }) => ({ ...m, id: newId('msg') }))); return store.get(to.id);
}
/** Bring back an earlier version as the newest one. The finished video is shared, so nothing renders again. */
export function restore(pid, version) {
  const old = store.plan(pid, version); if (!fs.existsSync(store.dir(pid, 'exports', `v${version}.mp4`))) throw new ClippyError('no_result', 'That version has no finished video.');
  const { version: _, createdAt: __, ...rest } = old; const p = store.addPlan(pid, { ...rest, basedOn: version, by: { via: 'restore' }, request: null });
  for (const ext of ['mp4', 'jpg', 'loop.mp4']) if (fs.existsSync(store.dir(pid, 'exports', `v${version}.${ext}`))) link(store.dir(pid, 'exports', `v${version}.${ext}`), store.dir(pid, 'exports', `v${p.version}.${ext}`));
  store.say(pid, { role: 'assistant', text: `Back to version ${version}.`, version: p.version }); store.update(pid, () => {}); return p;
}

// ── jobs ────────────────────────────────────────────────────────────────────────────────────────

/** What a button may ask for besides words: ideas only, or a number of short videos (0 lets the assistant choose). */
function taskOf({ kind, count = 0, seconds = 60 }) {
  if (kind === 'ideas') return { kind };
  if (kind === 'shorts' && Number.isInteger(count) && (count === 0 || (count >= 2 && count <= 12)) && seconds >= 3 && seconds <= 600) return { kind, count, seconds };
  throw new ClippyError('bad_request', 'Clippy does not know how to do that.');
}

/** Record a request. The message, its media and its job are on disk before any work starts. */
export function send(pid, { text, media = [], refs = [], referenceMode = 'once', style, clientId = null, providerId = 'chatgpt', task = null, check: look = true }) {
  text = String(text || '').trim().slice(0, 12000);
  if (!text) throw new ClippyError('empty', 'Tell Clippy what to do with it.');
  for (const id of media) store.media(pid, id); for (const id of refs) if (!references.list(pid).some((r) => r.id === id)) throw new ClippyError('reference_gone', 'That reference has expired. Add it again.');
  if (!['once', 'save', 'update'].includes(referenceMode)) referenceMode = 'once';
  if (style) styles.get(style); provider(providerId); task = task && taskOf(task);
  const earlier = clientId && store.chat(pid).find((m) => m.clientId === clientId);
  if (earlier) return store.jobs(pid).find((j) => j.messageId === earlier.id);
  if (store.jobs(pid).some((j) => active(j))) throw new ClippyError('busy', 'Clippy is still working on your last request.');
  const p = store.get(pid);
  if (p.title === 'New edit' || style !== undefined) store.update(pid, (x) => { if (x.title === 'New edit') x.title = text.length > 60 ? `${text.slice(0, 57)}...` : text; if (style !== undefined) x.style = style || null; });
  const message = store.say(pid, { role: 'user', text, media, clientId, ...(task ? { task } : {}), ...(refs.length ? { references: refs, referenceMode } : {}) });
  store.update(pid, (x) => { for (const m of [...x.media, ...(x.references || [])]) if ([...media, ...refs].includes(m.id)) delete m.draft; });
  const job = store.saveJob(pid, { id: newId('job'), messageId: message.id, provider: providerId, review: look !== false, state: 'queued', stage: 'queued', progress: null, steps: [], attempts: 0, version: null, made: null, error: null, createdAt: now() });
  store.say(pid, { role: 'assistant', jobId: job.id, text: null });
  return job;
}
/** Something attached but never sent can be taken out again. Sent footage stays. */
export function dropDraft(pid, id) {
  if (!store.media(pid, id).draft) throw new ClippyError('in_use', 'That is already part of this edit.');
  store.update(pid, (p) => { p.media = p.media.filter((m) => m.id !== id); });
  for (const d of ['media', 'work', 'transcripts', 'analysis']) if (fs.existsSync(store.dir(pid, d))) for (const f of fs.readdirSync(store.dir(pid, d))) if (f.split('.')[0] === id) fs.rmSync(store.dir(pid, d, f));
}
export const active = (j) => j.state === 'queued' || j.state === 'running';

export function retry(pid, jobId, providerId = null) {
  const j = store.job(pid, jobId); if (providerId) { provider(providerId); j.provider = providerId; }
  if (j.state !== 'failed') throw new ClippyError('not_failed', 'Only a failed edit can be retried.');
  if (store.jobs(pid).some(active)) throw new ClippyError('busy', 'Clippy is still working on another request.');
  return store.saveJob(pid, { ...j, state: 'queued', stage: 'queued', progress: null, error: null });
}

/** A job left running by a process that is gone can never finish. Say so, and let it be retried. */
export function recover() {
  for (const p of store.list()) for (const j of store.jobs(p.id)) {
    if (j.state === 'running' && !pidAlive(j.pid)) store.saveJob(p.id, { ...j, state: 'failed', progress: null, error: { code: 'interrupted', message: 'Clippy was closed before this finished. Your video and message are saved.' } });
  }
  return store.list().flatMap((p) => store.jobs(p.id).filter((j) => j.state === 'queued').map((j) => [p.id, j.id]));
}

const exported = (pid, v) => fs.existsSync(store.dir(pid, 'exports', `v${v}.mp4`));
export async function runJob(pid, jobId) {
  let j = store.job(pid, jobId); let wrote = 0;
  const set = (patch) => { j = store.saveJob(pid, { ...j, ...patch }); };
  const stage = (name, progress = null, detail = null) => {
    if (name === j.stage && detail === j.detail && progress !== null && progress < 1 && Date.now() - wrote < 300) return;
    wrote = Date.now(); set({ stage: name, detail, progress: progress === null ? null : round3(progress) });
  };
  // Only finished work becomes a step, so the list on the phone is a record and never a guess.
  const step = (id, text) => set({ steps: [...(j.steps || []).filter((s) => s.id !== id), { id, text }] });
  set({ state: 'running', pid: process.pid, attempts: j.attempts + 1, error: null });
  const message = store.chat(pid).find((m) => m.id === j.messageId); const request = message?.text ?? '';
  try {
    await ready(pid, stage, step);
    if (!j.made && !j.version) {
      const refs = message?.references || []; if (refs.length) { stage('studying'); for (const id of refs) await references.study(pid, id); step('studied', `Studied ${plural(refs.length, 'reference')}`); }
      stage('planning');
      const p = await propose(pid, j, message?.task || null, (what) => stage('looking', null, what));
      const by = { via: 'app', provider: j.provider, model: p.model };
      let kept = null;
      if (p.newStyle && refs.length && message.referenceMode !== 'once') {
        const project = store.get(pid); const saved = message.referenceMode === 'update' && project.style ? styles.update(project.style, p.newStyle, 'Updated from a reference') : styles.create(p.newStyle, 'Learned from a reference');
        store.update(pid, (x) => { x.style = saved.id; }); kept = { id: saved.id, name: saved.name }; step('style', `Saved the style ${saved.name}`);
      }
      const extra = { ...(p.remember ? { remember: p.remember } : {}), ...(kept ? { savedStyle: kept } : {}) };
      if (p.action === 'reply') return finish({ text: p.reply, ...extra });
      if (p.action === 'ideas') { step('ideas', `Found ${plural(p.ideas.length, 'idea')}`); return finish({ text: p.reply, ideas: p.ideas, ...extra }); }
      const style = p.styleUsed || store.get(pid).style; if (style) step('styled', `Using ${styles.get(style).name}`);
      if (p.action === 'videos') {
        const made = p.videos.map((v) => {
          const target = v.id || branch(pid, { title: v.title, used: usedIn(v.edit), style }).id;
          const saved = savePlan(target, v.edit, { by, request, reply: v.id ? p.reply : `Made from ${store.get(pid).title}.` }); return { project: target, version: saved.version, revised: !!v.id };
        });
        set({ made, reply: p.reply, extra }); step('planned', `Planned ${plural(made.length, 'video')}`);
      } else { const saved = savePlan(pid, p.edit, { by, request, reply: p.reply }); set({ version: saved.version, reply: p.reply, extra }); step('planned', 'Planned the cut'); }
    }
    const draw = async (one, name) => { const r = await renderVersion(one.project, one.version, (x) => stage('rendering', x, name), { onCar: (x) => stage('car', x), markCar: marker(j.provider) }); one.notes = r.notes || []; };
    const jobs = j.made || [{ project: pid, version: j.version }]; const many = jobs.length > 1; const checks = [];
    for (const [i, one] of jobs.entries()) {
      const name = many ? `${i + 1} of ${jobs.length}` : null; stage('rendering', 0, name);
      if (!exported(one.project, one.version)) await draw(one, name);
      if (j.review && !one.checked) checks.push(judge(one, j.provider, request, { quick: !many && !j.made && store.plan(one.project, one.version).basedOn !== null }).then((fix) => ({ one, fix }), (e) => { console.error('review skipped:', e.message); return { one, fix: null, skipped: true }; }));
    }
    step('rendered', many ? `Rendered ${jobs.length} videos` : 'Rendered the video');
    if (checks.length) {
      stage('reviewing'); const results = await Promise.all(checks); let fixed = 0;
      for (const { one, fix } of results) {
        one.checked = true; if (!fix) continue;
        // One corrected render at most. The draft's plan is kept; its video makes way for the corrected one.
        const saved = savePlan(one.project, fix.edit, { by: { via: 'review', provider: j.provider }, request, reply: store.plan(one.project, one.version).reply, corrects: one.version, corrected: fix.issues });
        stage('rendering', 0, 'corrections'); const old = one.version; one.version = saved.version; await draw(one, 'corrections');
        for (const ext of ['mp4', 'jpg', 'loop.mp4']) fs.rmSync(store.dir(one.project, 'exports', `v${old}.${ext}`), { force: true }); fixed++;
      }
      const skipped = results.filter((r) => r.skipped).length; if (skipped < results.length) step('reviewed', fixed ? `Reviewed and corrected ${plural(fixed, 'video')}` : many ? `Reviewed ${results.length - skipped} videos` : 'Reviewed the video');
      set(j.made ? { made: jobs } : { version: jobs[0].version });
    }
    const left = [...new Set(jobs.flatMap((o) => o.notes || []).map((x) => `I left out "${x.done}". ${x.why}`))].join(' '); if (left) set({ reply: `Part of this did not work. ${left}\n\nThe plan was: ${j.reply ?? ''}`.trim() }); // never claim a change that is not in the picture
    if (j.made) { for (const one of j.made) store.say(one.project, { role: 'assistant', text: store.plan(one.project, one.version).reply, version: one.version, clientId: `${j.id}:${one.project}` }); return finish({ text: j.reply, videos: j.made.map(({ project, version }) => ({ project, version })), ...j.extra }); }
    return finish({ text: j.reply ?? store.plan(pid, j.version).reply, version: j.version, ...j.extra });
  } catch (e) {
    if (outOfSpace(e)) e = diskFull();
    const known = e instanceof ClippyError;
    if (!known) console.error(e);
    set({ state: 'failed', progress: null, error: { code: known ? e.code : 'unexpected', message: known ? e.message : 'Something went wrong. Your video and message are saved.', detail: String(e.detail || e.stack || '').slice(0, 2000) } });
    return j;
  }
  function finish(patch) {
    const m = store.chat(pid).find((x) => x.jobId === jobId);
    store.editMessage(pid, m.id, patch);
    set({ state: 'done', stage: 'done', progress: null });
    return j;
  }
}
const usedIn = (e) => new Set([...e.clips.map((c) => c.media), ...(e.layers || []).flatMap((l) => [l.media, l.over]), ...(e.voiceovers || []).flatMap((v) => [v.media, v.over]), e.audio?.music, e.graphics?.logo, ...['effects', 'texts', 'reactions', 'sounds'].flatMap((k) => (e[k] || []).map((x) => x.media)), ...(e.cut || []).map((c) => c.media), ...(e.protect || []).map((c) => c.media), ...(e.captions?.lines || []).map((l) => l.media), ...(e.captions?.fixes || []).map((l) => l.media)].filter(Boolean));

/** Pictures of the footage with times on them. More videos means fewer moments of each. */
export async function pictures(pid) {
  const media = store.get(pid).media.filter((m) => m.kind !== 'audio'); const videos = media.filter((m) => m.kind === 'video'); const many = videos.length <= 3 ? 20 : videos.length <= 8 ? 15 : 10; const out = [];
  for (const m of media.slice(0, 18)) {
    if (m.kind === 'photo') { out.push({ what: `${m.id}: photo ${m.name}`, file: store.dir(pid, 'media', `${m.id}.thumb.jpg`) }); continue; }
    const count = videos.length <= 3 && m.duration > 150 ? 35 : many; // a long clip has more to miss
    const f = store.dir(pid, 'work', `${m.id}.sheet${count}.jpg`); if (!fs.existsSync(f)) await sheet(proxy(pid, m), moments(m.duration, analysisOf(pid, m.id), count), f, { columns: 5, width: 216 });
    out.push({ what: `${m.id}: moments of the video, stamped with source time`, file: f });
  }
  for (const r of references.list(pid)) { const f = references.pictureOf(pid, r); if (f && fs.existsSync(f) && out.length < 20) out.push({ what: `${r.id}: REFERENCE to learn the style from, never footage`, file: f }); }
  return out;
}

/** Everything wrong with a proposal, whichever kind it is. */
function proposalProblems(pid, v) {
  if (v.action === 'ideas') return v.ideas?.length && v.ideas.every((x) => x.title.trim() && x.request.trim()) ? [] : ['action is ideas but there is no usable idea'];
  if (v.action === 'edit') return v.edit ? check(pid, v.edit).problems : ['action is edit but edit is null'];
  if (v.action !== 'videos') return [];
  if (!v.videos.length) return ['action is videos but videos is empty']; if (v.videos.length > 12) return ['at most 12 videos at a time'];
  const mine = new Set(children(pid).map((c) => c.id));
  return v.videos.flatMap((x, i) => { if (x.id && !mine.has(x.id)) return [`videos[${i}].id: ${x.id} was not made from this project; use an empty id for a new video`]; return check(x.id || pid, x.edit).problems.map((p) => `videos[${i}] ${p}`); });
}
/** Where an answer misses what a button asked for. `tell` goes back to the assistant, `say` to the person if it stays that way. */
function missed(pid, v, task) {
  if (!task || v.action === 'reply') return []; if (task.kind === 'ideas') return v.action === 'ideas' ? [] : [{ tell: 'They only want ideas. Use action ideas and make no edit.' }];
  if (v.action !== 'videos') return [{ tell: 'Use action videos, one complete edit for each short video.' }]; const out = []; const n = v.videos.length;
  if (task.count && n !== task.count) out.push({ tell: `They asked for exactly ${task.count} videos and there are ${n}.`, say: `You asked for ${task.count}, and this made ${n}.` });
  const cuts = v.videos.map((x) => check(x.id || pid, x.edit).timeline); const used = cuts.map((t) => t.segments.map((s) => [s.media, s.from / t.fps, s.to / t.fps]));
  cuts.forEach((t, i) => {
    if (t.duration > task.seconds + 0.5) out.push({ tell: `videos[${i}] lasts ${round3(t.duration)} s after cutting and may last at most ${task.seconds} s.`, say: `“${v.videos[i].title}” runs ${Math.floor(Math.round(t.duration) / 60)}:${String(Math.round(t.duration) % 60).padStart(2, '0')}, longer than you asked.` });
    for (let k = 0; k < i; k++) { const same = used[i].reduce((sum, [m, a, b]) => sum + used[k].reduce((q, [m2, c, d]) => q + (m === m2 ? Math.max(0, Math.min(b, d) - Math.max(a, c)) : 0), 0), 0); if (same > 0.75) out.push({ tell: `videos[${i}] repeats ${round3(same)} s that is already in videos[${k}].`, say: `“${v.videos[i].title}” shares a moment with “${v.videos[k].title}”.` }); }
  }); return out;
}
/** Ask for an edit. The assistant may look closer at the footage twice, and gets one chance to repair a bad plan. */
async function propose(pid, j, task, onLook) {
  const who = provider(j.provider); const c = await context(pid); const images = await pictures(pid); let repair = null; let looks = 0; const closer = [];
  try {
    for (let i = 0; i < 5; i++) {
      const { value, model } = await who.propose({ prompt: buildPrompt(c, images, { repair, mayLook: looks < 2, task }), schema: PROPOSAL_SCHEMA, images: images.map((x) => x.file) });
      if (value.action === 'look' && looks < 2) {
        looks++; onLook(plural(value.look.length || 1, 'moment'));
        for (const l of value.look.slice(0, 4)) { const m = c.media.find((x) => x.id === l.media && x.kind === 'video'); if (!m) continue; const from = Math.max(0, Math.min(l.from, m.duration - 0.2)); const to = Math.min(m.duration, Math.max(l.to, from + 0.2)); const n = 15; const f = store.dir(pid, 'work', `look-${j.id}-${closer.length}.jpg`); await sheet(proxy(pid, m), Array.from({ length: n }, (_, k) => round3(from + ((to - from) * (k + 0.5)) / n)), f, { columns: 5, width: 288 }); closer.push(f); images.push({ what: `${m.id}: closer look at ${round3(from)} to ${round3(to)} s`, file: f }); }
        continue;
      }
      if (value.styleUsed && !styles.list().some((s) => s.id === value.styleUsed)) value.styleUsed = '';
      if (value.styleUsed && value.action === 'edit') store.update(pid, (p) => { p.style = value.styleUsed; });
      const problems = value.action === 'look' ? ['No more looking. Make the edit with what you have seen.'] : proposalProblems(pid, value);
      const short = problems.length ? [] : missed(pid, value, task);
      // Good videos that miss a number are better than none, so after one repair they are kept and the reply says so.
      if (!problems.length && (!short.length || (repair && short.every((x) => x.say)))) return { ...value, reply: [value.reply, ...short.map((x) => x.say)].join(short.length > 1 ? '\n' : ' ').trim(), model };
      problems.push(...short.map((x) => x.tell));
      if (repair) throw new ClippyError('bad_plan', 'The assistant could not make a workable edit from that. Try again, or say it another way.', problems.join('\n'));
      repair = { problems, last: value };
    }
    throw new ClippyError('bad_plan', 'The assistant could not settle on an edit. Try again, or say it another way.');
  } finally { for (const f of closer) fs.rmSync(f, { force: true }); }
}

/** Trace a car on one still. One look with the grid was as good as two when measured, so it is asked once per video. */
const marker = (providerId) => async (jpg, dir) => {
  const grid = path.join(dir, 'grid.jpg'); await mapPicture(jpg, grid); const { value } = await provider(providerId).mark({ prompt: buildCarMap(), schema: MAP_SCHEMA, images: [jpg, grid] });
  if (!value.usable) throw new ClippyError('no_car', `Clippy could not make out the front of a car there${value.why ? `: ${value.why.replace(/[.\s]+$/, '').slice(0, 140)}` : ''}.`); return value;
};
/** A check may fix faults. It may not take away words, a badge or spoken orders that the edit was made to have. */
export function keepAsked(plan, fix) {
  const texts = [...(fix.texts || [])]; for (const t of plan.texts || []) if (t.kind !== 'comment' && !texts.some((x) => x.text === t.text)) texts.push(t);
  const orders = plan.voiceCommands || []; return { ...fix, texts, voiceCommands: (fix.voiceCommands || []).length < orders.length ? orders : fix.voiceCommands || [], graphics: { ...fix.graphics, badge: fix.graphics?.badge || plan.graphics.badge } };
}

/** Measure and look at a finished video. Returns a corrected edit only when something is really wrong. */
async function judge({ project: pid, version }, providerId, request, { quick = false } = {}) {
  const found = await measure(pid, version);
  // A small change to a video that was already checked: measuring it is enough, unless that turns up something new.
  if (quick) { const before = readJson(store.dir(pid, 'reviews', `v${store.plan(pid, version).basedOn}.json`), null)?.measured || []; if (found.every((x) => before.includes(x) || x.startsWith('Left out,'))) { saveReview(pid, version, { at: now(), measured: found, issues: [], corrected: false, quick: true }); return null; } } const f = store.dir(pid, 'work', `proof-v${version}.jpg`);
  try {
    await proofSheet(pid, version, f); const plan = store.plan(pid, version); const s = store.get(pid).style; let style = null; try { style = s && styles.get(s); } catch { /* deleted since */ }
    const { value } = await provider(providerId).propose({ prompt: buildReview({ request, plan: plan.edit, timeline: plan.timeline, found, style, footage: (await context(pid)).media }), schema: REVIEW_SCHEMA, images: [f] });
    if (value.edit) value.edit = keepAsked(plan.edit, value.edit); const usable = !value.good && value.edit && check(pid, value.edit).ok; saveReview(pid, version, { at: now(), measured: found, issues: value.issues, corrected: !!usable }); return usable ? { edit: value.edit, issues: value.issues } : null;
  } finally { fs.rmSync(f, { force: true }); }
}

// ── looking after the library ───────────────────────────────────────────────────────────────────
const sizeOf = (d) => { let n = 0; if (fs.existsSync(d)) for (const f of fs.readdirSync(d, { withFileTypes: true })) { const x = path.join(d, f.name); if (f.isDirectory()) n += sizeOf(x); else { const s = fs.statSync(x); n += s.size / s.nlink; } } return n; };
/** Bytes of uploads that have not finished. They are never cleared by hand, only when a week old. */
const arriving = (pid) => { const d = store.dir(pid, 'work'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /^up_/.test(f)).reduce((n, f) => n + fs.statSync(path.join(d, f)).size, 0) : 0; };
/** `working` is exactly what clean() would free right now. */
export function storage() {
  const projects = store.list().map((p) => { const uploads = arriving(p.id); const work = sizeOf(store.dir(p.id, 'work')) - uploads; const busy = store.jobs(p.id).some(active); return { id: p.id, title: p.title, originals: sizeOf(store.dir(p.id, 'media')), videos: sizeOf(store.dir(p.id, 'exports')), working: busy ? 0 : work, inUse: busy ? work : 0, uploads }; });
  return { free: disk.free(), inUse: projects.reduce((n, p) => n + p.inUse, 0), uploads: projects.reduce((n, p) => n + p.uploads, 0), originals: projects.reduce((n, p) => n + p.originals, 0), videos: projects.reduce((n, p) => n + p.videos, 0), working: projects.reduce((n, p) => n + p.working, 0), projects: projects.sort((a, b) => b.originals + b.videos + b.working - a.originals - a.videos - a.working) };
}
/** Free space without losing anything: only copies Clippy can make again. Uploads in progress are left alone. */
export function clean() {
  let freed = 0;
  for (const p of store.list()) { if (store.jobs(p.id).some(active)) continue; const d = store.dir(p.id, 'work'); if (!fs.existsSync(d)) continue; for (const f of fs.readdirSync(d)) { if (/^up_/.test(f)) continue; const x = path.join(d, f); const s = fs.statSync(x); freed += s.isDirectory() ? sizeOf(x) : s.size / s.nlink; fs.rmSync(x, { recursive: true, force: true }); } }
  return { freed };
}
/** Old half-finished uploads and expired references. Runs by itself. */
export function tidy() { references.expire(); for (const p of store.list()) { const d = store.dir(p.id, 'work'); if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (/^up_/.test(f) && Date.now() - fs.statSync(path.join(d, f)).mtimeMs > 7 * 86400_000) fs.rmSync(path.join(d, f), { force: true }); } }
/** Deleting moves the whole project to data/trash. Emptying that is up to the person. */
export function remove(pid) { if (store.jobs(pid).some(active)) throw new ClippyError('busy', 'Clippy is still working on this project.'); const bin = path.join(HOME, 'trash'); fs.mkdirSync(bin, { recursive: true }); fs.renameSync(store.dir(pid), path.join(bin, `project-${pid}`)); }
export { workVideo };
