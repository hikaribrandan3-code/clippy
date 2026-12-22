#!/usr/bin/env node
// Reach Clippy from anywhere: a Cloudflare tunnel to this Mac, which stays awake while this runs.
//   npm run online [-- --site https://your-site.vercel.app] [--address https://your-permanent-address]
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import qr from 'qrcode-terminal';
import { pairingKey, serve } from '../server/index.js';

const { values } = parseArgs({ options: { site: { type: 'string', default: process.env.CLIPPY_SITE || '' }, port: { type: 'string', default: '4747' }, address: { type: 'string', default: '' } } });
const port = Number(values.port);
const stop = (message) => { console.error(message); process.exit(1); };

try { await serve({ port }); } catch (e) {
  if (e.code !== 'port_busy') throw e;
  const there = await fetch(`http://127.0.0.1:${port}/api/state`).then((r) => r.json()).catch(() => null);
  if (there?.error !== 'pair') stop(`Something other than Clippy is using port ${port}. Try --port 4748.`);
  console.log('Clippy is already running; using it.');
}

const show = (address) => {
  const key = pairingKey();
  const link = values.site ? `${new URL(values.site).origin}/#mac=${encodeURIComponent(address)}&pair=${key}` : `${address}/#pair=${key}`;
  console.log(`\nScan with your phone's camera. It works away from home.\n`);
  qr.generate(link, { small: true }, (c) => console.log(c));
  console.log(`  Address: ${address}\n  Pairing code: ${key.match(/.{4}/g).join('-')}\n  Keep the code private. Leave this window open and the lid up. Ctrl+C takes Clippy offline.\n`);
};
spawn('caffeinate', ['-is', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {});

/** A new tunnel name can take a while to exist, and sometimes never does. Don't hand out a dead code. */
async function published(address) {
  const name = new URL(address).hostname;
  for (let tries = 0; tries < 12; tries++) {
    await new Promise((ok) => setTimeout(ok, 10_000));
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${name}&type=A`, { headers: { accept: 'application/dns-json' } }).then((x) => x.json()).catch(() => null);
    if (r?.Answer?.length) return true;
  }
  return false;
}

if (values.address) show(new URL(values.address).origin);
else {
  const tunnel = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  const close = () => { tunnel.removeAllListeners('exit'); tunnel.kill(); };
  tunnel.on('error', () => stop('cloudflared is not installed. Run: brew install cloudflared'));
  tunnel.on('exit', (code) => stop(`The tunnel closed (${code}). Run npm run online again.`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { close(); process.exit(0); });
  let log = ''; let found = false;
  tunnel.stderr.on('data', async (chunk) => {
    if (found) return;
    log = (log + chunk).slice(-4000);
    const address = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(log)?.[0];
    if (!address) return;
    found = true;
    console.log('Waiting for the tunnel address to start working (up to two minutes)...');
    if (await published(address)) return show(address);
    close();
    stop('Cloudflare never published the address. Try again later, or use a permanent address with --address.');
  });
}
