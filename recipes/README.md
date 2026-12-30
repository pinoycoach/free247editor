# Recipes

Hand-built edits that worked, kept as examples. To reuse one, copy its folder to
`fable/video-projects/<slug>/` (the scripts find `.env` and `inbox/` from there), then change the
words, times and file names at the top. The numbers belong to the original clip: measure yours.

They were written on Windows with an AMD encoder. Elsewhere, change `C:/Windows/Fonts/...` to a font
you have and `h264_amf` (with its `-quality`, `-rc`, `-qp_*` options) to `libx264 -crf 20`. Source
footage, photos, music and card art are not in this repo.

Rules for all of them: small "AI-generated" tag on AI footage, no paid call without a yes to its
cost, no real person's face swapped or animated, and nothing is posted by the editor.

## benta-serye: a selling skit

`build.mjs`, `cards.py`. Stop the scroll, loop, sell. For a finished clip that already has captions,
so do not run `edit` on it.

1. Cold open, about 1 s: the product in use, title in the caption slot.
2. The skit as recorded, with a slow push-in on the punchline.
3. A sell card held about 2 s on the same shot as the cold open, so the loop is seamless.

Ask for the product name, price and call to action first.

## meme-stitch: a news clip plus a meme

`build.py`, then `build2.py` for the short cut, then `node fable.mjs caption`.

- The point lives in the captions: Taglish, commentary, emojis.
- Find the meme's human shots with ffmpeg `select='gt(scene,0.25)'`, check the borderline frames, and
  lay slow zooms of a pet photo (wide, face, paw) over them.
- The speaker is on screen for at most 4 s, on the line that says the thing. Their full speech runs
  under the meme; the meme's music sits at about 0.22, silent while the speaker is on screen.
- A 16:9 clip goes vertical over a blurred fill, captions in the top band.
- The AI tag goes on AI shots only. News and meme footage may be muted or flagged: say so once.

## block-character: a made-up block figure in place of a person

`plate.py`, `card.py`, `build.py`. Free 3D figure, no AI video. Static camera only.

1. `plate.py <video> <out folder>` makes the empty background. The crop rows are hard-coded.
2. Read the moves off a 4 fps contact sheet into table `K` in `build.py`.
3. Set the colours and the `HEAD` and `TORSO` blocks.
4. The sound's level per frame drives the mouth and the shaking (`assets/l23.wav`).
5. `card.py <font.ttf> <out.png>` makes the caption card.
6. `python build.py --sheet out.png 0 1 2.5` for test poses, then `python build.py out.mp4`.

## kapi: a talking mascot explainer

`vo.txt` (script), `tts.py` (voice), `build.py` (Pillow frames piped to FFmpeg).

- Needs `assets/kapi.png` and `assets/Inter.ttf`.
- Voice: Gemini TTS, Leda, then `asetrate=24000*1.08`. It reads the style prompt aloud first: trim it.
- The mouth follows the voice; words pop on word times from `tools/transcribe.mjs`. Transcribe in two
  halves and without a long prompt.
- Keep the fact-checked wording and the "Illustrations made with AI." tag. Do not redraw the mascot.

## explainer-voice: narration for card explainers

`lines.py` (example script), `tts.py`, `split.py`. Gemini TTS, voice Charon, one request per chapter.

1. `python tts.py` writes `assets3/vo_<n>.wav`.
2. Transcribe each with `node tools/transcribe.mjs` to `assets3/vo_<n>.json`.
3. `python split.py` cuts them into one file per line.

Level every line to the same LUFS, then use one fixed gain; `loudnorm` pumps. To change text in a
finished video, patch between the fully empty frames or it flashes over the next screen.

## talking-head-slides: an AI talking head with slides

`build.py`, `replan.mjs`, `set.mjs`. Strongest line first, burned captions cropped out, slides over
any line where the face is only a still picture.

- Measure mouth movement against the voice on every on-screen line before the first draft.
- Transcribe long takes with `--chunk 100`; one piece lost the words after 4 minutes.
- Order: `build.py`, the autopilot with a script, then `replan.mjs` if needed, `set.mjs`, rebuild.

## clipping: one moment from a podcast as a vertical clip

Not a recipe folder: `tools/clip.py` and the `clipping` skill (`.agents/skills/clipping/SKILL.md`).
Speaker fills the 9:16 frame, hook plus captions, original sound, a contact sheet with every render.

## Voices

| Use | Voice | Cost |
| --- | --- | --- |
| Taglish explainer, first choice | ElevenLabs "Kalma - Calm & Deep" (`pdyi3luhbIqZo983cuhK`, `eleven_v4`, language `fil`), tags `[confident] [projecting voice] [engaging explainer narration]` | Paid: show the cost first |
| English collage | See the `vox-explainer` skill | Paid: show the cost first |
| Mascot | Gemini TTS, Leda | Free tier when last used |
| Serious explainer | Gemini TTS, Charon | Free tier when last used |
| No credits | edge-tts `fil-PH-AngeloNeural`, rate +12% | Free |

edge-tts spells out short English: write "app" as "ap", "SEC" as "Ess Ee See", "AI" as "Ey Ay". Check
every take against a transcript, and finish near -14 LUFS.

## Lessons

- AI clips can be half a second late on one line and fine elsewhere. Check every spoken word against
  the frames. For music, use the `lip-sync` skill first.
- Never transcribe with a name hint on clips that open with speech: it can make Whisper skip some.
- On a small machine, never read one input twice in one ffmpeg graph; render frame by frame.
