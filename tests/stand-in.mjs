#!/usr/bin/env node
// Plays the part of the Codex command line in tests: signed in, and answering from answers/1.json, 2.json, ...
import fs from 'node:fs';
import path from 'node:path';
const here = path.join(path.dirname(process.argv[1]), 'answers'); const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
const asked = fs.readFileSync(0, 'utf8'); const seen = path.join(here, 'seen.json'); const log = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen)) : [];
log.push({ prompt: asked, pictures: args.filter((a) => a === '-i').length }); fs.writeFileSync(seen, JSON.stringify(log));
const review = asked.startsWith('You are the last pair of eyes'); const kind = review ? 'review' : 'plan'; const n = log.filter((x) => x.prompt.startsWith('You are the last pair of eyes') === review).length;
const file = path.join(here, `${kind}${n}.json`); if (!fs.existsSync(file)) { console.error('no answer prepared'); process.exit(1); }
fs.copyFileSync(file, args[args.indexOf('-o') + 1]);
