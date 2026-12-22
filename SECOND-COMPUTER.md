# Editing on a second computer

For when the main computer is slow or full: a second computer on the same network does the edit, and
the draft comes back here. Tested with a Windows 11 laptop and a 2016 laptop running Zorin OS 18
(Ubuntu based, 4 threads, 12 GB): a 79 s clip takes 4 to 5 minutes, longer when
something else is rendering there.

## Use it

"Edit this on the <name>" means, from the repo root here:

```
node tools/remote.mjs <host> edit "<video>"
```

`<host>` is the computer's name in `~/.ssh/config`. The script copies the video (and the script or
caption file beside it) over, runs Fable there, and brings every new outbox file back to the "Save to"
folder in `my-rules.md`, or to `outbox/`. Each copy is checked. A different video with the same name
stops it; nothing is overwritten. Run it in the background.

Then follow the Fable skill as usual. Paths in the log and notes that start with that computer's home
folder are files over there. Fetch the review sheets (and `check-moments.jpg`, when the check lists
something to look at) before judging the draft:

```
scp "<host>:projects/free247editor/fable/video-projects/<slug>/assets/review-*.png" <folder>
scp "<host>:projects/free247editor/fable/video-projects/<slug>/assets/check-moments.jpg" <folder>
```

For the owner's notes, change `edit.json` and rebuild. Do not run `edit` again: that starts a new
project (`<slug>-2`) and leaves an extra draft in the outbox.

```
scp "<host>:projects/free247editor/fable/video-projects/<slug>/edit.json" <folder>
scp "<folder>/edit.json" "<host>:projects/free247editor/fable/video-projects/<slug>/edit.json"
node tools/remote.mjs <host> rebuild <slug>
```

On approval: `node tools/remote.mjs <host> final <slug>`.

After Fable changes on `main`, update the second computer too, when nothing is rendering there:
`ssh <host> "cd ~/projects/free247editor && git pull --ff-only"`.

If it stops while copying back, the draft is still in the second computer's `outbox/`.

## Set it up once

The owner types every password. Never ask for one in chat, and never print a key.

1. On the second computer: `sudo apt update && sudo apt install -y openssh-server git python3-pip python3-venv python-is-python3`.
   Turn off sleep on mains power.
2. Here: make a key with `ssh-keygen -t ed25519`, add its `.pub` line to `~/.ssh/authorized_keys`
   there, and add a `Host` entry (HostName, User, IdentityFile) to `~/.ssh/config`. Check with
   `ssh -o BatchMode=yes <host> "echo ok"`.
3. There: Node 22+ and FFmpeg 7+ on the PATH. Ubuntu's FFmpeg is too old, so unpack the official
   Node build and a static FFmpeg build in `~/.local/opt`, check their checksums, and link `node`,
   `npm`, `npx`, `ffmpeg` and `ffprobe` into `~/.local/bin`.
4. There: Python packages in their own folder, because Ubuntu blocks `pip install` into its own Python:

   ```
   python3 -m venv ~/.local/opt/fable-py
   ~/.local/opt/fable-py/bin/pip install pillow numpy opencv-python-headless
   printf '#!/bin/sh\nexec "$HOME/.local/opt/fable-py/bin/python" "$@"\n' > ~/.local/bin/python
   chmod +x ~/.local/bin/python
   ```

5. There: clone this repo to `~/projects/free247editor` (the script expects that path), then
   `node setup.mjs` and `npm test`.
6. From here, with `scp`: `my-style.md`, `my-rules.md` and `.env`. Then `chmod 600 .env` there.
7. There: change "Save to" in `my-rules.md` to that computer's own `outbox` folder, as a full path.
   Do not copy the main computer's `my-rules.md` over it later without changing that line again.

## When something fails

| What you see | Why, and the fix |
| --- | --- |
| `Bad owner or permissions` on `.ssh/config` (Windows) | Too many accounts can read it: `icacls <file> /inheritance:r /grant:r <user>:F SYSTEM:F Administrators:F`, for the key file too. |
| `node: command not found` over SSH | SSH commands skip `~/.bashrc`. The script sets the PATH; by hand, start with `export PATH=$HOME/.local/bin:$PATH`. |
| A folder named `G:\...` appears in the repo there | "Save to" is still the Windows path. See step 7. |
| `face tracking skipped` | The Python packages are missing. See step 4. |
| `unable to locate package python-3-pip` | It is `python3-pip`. |
