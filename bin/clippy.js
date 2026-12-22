#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../engine/ops.js';
import { ClippyError, HOME } from '../engine/util.js';
import { EDIT_SCHEMA } from '../engine/plan.js';
import { transcript } from '../engine/transcribe.js';

const HELP = `clippy: edit video by chat, from a phone or from an agent

  serve [--lan] [--port 4747]      start the app (--lan lets your phone reach it)
  projects                         list projects
  new [title]                      make a project
  add <project> <file...>          copy in photos or videos
  inspect <project>                footage, transcript, pauses, chat and current plan
  transcript <project> [media]     every word with its number and times
  schema                           what an edit plan may contain
  plan <project> [version]         print a saved plan
  check <project> <plan.json>      check a plan and show the cut it would make
  apply <project> <plan.json> [--request "..."] [--reply "..."]
                                   save the plan as a new version, render it, show it in the chat
  render <project> [version]       render a saved version again
  ask <project> "<request>"        have the connected assistant make the edit
  retry <project> [job]            retry the last failed job
  result <project> [version]       path of the finished video

Output is JSON. Projects are in ${path.join(HOME, 'projects')}`;

const argv = process.argv.slice(2); const flags = {}; const args = [];
for (let i = 0; i < argv.length; i++) {
  if (['--request', '--reply', '--port'].includes(argv[i])) flags[argv[i].slice(2)] = argv[++i];
  else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = true; else args.push(argv[i]);
}
const [cmd, pid, ...rest] = args;
const { store } = ops;
const print = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const need = (v, what) => { if (!v) throw new ClippyError('usage', `Missing ${what}. Run clippy help.`); return v; };
const file = (id, v) => store.dir(id, 'exports', `v${v}.mp4`);
const readPlan = (f) => { try { const x = JSON.parse(fs.readFileSync(f === '-' ? 0 : f, 'utf8')); return x.edit ?? x; } catch (e) { throw new ClippyError('bad_file', `Could not read ${f} as JSON.`, e.message); } };
const summary = (p) => ({ version: p.version, duration: p.timeline.duration, segments: p.timeline.segments.length, captions: p.timeline.captions.length, removed: p.timeline.removed });
const jobResult = (id, j) => { if (j.state === 'failed') throw new ClippyError(j.error.code, j.error.message, j.error.detail); return { job: j.id, version: j.version, reply: store.chat(id).find((m) => m.jobId === j.id)?.text, file: j.version ? file(id, j.version) : null }; };

const commands = {
  async serve() { const { serve } = await import('../server/index.js'); await serve({ lan: !!flags.lan, port: Number(flags.port) || 4747 }); },
  projects: () => print(store.list().map((p) => ({ id: p.id, title: p.title, updatedAt: p.updatedAt, media: p.media.length, versions: store.versions(p.id) }))),
  new: () => print(store.create([pid, ...rest].filter(Boolean).join(' ') || undefined)),
  async add() { need(rest[0], 'a file'); const out = []; for (const f of rest) out.push(await ops.importFile(need(pid, 'project'), path.resolve(f))); print(out); },
  async inspect() { await ops.ready(need(pid, 'project')); print(ops.context(pid)); },
  async transcript() { await ops.ready(need(pid, 'project')); const id = rest[0] || store.get(pid).media.find((m) => m.kind === 'video').id; print({ media: id, words: transcript(pid, id).words.map((w, word) => ({ word, ...w })) }); },
  schema: () => print(EDIT_SCHEMA),
  plan: () => print(store.plan(need(pid, 'project'), rest[0] ? Number(rest[0]) : undefined)),
  async check() { await ops.ready(need(pid, 'project')); const r = ops.check(pid, readPlan(need(rest[0], 'plan file'))); print(r); if (!r.ok) process.exitCode = 1; },
  async apply() {
    const edit = readPlan(need(rest[0], 'plan file')); await ops.ready(need(pid, 'project'));
    const p = ops.savePlan(pid, edit, { by: { via: 'cli' }, request: flags.request ?? null, reply: flags.reply ?? null });
    await ops.renderVersion(pid, p.version);
    if (flags.request) store.say(pid, { role: 'user', text: flags.request, media: [] });
    store.say(pid, { role: 'assistant', text: flags.reply ?? 'New version from your Mac.', version: p.version });
    print({ ...summary(p), file: file(pid, p.version) });
  },
  async render() { const v = rest[0] ? Number(rest[0]) : store.versions(need(pid, 'project')).at(-1); print(await ops.renderVersion(pid, v)); },
  async ask() { const j = ops.send(need(pid, 'project'), { text: rest.join(' ') }); print(jobResult(pid, await ops.runJob(pid, j.id))); },
  async retry() { const id = rest[0] || store.jobs(need(pid, 'project')).filter((j) => j.state === 'failed').at(-1)?.id; ops.retry(pid, need(id, 'a failed job')); print(jobResult(pid, await ops.runJob(pid, id))); },
  result() { const v = rest[0] ? Number(rest[0]) : store.currentVersion(need(pid, 'project')); if (!v || !fs.existsSync(file(pid, v))) throw new ClippyError('no_result', 'That version has no finished video yet.'); print({ version: v, file: file(pid, v) }); },
};

try {
  if (!cmd || cmd === 'help' || flags.help) print(HELP);
  else if (!Object.hasOwn(commands, cmd)) throw new ClippyError('usage', `There is no command "${cmd}". Run clippy help.`);
  else await commands[cmd]();
} catch (e) {
  if (!(e instanceof ClippyError)) throw e;
  console.error(JSON.stringify({ error: e.code, message: e.message, detail: e.detail })); process.exitCode = 1;
}
