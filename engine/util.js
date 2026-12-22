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

/** Run a program. onLine gets each stdout line; stdout is also returned (as a Buffer when binary). */
export function run(bin, args, { onLine, input, binary = false, timeout, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env, cwd });
    const out = []; let err = ''; let pending = ''; let timedOut = false;
    const timer = timeout && setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
    child.stdout.on('data', (d) => {
      out.push(d);
      if (onLine) { pending += d; const lines = pending.split(/\r?\n/); pending = lines.pop(); lines.forEach(onLine); }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    child.on('error', (e) => { clearTimeout(timer); reject(new ClippyError('spawn_failed', `Could not start ${path.basename(bin)}.`, e.message)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new ClippyError('timeout', `${path.basename(bin)} took too long and was stopped.`));
      const stdout = Buffer.concat(out);
      if (code !== 0) return reject(new ClippyError('tool_failed', `${path.basename(bin)} could not finish.`, err.trim().slice(-1500) || stdout.toString().slice(-1500)));
      resolve({ stdout: binary ? stdout : stdout.toString(), stderr: err });
    });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

/** ffmpeg with measured progress (0..1) against a known output duration. */
export function ffmpeg(args, { duration, onProgress } = {}) {
  return run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', ...args], {
    onLine: (line) => {
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m && duration && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
    },
  });
}
