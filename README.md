# Fable v3

![License](https://img.shields.io/github/license/pinoycoach/free247editor?style=flat-square&color=green) ![Agent Skills](https://img.shields.io/badge/Agent-Skills-8A2BE2?style=flat-square) ![Claude Code](https://img.shields.io/badge/Claude%20Code-ready-D97757?style=flat-square&logo=anthropic&logoColor=white) ![Price](https://img.shields.io/badge/price-free-brightgreen?style=flat-square)

A free, private video editor that runs on your own computer, 24/7, inside your AI coding
agent or on its own. Formerly free247editor.

Drop a raw video in the inbox. A minute or two later a cut, captioned, mixed draft is in the
outbox, with notes on what was done. Captions and the hook are drawn by FFmpeg, so a draft
renders in seconds on a plain laptop. Local by default: the only things that ever leave your
computer are the audio sent to Groq for free transcription (if you chose Groq) and key words
sent to Pixabay or Pexels (if you turned on stock B-roll). A "Privacy: local only" line in your
rules switches both off. Give notes in plain words (English, Tagalog, Taglish),
the way you would to a human editor. Lasting notes become rules it follows on every future
edit, so it learns your style. Nothing is uploaded anywhere.

## Two ways to use it

**Autopilot.** No agent needed once set up.

```bash
node fable.mjs edit inbox/my-video.mp4
```

```bash
node fable.mjs watch
```

`watch` keeps running and edits every video that lands in `inbox/`. Each draft comes with
`outbox/<name>-notes.md` and an editable `edit.json` in its project folder.

**With your agent** (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, GitHub Copilot,
Windsurf, or any other that supports [Agent Skills](https://agentskills.io)). Say
**"edit this"**. The agent runs the autopilot, watches the result, then goes further: motion
cards, B-roll from your other clips, zoom-ins, a payoff. Then you give notes.

## Setup (once)

### One prompt

Open your agent in any folder (for example `claude` or `codex` in a terminal, or a new chat
in Cursor or Antigravity) and paste:

```text
Set up Fable for me. Clone https://github.com/pinoycoach/free247editor.git into my
Documents folder as "fable" (install Git first if it is missing, after asking me). Then follow
the "start" steps in its skill, .agents/skills/fable/SKILL.md: run node setup.mjs from that
folder, install anything it reports missing after asking me, help me choose free
transcription (a Groq key, which you get for me if you have browser tools such as Claude in
Chrome, or local faster-whisper), open the test video, and walk me through style setup. When
you finish, tell me the full path of the inbox folder and remind me to open my agent in the
fable folder from now on.
```

From then on, open your agent in the Fable folder so it finds the skill. The Claude desktop
app works too: in its Code tab, pick Local and the folder.

### Step by step

1. **Get it.** `git clone https://github.com/pinoycoach/free247editor.git fable`, or use
   *Code > Download ZIP* on GitHub and unzip it.
2. **Open the folder in your agent.** In a terminal: `cd fable` then `claude` or `codex`. In
   Cursor, Antigravity, or Windsurf, open the folder as the workspace.
3. **Type `start`.** The agent checks your computer, installs what is missing (with your OK),
   renders a test video, and asks a few questions about your style.

Without an agent: install Node.js 22+, Git, FFmpeg, and Chrome, run `node setup.mjs`, put a
free Groq key in `.env` (or `pip install faster-whisper`), and write `my-style.md` by hand
(see the style questions in the skill).

## Editing

1. Put a raw video in the `inbox` folder, or drag it into the agent's chat.
2. Say **"edit this"** (or let `node fable.mjs watch` pick it up).
3. Watch the draft from `outbox`, say what to change, and repeat until you say "final".

Plain words are enough; every agent picks the skill from its description. You can also call
it by name: `/fable` in Claude Code and Cursor, `$fable` in Codex.

Vertical 9:16 for Reels, TikTok, and Shorts by default. Ask for a horizontal version for
YouTube and it gets its own framing and text placement.

## Podcast clips

One command takes a 16:9 multi-camera podcast or webinar, a word-level speaker-labeled
transcript (ElevenLabs Scribe JSON, or any `{ words: [{ text, start, end, speaker_id }] }`),
and a clips plan, and writes five ready-to-post vertical clips:

```bash
node fable.mjs podcast inbox/episode.mp4 --transcript inbox/episode.scribe.json --plan inbox/clips_plan.json --out outbox/podcast
```

The plan is a JSON list of `{ "id", "start", "end", "hook" }` in seconds. Optional `ranges`
cuts an aside out of a clip; optional `speaker` names who the ending belongs to.

Each clip is 1080x1920 H.264/AAC, with a contact sheet (`<id>-contact.jpg`) and a JSON report
(`<id>.json`: refined times, crop decisions, captions, loudness). Camera cuts are detected
first; each shot is classed as a single of the left speaker, a single of the right speaker, or
a wide two-shot; singles keep one crop, wides follow the active speaker with smoothing. The
picture is never frozen. Each clip window is seeked directly, so render time follows clip
length. Captions break on punctuation and pauses, at most two lines of about
two to five words, drop the other speaker's backchannels ("Yeah."), and leave fillers and
stutters out of the text. `--captions subtitles`
keeps sentence case; otherwise captions follow the style default and go uppercase. An optional
hook stays on screen for the whole clip. Ends land at most 0.2 s after the chosen speaker's
last word and before the next speaker starts; starts snap to a sentence start. Sound is
mastered to -14 LUFS integrated, true peak at most -1 dBTP. Needs OpenCV
(`pip install opencv-python-headless`). Analysis runs only on the planned windows.

`node fable.mjs clips` still finds candidate moments in a long recording; `podcast` renders a
plan you already have.

`node fable.mjs podcast-qa <outdir> --transcript-dir <dir>` checks the finished clips against
the source windows and the transcript: audio and picture sync, empty shots, speaker lag,
lost caption words, and whether the next sentence leaked into the ending.

## What it does

| | |
| --- | --- |
| Cuts | Removes dead air and stutters, cutting only where the audio is measured quiet, frame-aligned so lips stay in sync. Repeated lines are listed as possible retakes for you to decide (or "Retakes: cut" in your rules) |
| Captions | Word by word, bold key words, key-word pills, or subtitles, in your position and colors, timed to each word |
| Script | Put `video.txt` beside `video.mp4` and the captions follow your words exactly, timed to the voice, with missed words inserted; the hook comes from the script's first line |
| Hook | Up to three openings taken from your own words (claim, question, strongest word), one chosen, all listed in the notes with objective checks and a nine-frame muted-view sheet |
| B-roll | Optional: free stock clips from Pixabay or Pexels cut in on the key words, every source logged; your own extra clips win |
| Face | With OpenCV installed, finds the face at 2 fps (230 KB model, CPU) and keeps captions and the hook card off it, measured and reported in the notes |
| Camera | A slow push-in on every shot; landscape clips get a glowing band layout in vertical |
| Color | Natural, warm, cool, black and white, or orange and teal |
| Voice | Rumble cut, gentle compression, and quiet phrases lifted before transcription and before the mix, so soft delivery stays clear; "Voice: natural" turns it off |
| Sound | Soft taps and clicks on real cuts, a music bed from `my-sounds` ducked under your voice, mastered to -14 LUFS |
| Judgment | Doubtful cuts are left in and listed in the notes for you to decide |
| Agent extras | Motion cards, B-roll, zoom-ins, payoffs, built on the same timeline (`plan.json`) and rendered through Chrome only when asked |
| Private | No telemetry, no update checks; the notes say exactly what left the computer (Groq audio, stock key words) or that nothing did; render cache off, temp files cleaned after every job |
| Learning | Your notes are saved as rules in `my-rules.md` and applied every time; a rule can be scoped with `[9:16]`, `[16:9]`, `[<90s]`, or `[>90s]` |
| Share | A `Copy to: <folder>` rule mirrors every draft, final, and notes file to a synced Drive folder or shared drive |
| Motion | With "Graphics: some" (or heavy) in your style, drafts get punch-in zooms on the lines that carry weight, number callouts ("24 DAYS") and step labels for counted lists, all planned from your own words and drawn by FFmpeg in seconds |
| Long recordings | `node fable.mjs clips <live or podcast>` transcribes a recording of any length in pieces and lists the stretches that stand on their own as shorts, each with why it was picked; `--cut 1,3 --edit` cuts those out and edits them |
| Podcast clips | `node fable.mjs podcast <video> --transcript scribe.json --plan clips_plan.json` turns a 16:9 multi-camera podcast or webinar into ready-to-post 9:16 clips: shot-aware speaker crop, phrase captions, a hook that stays up, clean endings, -14 LUFS |
| Rules you can check | Style and rules are read by label ("Pace: tight", "Caption position: lower third"), whole words only; `node fable.mjs rules` shows what every line was read as and which lines the autopilot does not use |
| Beat | `node fable.mjs beats <song>` finds the tempo and the beats on your own computer; a captions file with `beat:` and `keep:` cuts a clip down so every cut and caption lands on the beat of the song you will add in the app |
| Post package | Every final comes with a cover image (the sharpest frame with your face in it, your hook as the title) and a post sheet: caption options from your own words, hashtags from what the video keeps coming back to, and a before-you-post list |
| Draft check | Every render is read start to end and the notes say what to fix (black frames, text under the app buttons, text over the mouth) and what to look at (text on the eyes, sound too quiet or loud, a frozen ending), with the time of each; `node fable.mjs check <slug or file.mp4>` runs it on any video |
| Clean | `node fable.mjs clean` shows what finished and idle projects can give back (cut footage, mixes, the working copy while the original exists) and deletes only with `--apply`; every project still rebuilds afterwards |
| Caption | `node fable.mjs caption <video>` puts written captions on a clip, each at its own time, from `<video name>.captions.txt`: color emoji, title cards, accent words, placed under the measured face; nothing transcribed or cut |
| Stitch | `node fable.mjs stitch <folder>` joins finished clips (an AI short, a brief) with hard cuts, their own audio, one fixed caption, and the AI tag; nothing re-timed |
| 24/7 | `node fable.mjs watch` edits everything that lands in the inbox |

## What you need

- **Node.js 22+, Git, FFmpeg, and Chrome.** Setup tells you what is missing and the agent can
  install it for you.
- **Transcription, free either way:** a free [Groq](https://console.groq.com/keys) key
  (fast, best for Taglish), or [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
  on your own computer (`pip install faster-whisper`, needs Python). If Groq fails, Fable
  falls back to local automatically when it is installed.
- **Optional: a free [Pixabay](https://pixabay.com/api/docs/) or Pexels key** in `.env` for
  stock B-roll, turned on with a "B-roll: some" line in your style. Without it, Fable edits
  with your footage only.
- **Optional: an AI coding agent that can run terminal commands** for the refined edits and
  for talking in plain words. Editing uses a lot of usage. Codex blocks internet in its
  sandbox by default, so approve network access when setup or transcription asks.
- About 1 GB of disk space, plus room for your videos. 8 GB of memory is enough: Fable notices a
  small machine and uses the GPU encoder first, and tells you which apps to close when memory is
  tight. 16 GB is comfortable.

Tested on Windows 11 with Claude Code (setup, autopilot edit and render, transcription). A 44 s
vertical draft renders in about 12 s with the AMD encoder on a Ryzen 3 laptop. The
other agents read the same standard files but are not tested yet. The engine is
cross-platform, so macOS and Linux should work, but they are not tested yet either.

## Costs

The software is free. Groq's free tier covers normal use. An agent costs whatever its plan
costs; the autopilot costs nothing. Fable never calls a paid service (ElevenLabs, Kie.ai, or
others) without asking.

## How each agent finds it

The whole editor is one skill, `.agents/skills/fable/SKILL.md`, in the shared Agent Skills
folder that Codex, Cursor, Antigravity, Gemini CLI, GitHub Copilot, Windsurf, and OpenCode
read. Claude Code reads skills only from `.claude/skills/`, so a short copy there points to
the same file. `AGENTS.md`, which `CLAUDE.md` imports, tells every agent to use the skill.
Edit only `.agents/skills/fable/SKILL.md`; if you change its description, copy the new one
into `.claude/skills/fable/SKILL.md` too.

## Not included

- An exported CapCut project. You get the MP4 plus the editable HyperFrames project in
  `fable/video-projects/<name>`; open it in HyperFrames Studio with `npx hyperframes preview`.
- Stock music or footage. Bring your own into `my-sounds` and `inbox`.
- Posting. It never uploads your videos anywhere.

## Folders

```
fable/
  .agents/skills/    the fable skill: how your agent runs the editor
  .claude/skills/    pointer to that skill for Claude Code
  AGENTS.md          tells every agent to use the skill (CLAUDE.md imports it)
  setup.mjs          one-time setup (safe to re-run)
  fable.mjs          the autopilot: edit, rebuild, final, watch, status
  tools/             free transcription
  inbox/             your raw videos
  outbox/            drafts, finals, and notes
  my-style.md        your style (created at setup, stays private)
  my-rules.md        rules learned from your notes (stays private)
  my-sounds/         your music and sound effects
  fable/             the engine: skills, scripts, style library, and your projects
```

Your footage, renders, style, rules, and keys are in `.gitignore`. Nothing is uploaded except
what you opted into (Groq transcription, stock B-roll), and each notes file says which.

## Credits

The engine in `fable/` began as a fork of [Herk Edit Kit](https://github.com/nateherkai/herk-edit-kit)
by Nate Herk (MIT), built on [HyperFrames](https://github.com/heygen-com/hyperframes) and
[GSAP](https://gsap.com/). Fable removed its brand assets, example projects, and paid-service
scripts (the remaining skills still mention paid services as options; none is called without
asking), and added free transcription and the autopilot. Parts of the engine are under the kit's
own pipeline-use permission, kept in `fable/licenses/`. See `fable/README.md`. Fable is not affiliated with Nate Herk, HeyGen, or any of the AI agent makers.

## License

MIT. See [LICENSE](LICENSE).
