// A project is a folder. Everything Clippy knows about an edit is in it, as plain files.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ClippyError, newId, now, pidAlive, readJson, writeJson } from './util.js';

export const PROJECTS = path.join(HOME, 'projects');
const ID = /^[a-z0-9][a-z0-9_-]{2,60}$/i;

export function dir(id, ...rest) {
  if (!ID.test(id)) throw new ClippyError('bad_project', 'That project id is not valid.');
  return path.join(PROJECTS, id, ...rest);
}
export const exists = (id) => ID.test(id) && fs.existsSync(dir(id, 'project.json'));
function must(id) { if (!exists(id)) throw new ClippyError('not_found', `There is no project called ${id}.`); }

const sleep = new Int32Array(new SharedArrayBuffer(4));
/** Short cross-process lock, so the phone app and the CLI can change one project safely. fn must be synchronous. */
export function locked(id, fn) {
  const lock = dir(id, '.lock');
  for (let i = 0; ; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = 0; try { owner = Number(fs.readFileSync(lock, 'utf8')); } catch { continue; }
      if (owner && !pidAlive(owner)) { fs.rmSync(lock, { force: true }); continue; }
      if (i > 200) throw new ClippyError('busy', 'This project is busy. Try again in a moment.');
      Atomics.wait(sleep, 0, 0, 10);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

export function create(title = 'New edit') {
  const id = `${new Date().toISOString().slice(0, 10)}-${newId('p').slice(2)}`;
  for (const d of ['media', 'transcripts', 'analysis', 'plans', 'jobs', 'exports', 'work']) fs.mkdirSync(dir(id, d), { recursive: true });
  writeJson(dir(id, 'project.json'), { schema: 1, id, title, createdAt: now(), updatedAt: now(), media: [] });
  writeJson(dir(id, 'chat.json'), []);
  return get(id);
}
export function get(id) { must(id); return readJson(dir(id, 'project.json')); }
export function update(id, fn) {
  must(id);
  return locked(id, () => { const p = get(id); fn(p); p.updatedAt = now(); writeJson(dir(id, 'project.json'), p); return p; });
}
export function list() {
  if (!fs.existsSync(PROJECTS)) return [];
  return fs.readdirSync(PROJECTS).filter(exists).map(get).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export function media(id, mediaId) {
  const m = get(id).media.find((x) => x.id === mediaId);
  if (!m) throw new ClippyError('no_media', `This project has no media called ${mediaId}.`);
  return m;
}

export const chat = (id) => { must(id); return readJson(dir(id, 'chat.json'), []); };
export function say(id, message) {
  return locked(id, () => {
    const all = readJson(dir(id, 'chat.json'), []);
    const same = message.clientId && all.find((m) => m.clientId === message.clientId);
    if (same) return same;
    const m = { id: newId('msg'), at: now(), ...message };
    all.push(m); writeJson(dir(id, 'chat.json'), all);
    return m;
  });
}
export function editMessage(id, messageId, patch) {
  locked(id, () => {
    const all = readJson(dir(id, 'chat.json'), []);
    Object.assign(all.find((m) => m.id === messageId) || {}, patch);
    writeJson(dir(id, 'chat.json'), all);
  });
}

export const job = (id, jobId) => {
  if (!/^job_[a-f0-9]+$/.test(jobId) || !fs.existsSync(dir(id, 'jobs', `${jobId}.json`))) throw new ClippyError('not_found', 'That job does not exist.');
  return readJson(dir(id, 'jobs', `${jobId}.json`));
};
export const saveJob = (id, j) => { j.updatedAt = now(); writeJson(dir(id, 'jobs', `${j.id}.json`), j); return j; };
export const jobs = (id) => fs.readdirSync(dir(id, 'jobs')).filter((f) => /^job_[a-f0-9]+\.json$/.test(f)).map((f) => readJson(dir(id, 'jobs', f))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const versionsOf = (id) => fs.readdirSync(dir(id, 'plans')).map((f) => /^v(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
export const versions = (id) => { must(id); return versionsOf(id); };
export function plan(id, version) {
  const v = version ?? versions(id).at(-1);
  if (!v || !fs.existsSync(dir(id, 'plans', `v${v}.json`))) throw new ClippyError('no_plan', version ? `There is no version ${version}.` : 'This project has no edit plan yet.');
  return readJson(dir(id, 'plans', `v${v}.json`));
}
/** The newest version with a finished video: what "the current cut" means in a conversation. */
export const currentVersion = (id) => versions(id).filter((v) => fs.existsSync(dir(id, 'exports', `v${v}.mp4`))).at(-1) ?? null;
/** Plans are append-only: a revision is always a new version. */
export function addPlan(id, record) {
  return locked(id, () => {
    const version = (versionsOf(id).at(-1) || 0) + 1;
    const p = { version, createdAt: now(), ...record };
    writeJson(dir(id, 'plans', `v${version}.json`), p);
    return p;
  });
}
