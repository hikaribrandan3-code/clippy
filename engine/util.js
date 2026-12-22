import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = path.resolve(process.env.CLIPPY_HOME || path.join(APP_ROOT, 'data'));

/** An error whose message is safe and useful to show to the person editing. */
export class ClippyError extends Error {
  constructor(code, message, detail) { super(message); this.code = code; this.detail = detail; }
}

export const newId = (prefix) => `${prefix}_${randomBytes(5).toString('hex')}`;
export const now = () => new Date().toISOString();
export const round3 = (n) => Math.round(n * 1000) / 1000;

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e; }
}

/** Write-then-rename, so a reader never sees half a file. */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const FFMPEG_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
export function findBin(name, envVar) {
  if (envVar && process.env[envVar]) return process.env[envVar];
  for (const dir of [...(process.env.PATH || '').split(':'), ...FFMPEG_DIRS]) {
    const p = path.join(dir, name);
    if (dir && fs.existsSync(p)) return p;
  }
  throw new ClippyError('missing_tool', `${name} is not installed on this Mac.`, `Run: brew install ${name === 'whisper-cli' ? 'whisper-cpp' : 'ffmpeg'}`);
}

/** How long a media program may go without getting anywhere before it is stopped. */
const STALL = Number(process.env.CLIPPY_STALL_MS) || 180_000;
export const stalled = () => new ClippyError('stalled', 'A step stopped moving, so Clippy ended it. Your video and message are saved. Try again.');
/** Counts quiet time in small ticks, so a Mac that was asleep wakes up one tick later and not out of time. Set `waiting` to false while silence is expected. */
export function stallGuard(onStall, limit = STALL) {
  const each = limit / 12; let quiet = 0; const g = { waiting: true, beat: () => { quiet = 0; }, stop: () => clearInterval(timer) };
  const timer = setInterval(() => { quiet = g.waiting ? quiet + each : 0; if (quiet >= limit) { g.stop(); onStall(); } }, each); return g;
}

/** Run a program. onLine gets each stdout line; stdout is also returned (as a Buffer when binary). With `stall`, it must keep reporting progress on pipe 3. */
export function run(bin, args, { onLine, onStep, input, binary = false, timeout, stall, log = 8000, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe', ...(stall ? ['pipe'] : [])], env, cwd });
    const out = []; let err = ''; let pending = ''; let timedOut = false;
    const timer = timeout && setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
    let stuck = false; const guard = stall && stallGuard(() => { stuck = true; child.kill('SIGKILL'); }, stall);
    if (guard) { const last = {}; let tail = ''; child.stdio[3].on('error', () => {}); child.stdio[3].on('data', (d) => { const lines = (tail + d).split('\n'); tail = lines.pop(); for (const l of lines) { onStep?.(l); const m = /^(frame|out_time_us|total_size)=(.*)/.exec(l); if (m && last[m[1]] !== m[2]) { last[m[1]] = m[2]; guard.beat(); } } }); }
    child.stdout.on('data', (d) => {
      out.push(d);
      if (onLine) { pending += d; const lines = pending.split(/\r?\n/); pending = lines.pop(); lines.forEach(onLine); }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-log); });
    child.on('error', (e) => { clearTimeout(timer); guard?.stop(); reject(new ClippyError('spawn_failed', `Could not start ${path.basename(bin)}.`, e.message)); });
    child.on('close', (code) => {
      clearTimeout(timer); guard?.stop();
      if (stuck) return reject(stalled());
      if (timedOut) return reject(new ClippyError('timeout', `${path.basename(bin)} took too long and was stopped.`));
      const stdout = Buffer.concat(out);
      if (code !== 0 && NO_SPACE.test(err)) return reject(diskFull());
      if (code !== 0) return reject(new ClippyError('tool_failed', `${path.basename(bin)} could not finish.`, err.trim().slice(-1500) || stdout.toString().slice(-1500)));
      resolve({ stdout: binary ? stdout : stdout.toString(), stderr: err });
    });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

const NO_SPACE = /No space left on device|ENOSPC/;
export const diskFull = () => new ClippyError('disk_full', 'Your Mac ran out of space. Your video and message are saved. Free some space, then try again.');
export const outOfSpace = (e) => e?.code === 'ENOSPC' || NO_SPACE.test(typeof e === 'string' ? e : '');

/** Any ffmpeg run, watched so that a stuck one cannot hold up the queue. */
export const watched = (args, { stall = STALL, ...more } = {}) => run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-progress', 'pipe:3', ...args], { stall, ...more });
/** ffmpeg with measured progress (0..1) against a known output duration. */
export function ffmpeg(args, { duration, onProgress } = {}) {
  return watched(['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args], {
    onStep: (line) => {
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m && duration && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
    },
  });
}
