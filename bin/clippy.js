#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as ops from '../engine/ops.js';
import { ClippyError, HOME } from '../engine/util.js';
import { EDIT_SCHEMA } from '../engine/plan.js';
import { transcript } from '../engine/transcribe.js';

const HELP = `clippy: edit video by chat, from a phone or from an agent

  connect <gemini|muse|local|custom> --model <name> [--url <address>]
                                   connect an assistant by API key (asked for, kept in the Keychain) or a local model
  disconnect <name>                forget it
  styles [id]                      saved styles, or one in full
  save-style <project> <version> <name>
                                   keep the look of a finished edit as a style
  branch <project> <title>         a separate video from the same footage
  hear <audio file>                spoken instructions to text
  watch <project>                  pictures of the footage with times on them, to look at
  storage [clean]                  what is using space; clean removes only what can be made again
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
  car <project> <media> [--frame n] [map.json]
                                   a picture with a grid for marking a car, or save the marks
  render <project> [version]       render a saved version again
  ask <project> "<request>"        have the connected assistant make the edit
  suggest <project>                ideas for edits; makes nothing
  split <project> [--count 3] [--seconds 60]
                                   cut long footage into several short videos
  retry <project> [job]            retry the last failed job
  result <project> [version]       path of the finished video

Output is JSON. Projects are in ${path.join(HOME, 'projects')}`;

const argv = process.argv.slice(2); const flags = {}; const args = [];
for (let i = 0; i < argv.length; i++) {
  if (['--request', '--reply', '--port', '--model', '--url', '--provider', '--frame', '--count', '--seconds'].includes(argv[i])) flags[argv[i].slice(2)] = argv[++i];
  else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = true; else args.push(argv[i]);
}
const [cmd, pid, ...rest] = args;
const { store } = ops;
const print = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const need = (v, what) => { if (!v) throw new ClippyError('usage', `Missing ${what}. Run clippy help.`); return v; };
const file = (id, v) => store.dir(id, 'exports', `v${v}.mp4`);
const readPlan = (f) => { try { const x = JSON.parse(fs.readFileSync(f === '-' ? 0 : f, 'utf8')); return x.edit ?? x; } catch (e) { throw new ClippyError('bad_file', `Could not read ${f} as JSON.`, e.message); } };
const summary = (p) => ({ version: p.version, duration: p.timeline.duration, segments: p.timeline.segments.length, captions: p.timeline.captions.length, removed: p.timeline.removed });
const jobResult = (id, j) => { if (j.state === 'failed') throw new ClippyError(j.error.code, j.error.message, j.error.detail); const said = store.chat(id).find((m) => m.jobId === j.id); return { job: j.id, version: j.version, reply: said?.text, ...(said?.ideas ? { ideas: said.ideas } : {}), ...(j.made ? { videos: j.made.map((x) => ({ project: x.project, title: store.get(x.project).title, file: file(x.project, x.version) })) } : {}), file: j.version ? file(id, j.version) : null }; };

async function askSecret(question) {
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8').trim();
  process.stderr.write(question); process.stdin.setRawMode(true); process.stdin.resume(); let out = '';
  return new Promise((ok) => process.stdin.on('data', (d) => { for (const ch of d.toString()) { if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stderr.write('\n'); return ok(out.trim()); } if (ch === '\u0003') process.exit(130); if (ch === '\u007f') out = out.slice(0, -1); else out += ch; } }));
}

