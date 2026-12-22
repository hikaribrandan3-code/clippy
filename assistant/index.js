// The assistant connections. A provider is one object:
//   { id, label, billing: plan | api | local, status(): { ready, note }, propose({ prompt, schema, images }): { value, model } }
// Projects, plans and renders never know which one was used. To add one, write its file and list it here.
// Nothing here ever switches provider by itself.
import path from 'node:path';
import { ClippyError, HOME, now, readJson, writeJson } from '../engine/util.js';
import { chatgpt } from './chatgpt.js';
import { claude } from './claude.js';
import { services } from './api.js';

const PROVIDERS = [chatgpt, claude, ...services];
const PROOF = path.join(HOME, 'providers.json');

export function provider(id) {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new ClippyError('no_provider', 'That assistant is not connected to Clippy.');
  return { ...p, async propose(request) {
    const s = await p.status();
    if (!s.ready) throw new ClippyError('not_connected', s.note);
    const result = await p.propose(request); const proof = readJson(PROOF, {});
    writeJson(PROOF, { ...proof, [id]: now(), ...(result.tokens ? { tokens: { ...proof.tokens, [id]: result.tokens } } : {}) }); // it has now completed a real request
    return result;
  } };
}

/** `connected` needs both a working sign-in now and a real request completed before. */
export async function providers() {
  const proof = readJson(PROOF, {});
  return Promise.all(PROVIDERS.map(async (p) => {
    const s = await p.status(); const connected = s.ready && !!proof[p.id]; const last = proof.tokens?.[p.id];
    const note = !s.ready ? s.note : p.billing === 'plan' ? (connected ? 'Connected, uses your plan' : 'Signed in, not used yet') : `${s.note}${last ? `. Last request ${Math.round(last / 1000)}k tokens` : ''}`;
    return { id: p.id, label: p.label, billing: p.billing, selectable: s.ready, connected, note };
  }));
}
