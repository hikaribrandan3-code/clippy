// The phone app's server. It only translates HTTP to engine/ops.js.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomInt, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import qr from 'qrcode-terminal';
import * as ops from '../engine/ops.js';
import { providers } from '../assistant/index.js';
import { APP_ROOT, ClippyError, HOME, newId, readJson, round3, writeJson } from '../engine/util.js';

const { store } = ops;
const WEB = path.join(APP_ROOT, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json' };
const MAX_UPLOAD = 8 * 1024 ** 3; const CHUNK = 8 * 1024 ** 2;

// ── pairing ─────────────────────────────────────────────────────────────────
const KEY_FILE = path.join(HOME, 'pairing.json');
function pairingKey() {
  let { key } = readJson(KEY_FILE, {});
  if (!key) {
    const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    key = Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join('');
    writeJson(KEY_FILE, { key }); fs.chmodSync(KEY_FILE, 0o600);
  }
  return key;
}
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
let misses = [];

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
  return { version: v, duration: t.duration, width: t.width, height: t.height, size: fs.statSync(f).size, video: `/files/${pid}/exports/v${v}.mp4`, poster: `/files/${pid}/exports/v${v}.jpg` };
};
const mediaInfo = (pid, m) => ({ id: m.id, kind: m.kind, name: m.name, duration: m.duration, thumb: `/files/${pid}/media/${m.id}.thumb.jpg` });
const jobInfo = (j) => ({ id: j.id, state: j.state, stage: j.stage, progress: j.progress, version: j.version, error: j.error && { code: j.error.code, message: j.error.message } });
function view(pid) {
  const p = store.get(pid);
  return { id: pid, title: p.title, media: p.media.map((m) => mediaInfo(pid, m)), chat: store.chat(pid), jobs: Object.fromEntries(store.jobs(pid).map((j) => [j.id, jobInfo(j)])), versions: Object.fromEntries(store.versions(pid).map((v) => [v, exportInfo(pid, v)]).filter(([, x]) => x)) };
}
function recent() {
  return store.list().filter((p) => store.chat(p.id).length).map((p) => {
    const v = store.currentVersion(p.id); const j = store.jobs(p.id).at(-1);
    return { id: p.id, title: p.title, updatedAt: p.updatedAt, state: j?.state ?? 'done', versions: store.versions(p.id).length, duration: v ? store.plan(p.id, v).timeline.duration : null,
      thumb: v ? `/files/${p.id}/exports/v${v}.jpg` : p.media[0] ? mediaInfo(p.id, p.media[0]).thumb : null };
  });
}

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
  if (meta.media) return json(res, 200, { received: meta.size, media: mediaInfo(pid, store.media(pid, meta.media)) });
  const have = () => (fs.existsSync(f) ? fs.statSync(f).size : 0);
  if (req.method === 'PUT') {
    if (Number(url.searchParams.get('offset')) !== have()) { req.resume(); return json(res, 409, { received: have() }); }
    const fd = fs.openSync(f, 'a'); let n = 0;
    try { for await (const c of req) { n += c.length; if (n > CHUNK + 1024 || have() + c.length > meta.size) throw new ClippyError('too_big', 'That piece is larger than expected.'); fs.writeSync(fd, c); } } finally { fs.closeSync(fd); }
  }
  if (have() < meta.size) return json(res, 200, { received: have() });
  if (!finishing.has(id)) finishing.set(id, ops.importFile(pid, f, { name: meta.name, move: true }).then((m) => { writeJson(`${f}.json`, { ...meta, media: m.id }); return m; }).finally(() => finishing.delete(id)));
  return json(res, 200, { received: meta.size, media: mediaInfo(pid, await finishing.get(id)) });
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
    misses = misses.filter((t) => Date.now() - t < 60_000);
    if (misses.length >= 8) return json(res, 429, { error: 'wait', message: 'Too many tries. Wait a minute.' });
    const { key = '' } = await body(req);
    if (!same(String(key).toUpperCase().replace(/[^A-Z0-9]/g, ''), pairingKey())) { misses.push(Date.now()); return json(res, 401, { error: 'wrong_code', message: 'That code does not match.' }); }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('set-cookie', `clippy=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
    return json(res, 200, { ok: true });
  }
  const cookie = /(?:^|;\s*)clippy=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || '';
  if (!same(cookie, token)) return json(res, 401, { error: 'pair', message: 'Pair this phone with your Mac first.' });

  let m;
  if ((m = /^\/files\/([\w-]+)\/(exports|media)\/((?:v\d+\.(?:mp4|jpg))|(?:m_[a-f0-9]+\.thumb\.jpg))$/.exec(p))) {
    const name = /mp4$/.test(m[3]) && url.searchParams.has('download') ? `Clippy ${m[3]}` : null;
    // A version can be rendered again after an engine fix, so exports are checked for freshness.
    return sendFile(req, res, store.dir(m[1], m[2], m[3]), { download: name, cache: 'private, no-cache' });
  }
  if (p === '/api/state' && !write) return json(res, 200, { providers: await providers() });
  if (p === '/api/projects') return json(res, 200, write ? view(store.create().id) : recent());
  if ((m = /^\/api\/projects\/([\w-]+)(?:\/(.*))?$/.exec(p))) {
    const [, pid, rest = ''] = m; store.get(pid);
    if (!rest && !write) return json(res, 200, view(pid));
    if (rest === 'uploads' && req.method === 'POST') {
      const { name, size } = await body(req);
      if (!(size > 0) || size > MAX_UPLOAD) throw new ClippyError('too_big', 'That file is empty or larger than 8 GB.');
      const disk = fs.statfsSync(HOME);
      if (disk.bavail * disk.bsize < size * 2 + 1024 ** 3) throw new ClippyError('disk_full', 'Your Mac is low on space. Free some up, then retry.');
      const id = newId('up'); writeJson(`${uploadFile(pid, id)}.json`, { name: path.basename(String(name || 'video')).slice(0, 200), size });
      return json(res, 200, { id, received: 0, chunk: CHUNK });
    }
    let u;
    if ((u = /^uploads\/(\w+)$/.exec(rest))) return upload(req, res, pid, u[1], url);
    if (rest === 'messages' && req.method === 'POST') {
      const { text, media, clientId, provider } = await body(req);
      const before = clientId && store.chat(pid).some((x) => x.clientId === clientId);
      const j = ops.send(pid, { text, media: Array.isArray(media) ? media.map(String) : [], clientId: String(clientId || newId('c')), providerId: provider || 'chatgpt' });
      if (!before) enqueue(pid, j.id);
      return json(res, 200, view(pid));
    }
    if ((u = /^jobs\/(\w+)\/retry$/.exec(rest)) && req.method === 'POST') { ops.retry(pid, u[1]); enqueue(pid, u[1]); return json(res, 200, view(pid)); }
  }
  return json(res, 404, { error: 'not_found', message: 'Not found.' });
}

export async function serve({ lan = false, port = 4747 } = {}) {
  ops.recover().forEach(([pid, id]) => enqueue(pid, id));
  const server = http.createServer((req, res) => route(req, res).catch((e) => {
    if (res.headersSent) return res.destroy();
    if (e instanceof ClippyError) return json(res, e.code === 'not_found' ? 404 : e.code === 'busy' ? 409 : 400, { error: e.code, message: e.message });
    if (e.code !== 'ECONNRESET') console.error(e);
    json(res, 500, { error: 'unexpected', message: 'Something went wrong on your Mac.' });
  }));
  await new Promise((ok, no) => { server.once('error', (e) => no(e.code === 'EADDRINUSE' ? new ClippyError('port_busy', `Port ${port} is already in use. Clippy may already be running.`) : e)); server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', ok); });
  const key = pairingKey(); const pretty = key.match(/.{4}/g).join('-');
  console.log(`Clippy is running.\n\n  On this Mac:   http://localhost:${port}/#pair=${key}`);
  if (lan) {
    const ip = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
    if (ip) { const link = `http://${ip}:${port}/#pair=${key}`; console.log(`  On your phone: ${link}\n\nScan with the phone camera (same Wi-Fi):\n`); qr.generate(link, { small: true }, (c) => console.log(c)); }
  }
  console.log(`  Pairing code:  ${pretty}\n  Projects:      ${store.PROJECTS}\n`);
  return server;
}