const commands = {
  async serve() { const { serve } = await import('../server/index.js'); await serve({ lan: !!flags.lan, port: Number(flags.port) || 4747 }); },
  projects: () => print(store.list().map((p) => ({ id: p.id, title: p.title, updatedAt: p.updatedAt, media: p.media.length, versions: store.versions(p.id) }))),
  new: () => print(store.create([pid, ...rest].filter(Boolean).join(' ') || undefined)),
  async add() { need(rest[0], 'a file'); const out = []; for (const f of rest) out.push(await ops.importFile(need(pid, 'project'), path.resolve(f))); print(out); },
  async inspect() { await ops.ready(need(pid, 'project')); print(await ops.context(pid)); },
  async transcript() { await ops.ready(need(pid, 'project')); const id = rest[0] || store.get(pid).media.find((m) => m.kind === 'video').id; print({ media: id, words: transcript(pid, id).words.map((w, word) => ({ word, ...w })) }); },
  async connect() { const api = await import('../assistant/api.js'); const id = need(pid, 'which assistant'); let secret = null; if (id !== 'local' && api.KNOWN[id]) secret = await askSecret(`Paste the API key for ${api.KNOWN[id].label}. It is billed by that service, not by a chat plan: `); await api.connect(id, { url: flags.url, model: flags.model, secret }); print({ connected: id, note: 'Pick it in the Clippy menu to use it.' }); },
  async disconnect() { await (await import('../assistant/api.js')).disconnect(need(pid, 'which assistant')); print({ disconnected: pid }); },
  styles: () => print(pid ? ops.styles.get(pid) : ops.styles.list().map(({ id, name, description }) => ({ id, name, description }))),
  'save-style': () => print(ops.styles.fromEdit(store.plan(need(pid, 'project'), Number(need(rest[0], 'version'))).edit, { name: rest.slice(1).join(' '), requests: store.chat(pid).filter((m) => m.role === 'user').map((m) => m.text).slice(-6) })),
  branch: () => print(ops.branch(need(pid, 'project'), { title: rest.join(' ') })),
  async hear() { const { hear } = await import('../engine/voice.js'); print(await hear(path.resolve(need(pid, 'an audio file')))); },
  async watch() { await ops.ready(need(pid, 'project')); print(await ops.pictures(pid)); },
  storage: () => print(pid === 'clean' ? { ...ops.clean(), ...ops.storage() } : ops.storage()),
  schema: () => print(EDIT_SCHEMA),
  plan: () => print(store.plan(need(pid, 'project'), rest[0] ? Number(rest[0]) : undefined)),
  async check() { await ops.ready(need(pid, 'project')); const r = ops.check(pid, readPlan(need(rest[0], 'plan file'))); print(r); if (!r.ok) process.exitCode = 1; },
  async car() { await ops.ready(need(pid, 'project')); print(await ops.car(pid, need(rest[0], 'media id'), { frame: Number(flags.frame) || null, map: rest[1] ? JSON.parse(fs.readFileSync(rest[1], 'utf8')) : null })); },
  async apply() {
    const edit = readPlan(need(rest[0], 'plan file')); await ops.ready(need(pid, 'project'));
    const p = ops.savePlan(pid, edit, { by: { via: 'cli' }, request: flags.request ?? null, reply: flags.reply ?? null });
    await ops.renderVersion(pid, p.version);
    if (flags.request) store.say(pid, { role: 'user', text: flags.request, media: [] });
    store.say(pid, { role: 'assistant', text: flags.reply ?? 'New version from your Mac.', version: p.version });
    print({ ...summary(p), file: file(pid, p.version) });
  },
  async render() { const v = rest[0] ? Number(rest[0]) : store.versions(need(pid, 'project')).at(-1); print(await ops.renderVersion(pid, v)); },
  async ask() { const j = ops.send(need(pid, 'project'), { text: rest.join(' '), providerId: flags.provider }); print(jobResult(pid, await ops.runJob(pid, j.id))); },
  async suggest() { const j = ops.send(need(pid, 'project'), { text: rest.join(' ') || 'What would you do with this? Give me some ideas.', providerId: flags.provider, task: { kind: 'ideas' } }); print(jobResult(pid, await ops.runJob(pid, j.id))); },
  async split() { const count = Number(flags.count) || 0, seconds = Number(flags.seconds) || 60; const j = ops.send(need(pid, 'project'), { text: rest.join(' ') || `Cut this into ${count || 'a few'} short videos, each under ${seconds} seconds.`, providerId: flags.provider, task: { kind: 'shorts', count, seconds } }); print(jobResult(pid, await ops.runJob(pid, j.id))); },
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
