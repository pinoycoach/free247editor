---
name: vox-explainer
description: Make a Vox-style explainer short with a paper-collage look, cutout people with white edges, torn-paper labels, red marker lines, maps, year rewinds, a narrator, and a hook that stops the scroll. Use when the user says "make it like Vox", "vox explainer", "add pizzazz", "explain the history of", "pose lesson", "before and after with a story", or wants a photo, AI clip or topic turned into a narrated educational and entertaining reel. Also writes the post caption and the pinned comment with the prompt or how-to.
---

# Vox-style explainer

Turns a clip, a photo pair or a topic into a 30 to 45 second narrated collage. Learned on the
Vogue pose lesson (2026-12-19): the user liked the plain captioned version, then called the
collage with narration "so much better". Start with the collage.

Part of Fable: read `.agents/skills/fable/SKILL.md` for the house rules (Save to, drafts as
`<slug>-vN.mp4`, never post). Run everything from the repo root.

## The shape

| Part | Length | Job |
| --- | --- | --- |
| Hook | 0 to 2 s | An ordinary picture and one plain line ("He was just making coffee.") |
| Reveal | on the first strong beat or shouted word | Flash, bright color, the cutout pops up, one huge word |
| Turn | 3 to 4 s | A line that upsets what people think ("But Madonna didn't invent it.") |
| Story | 15 to 20 s | One idea per scene, a new look every 2 to 4 s |
| Lesson | 8 to 10 s | Numbered steps drawn on the real picture, each one doable today |
| End card | 3 to 4 s | Before and after, and the disclaimer big enough to read |

## Steps

1. **Look first.** Contact sheet of the footage, any speech in it (`node tools/transcribe.mjs`),
   and the beat (`node fable.mjs beats <clip>`). A shouted word or a hit is the reveal. Look in
   Downloads for the full-size original of a small picture before using the small one.
2. **Check the facts.** Search at least two sources. Where the origin is disputed, say so in the
   line itself ("As the story goes"). Keep the links for the hand-over.
3. **Write the narration**, 80 to 95 words, short sentences, one picture per sentence.
4. **Voice.** A paid call, so price it (`estimate_only`), show the cost and the running total, and
   go only if the user has said yes to credits for this job. One take (`generations_count: 1`).
   English: ElevenLabs "Zara" (`jqcCZkN6Knx8BJ5TBdYR`, `eleven_v4`), tags `[confident] [playful,
   punchy explainer narration]`. Taglish: Kalma. No credits: edge-tts. Transcribe the take and
   compare every word, then tighten with `atempo=1.12` into `vo12.wav`.
5. **Cut out the person.** Copy `template/cut.py` to the project, set the rows for the new
   frames, run it, and look at `cuts.jpg` on yellow. Fix holes in necks and eyes, or pick another
   frame. The white edge hides small flaws, not a missing chin.
6. **Build.** Copy `template/build.py` to `fable/video-projects/<slug>/`. Keep the helpers
   (`paper`, `sticker`, `strip`, `put`, `pop`, `jit`, `rays`, `marker`, `tv`, `polaroid`, `sfx`).
   Rewrite `frame()`, `CAPS` and the `sfx()` times. Scene times are narration seconds through
   `V()`, so each thing appears on the word that names it. The music loop points are for that one
   clip: measure the new one and loop whole bars, after any speech.
7. **Stills before the render.** Pass times as the last argument for a sheet in seconds; the full
   render takes about 5 minutes on this laptop. Look for clipped titles, labels over faces, empty
   beats, and things peeking in from the edge early.
8. **Check the render:** `node fable.mjs check <out.mp4>` first: it says when the sound ends
   before the picture, which the file's own length hides (a cloud build lost its sound at 20 s
   and still read 42 s). Then a frame a second, words transcribed from the final mix, loudness
   near -14 to -17 LUFS, peak under -1 dB. Say that nobody has listened to it by ear.

## Look

- Flat paper in cream, yellow, blue, pink or ink; change color when the idea changes.
- Black-and-white cutouts on color. Labels are torn strips, tilted 2 to 8 degrees. Red is only for
  the marker, the numbers and "no".
- Movement in steps (8 poses a second), pops with a little overshoot, a thump on every stamp and
  a whoosh on every scene change. Both are made in code, nothing is downloaded.
- Captions on a black strip at 78% of the height. They repeat the narrator, so leave them out
  where the label already says the same word.

## Post text, always with the video

Write `<slug>-post-text.txt`:

1. **Caption:** the hook line, two lines of story, the steps, one question people can answer, "the
   prompt is in the comments", the disclaimer, up to 5 hashtags.
2. **First comment, to pin:** the pose prompt or how-to, ready to copy. Write it for anyone's own
   photo: "Keep my own face, hair and clothes" and "use your own photo, or one you have
   permission to use". Take out a star's hair, clothes and face.
3. **Optional second comment:** what is disputed, as a question.

## Limits

- Do not put a star's photo in the video or change one: name them in text. Ask before using a
  real person's name or a brand the user did not bring up.
- Everyone shown is an adult. Crop underwear shots at the waist.
- AI footage carries the small tag on every frame, and the end card says "AI-GENERATED. For
  entertainment purposes only."
- A clip's own music may not be licensed. Say so.
- Duet gets a copy only when the user asks: `<campaign>/to-post` plus an `EDITOR_DONE_` note.
