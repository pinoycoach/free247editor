# Using Fable on a cloud machine

For an agent working from a fresh clone. The owner edits on a Windows laptop; **nobody has tested this
on a cloud machine yet**, so expect small fixes and report what you find.

## Setup

1. Install Node 22+, Git, FFmpeg **7 or newer** (`fable.mjs` uses `-/filter_complex`, which FFmpeg 6
   rejects) and Python 3 available as `python`.
2. `pip install pillow numpy opencv-python-headless`. Add `faster-whisper` only if there is no Groq key.
3. For emoji in captions, install Noto Color Emoji.
4. `node setup.mjs`
5. `cp .env.example .env` and add your own keys. Never print, commit or ask for a key in chat.
6. `npm test`

## Read in this order

1. `AGENTS.md`
2. `.agents/skills/fable/SKILL.md`: the editor. Follow it for everything.
3. `.agents/skills/lip-sync/SKILL.md`: when the mouth must match a song or a voice.
4. `.agents/skills/vox-explainer/SKILL.md`: narrated paper-collage explainers.
5. `recipes/README.md`: formats that worked, with their scripts.

## What is not in the clone

Footage, drafts, keys, sounds, past projects and the owner's `my-style.md` and `my-rules.md`. Ask the
owner for the style and rules; do not invent them. Paths under `fable/video-projects/` named in
the skills exist only on the laptop unless they are also in `recipes/`.

## Rules

- **This repo is public.** Commit no footage, keys, names, client work or Drive links.
- Work on a branch and open a PR. Only the owner merges to `main`.
- Do not change FFmpeg options to suit an older version: update FFmpeg. The laptop runs version 9.
- Ask before anything paid, posted, sent or deleted. Each needs its own yes.
- Show drafts as `<slug>-v1.mp4`, and say what you checked and what you did not.
- Leave out `claude/epic-sagan-bjx1gh`: it breaks editing on the laptop.
