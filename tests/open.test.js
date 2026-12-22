// The Open Clippy button on the public page: it checks the Mac before leaving, and never carries a pairing code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { APP_ROOT } from '../engine/util.js';

const SITE = path.join(APP_ROOT, 'site'); const code = fs.readFileSync(path.join(SITE, 'open.js'), 'utf8');
/** The page, with only the parts open.js touches. `answers` says whether the Mac's icon loads. */
function page({ mac, answers = true, hash = '' }) {
  const went = []; const asked = []; const button = () => ({ focus() {} }); const inside = { '.primary': button(), '.leave': button() }; const tries = [button()]; const saved = new Map(); const state = { answers };
  const connect = { className: '', open: false, showModal() { this.open = true; }, close() { this.open = false; this.onclose?.(); }, getBoundingClientRect() {}, querySelector: (s) => inside[s] };
  class Image { set src(v) { if (!v) return; asked.push(v); setImmediate(() => (state.answers ? this.onload?.() : this.onerror?.())); } }
  vm.runInNewContext(code.replace(/^const MAC = .*$/m, `const MAC = ${JSON.stringify(mac)}`), { URL, URLSearchParams, Image, setTimeout, clearTimeout, encodeURIComponent, addEventListener() {}, confirm: () => true, history: { replaceState() {} }, location: { hash, pathname: '/', assign: (u) => went.push(u) },
    localStorage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) }, document: { querySelector: () => connect, querySelectorAll: () => tries } });
  return { connect, went, asked, state, open: tries[0], retry: inside['.primary'], settle: () => new Promise((r) => setTimeout(r, 20)) };
}

test('the button goes straight to the editor once the Mac answers', async () => {
  const p = page({ mac: 'https://mac.example' }); assert.equal(p.open.textContent, 'Open Clippy');
  p.open.onclick(); assert.equal(p.connect.className, 'going'); assert.deepEqual(p.went, []); await p.settle();
  assert.deepEqual(p.went, ['https://mac.example/#open']); assert.match(p.asked[0], /^https:\/\/mac\.example\/icon\.svg\?\d+$/);
});
test('a Mac that does not answer is said so, and Retry tries again', async () => {
  const p = page({ mac: 'https://mac.example', answers: false }); p.open.onclick(); await p.settle();
  assert.equal(p.connect.className, 'away'); assert.deepEqual(p.went, []);
  p.state.answers = true; p.retry.onclick(); await p.settle(); assert.deepEqual(p.went, ['https://mac.example/#open']);
});
test('closing the screen while it connects stays on the page', async () => { const p = page({ mac: 'https://mac.example' }); p.open.onclick(); p.connect.close(); await p.settle(); assert.deepEqual(p.went, []); });
test('without an address the page keeps its sample', () => { assert.equal(page({ mac: '' }).open.textContent, undefined); });
test('a code scanned from the Mac is handed on once, after the #', async () => { const p = page({ mac: '', hash: '#mac=https%3A%2F%2Fmac.example&pair=TESTCODE' }); await p.settle(); assert.deepEqual(p.went, ['https://mac.example/#open&pair=TESTCODE']); });
test('the public page holds an address at most, never a pairing code', () => {
  const mac = /^const MAC = '(.*)'$/m.exec(code)[1]; assert.ok(mac === '' || new URL(mac).origin === mac, 'only an origin: no path, no #');
  for (const f of ['open.js', 'site.js', 'index.html']) assert.doesNotMatch(fs.readFileSync(path.join(SITE, f), 'utf8'), /pair=[A-Z0-9]{4}|[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/);
});
