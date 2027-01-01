---
name: split-screen
description: Make a split-screen reel where a person on the bottom half says a short hook, then listens and nods while a video plays on the top half, with captions on the seam. Use when the user says "split screen", "presenter on the bottom", "me on the bottom, the video on top", "reaction reel", "hook then the reading", or hands over a hook clip plus any video (a reading, a product launch, a finished reel) to sit above it. Builds with tools/split.py and checks the result before showing it.
---

# Split-screen reel

Bottom half: a person says the hook (about 3 seconds), then a silent listening clip of the same
person loops while the top half plays. Top half: any video with its own sound. Captions sit on
the seam. Optionally the top video takes the full screen at the end (an end card).

Part of Fable: read `.agents/skills/fable/SKILL.md` for the house rules (outbox, never post,
paid calls need a yes). Run everything from the repo root. The build itself is free and local.

## What to collect

- **Hook clip**: the person saying the hook. The user's own phone video is the first choice; it
  is free and needs no label. An AI presenter clip is the fallback (paid, ask first) and needs
  `--ai-label`.
- **Listening clip** (optional, reusable): about 8 seconds of the same person, same framing,
  mouth closed, small nods. It plays forward then backward, so any movement that looks wrong in
  reverse (walking, drinking, hands) must stay out of it. Without it the hook's last frame is held.
- **Top video**: anything. A 9:16 video is cropped to its upper part (`--top-y` picks where); a
  wide video is cropped to its centre.

## Steps

1. Transcribe the hook clip (`node tools/transcribe.mjs <clip> --language en`) and read the word
   times. Pick `--hook-in` and `--hook-out` at real silence, never inside a word. AI clips often
   garble the first words; cut those off rather than keep them.
2. If the top video's sound repeats the hook (a finished reel that opens with the same line),
   set `--resume` to the top-video time where the next sentence starts, so the line is not said
   twice. Otherwise leave it at 0.
3. Write the seam captions: one file on the hook's clock (`0.00-1.74  *Yang Wood* in love.`,
   stars make words yellow) and, for the top video, its own caption file on its own clock. The
   tool shifts and trims them.
4. Build:
   ```
   python tools/split.py --top <video> --hook <clip> --hook-in A --hook-out B \
     --listen <clip> --listen-in C --listen-out D --resume R --end-at E --top-y 170 \
     --hook-caps hook.captions.txt --top-caps reel.captions.txt [--ai-label] --out <draft>.mp4
   ```
   `--end-at` is the top-video time where it takes the full screen; leave it out to stay split.
5. Check before showing: ffprobe (1080x1920, picture and sound the same length), loudness
   (peak under -1 dBFS; the hook is set to -14 LUFS, the top video keeps its own level, so a quiet or loud top video needs levelling first), a transcript of the finished file (no line said twice,
   none dropped), and frames at the hook, the hand-over, mid-reel and the end. Lay out every
   frame for half a second around the hand-over: the top must cut once, with no flash.

## The AI presenter (paid, ask first)

The house presenter is one AI-made picture, kept with her calm listening clip in
`fable/video-projects/presenter/` (`presenter.jpg`, `listen-calm.mp4`; private, never committed).
The same picture makes every clip, so she is the same person in every reel.

1. Upload `presenter.jpg` to get a public https link (fal's file upload works; the link lasts
   about an hour). Say so first: it sends the picture to an outside service.
2. Show the cost and wait for a yes: $0.035 a second at 768 pixels, 5 seconds minimum, so about
   $0.18 a hook. Failed or refused requests are not billed.
3. One line per clip, two jobs at a time at most:
   `python tools/presenter_hook.py <out.mp4> "<line>" <picture link> [seconds]`
   A line that runs close to 5 seconds needs 6: the last word gets clipped otherwise.
4. Transcribe every clip. Use it only if it says the line word for word.
5. Build with `--ai-label` and `--listen fable/video-projects/presenter/listen-calm.mp4`.

When the top video is a finished narrated reel, the hook is the narration's first sentence and
`--resume` is where its second sentence starts. `fable/video-projects/love-mastery-reels/build_split.py`
does this for a whole set from each reel's transcript, and refuses to build if the hook's words
differ from the reel's opening.

## Post captions

When the reels are approved, write one post caption per reel in the user's voice (load the
`napoleon-voice` skill): open on a different line from the reel's own hook, use only what the
narration says, no invented stories, no em dashes, then the call to action and hashtags. Save
them as one file next to the reels in the outbox. For PillarMind: free, your own chart, birth
date, time and city, "It does not predict events".

## Lessons (Love Mastery reels, 2027-01-01)

- If `--resume` lands just after a shot change in the top video, the new shot flashes and jumps
  back. The tool stretches the top's own lead-in across the hook to avoid it; still look.
- A captioned reel on top already has captions burned into its lower half. The crop hides them
  only when `--top-y` keeps the crop above them.
- Two voices (the hook speaker, then a different narrator) read as a host introducing a piece.
  Say so to the user; the ears decide.
- Nodding through a whole reel reads as too much (user note, 2027-01-01). Use the stillest part
  of the listening clip and slow it to half speed before passing it in:
  `ffmpeg -ss <start> -i listen.mp4 -vf "setpts=2*PTS,minterpolate=fps=30:mi_mode=mci" -an calm.mp4`
