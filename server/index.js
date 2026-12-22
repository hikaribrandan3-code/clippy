// The phone app's server. It only translates HTTP to engine/ops.js.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { randomInt, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import qr from 'qrcode-terminal';
import * as ops from '../engine/ops.js';
import { hear } from '../engine/voice.js';
import { address, certificate, hostName } from './tls.js';
import { providers } from '../assistant/index.js';
import { APP_ROOT, ClippyError, HOME, diskFull, newId, outOfSpace, readJson, writeJson } from '../engine/util.js';
import * as disk from '../engine/disk.js';

const { store, styles, references } = ops;
const WEB = path.join(APP_ROOT, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json' };
const ROLES = ['footage', 'reference', 'voiceover', 'music', 'brand']; const MAX_UPLOAD = 8 * 1024 ** 3; const CHUNK = 8 * 1024 ** 2;

// ── pairing ─────────────────────────────────────────────────────────────────
const KEY_FILE = path.join(HOME, 'pairing.json');
export function pairingKey() {
  let { key } = readJson(KEY_FILE, {});
  if (!key) {
    const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    key = Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join('');
    writeJson(KEY_FILE, { key }); fs.chmodSync(KEY_FILE, 0o600);
  }
  return key;
}
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
/** Wrong codes, counted for each phone, so one that keeps guessing cannot lock out another. All of them together have a limit too. */
const misses = new Map(); const EACH = 8, ALL = 200, MINUTE = 60_000;
/** Which phone is asking. A tunnel on this Mac adds the visitor's address last; anything before that was sent by the visitor and proves nothing. */
export function visitor(req) { const from = req.socket.remoteAddress || ''; const mine = /^(::ffff:)?127\.|^::1$/.test(from); return (mine && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || from; }

// ── work queue: one edit at a time, so the Mac stays usable ─────────────────
const queue = []; let busy = false;
function enqueue(pid, jobId) { queue.push([pid, jobId]); pump(); }
async function pump() {
  if (busy) return; busy = true;
  while (queue.length) { const [pid, id] = queue.shift(); try { await ops.runJob(pid, id); } catch (e) { console.error(e); } }
  busy = false;
}

// ── what the phone sees ─────────────────────────────────────────────────────
const exportInfo = (pid, v) => {
  const f = store.dir(pid, 'exports', `v${v}.mp4`);
  if (!fs.existsSync(f)) return null;
  const t = store.plan(pid, v).timeline;
  return { version: v, duration: t.duration, width: t.width, height: t.height, size: fs.statSync(f).size, video: `/files/${pid}/exports/v${v}.mp4`, poster: `/files/${pid}/exports/v${v}.jpg`, ...(fs.existsSync(store.dir(pid, 'exports', `v${v}.loop.mp4`)) ? { loop: `/files/${pid}/exports/v${v}.loop.mp4` } : {}), name: store.get(pid).title };
};
const mediaInfo = (pid, m) => ({ id: m.id, kind: m.kind, role: m.role || 'footage', name: m.name, duration: m.duration, draft: !!m.draft, thumb: m.kind === 'audio' ? null : `/files/${pid}/media/${m.id}.thumb.jpg` });
const refInfo = (pid, r) => ({ id: r.id, kind: r.kind, role: 'reference', name: r.name, duration: r.duration, draft: !!r.draft, thumb: r.kind === 'audio' ? null : `/files/${pid}/references/${r.id}.thumb.jpg` });
const jobInfo = (j) => ({ id: j.id, state: j.state, stage: j.stage, detail: j.detail, steps: j.steps || [], progress: j.progress, version: j.version, error: j.error && { code: j.error.code, message: j.error.message } });
function videoInfo({ project, version }) { try { return store.exists(project) ? { project, title: store.get(project).title, info: exportInfo(project, store.currentVersion(project) ?? version) } : null; } catch { return null; } }
function view(pid) {
  const p = store.get(pid); let style = null; try { style = p.style ? styles.get(p.style) : null; } catch { /* deleted since */ }
  return { id: pid, title: p.title, favorite: !!p.favorite, parent: p.parent && store.exists(p.parent) ? { id: p.parent, title: store.get(p.parent).title } : null, style: style && { id: style.id, name: style.name },
    media: [...p.media.map((m) => mediaInfo(pid, m)), ...(p.references || []).map((r) => refInfo(pid, r))], chat: store.chat(pid).map((m) => (m.videos ? { ...m, videos: m.videos.map(videoInfo).filter((v) => v?.info) } : m)),
    jobs: Object.fromEntries(store.jobs(pid).map((j) => [j.id, jobInfo(j)])), versions: Object.fromEntries(store.versions(pid).map((v) => [v, exportInfo(pid, v)]).filter(([, x]) => x)) };
}
function recent() {
  return store.list().map((p) => [p, store.chat(p.id)]).filter(([, chat]) => chat.length).map(([p, chat]) => {
    const v = store.currentVersion(p.id); const j = store.jobs(p.id).at(-1); const e = v && exportInfo(p.id, v); const first = p.media.find((m) => m.kind !== 'audio');
    return { id: p.id, title: p.title, favorite: !!p.favorite, parent: p.parent || null, updatedAt: p.updatedAt, state: j?.state ?? 'done', versions: store.versions(p.id).filter((x) => fs.existsSync(store.dir(p.id, 'exports', `v${x}.mp4`))).length, duration: e ? e.duration : null, loop: e?.loop || null,
      words: chat.filter((m) => m.role === 'user').map((m) => m.text).join(' ').slice(0, 3000), thumb: e ? e.poster : first ? mediaInfo(p.id, first).thumb : null };
  });
}
/** Every finished video, newest first. Each edit is one entry, with its earlier versions behind it. */
function library() {
  return store.list().map((p) => {
    const videos = store.versions(p.id).reverse().map((v) => { try { const e = exportInfo(p.id, v); return e && { ...e, madeAt: fs.statSync(store.dir(p.id, 'exports', `v${v}.mp4`)).mtimeMs }; } catch { return null; } }).filter(Boolean);
    return videos.length ? { project: p.id, title: p.title, from: p.parent && store.exists(p.parent) ? store.get(p.parent).title : null, madeAt: Math.max(...videos.map((v) => v.madeAt)), videos } : null;
  }).filter(Boolean).sort((a, b) => b.madeAt - a.madeAt);
}
const styleInfo = (s) => ({ ...s, assets: s.assets.map(({ id, name, kind }) => ({ id, name, kind })) });

// ── http helpers ────────────────────────────────────────────────────────────
function json(res, status, body) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); }
async function body(req, limit = 256 * 1024) {
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new ClippyError('too_big', 'That request is too large.'); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw new ClippyError('bad_request', 'That request could not be read.'); }
}
function sendFile(req, res, file, { download, cache = 'private, max-age=31536000, immutable' } = {}) {
  let stat; try { stat = fs.statSync(file); } catch { return json(res, 404, { error: 'not_found', message: 'That file is not there.' }); }
  const head = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': cache, 'x-content-type-options': 'nosniff', ...(download ? { 'content-disposition': `attachment; filename="${download}"` } : {}) };
  let [start, end] = [0, stat.size - 1]; let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) { // Safari will not play a video without this
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else start = Math.max(0, stat.size - Number(m[2]));
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
    status = 206; head['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  res.writeHead(status, { ...head, 'content-length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  const s = fs.createReadStream(file, { start, end }); s.on('error', () => res.destroy()); res.on('close', () => s.destroy()); s.pipe(res);
}

// ── uploads: resumable pieces, so a dropped connection picks up where it stopped ──
const uploadFile = (pid, id) => { if (!/^up_[a-f0-9]+$/.test(id)) throw new ClippyError('not_found', 'That upload does not exist.'); return store.dir(pid, 'work', id); };
const finishing = new Map();
async function upload(req, res, pid, id, url) {
  const f = uploadFile(pid, id); const meta = readJson(`${f}.json`, null);
  if (!meta) throw new ClippyError('not_found', 'That upload expired. Send it again.');
  const info = (id) => (meta.role === 'reference' ? refInfo(pid, references.list(pid).find((r) => r.id === id) || { id }) : mediaInfo(pid, store.media(pid, id)));
  if (meta.media) return json(res, 200, { received: meta.size, media: info(meta.media) });
  const have = () => (fs.existsSync(f) ? fs.statSync(f).size : 0);
  if (req.method === 'PUT') {
    if (Number(url.searchParams.get('offset')) !== have()) { req.resume(); return json(res, 409, { received: have() }); }
    const fd = fs.openSync(f, 'a'); let n = 0;
    try { for await (const c of req) { n += c.length; if (n > CHUNK + 1024 || have() + c.length > meta.size) throw new ClippyError('too_big', 'That piece is larger than expected.'); fs.writeSync(fd, c); } } finally { fs.closeSync(fd); }
  }
  if (have() < meta.size) return json(res, 200, { received: have() });
  if (!finishing.has(id)) finishing.set(id, (meta.role === 'reference' ? references.add(pid, f, { name: meta.name, move: true }) : ops.importFile(pid, f, { name: meta.name, move: true, role: meta.role })).then((m) => { store.update(pid, (p) => { for (const x of [...p.media, ...(p.references || [])]) if (x.id === m.id) x.draft = true; }); writeJson(`${f}.json`, { ...meta, media: m.id }); return m; }).finally(() => finishing.delete(id)));
  return json(res, 200, { received: meta.size, media: info((await finishing.get(id)).id) });
}

async function route(req, res) {
  const url = new URL(req.url, 'http://clippy'); const p = decodeURIComponent(url.pathname); const write = req.method !== 'GET' && req.method !== 'HEAD';
  res.setHeader('referrer-policy', 'no-referrer'); res.setHeader('x-frame-options', 'DENY');
  if (write && req.headers.origin && new URL(req.headers.origin).host !== (req.headers['x-forwarded-host'] || req.headers.host)) return json(res, 403, { error: 'origin', message: 'Blocked request from another site.' });

  if (!p.startsWith('/api/') && !p.startsWith('/files/')) {
    const file = path.join(WEB, p === '/' ? 'index.html' : path.normalize(p));
    if (!file.startsWith(WEB + path.sep)) return json(res, 404, { error: 'not_found' });
    if (p === '/') res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'");
    return sendFile(req, res, file, { cache: 'no-cache' });
  }
  const token = createHmac('sha256', pairingKey()).update('clippy-phone-v1').digest('hex');
  if (p === '/api/pair' && req.method === 'POST') {
    for (const [k, l] of misses) { const recent = l.filter((t) => Date.now() - t < MINUTE); if (recent.length) misses.set(k, recent); else misses.delete(k); }
    const who = visitor(req); const mine = misses.get(who) || []; if (mine.length >= EACH || [...misses.values()].flat().length >= ALL) return json(res, 429, { error: 'wait', message: 'Too many tries. Wait a minute.' });
    const { key = '' } = await body(req);
    if (!same(String(key).toUpperCase().replace(/[^A-Z0-9]/g, ''), pairingKey())) { misses.set(who, [...(misses.get(who) || []), Date.now()]); return json(res, 401, { error: 'wrong_code', message: 'That code does not match.' }); }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('set-cookie', `clippy=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
    return json(res, 200, { ok: true });
  }
  const cookie = /(?:^|;\s*)clippy=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || '';
  if (!same(cookie, token)) return json(res, 401, { error: 'pair', message: 'Pair this phone with your Mac first.' });

  let m;
  if ((m = /^\/files\/([\w-]+)\/(exports|media|references)\/((?:v\d+\.(?:mp4|jpg|loop\.mp4))|(?:(?:m|ref)_[a-f0-9]+\.thumb\.jpg))$/.exec(p))) {
    const name = /mp4$/.test(m[3]) && url.searchParams.has('download') ? `Clippy ${m[3]}` : null;
    // A version can be rendered again after an engine fix, so exports are checked for freshness.
    return sendFile(req, res, store.dir(m[1], m[2], m[3]), { download: name, cache: 'private, no-cache' });
  }
  if (p === '/api/hello' && !write) return json(res, 200, { ok: true }); // paired and awake, with nothing to wait for
  if (p === '/api/state' && !write) return json(res, 200, { providers: await providers() });
  if (p === '/api/voice' && req.method === 'POST') {
    const dir = path.join(HOME, 'voice'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `${newId('v')}.audio`); const fd = fs.openSync(f, 'w', 0o600); let n = 0;
    try { for await (const c of req) { n += c.length; if (n > 200e6) throw new ClippyError('too_big', 'That recording is too long. Keep it under an hour.'); fs.writeSync(fd, c); } fs.closeSync(fd); return json(res, 200, await hear(f)); } finally { fs.rmSync(f, { force: true }); }
  }
  if (p === '/api/storage') { if (write) { const r = ops.clean(); return json(res, 200, { ...r, ...ops.storage() }); } return json(res, 200, ops.storage()); }
  if (p === '/api/memory') { if (write) { const { text, style, forget } = await body(req); if (forget) styles.forget(String(forget)); else styles.remember(text, style || null); } return json(res, 200, styles.memory()); }
  if (p === '/api/styles') { if (!write) return json(res, 200, styles.list().map(styleInfo)); return json(res, 200, styleInfo(styles.importStyle(await body(req, 40e6)))); }
  let k;
  if ((k = /^\/api\/styles\/([a-z0-9-]+)(?:\/(\w+))?$/.exec(p))) {
    const [, id, act] = k;
    if (req.method === 'DELETE') { styles.remove(id); return json(res, 200, { ok: true }); }
    if (!write) { if (act === 'export') { res.setHeader('content-disposition', `attachment; filename="${id}.clippystyle.json"`); return json(res, 200, styles.exportStyle(id)); } return json(res, 200, { ...styleInfo(styles.get(id)), history: styles.versions(id) }); }
    if (act === 'duplicate') return json(res, 200, styleInfo(styles.duplicate(id)));
    if (act === 'restore') return json(res, 200, styleInfo(styles.restore(id, (await body(req)).version)));
    if (act === 'assets') { const f = path.join(HOME, `${newId('up')}.asset`); const { name, data } = await body(req, 18e6); try { fs.writeFileSync(f, Buffer.from(String(data), 'base64')); return json(res, 200, styleInfo(styles.addAsset(id, f, String(name)))); } finally { fs.rmSync(f, { force: true }); } }
    return json(res, 200, styleInfo(styles.update(id, await body(req))));
  }
  if (p === '/api/library' && !write) return json(res, 200, library());
  if (p === '/api/projects') return json(res, 200, write ? view(store.create().id) : recent());
  if ((m = /^\/api\/projects\/([\w-]+)(?:\/(.*))?$/.exec(p))) {
    const [, pid, rest = ''] = m; store.get(pid);
    if (!rest && !write) return json(res, 200, view(pid));
    if (!rest && req.method === 'DELETE') { ops.remove(pid); return json(res, 200, { ok: true }); }
    if (!rest && write) { const b = await body(req); store.update(pid, (x) => { if (typeof b.title === 'string' && b.title.trim()) x.title = b.title.trim().slice(0, 80); if (typeof b.favorite === 'boolean') x.favorite = b.favorite; if (b.style !== undefined) x.style = b.style ? styles.get(b.style).id : null; }); return json(res, 200, view(pid)); }
    if (rest === 'duplicate' && write) return json(res, 200, view(ops.duplicate(pid).id));
    if (rest === 'style' && write) { const { version, name } = await body(req); const s = styles.fromEdit(store.plan(pid, Number(version)).edit, { name, requests: store.chat(pid).filter((x) => x.role === 'user').map((x) => x.text).slice(-6) }); store.update(pid, (x) => { x.style = s.id; }); return json(res, 200, styleInfo(s)); }
    let w; if ((w = /^media\/(m_[a-f0-9]+)$/.exec(rest)) && req.method === 'DELETE') { ops.dropDraft(pid, w[1]); return json(res, 200, view(pid)); }
    if ((w = /^versions\/(\d+)\/restore$/.exec(rest)) && write) { ops.restore(pid, Number(w[1])); return json(res, 200, view(pid)); }
    if ((w = /^references\/(ref_[a-f0-9]+)$/.exec(rest)) && req.method === 'DELETE') { references.drop(pid, w[1]); return json(res, 200, view(pid)); }
    if (rest === 'uploads' && req.method === 'POST') {
      const { name, size, role } = await body(req);
      if (!(size > 0) || size > MAX_UPLOAD) throw new ClippyError('too_big', 'That file is empty or larger than 8 GB.');
      disk.forUpload(size); // counts what other uploads were already promised
      const id = newId('up'); writeJson(`${uploadFile(pid, id)}.json`, { name: path.basename(String(name || 'video')).slice(0, 200), size, role: ROLES.includes(role) ? role : 'footage' });
      return json(res, 200, { id, received: 0, chunk: CHUNK });
    }
    let u;
    if ((u = /^uploads\/(\w+)$/.exec(rest))) return upload(req, res, pid, u[1], url);
    if (rest === 'messages' && req.method === 'POST') {
      const { text, media, references: refs, referenceMode, style, clientId, provider, task } = await body(req);
      const before = clientId && store.chat(pid).some((x) => x.clientId === clientId);
      const j = ops.send(pid, { text, media: Array.isArray(media) ? media.map(String) : [], refs: Array.isArray(refs) ? refs.map(String) : [], referenceMode, ...(style !== undefined ? { style } : {}), ...(task && typeof task === 'object' ? { task } : {}), clientId: String(clientId || newId('c')), providerId: provider || 'chatgpt' });
      if (!before) enqueue(pid, j.id);
      return json(res, 200, view(pid));
    }
    if ((u = /^jobs\/(\w+)\/retry$/.exec(rest)) && req.method === 'POST') { const { provider: other } = await body(req); ops.retry(pid, u[1], other || null); enqueue(pid, u[1]); return json(res, 200, view(pid)); }
  }
  return json(res, 404, { error: 'not_found', message: 'Not found.' });
}

export async function serve({ lan = false, port = 4747 } = {}) {
  ops.recover().forEach(([pid, id]) => enqueue(pid, id)); ops.tidy(); setInterval(() => { try { ops.tidy(); } catch (e) { console.error(e); } }, 3600_000).unref();
  const handler = (req, res) => route(req, res).catch((e) => {
    if (res.headersSent) return res.destroy();
    if (outOfSpace(e)) e = diskFull();
    if (e instanceof ClippyError) return json(res, e.code === 'not_found' ? 404 : e.code === 'busy' ? 409 : 400, { error: e.code, message: e.message });
    if (e.code !== 'ECONNRESET') console.error(e);
    json(res, 500, { error: 'unexpected', message: 'Something went wrong on your Mac.' });
  });
  const listen = (s, ...at) => new Promise((ok, no) => { s.once('error', (e) => no(e.code === 'EADDRINUSE' ? new ClippyError('port_busy', `Port ${port} is already in use. Clippy may already be running.`) : e)); s.listen(...at, ok); });
  const key = pairingKey(); const pretty = key.match(/.{4}/g).join('-'); const plain = http.createServer(handler); let server = plain;
  if (!lan) await listen(plain, port, '127.0.0.1');
  else {
    // One port for both: a phone always gets the encrypted side, this Mac can use either.
    const { key: secret, cert, fingerprint } = await certificate(); const secure = https.createServer({ key: secret, cert }, (req, res) => { req.headers['x-forwarded-proto'] = 'https'; return handler(req, res); });
    const outside = http.createServer((req, res) => { res.writeHead(308, { location: `https://${req.headers.host}${req.url}` }); res.end(); });
    server = net.createServer((c) => { c.on('error', () => {}); c.once('readable', () => { const first = c.read(1); if (!first) return c.destroy(); c.unshift(first); const mine = /^(::ffff:)?127\.|^::1$/.test(c.remoteAddress || ''); (first[0] === 22 ? secure : mine ? plain : outside).emit('connection', c); }); });
    await listen(server, port, '0.0.0.0');
    const host = await hostName(); const ip = address(); const link = `https://${host || ip}:${port}/#pair=${key}&cert=${fingerprint}`;
    console.log(`Scan with the Clippy app, or with the phone camera to use Safari (same Wi-Fi):\n`); qr.generate(link, { small: true }, (c) => console.log(c)); console.log(`  On your phone: ${link.split('#')[0]}\n  Safari warns once because this Mac made its own certificate. The Clippy app does not.\n  Certificate:   ${fingerprint.slice(0, 16)}...`);
  }
  console.log(`Clippy is running.\n\n  On this Mac:   http://localhost:${port}/#pair=${key}`);
  console.log(`  Pairing code:  ${pretty}\n  Projects:      ${store.PROJECTS}\n`);
  return server;
}
