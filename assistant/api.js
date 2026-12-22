// Any service that speaks the common chat format: Gemini, Muse, a model running on this Mac, or one you name.
// Keys live in the macOS Keychain, never in a file, and every paid one is its own entry the person has to pick.
import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, HOME, readJson, run, writeJson } from '../engine/util.js';

const FILE = path.join(HOME, 'connections.json'); const SERVICE = 'Clippy assistant key';
export const KNOWN = {
  gemini: { label: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', billing: 'api' },
  muse: { label: 'Muse', url: 'https://api.meta.ai/v1', billing: 'api' },
  local: { label: 'On this Mac', url: 'http://127.0.0.1:11434/v1', billing: 'local' },
  custom: { label: 'Custom service', url: '', billing: 'api' },
};
const saved = () => readJson(FILE, {});
async function key(id) { try { return (await run('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', id, '-w'])).stdout.trim(); } catch { return null; } }
const local = (url) => { try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname); } catch { return false; } };

export async function connect(id, { url, model, secret }) {
  const known = KNOWN[id]; if (!known) throw new ClippyError('usage', `Choose one of ${Object.keys(KNOWN).join(', ')}.`);
  url = (url || known.url).replace(/\/+$/, ''); if (!/^https:\/\//.test(url) && !local(url)) throw new ClippyError('usage', 'Give the service address, starting with https://.');
  if (!model) throw new ClippyError('usage', 'Name the model to use with --model.');
  if (secret) await run('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a "${id}" -w "${secret.replace(/["\\]/g, '\\$&')}"\n` }); // by stdin, so the key never shows in the process list
  else if (!local(url)) throw new ClippyError('usage', 'This service needs a key.');
  writeJson(FILE, { ...saved(), [id]: { url, model } });
}
export async function disconnect(id) { const all = saved(); delete all[id]; writeJson(FILE, all); try { await run('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', id]); } catch { /* there was none */ } }

function make(id) {
  const known = KNOWN[id];
  return { id, label: known.label, billing: known.billing,
    async status() {
      const c = saved()[id]; if (!c) return { ready: false, note: `Not connected. On your Mac: npm run connect ${id} -- --model NAME` };
      if (local(c.url)) { try { const r = await fetch(`${c.url}/models`, { signal: AbortSignal.timeout(1500) }); const list = (await r.json()).data || []; return list.some((m) => m.id === c.model) ? { ready: true, note: `${c.model}, free` } : { ready: false, note: `${c.model} is not installed on your Mac` }; } catch { return { ready: false, note: 'The model on your Mac is not running' }; } }
      return (await key(id)) ? { ready: true, note: `${c.model}. API key, billed per use` } : { ready: false, note: 'Its key is missing. Connect it again on your Mac' };
    },
    async propose({ prompt, schema, images }) {
      const c = saved()[id]; const secret = await key(id); const pictures = images.map((f) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}` } })); let r;
      try { r = await fetch(`${c.url}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(300_000), headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify({ model: c.model, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...pictures] }], response_format: { type: 'json_schema', json_schema: { name: 'clippy', strict: true, schema } } }) }); }
      catch (e) { throw new ClippyError(e.name === 'TimeoutError' ? 'assistant_slow' : 'assistant_failed', `${known.label} ${e.name === 'TimeoutError' ? 'took too long to answer' : 'could not be reached'}. Try again.`, e.message); }
      const body = await r.json().catch(() => ({})); const why = JSON.stringify(body).slice(0, 1500);
      if (r.status === 401 || r.status === 403) throw new ClippyError('signed_out', `${known.label} did not accept the key. Connect it again on your Mac.`, why);
      if (r.status === 429) throw new ClippyError('plan_limit', `${known.label} says its limit is reached. Try again later.`, why);
      if (!r.ok) throw new ClippyError('assistant_failed', `${known.label} could not do that. Try again.`, why);
      const text = body.choices?.[0]?.message?.content ?? '';
      try { return { value: JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')), model: c.model, tokens: body.usage?.total_tokens }; } catch { throw new ClippyError('assistant_unclear', `${known.label} did not return a usable edit. Try again.`, text.slice(0, 800)); }
    } };
}
export const services = Object.keys(KNOWN).map(make);
