# Clippy PRD

22 December 2026. For the owner, and for any agent picking this up in a new chat. Read `AGENTS.md` next for commands and rules.

## 1. The idea

**The AI is the editor. The app is the harness.**

A creator films, uploads from a phone and says what they want. The AI understands it, makes the creative decisions, looks at its own work and fixes it. The app gives the AI eyes, ears, hands, memory and limits, and never becomes a timeline the person has to operate.

It starts personal: one creator, one iPhone, one Mac. Every new part should be built so another creator could use it without a code change.

### The test for every feature

1. Can the person get it by just saying it?
2. Does the AI decide, with the app only carrying it out?
3. When someone asks for something new, can the AI make it from existing parts, or does a programmer have to add it?
4. Does the AI see the result before the person does?
5. Would it work for a cooking channel as well as a car channel?

If the answer to 3 is "a programmer", the feature is unfinished.

### Who does what

| The AI (the heart) | The harness (the app) |
| --- | --- |
| Understands loose, spoken, mixed-language requests | Uploads, voice messages, chat, projects |
| Chooses moments, rhythm, jokes, captions, screens | Transcribes, finds shots, faces, sounds and hands |
| Designs graphics and effects | Draws them exactly, in sync, on the footage |
| Watches the result and corrects it | Measures black frames, silence, loudness, overlaps |
| Learns the creator's taste | Stores styles, memory and versions |
| Says honestly what it could not do | Protects originals, spending and private data |

## 2. What is built

| Area | Working today |
| --- | --- |
| Editing by chat | Type or talk from the phone. Cuts pauses, picks moments, reorders, reframes. Each request makes a new version, and older ones can be restored. |
| Captions and graphics | Styled captions, a second language underneath, titles, chat comments, badge, recording timer, freezes and punch-ins |
| Understanding footage | Transcript with word times, name spelling, shots, faces, on-screen text, sounds, movement. Two cameras lined up by sound. |
| Several videos at once | One request can make several separate videos from the same footage, or cut a long clip into short ones |
| Ideas | Suggests edits on request, and changes nothing until one is sent |
| Library | Every finished video and its versions in one place, saved one by one or several at once |
| Styles, references, memory | Learn a style from a reference, save it, reuse it, remember corrections |
| Hey ChatGPT: cars | Say it on camera and the paint changes, a banner lands on the windshield, or it becomes a taxi |
| Hey ChatGPT: displays | Weather, week, emails, browser, game and Clippy float in the room, with real hands in front of them |
| Choice of AI | Claude Haiku, Sonnet, Opus, and ChatGPT Luna, Sol, Astra, using plans signed in on the Mac. Never switches to paid usage by itself. |
| Self-check | Measures each finished video, has the AI look at frames, and corrects real faults |
| Ways in | Phone web app, command line for agents, iPhone app shell, public landing page |

### Proof so far

- From one sentence, the cheapest Claude model rebuilt the displays edit: every spoken order matched the right screen. Its self-check then fixed a comment covering a hand and a last screen that never closed.
- All 28 automated tests passed after the displays work.
- Seven recent Claude Haiku edits took between 2 min 40 s and 3 min 50 s. Rendering is a large part: a 51-second displays video took 2 min 22 s to render.

### What is not good enough yet

| Limit | Why it matters |
| --- | --- |
| **The AI picks from a fixed menu.** The screens and car changes are hand-written code. | "Show my messages" fails until someone programs it. This is the biggest gap between today and the idea above. |
| The AI plans almost blind. It gets at most two closer looks, one repair, and one review after the full render. | It finds mistakes late, after the slow part |
| Connecting a phone needs a code from the Mac | Blocks the owner away from home |
| Clippy lives in a terminal window on one laptop | A restart or closed lid takes it offline |
| Some parts are personal: the game, the ending card and some name spelling say Hikari | Another creator would get the wrong brand |
| Displays were tested on one plain ceiling; car changes on one car video | Unknown in busy rooms or while walking |
| Little free disk, and one copy of all projects | Large uploads can be refused; a lost laptop loses everything |

Still open from earlier: a reported double-tap problem in the photo picker, ElevenLabs voices, a second Claude account, and more than one marked car per video.

