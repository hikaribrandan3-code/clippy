# Clippy

Edit video by talking to it. Record on your phone, add the clips, say what you want in English, Portuguese, Spanish or a mix, and get finished videos back in the conversation.

Your Mac does the work, so it must be on and awake. Your phone opens Clippy in the iPhone app or in Safari.

## Start

Needs a Mac with Node 22 or newer, FFmpeg and whisper.cpp (`brew install node ffmpeg whisper-cpp`), Xcode or its command line tools, and the ChatGPT app or Codex signed in with ChatGPT.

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

Scan the code it prints with the Clippy app. Your phone's camera works too and opens Safari. The phone stays connected after that. To disconnect every phone, delete `data/pairing.json` and restart.

The speech model goes in `data/models/ggml-large-v3-turbo-q5_0.bin` (from huggingface.co/ggerganov/whisper.cpp).

## The iPhone app

Open `ios/Clippy.xcodeproj` in Xcode, choose your own team under Signing & Capabilities (change the bundle identifier if Xcode says it is taken), connect your iPhone and press Run. With a free Apple ID you have to press Run again every seven days.

The app saves straight to Photos, shares, vibrates, and uses the microphone. It only accepts the certificate shown in the code on your Mac's screen, so nothing else on the Wi-Fi can pose as your Mac.

Safari works without the app. It warns once because your Mac made its own certificate, and saves through the share sheet.

## What it can do

- **Talk.** Tap the microphone, pause if you like, fix the text, send. Recordings are kept on the phone until they have become text. Add a voiceover from the + menu. Put names it should spell right in `data/words.txt`, one per line.
- **References.** Add a video, picture or song to copy the style of. Use it once, or keep it as a style. References are never put in your video and are deleted after a day.
- **Styles.** Captions, colours, badge, languages and preferences, with earlier versions, and a file to export. `Watch Hikari Live`, `Hey ChatGPT Cars` and `Hey ChatGPT Displays` are included. When you correct an edit, Clippy may offer to remember it.
- **Talk to ChatGPT on camera.** Film a car and say "Hey ChatGPT, make it red". A voice bar appears, and the paint changes when you say it. It can also put a banner on the windshield or make the car a taxi. The front of the car has to stay in view.
- **Screens in the room.** Ask ChatGPT on camera for the weather, your emails, a browser or a game, and it appears as a floating screen that keeps its place while your hands move in front of it. What the screens show is made up. A plain wall or ceiling works best.
- **Several videos from one message.** Each becomes its own edit that you can keep changing, and all can be saved at once or one by one.
- **Long clip into short ones.** Tap "Make short videos", pick how many and how long, or let Clippy decide.
- **Ideas.** Tap "Suggest edits" and Clippy says what it would do with your footage. Tap an idea to put it in the message box. Nothing is edited until you send it.
- **Library.** The button at the top left holds every finished video, with its earlier versions, ready to save. Edits are in the second tab.
- **Two cameras.** Clips filmed at the same moment are lined up by their sound, for switches, split screens and replays.
- **Effects.** Punch-ins, slow push, following a subject, paparazzi freeze, slow motion, speed, shake, flash, black and white, steadying, blurred background, picture in picture, whip, zoom and dissolve, chat comments, hearts, titles, sound effects and music that dips under speech.
- **Checking.** Clippy looks at the finished video once and can correct it once before showing you.

## Assistants

| Assistant | Paid by | How to connect |
| --- | --- | --- |
| ChatGPT, or its Luna, Sol or Astra model | Your ChatGPT plan | Sign in to the ChatGPT app or Codex on the Mac |
| Claude Haiku, Sonnet or Opus | Your Claude plan | Install and sign in to Claude Code |
| Gemini, Muse, custom | API key, billed for every request | `npm run connect gemini -- --model NAME` |
| On this Mac | Free | Ollama, then `npm run connect local -- --model NAME` |

A chat subscription does not include API use. Keys go in the macOS Keychain. An assistant is only shown as connected after it has completed a real request, and Clippy never changes assistant by itself. Dots is part of ChatGPT and has no connection of its own to plug in here.

Only ChatGPT has been used for real edits so far. The others follow each service's published format and are untested with a real account.

## What leaves your Mac

Your videos, sound, voice messages and transcription stay on your Mac. To plan an edit, Clippy sends the assistant you picked the transcript, the conversation, file names, notes about what happens in the clips, and sheets of small still pictures from the clips and references. After rendering it sends one sheet of the finished video to check it. With a model on your Mac nothing leaves.

Codex sign-in is for your own personal copy. OpenAI does not allow it for a commercial or hosted service.

## Limits

- Different speakers are told apart by what is seen and said, not by their voices.
- The background can be blurred around a whole picture, not cut out around a person.
- The app has to stay open, or be reopened, to finish sending large clips. If Safari reloads part way, your request is kept and Clippy asks you to choose the unfinished file again.
- Several long clips at once take minutes to prepare the first time. After that they are remembered.

## Files

Each edit is one folder in `data/projects/`. The originals are never changed and every version is kept. Deleted edits go to `data/trash/`. `AGENTS.md` explains the folder and the commands for Claude Code, Codex or another agent. Credits are in `NOTICE`.

## Website and using it away from home

`site/` is the landing page. On Vercel, set the project's root directory to `site` (no build step).

Vercel only hosts the page. Editing still happens on your Mac, so keep it on and run:

```
npm run online -- --site https://your-site.vercel.app
```

Scan the code once. That phone's "Try Clippy" buttons then become "Open Clippy" and go to your Mac; everyone else sees the sample. The free tunnel address changes each time you restart, so scan again after a restart. A permanent, private alternative is Tailscale on both the Mac and the phone: run `tailscale serve --bg 4747`, then `npm run online -- --address https://your-mac.your-tailnet.ts.net`. Cloudflare's free tunnel is not always reliable.

With a permanent address you can put it in `MAC` at the top of `site/open.js`. The homepage then shows "Open Clippy" to everyone, without scanning. The address becomes public, so use one that only your own devices can reach, and never put the pairing code there. If the Mac does not answer, the page says so and offers Retry.

Anyone with the pairing code can use your Mac's Clippy, so keep it private.

