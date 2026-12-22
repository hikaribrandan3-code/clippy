# Clippy

Edit video by chatting. Record on your phone, add the clip, say what you want, get the cut back in the conversation.

Your Mac does the work, so it must be on and awake. Your phone opens Clippy in Safari.

## Start

Needs a Mac with Node 22 or newer, FFmpeg and whisper.cpp (`brew install node ffmpeg whisper-cpp`), and the ChatGPT app or Codex signed in with ChatGPT.

```bash
npm install
```

On this Mac only:

```bash
npm start
```

With your phone, on the same Wi-Fi:

```bash
npm run phone
```

Scan the code it prints. The phone stays paired after that. To unpair every phone, delete `data/pairing.json` and restart.

The speech model goes in `data/models/ggml-large-v3-turbo-q5_0.bin` (from huggingface.co/ggerganov/whisper.cpp).

## Saving to Photos

iPhones only let a web page open the share sheet over a secure (https) address. On plain Wi-Fi the button says **Download video** and the file goes to Files. Over https it says **Save or share** and the share sheet offers Save Video. The simplest private https address is Tailscale on both devices, then `npm start` and `tailscale serve 4747`.

Plain Wi-Fi traffic is not encrypted, so use `npm run phone` at home and not on public Wi-Fi.

## What leaves your Mac

Video, sound and transcription stay on your Mac. To plan an edit, Clippy sends ChatGPT the transcript, the chat, file names and one small still frame of each item. It uses your ChatGPT plan, never an API key, and stops if the sign-in is not a ChatGPT plan.

This use of Codex sign-in is for your own personal copy. OpenAI does not allow it for a commercial or hosted service; offering Clippy to others means moving to their Sign in with ChatGPT for apps.

## Files

Each edit is one folder in `data/projects/`. The originals are never changed and every version is kept. `AGENTS.md` explains the folder and the commands for Claude Code, Codex or another agent. Credits are in `NOTICE`.
