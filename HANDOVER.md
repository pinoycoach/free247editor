# Handover

Where the work stands for any agent picking up Fable on the owner's laptop. On a cloud machine, read
`CLOUD.md` instead. This repo is public: keep names, accounts, client work and private paths out of it.

## Start here

1. Read `AGENTS.md`, then `.agents/skills/fable/SKILL.md`. Follow the skill for everything.
2. Read `my-rules.md` and `my-style.md` (on the laptop only). They win over defaults.
3. Read your memory notes for this folder, if your agent has them.
4. Formats and worked examples: `recipes/README.md`.

Do not run `node setup.mjs` again unless something is broken.

## State of the repo

- Branch `claude/epic-sagan-bjx1gh` (pop-style editor) is NOT merged. Its `fable.mjs` change breaks
  every edit on this laptop (ffmpeg 9), and `tools/pop.py` crashes on text that starts after 0 s.
  Test any cloud branch on this laptop before merging.
- Branch `alignment-and-clips` is from October and conflicts with the newer clips work.
- Merge to `main` only when the user says so.

## The laptop

8 GB RAM that cannot be upgraded, and a disk that is nearly always full. Before any render or
download, check free disk and memory. Use the GPU encoder (default). Retime with ffmpeg `setpts`, not
Python frame pipes. Never read one input twice in one ffmpeg graph (ENOMEM). `node fable.mjs clean`
gives disk back.

A second computer can do the edits: `SECOND-COMPUTER.md`. "Edit this on the asus" means that one; its SSH
name here is `asus`.

## How the user works

- Talks in English, Tagalog or Taglish. Answer plainly, no editing or coding jargon.
- They record; Fable edits. Free and local by default. Anything paid only after an explicit yes each
  time.
- AI-made footage always gets the small "AI-generated" tag. Phone-looking clips can still be AI: ask.
- Before showing a draft of an AI or lip-sync clip, check every spoken word and mouth sound against
  the frames, using the lip-sync skill.
- "Fable makes, Gemini checks": offer `node fable.mjs review <slug>` for selling skits and AI clips
  with burned captions, and before a final. Skip it for family clips.
