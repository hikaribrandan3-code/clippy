// The assistant connection. A provider is one object:
//   { id, label, status(): Promise<{ ready, note }>, propose({ prompt, schema, images }): Promise<{ value, model }> }
// Projects, plans and renders never know which one was used. To add one, write its file and list it here.
import path from 'node:path';
import { ClippyError, HOME, now, readJson, writeJson } from '../engine/util.js';
import { chatgpt } from './chatgpt.js';

const PROVIDERS = [chatgpt];
// Not selectable: these drive the same project through the CLI (see AGENTS.md).
const THROUGH_CLI = [{ id: 'claude', label: 'Claude', note: 'Use Claude Code on your Mac' }, { id: 'muse', label: 'Muse', note: 'Not connected yet' }];
const PROOF = path.join(HOME, 'providers.json');

export function provider(id) {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new ClippyError('no_provider', 'That assistant is not connected to Clippy.');
  return { ...p, async propose(request) {
    const s = await p.status();
    if (!s.ready) throw new ClippyError('not_connected', s.note);
    const result = await p.propose(request);
    writeJson(PROOF, { ...readJson(PROOF, {}), [id]: now() }); // it has now completed a real request
    return result;
  } };
}

/** `connected` needs both a working sign-in now and a real request completed before. */
export async function providers() {
  const proof = readJson(PROOF, {});
  const live = await Promise.all(PROVIDERS.map(async (p) => {
    const s = await p.status();
    return { id: p.id, label: p.label, selectable: s.ready, connected: s.ready && !!proof[p.id], note: !s.ready ? s.note : proof[p.id] ? 'Connected' : 'Signed in, not used yet' };
  }));
  return [...live, ...THROUGH_CLI.map((p) => ({ ...p, selectable: false, connected: false }))];
}
