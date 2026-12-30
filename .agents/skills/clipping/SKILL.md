---
name: clipping
description: Cut one moment out of a podcast or interview (a 16:9 video) as a plain vertical clip. Use when the user says "clip this", "cut this moment", gives a start and end time in an episode, or is working on a clipping campaign. Fills the 9:16 frame with the speaker, puts a hook on screen for the first seconds while captions keep running, burns clean phrase or word captions, keeps the original sound, speed and frame rate, and saves a 6-frame contact sheet with every render. Not for the user's own recordings: those go through the fable skill.
---

# Clipping

One command, one clip, a draft in `outbox/`:

    python tools/clip.py <video> --start 18:20 --end 18:52.43 --hook "Line one / line two" --preset podcast-clip

`--preset podcast-clip` means: English transcript, face crop, phrase captions, hook for 2.5 s. A flag
typed with it still wins (`--captions word`, `--crop center`, `--crop 836`). Everything else is in the
header of `tools/clip.py`.

## Before

- The laptop disk is nearly full. Never download a whole episode: copy only the section, a few
  seconds wider than the moment, then give times inside that section.

      ffmpeg -ss <start - 5> -i "<link>" -t <length + 10> -c copy section.mp4

- Transcribe the section first (`node tools/transcribe.mjs section.mp4 --language en`, no name hint)
  and read the words. Pick the start and end from them: start on the first word of the thought, end
  after its last word, in a pause. The clip tool reads `section.json` beside the video.
- The hook is the user's to approve. Write it from words said in the clip, two short lines at most.

## What it does

- **Crop.** `face` finds the camera cuts, and in each shot holds one fixed 9:16 window on the biggest
  face. No face in a shot: the center. It never pans or zooms.
- **Hook.** At the top (y 270) only when it clears the face there, otherwise on the chest. Never above
  250: the app bar covers it. Captions keep running under it.
- **Captions.** `phrase`: up to 2 big lines of 26 characters, the spoken word in yellow, split at sentence ends and pauses. `word`:
  short lines with the spoken word in yellow. White with a dark outline, no boxes. They stop at the
  last full sentence in the clip.
- **Sound.** The original, lightly levelled and turned up; it lands near -10 LUFS (the user found -14 and -11 too soft). No music, no effects.

## Check before showing it

"Tested" means: ffprobe (1080x1920, the source's frame rate, sound as long as the picture) and the
contact sheet opened and looked at. On the sheet: the speaker is in frame in every shot, nothing sits
on a face, the captions match what is said. Then say what you could not check: you cannot hear the
ending, so ask the user to listen to the last second.

## Known limits

- Two people in one shot: it holds on the bigger face, which is not always the one talking. Give the
  left edge yourself with `--crop <x>` (one value for the whole clip).
- A camera that moves inside a shot is not followed.
- Whisper sometimes puts a word a second early or late. Read the caption lines on the sheet.
