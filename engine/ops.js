// Every operation the phone app and the CLI share. Neither has its own path to a project or a render.
import fs from 'node:fs';
import { ClippyError, newId, now, pidAlive, round3 } from './util.js';
import * as store from './store.js';
import { importFile, prepare } from './media.js';
import { levelsOf, transcribe, transcript } from './transcribe.js';
import { compile, isFiller, validate } from './plan.js';
import { gaps } from './audio.js';
import { render } from './render.js';
import { provider } from '../assistant/index.js';
import { buildPrompt, PROPOSAL_SCHEMA } from '../assistant/prompt.js';

export { importFile, store };

const spoken = (pid, media) => ({
  transcripts: Object.fromEntries(media.map((m) => [m.id, transcript(pid, m.id)]).filter(([, t]) => t)),
  levels: Object.fromEntries(media.map((m) => [m.id, levelsOf(pid, m.id)])),
});

/** Make sure every source has a working copy and a transcript. Finished work is reused. */
export async function ready(pid, onStage = () => {}) {
  const videos = store.get(pid).media.filter((m) => m.kind === 'video');
  if (!videos.length) throw new ClippyError('need_video', 'Add a video first. Photos can go over it, but Clippy needs footage to cut.');
  for (const [i, m] of videos.entries()) await prepare(pid, m, (p) => onStage('preparing', (i + p) / videos.length));
  const todo = videos.filter((m) => !transcript(pid, m.id));
  for (const m of todo) { onStage('transcribing', null); await transcribe(pid, m); }
}

/** What an assistant needs to edit without watching: footage, words with times, pauses, the current plan, the chat. */
export function context(pid) {
  const p = store.get(pid); const { transcripts, levels } = spoken(pid, p.media);
  const media = p.media.map((m) => {
    const base = { id: m.id, kind: m.kind, name: m.name, duration: m.duration, width: m.width, height: m.height };
    const t = transcripts[m.id];
    if (!t) return base;
    const lines = []; let line = null;
    t.words.forEach((w, i) => {
      if (!line || w.start - line.to > 0.6 || i - line.first >= 14) { line = { first: i, from: w.start, to: w.end, text: '' }; lines.push(line); }
      line.text += (line.text ? ' ' : '') + w.text; line.to = w.end; line.last = i;
    });
    return { ...base, language: t.language, transcript: lines.map((l) => `[${l.from.toFixed(2)}-${l.to.toFixed(2)}] words ${l.first}-${l.last}: ${l.text}`),
      wordless: gaps(t.words, levels[m.id], m.duration, 0.45).map((g) => ({ from: g.start, to: g.end, quietSeconds: round3(g.quiet.reduce((n, [a, b]) => n + b - a, 0)) })),
      fillers: t.words.filter((w) => isFiller(w.text, t.language)).length };
  });
  const v = store.currentVersion(pid); const current = v && store.plan(pid, v);
  return { project: pid, media, currentVersion: v, currentPlan: current ? current.edit : null,
    currentResult: current ? { duration: current.timeline.duration, removedSeconds: current.timeline.removed } : null,
    chat: store.chat(pid).filter((m) => m.text).slice(-14).map((m) => ({ role: m.role, text: m.text, ...(m.media?.length ? { attached: m.media } : {}) })) };
}

export function check(pid, edit) {
  const { media } = store.get(pid); const s = spoken(pid, media);
  const problems = validate(edit, media, s.transcripts);
  if (problems.length) return { ok: false, problems };
  try { return { ok: true, problems: [], timeline: compile(edit, media, s.transcripts, s.levels) }; }
  catch (e) { if (e instanceof ClippyError) return { ok: false, problems: [e.message] }; throw e; }
}

/** Save a checked edit as a new version. Nothing unchecked can reach the renderer. */
export function savePlan(pid, edit, { by, request = null, reply = null } = {}) {
  const r = check(pid, edit);
  if (!r.ok) throw new ClippyError('bad_plan', 'That edit plan has problems.', r.problems.join('\n'));
  return store.addPlan(pid, { basedOn: store.currentVersion(pid), by, request, reply, edit, timeline: r.timeline });
}

export async function renderVersion(pid, version, onProgress) {
  const plan = store.plan(pid, version);
  await ready(pid);
  const result = await render(pid, plan, store.get(pid).media, { onProgress });
  store.update(pid, () => {});
  return result;
}

