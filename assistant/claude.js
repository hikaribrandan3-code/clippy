// Claude through the Claude Code command line, using the sign-in already on this Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClippyError, run } from '../engine/util.js';

const PLACES = [path.join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
const bin = () => process.env.CLIPPY_CLAUDE || [...(process.env.PATH || '').split(':').map((d) => path.join(d, 'claude')), ...PLACES].find((p) => fs.existsSync(p));
/** No API keys are passed on, so this can only use the plan that is signed in. */
const env = () => Object.fromEntries(['HOME', 'PATH', 'USER', 'LANG', 'TMPDIR'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

/** The cheapest model, so a day of edits fits in a plan. CLIPPY_CLAUDE_MODEL=sonnet (or opus) for harder jobs. */
const MODEL = process.env.CLIPPY_CLAUDE_MODEL || 'haiku';
export const claude = { id: 'claude', label: 'Claude', billing: 'plan',
  async status() {
    const b = bin(); if (!b || !fs.existsSync(b)) return { ready: false, note: 'Install Claude Code on your Mac to use it here' };
    try { const s = JSON.parse((await run(b, ['auth', 'status'], { env: env(), timeout: 15_000 })).stdout); return s.loggedIn && !s.apiKeySource ? { ready: true, note: `Signed in, using ${MODEL}` } : { ready: false, note: 'Sign in to Claude Code on your Mac first' }; } catch { return { ready: false, note: 'Sign in to Claude Code on your Mac first' }; }
  },
  async propose({ prompt, schema, images }) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-claude-'));
    try {
      const names = images.map((f, i) => { const n = `picture-${i + 1}.jpg`; fs.copyFileSync(f, path.join(tmp, n)); return n; });
      const { stdout } = await run(bin(), ['-p', '--model', MODEL, '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--tools', 'Read', '--allowedTools', 'Read(./**)', '--no-session-persistence'], { cwd: tmp, env: env(), timeout: 300_000, input: `${names.length ? `Look at these files first, in order: ${names.join(', ')}.\n\n` : ''}${prompt}` });
      const out = JSON.parse(stdout); if (out.is_error || !out.structured_output) throw new ClippyError(/limit/i.test(out.result || '') ? 'plan_limit' : 'assistant_unclear', /limit/i.test(out.result || '') ? 'Your Claude plan has reached its limit for now. Try again later.' : 'Claude did not return a usable edit. Try again.', String(out.result).slice(0, 800));
      return { value: out.structured_output, model: `claude ${MODEL}` };
    } catch (e) { if (e instanceof ClippyError && e.code !== 'tool_failed') throw e; throw new ClippyError('assistant_failed', 'Claude could not be reached. Try again.', e.detail || e.message); }
    finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  } };