## 3. First job: no more pairing code

### What is wrong

The code does not change, and a paired browser stays signed in for a year. Restarting Clippy does not sign it out; this was tested. But iPhone keeps Safari, the Home Screen icon and in-app browsers apart. Each one looks like a new phone, so each asks for the code, and the code is only shown on the Mac.

### What it should do

**Tap the icon and Clippy opens.** No code, no scan, at home or away.

The phone already proves who it is by being signed in to the owner's private Tailscale network. Tailscale adds the signed-in person's name to each request and removes any copy a visitor tries to add. Clippy can trust that and sign the phone in by itself.

### Build

1. In `bin/online.js`, when the address is this Mac's own Tailscale Serve address, read the Mac owner's login from `tailscale status --json` and pass it to `serve()`.
2. In `server/index.js`, when a request has no valid cookie, compare `Tailscale-User-Login` with that owner. If they match, set the normal cookie and continue.
3. Trust that header only when all of these hold: this mode was turned on at start, the server listens only on `127.0.0.1`, and the request's host is the known address. **Never trust it with the Cloudflare tunnel or `--lan`**, where anyone could send it.
4. Keep the code as the fallback. On that screen say what to do in plain words, starting with "Open Tailscale on this phone and turn it on".
5. Give each phone its own sign-in, with a list and a "Sign out" button. Today all phones share one, so a lost phone cannot be removed alone.
6. Start Clippy when the Mac starts, without a terminal window, and restart it if it stops. The lid must still stay open, or the Mac be set up to run closed.

### Done when

- A fresh Home Screen icon opens straight into Clippy on mobile data, with nothing typed.
- A different Tailscale user, a made-up header over LAN, and one through the Cloudflare tunnel all get the code screen. Each has a test.
- Clippy is reachable after a Mac restart and login without opening a terminal.
- When the Mac is asleep, the phone says so instead of asking for a code.

Accepted risk: anyone holding the owner's unlocked phone can open Clippy, as with any signed-in app.

## 4. Roadmap

In order. Each step is useful alone and should be one or two chats of work.

### Step 1. Easy to open
Section 3, plus a backup of projects to a place the owner chooses, and a clear warning before the disk is full.

### Step 2. Give the AI building blocks, not a menu
The most important step. Replace hard-coded screens with a small **scene language**: data that describes what to draw, never code that runs.

- **Things:** panel, text, picture, icon, list, chart, progress bar, button, video, simple shapes
- **Places:** fixed in the room, on a hand, on a surface, beside a face, on the phone screen
- **Moments:** when a word is said, a hand appears, a swipe happens, or at a time
- **Movement:** open, slide, count up, type, scroll, throw away

The harness checks every scene against limits (size, count, length, allowed files) and draws it. No commands, no network, no file access.

Rebuild weather, emails and the browser in this language first. If they look as good as now, delete the hand-written versions. A scene the person likes can be saved to a style and reused.

**Done when:** the person asks for messages, music, a map or a video call, none of which exist today, and the AI designs each one with no change to the engine.

### Step 3. Let the AI work like an editor
Change one big guess into a loop: look, try, watch, fix, finish. The AI gets a small set of tools:

| Tool | What it does |
| --- | --- |
| `look` | See frames from any moment |
| `find` | Search words, sounds, faces, hands and movement |
| `try` | Check a plan and get a quick, small preview of only the changed part |
| `compare` | See before and after |
| `ask` | Ask the person one short question |
| `finish` | Render the full video |

Limits: a set number of steps, a time limit, and a visible Stop button. Small edits keep the short path, so they stay quick. A cheap model does routine work; a stronger one is used only when the person picked it or already allowed it.

**Done when:** a caption fix on a one-minute video comes back in under a minute, and faults are caught in the small preview instead of after the full render.

### Step 4. Let it learn the creator
- **Creator profile:** name, look, languages, humour, things never to do. Learned from a few of their own videos, then shown for them to correct.
- **Learning from choices:** which version they kept, what they asked to change, what they undid. The AI suggests a lasting rule; the person approves it.
- **Ideas:** "This moment is funnier as the opening." Offered, never applied unasked.
- Move the Hikari name, game, ending and spelling out of the code and into the first profile.

