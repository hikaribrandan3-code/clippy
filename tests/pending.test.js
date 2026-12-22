// A sent message must survive a reload, whatever had and had not been uploaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ask, forget, lost, match, read, remember } from '../web/pending.js';

const box = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), size: () => m.size }; };
const file = (name, size) => ({ name, size }); const item = (over) => ({ key: 'a', name: 'IMG_1.mov', kind: 'video', role: 'footage', duration: 9, ...over });
const message = (over) => ({ key: 'k1', text: 'Make it float', mode: 'once', project: null, style: { id: 's', name: 'Displays' }, items: [item({ file: file('IMG_1.mov', 500), upload: { id: 'up_1', chunk: 8, received: 3 } }), item({ key: 'b', name: 'IMG_2.mov', file: file('IMG_2.mov', 70), mediaId: 'm_2' })], ...over });

test('the request, style, task and upload ids come back; files do not', () => {
  const b = box(); remember(message({ task: { kind: 'shorts', count: 3, seconds: 60 } }), b); const s = read(null, b);
  assert.deepEqual([s.text, s.style.id, s.task.count, s.items[0].upload.id, s.items[1].mediaId], ['Make it float', 's', 3, 'up_1', 'm_2']); assert.deepEqual(lost(s).map((a) => a.name), ['IMG_1.mov']); assert.match(ask(lost(s)), /IMG_1\.mov.*request is safe/);
  assert.equal('style' in read(null, (() => { const c = box(); remember(message({ style: undefined }), c); return c; })()), false); // unchanged and none are different things
});
test('it moves to the project once there is one, and goes away only when that message is sent', () => {
  const b = box(); const s = message(); remember(s, b); s.project = 'p1'; remember(s, b); assert.equal(read(null, b), null); assert.equal(read('p1', b).key, 'k1');
  forget({ ...s, key: 'other' }, b); assert.ok(read('p1', b)); forget(s, b); assert.equal(b.size(), 0);
});
test('broken or blocked storage never stops a message', () => {
  assert.equal(read(null, { getItem: () => '{oops' }), null); assert.doesNotThrow(() => remember(message(), { getItem: () => null, setItem: () => { throw new Error('full'); } }));
});
test('chosen files find their place', () => {
  const [a, b] = [item({ size: 500 }), item({ key: 'b', name: 'IMG_2.mov', size: 70 })];
  assert.deepEqual(match([file('x.mov', 70), file('y.mov', 500)], [a, b]).map(([f, i]) => [f.name, i.key]), [['x.mov', 'b'], ['y.mov', 'a']]);
  assert.equal(match([file('IMG_1.mov', 480)], [a, b])[0][1].key, 'a'); assert.equal(match([file('new.mov', 9)], [a])[0][1].key, 'a'); assert.equal(match([file('new.mov', 9)], [a, b]).length, 0);
});
