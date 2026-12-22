// Encryption on home Wi-Fi. The Mac makes its own certificate once; the iPhone app checks its fingerprint, which it
// learned from the code on the Mac's screen, so nobody else on the network can pretend to be this Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { HOME, findBin, run } from '../engine/util.js';

export const address = () => Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
export async function hostName() { try { const n = (await run('/usr/sbin/scutil', ['--get', 'LocalHostName'])).stdout.trim(); return n ? `${n}.local` : null; } catch { return null; } }
export async function certificate() {
  const dir = path.join(HOME, 'tls'); const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')]; const names = [await hostName(), 'localhost'].filter(Boolean);
  const usable = () => { try { const c = new X509Certificate(fs.readFileSync(cert)); return new Date(c.validTo) > Date.now() + 14 * 86400_000 && names.every((n) => c.checkHost(n)); } catch { return false; } };
  if (!usable()) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const conf = path.join(dir, 'openssl.cnf');
    fs.writeFileSync(conf, `[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=Clippy on this Mac\n[e]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=${names.map((n) => `DNS:${n}`).join(',')},IP:127.0.0.1\n`);
    await run(findBin('openssl'), ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '800', '-keyout', key, '-out', cert, '-config', conf]); fs.chmodSync(key, 0o600);
  }
  const pem = fs.readFileSync(cert); return { key: fs.readFileSync(key), cert: pem, fingerprint: new X509Certificate(pem).fingerprint256.replaceAll(':', '').toLowerCase() };
}