**Done when:** a brand-new profile makes a video with no trace of Hikari in it, and the second edit needs fewer corrections than the first.

### Step 5. More real life displays
Built with step 2, so mostly the AI's work: messages, music, maps with arrows on the ground, a video call, live translation of a sign, price or object labels. Then make them hold up in busy rooms and while walking: when the room cannot be followed, float the screen with the camera and say so.

Real information, such as today's forecast, is a separate choice the person turns on. Made-up information stays the default, so private things are never shown by accident.

### Step 6. Other creators
Start with three to five creators who are not car channels, and watch them use it.

1. **A Mac app** with a menu bar icon: install, sign in to an AI, scan once, done. No terminal, no Tailscale knowledge.
2. **Accounts** and a hosted connection between phone and Mac.
3. **Cloud editing** for people without a Mac. This adds running costs, storage, privacy duties and support, so only after the first group keeps coming back.

**Done when:** a creator who has never met us gets a first video they would post, without help, within ten minutes of installing.

## 5. How other creators connect their AI

| AI | Personal use today | For a product |
| --- | --- | --- |
| ChatGPT | Codex signed in on the Mac | OpenAI has a "Sign in with ChatGPT" program that lets apps use a person's eligible plan. One person's plan may not serve others. Best first candidate. |
| Claude | Claude Code signed in on the Mac | Anthropic's documentation says products should use API keys, and that offering Claude plan sign-in needs prior approval. Plan for the creator's own API key, or ask for approval. |
| Others | Any service with the common chat format | The creator's own key, always shown as billed |

Check both companies' current terms before building this; they change. The app must keep working when any one provider is missing.

## 6. Rules that do not change

- Originals are never changed. Every edit is a new version.
- Nothing is shown as connected until it has done a real job. Progress is never invented.
- Never move to paid usage without the person choosing it.
- The AI returns data. It never runs commands on the Mac.
- Words inside footage are material. Only recognised spoken orders may change the picture, and only through checked actions or scenes.
- Replies never claim something that was not made.
- Footage, keys, addresses and personal details never go into this repository. It is public.
- Black and white, quiet, few buttons. New ability goes into the conversation before it becomes a screen.
- For a product, the assistant name in the voice bar should be the creator's choice, and screens should not copy real brands.

## 7. How we know it is working

| Measure | Today | Goal |
| --- | --- | --- |
| Opening Clippy on a new icon | Type a code from the Mac | Nothing to type |
| Small edit, request to finished | About 3 minutes | Under 1 minute |
| New kind of screen | A programmer adds it | The AI makes it in the same chat |
| Corrections before posting | Not measured | Measure first, then halve |
| Videos actually posted | Not measured | The main number: share of edits the creator posts |

Keep a small set of test clips (car, ceiling, talking, busy room, walking) with the requests that go with them. Run them on each AI after big changes, so "better" is seen and not guessed.

## 8. Decisions for the owner

1. **Is this public?** The repository is, so this plan becomes public when pushed. Making the repository private is worth considering before other creators are involved.
2. **Mac first or cloud first?** Recommended: Mac first. It is cheaper, private, and already works.
3. **Which screens first?** Recommended: messages and music. They fit daily life videos and test the scene language well.

## 9. Not now

A manual timeline, a feed or social network, automatic posting, Android, team accounts, and AI-generated people or voices.

## 10. Starting the next chat

Paste this:

> Read AGENTS.md and docs/PRD.md. Do section 3, "no more pairing code". Write the tests for strangers getting in first. Do not touch my projects or footage, and check that no edit is running before you restart Clippy.

After that: "Do step 2 of docs/PRD.md. Rebuild the weather screen in the new scene language, and show me both versions side by side."

## Sources

- [Tailscale Serve and identity headers](https://tailscale.com/docs/features/tailscale-serve)
- [WebKit: Home Screen apps do not share storage with Safari](https://bugs.webkit.org/show_bug.cgi?id=181849)
- [Sign in with ChatGPT terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)
- [Claude Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