// ── jobs ────────────────────────────────────────────────────────────────────────────────────────

/** Record a request. The message, its media and its job are on disk before any work starts. */
export function send(pid, { text, media = [], clientId = null, providerId = 'chatgpt' }) {
  text = String(text || '').trim().slice(0, 4000);
  if (!text) throw new ClippyError('empty', 'Tell Clippy what to do with it.');
  for (const id of media) store.media(pid, id);
  provider(providerId);
  const earlier = clientId && store.chat(pid).find((m) => m.clientId === clientId);
  if (earlier) return store.jobs(pid).find((j) => j.messageId === earlier.id);
  if (store.jobs(pid).some((j) => active(j))) throw new ClippyError('busy', 'Clippy is still working on your last request.');
  const p = store.get(pid);
  if (p.title === 'New edit') store.update(pid, (x) => { x.title = text.length > 60 ? `${text.slice(0, 57)}...` : text; });
  const message = store.say(pid, { role: 'user', text, media, clientId });
  const job = store.saveJob(pid, { id: newId('job'), messageId: message.id, provider: providerId, state: 'queued', stage: 'queued', progress: null, attempts: 0, version: null, error: null, createdAt: now() });
  store.say(pid, { role: 'assistant', jobId: job.id, text: null });
  return job;
}
export const active = (j) => j.state === 'queued' || j.state === 'running';

export function retry(pid, jobId) {
  const j = store.job(pid, jobId);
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

export async function runJob(pid, jobId) {
  let j = store.job(pid, jobId); let wrote = 0;
  const set = (patch) => { j = store.saveJob(pid, { ...j, ...patch }); };
  const stage = (name, progress = null) => {
    if (name === j.stage && progress !== null && progress < 1 && Date.now() - wrote < 300) return;
    wrote = Date.now(); set({ stage: name, progress: progress === null ? null : round3(progress) });
  };
  set({ state: 'running', pid: process.pid, attempts: j.attempts + 1, error: null });
  try {
    await ready(pid, stage);
    if (!j.version) {
      stage('planning');
      const proposal = await propose(pid, j.provider);
      if (proposal.action === 'reply') return finish(proposal.reply, null);
      const saved = savePlan(pid, proposal.edit, { by: { via: 'app', provider: j.provider, model: proposal.model }, request: store.chat(pid).find((m) => m.id === j.messageId)?.text, reply: proposal.reply });
      set({ version: saved.version });
    }
    stage('rendering', 0);
    await renderVersion(pid, j.version, (p) => stage('rendering', p));
    return finish(store.plan(pid, j.version).reply, j.version);
  } catch (e) {
    const known = e instanceof ClippyError;
    if (!known) console.error(e);
    set({ state: 'failed', progress: null, error: { code: known ? e.code : 'unexpected', message: known ? e.message : 'Something went wrong. Your video and message are saved.', detail: String(e.detail || e.stack || '').slice(0, 2000) } });
    return j;
  }
  function finish(text, version) {
    const m = store.chat(pid).find((x) => x.jobId === jobId);
    store.editMessage(pid, m.id, { text, version });
    set({ state: 'done', stage: 'done', progress: null, version });
    return j;
  }
}

/** Ask the assistant for an edit. A plan that fails its checks goes back once with the reasons. */
async function propose(pid, providerId) {
  const who = provider(providerId); const c = context(pid);
  const images = store.get(pid).media.slice(0, 8).map((m) => ({ id: m.id, file: store.dir(pid, 'media', `${m.id}.thumb.jpg`) })).filter((x) => fs.existsSync(x.file));
  let problems = null; let last = null;
  for (let i = 0; i < 2; i++) {
    const { value, model } = await who.propose({ prompt: buildPrompt(c, images, problems && { problems, last }), schema: PROPOSAL_SCHEMA, images: images.map((x) => x.file) });
    if (value.action === 'reply') return { ...value, model };
    const r = check(pid, value.edit);
    if (r.ok) return { ...value, model };
    problems = r.problems; last = value.edit;
  }
  throw new ClippyError('bad_plan', 'The assistant could not make a workable edit from that. Try again, or say it another way.', problems.join('\n'));
}
