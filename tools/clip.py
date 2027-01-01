"""One podcast moment from a 16:9 video as a plain 9:16 clip: the speaker fills the frame, a hook
sits on screen for the first seconds while captions keep running, sound about -9.5 LUFS, original
speed and frame rate. A 6-frame contact sheet is saved beside every render.

    python tools/clip.py <video> --start 18:20 --end 18:52.43 --hook "Line one / line two" --preset podcast-clip

    --crop center|face|<x>     center (default), face (held on the biggest face, per camera shot), or a left edge in px
    --captions word|phrase     word (default): short lines, the spoken word in yellow. phrase: up to 2 lines of 26 characters, the spoken word in yellow
    --preset podcast-clip      English, face crop, phrase captions, hook for 2.5 s
    --words file.json          word times ({words: [{text, start, end}]}); default <video>.json, made with transcribe.mjs
    --out file.mp4             default outbox/<video name>-clip-v<N>.mp4

Needs: pip install pillow opencv-python-headless (opencv only for --crop face)
"""
import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent.parent
BOLD = next((f for f in ("C:/Windows/Fonts/arialbd.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                         "/System/Library/Fonts/Supplemental/Arial Bold.ttf") if Path(f).exists()), None)
PRESETS = {"podcast-clip": dict(crop="face", captions="phrase", language="en", hook_secs=2.5)}
WHITE, YELLOW = (255, 255, 255), (255, 222, 66)
CAPTION_Y, STRIP_H = 1370, 190  # the caption strip: lower third, clear of the bottom 15%


def secs(s):
    return sum(float(p) * 60 ** i for i, p in enumerate(reversed(str(s).split(":"))))


def options(argv):
    p = argparse.ArgumentParser()
    p.add_argument("video")
    p.add_argument("--start", required=True)
    p.add_argument("--end", required=True)
    p.add_argument("--hook", default="")
    p.add_argument("--hook-secs", type=float, default=2.0)
    p.add_argument("--crop", default="center")
    p.add_argument("--captions", default="word", choices=["word", "phrase"])
    p.add_argument("--language", default="")
    p.add_argument("--preset", choices=list(PRESETS))
    p.add_argument("--words")
    p.add_argument("--out")
    a = p.parse_args(argv)
    if a.preset:  # the preset only changes defaults: a flag typed with it still wins
        p.set_defaults(**PRESETS[a.preset])
        a = p.parse_args(argv)
    return a


def phrases(words, max_chars=32, max_lines=2):
    """words [{text, start, end}] -> [{lines, words: [[text, start], ...], start, end}], split at
    sentence ends, at pauses, and when the lines are full."""
    out, cur = [], None
    for w in words:
        text = w["text"].strip()
        if not text:
            continue
        if cur and (w["start"] - cur["end"] > 0.6 or cur["lines"][-1][-1] in ".?!"):
            cur = None
        if cur and len(cur["lines"][-1]) + 1 + len(text) <= max_chars:
            cur["lines"][-1] += " " + text
        elif cur and len(cur["lines"]) < max_lines:
            cur["lines"].append(text)
        else:
            cur = dict(lines=[text], words=[], start=w["start"])
            out.append(cur)
        cur["words"].append([text, w["start"]])
        cur["end"] = w["end"]
    for a, b in zip(out, out[1:] + [None]):  # stay up through short gaps, never into the next phrase
        a["end"] = min(a["end"] + 0.5, b["start"]) if b else a["end"] + 0.5
    return out


def crop_xs(shots, faces, w, h):
    """One 9:16 window per camera shot, held on the median of the biggest face. No face: center."""
    cw = int(h * 9 / 16) // 2 * 2
    out = []
    for a, b in shots:
        xs = [f["cx"] for f in faces if a <= f["t"] < b]
        x = round(median(xs) * w - cw / 2) if xs else (w - cw) // 2
        out.append((b, min(max(x, 0), w - cw)))
    return cw, out


def hook_y(n_lines, face_top):
    """Top of the frame when the hook clears the face there (face_top in output px), else on the chest."""
    return 270 if 270 + 84 * n_lines + 20 <= face_top else (1086 if n_lines > 1 else 1170)


def find_shots(src, start, length):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-t", str(start + length), "-i", src, "-an", "-vf",
                        f"trim=start={start}:duration={length},setpts=PTS-STARTPTS,select='gt(scene,0.3)',showinfo", "-f", "null", "-"],
                       capture_output=True, text=True, check=True)
    edges = [0.0, *[float(t) for t in re.findall(r"pts_time:([\d.]+)", r.stderr)], length]
    return list(zip(edges, edges[1:]))


def find_faces(src, start, length):
    """The biggest face twice a second (same detector as track_face.py). Fractions of the frame."""
    import cv2
    cap = cv2.VideoCapture(src)
    iw = 360
    ih = max(2, round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) * iw / cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
    det = cv2.FaceDetectorYN.create(str(ROOT / "fable" / "models" / "face_detection_yunet_2023mar.onnx"), "", (iw, ih), 0.65, 0.3, 5)
    out = []
    for k in range(int(length * 2)):
        cap.set(cv2.CAP_PROP_POS_MSEC, (start + k / 2) * 1000)
        ok, frame = cap.read()
        if not ok:
            break
        _, faces = det.detect(cv2.resize(frame, (iw, ih), interpolation=cv2.INTER_AREA))
        if faces is not None and len(faces):
            x, y, fw, fh = max(faces, key=lambda r: r[2] * r[3])[:4]
            out.append(dict(t=k / 2, cx=float(x + fw / 2) / iw, top=float(y) / ih, chin=float(y + fh) / ih))
    cap.release()
    return out


def draw(lines, size, lit=None, height=None, stroke=None):
    """Centered white lines with a dark outline on a clear 1080-wide image; word number `lit` in yellow."""
    from PIL import Image, ImageDraw, ImageFont
    stroke = stroke or size // 12  # thicker and the outlines of two words touch
    img = Image.new("RGBA", (1080, height or len(lines) * round(size * 1.2) + 2 * stroke))
    d = ImageDraw.Draw(img)
    while max(d.textlength(line, ImageFont.truetype(BOLD, size)) for line in lines) > 1000:
        size -= 2
    f, n = ImageFont.truetype(BOLD, size), 0
    for i, line in enumerate(lines):
        x = 540 - d.textlength(line, f) / 2
        for word in line.split():
            d.text((x, stroke + i * round(size * 1.2)), word, YELLOW if n == lit else WHITE, f, stroke_width=stroke, stroke_fill=(0, 0, 0))
            x += d.textlength(word + " ", f)
            n += 1
    return img


def load_words(a):
    path = Path(a.words) if a.words else Path(a.video).with_suffix(".json")
    if not path.exists():
        cmd = ["node", str(ROOT / "tools" / "transcribe.mjs"), a.video] + (["--language", a.language] if a.language else [])
        if subprocess.run(cmd).returncode:
            subprocess.run(cmd + ["--local"], check=True)
    return json.load(open(path, encoding="utf8"))["words"]


def main(argv):
    a = options(argv)
    src, start = a.video, secs(a.start)
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height,r_frame_rate", "-of", "csv=p=0", src],
                           capture_output=True, text=True, check=True).stdout.strip().strip(",").split(",")
    w, h, rate = int(probe[0]), int(probe[1]), probe[2]
    fps = int(rate.split("/")[0]) / int(rate.split("/")[1])
    frames = round((secs(a.end) - start) * fps)
    length = frames / fps
    out = Path(a.out) if a.out else next(p for n in range(1, 999) if not (p := ROOT / "outbox" / f"{Path(src).stem}-clip-v{n}.mp4").exists())

    # the crop
    faces = find_faces(src, start, length) if a.crop == "face" else []
    if a.crop == "face":
        cw, xs = crop_xs(find_shots(src, start, length), faces, w, h)
    else:
        cw = int(h * 9 / 16) // 2 * 2
        xs = [(length, int(a.crop) if a.crop.isdigit() else (w - cw) // 2)]
    crop = str(xs[-1][1])
    for until, x in reversed(xs[:-1]):
        crop = f"if(lt(t,{until - 0.01:.3f}),{x},{crop})"
    face_top = min((f["top"] for f in faces if f["t"] < a.hook_secs), default=0) * 1920  # the face while the hook is up
    chin = max((f["chin"] for f in faces), default=0) * 1920
    if chin > CAPTION_Y:
        print(f"CHECK: the chin reaches {chin:.0f} px, the captions start at {CAPTION_Y}")

    # one caption strip per frame
    lines_max = dict(max_chars=26, max_lines=2) if a.captions == "phrase" else dict(max_chars=22, max_lines=1)
    words = [dict(w_, start=w_["start"] - start, end=w_["end"] - start) for w_ in load_words(a) if start - 0.05 <= w_["start"] < start + length]
    ends = [i for i, w_ in enumerate(words) if w_["text"].strip()[-1:] in ".?!"]
    if ends:  # the clip ends on a full thought: no first words of the next sentence
        words = words[:ends[-1] + 1]
    if words:  # a clip that opens mid-sentence still starts with a capital
        t = words[0]["text"].strip()
        words[0]["text"] = t[:1].upper() + t[1:]
    strips = [None] * frames
    for ph in phrases(words, **lines_max):
        times = [t for _, t in ph["words"]]
        states = [(t, times[i + 1] if i + 1 < len(times) else ph["end"], i) for i, t in enumerate(times)]
        for t0, t1, lit in states:
            strip = draw(ph["lines"], 66 if a.captions == "phrase" else 69, lit, STRIP_H).tobytes()
            for n in range(max(0, round(t0 * fps)), min(frames, round(t1 * fps))):
                strips[n] = strip
    blank = bytes(1080 * STRIP_H * 4)

    hook_lines = [s.strip() for s in a.hook.split("/") if s.strip()]
    y = hook_y(len(hook_lines), face_top)
    hook = draw(hook_lines or [" "], 72, stroke=7)

    # trim in the filters: a seek (-ss) into a copied section drops the first 0.7 s of sound
    # shortcut: a whole episode is decoded from its start up to the moment, slow; pull only the section first
    atrim = f"atrim=start={start}:duration={length:.4f},asetpts=PTS-STARTPTS,highpass=f=110,bass=g=-5:f=250,equalizer=f=3000:t=q:w=1:g=4,acompressor=threshold=-18dB:ratio=3:attack=5:release=120"
    # ^ a deep voice measures loud but a phone speaker plays little under 400 Hz: thin the lows, lift the consonants, even it out
    r = subprocess.run(["ffmpeg", "-hide_banner", "-t", str(start + length), "-i", src, "-vn", "-af", f"{atrim},ebur128", "-f", "null", "-"],
                       capture_output=True, text=True, check=True)
    gain = round(-8 - float(re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)[-1]), 1)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        hook.save(f"{tmp}/hook.png")
        p = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-t", str(start + length), "-i", src, "-i", f"{tmp}/hook.png",
             "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"1080x{STRIP_H}", "-r", rate, "-i", "-",
             "-filter_complex",
             f"[0:v]trim=start={start}:duration={length:.4f},setpts=PTS-STARTPTS,crop={cw}:{h}:'{crop}':0,scale=1080:1920:flags=lanczos,setsar=1[v];"
             f"[v][1:v]overlay=0:{y}:enable='lt(n,{round(a.hook_secs * fps)})'[h];[h][2:v]overlay=0:{CAPTION_Y}[o]",
             "-map", "[o]", "-map", "0:a",
             "-af", f"{atrim},volume={gain}dB,aresample=192000,alimiter=limit=0.89:level=0:attack=5:release=80,aresample=48000",
             "-c:a", "aac", "-b:a", "256k", "-c:v", "libx264", "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p",
             "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
             "-movflags", "+faststart", "-t", f"{length:.4f}", str(out)], stdin=subprocess.PIPE)
        for s in strips:
            p.stdin.write(s or blank)
        p.stdin.close()
        assert p.wait() == 0
    sheet = out.with_name(out.stem + "-contact.jpg")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(out), "-vf", f"fps=6/{length:.3f},scale=360:-1,tile=3x2", "-frames:v", "1", str(sheet)], check=True)
    print(f"{out}\n{sheet}\n{frames} frames, {length:.2f} s, gain {gain} dB, crop {xs}, hook at y {y}, faces in {len(faces)} samples")


if __name__ == "__main__":
    main(sys.argv[1:])
