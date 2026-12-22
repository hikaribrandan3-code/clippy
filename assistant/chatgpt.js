// ChatGPT through OpenAI's own Codex command line, using the sign-in already on this Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClippyError, run } from '../engine/util.js';

const PLACES = ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
const bin = () => process.env.CLIPPY_CODEX || [...(process.env.PATH || '').split(':').map((d) => path.join(d, 'codex')), ...PLACES].find((p) => fs.existsSync(p));

/** Only what Codex needs. API keys in the environment are never passed on, so a job cannot turn into API billing. */
const env = () => Object.fromEntries(['HOME', 'PATH', 'USER', 'LANG', 'TMPDIR', 'CODEX_HOME'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

let seen = { at: 0 };
async function status() {
  if (Date.now() - seen.at < 15_000) return seen.value;
  const value = await look(); seen = { at: Date.now(), value };
  return value;
}
async function look() {
  const codex = bin();
  if (!codex || !fs.existsSync(codex)) return { ready: false, note: 'Install the ChatGPT app or Codex on your Mac, then sign in.' };
  try {
    const { stdout, stderr } = await run(codex, ['login', 'status'], { env: env(), timeout: 15_000 });
    if (/logged in using chatgpt/i.test(stdout + stderr)) return { ready: true, note: 'Signed in' };
    return { ready: false, note: 'Codex is using an API key, which is billed separately. Sign in with ChatGPT instead: codex login' };
  } catch { return { ready: false, note: 'ChatGPT is signed out on your Mac. Run: codex login' }; }
}

async function propose({ prompt, schema, images }, model) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-plan-'));
  try {
    const [schemaFile, out] = [path.join(tmp, 'schema.json'), path.join(tmp, 'out.json')];
    fs.writeFileSync(schemaFile, JSON.stringify(schema));
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--no-subagents', ...(model ? ['-m', model] : []), '-c', 'model_reasoning_effort="medium"', '-s', 'read-only', '-C', tmp,
      ...['shell_tool', 'apps', 'browser_use', 'computer_use'].flatMap((f) => ['--disable', f]),
      '--output-schema', schemaFile, '-o', out, '--json', ...images.flatMap((f) => ['-i', f]), '-'];
    let failure = '';
    try {
      await run(bin(), args, { input: prompt, env: env(), cwd: tmp, timeout: 240_000, onLine: (l) => {
        try { const e = JSON.parse(l); if (e.type === 'error' || e.type === 'turn.failed') failure = e.message || e.error?.message || failure; } catch { /* not an event */ }
      } });
    } catch (e) {
      const why = `${failure} ${e.detail || ''}`;
      if (e.code === 'timeout') throw new ClippyError('assistant_slow', 'ChatGPT took too long to answer. Try again.');
      if (/usage limit|rate limit|quota/i.test(why)) { const when = /try again (at [\d:]+ ?[AP]M|in [\w ]{3,30}?)[.\s]/i.exec(why)?.[1]; throw new ClippyError('plan_limit', `Your ChatGPT plan has reached its limit for now. Nothing was charged. Try again ${when || 'later'}.`, why); }
      if (/401|unauthori|log ?in|sign ?in/i.test(why)) throw new ClippyError('signed_out', 'ChatGPT is signed out on your Mac. Sign in there, then try again.', why);
      throw new ClippyError('assistant_failed', 'ChatGPT could not be reached. Try again.', why);
    }
    try { return { value: JSON.parse(fs.readFileSync(out, 'utf8')), model: model || 'codex default' }; }
    catch { throw new ClippyError('assistant_unclear', 'ChatGPT did not return a usable edit. Try again.'); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const make = (id, model, label, about) => ({ id, label, about, billing: 'plan', status, propose: (request) => propose(request, model), mark: (request) => propose(request, model === 'gpt-6-luna' ? 'gpt-6.2-sol' : model) }); // Luna traced a windshield wrong when measured
/** The first keeps its id, so choices already saved on a phone still work. It lets ChatGPT pick the model. */
export const chatgpts = [
  make('chatgpt', null, 'ChatGPT', 'ChatGPT picks the model'),
  make('chatgpt-luna', 'gpt-6-luna', 'ChatGPT Luna', 'Fast, for easier edits'),
  make('chatgpt-sol', 'gpt-6.2-sol', 'ChatGPT Sol', 'Fast, for everyday edits'),
  make('chatgpt-astra', 'gpt-6.3-astra', 'ChatGPT Astra', 'The most capable'),
];
