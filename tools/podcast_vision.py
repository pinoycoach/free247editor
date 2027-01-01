"""Shot cuts and faces for Fable podcast clips. Local OpenCV + FFmpeg only.

    python tools/podcast_vision.py <video> <out.json> <ranges.json>

ranges.json is [{ "start": 12.0, "end": 40.5 }, ...] in media seconds.
Only those spans are decoded. Cuts are reported on the first frame of the new shot,
using that frame's timestamp. Face boxes are fractions of the frame, 0..1.
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL = str(ROOT / "fable" / "models" / "face_detection_yunet_2023mar.onnx")
FACE_FPS = 5.0
CUT_DIFF = 12.0
MIN_SHOT = 0.45


def probe(src):
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height,r_frame_rate,avg_frame_rate,start_time", "-of", "json", src],
        text=True,
    )
    st = json.loads(raw)["streams"][0]
    rate = st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1"
    if rate in ("0/0", "0/1"):
        rate = st.get("r_frame_rate") or "30/1"
    num, den = rate.split("/")
    fps = float(num) / float(den or 1) or 30.0
    return int(st["width"]), int(st["height"]), fps, float(st.get("start_time") or 0)


def scaled_size(width, height, iw=640):
    ih = max(2, int(round(height * iw / width / 2) * 2))
    return iw, ih


def frame_times(src, start, end, origin):
    """Media timestamps of frames that belong to [start, end)."""
    abs_start = origin + start
    abs_end = origin + end
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-read_intervals", f"{abs_start:.3f}%{abs_end:.3f}",
         "-show_entries", "frame=pts_time", "-of", "csv=p=0", src],
        text=True,
    )
    times = []
    for line in raw.splitlines():
        line = line.strip().rstrip(",")
        if not line or line == "N/A":
            continue
        t = float(line) - origin
        if start - 0.02 <= t < end - 0.001:
            times.append(t)
    return times


def decode_frames(src, start, end, iw, ih, origin):
    # Accurate seek: -ss after -i, timestamps relative to the container origin.
    # Input seek: keyframe jump, then decode only this span. accurate_seek is default.
    cmd = [
        "ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-i", src, "-t", f"{max(0.04, end - start):.3f}",
        "-vf", f"scale={iw}:{ih}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    frame_bytes = iw * ih * 3
    frames = []
    while True:
        buf = proc.stdout.read(frame_bytes)
        if not buf or len(buf) < frame_bytes:
            break
        frames.append(np.frombuffer(buf, dtype=np.uint8).reshape((ih, iw, 3)).copy())
    proc.stdout.close()
    proc.wait()
    return frames


def cuts_from_diffs(times, diffs, long_diffs=None):
    """A cut is a local peak well above the motion of the surrounding shot.
    Consecutive frames of a 60 fps source move less than 8 fps samples, so the
    threshold is relative to the nearby diffs as well as an absolute floor."""
    cuts = []
    last = times[0] if times else 0.0
    n = len(diffs)
    for i, diff in enumerate(diffs):
        lo, hi = max(0, i - 2), min(n, i + 3)
        if diff < max(diffs[lo:hi]):
            continue
        neigh = [diffs[j] for j in range(max(0, i - 12), min(n, i + 13)) if abs(j - i) > 2]
        baseline = float(np.median(neigh)) if neigh else 0.0
        t = times[i + 1]
        if diff >= CUT_DIFF and diff >= max(CUT_DIFF, baseline * 2.4) and t - last >= MIN_SHOT:
            cuts.append(round(t, 3))
            last = t
    # Dissolves and re-encoded cuts can spread across several frames, so consecutive
    # diffs stay modest. A jump against the frame 0.3 s earlier still marks the change.
    if long_diffs:
        armed = False
        for i, long_diff in enumerate(long_diffs):
            t = times[i]
            if 0 <= long_diff < 18:
                armed = True
            elif armed and long_diff >= 48 and t - last >= MIN_SHOT:
                cuts.append(round(t, 3))
                last = t
                armed = False
        cuts = sorted(set(cuts))
    return cuts


def face_row(f, iw, ih):
    x, y, w, h = [float(v) for v in f[:4]]
    cx = (x + w / 2) / iw
    mouth = 0.0
    if len(f) >= 14:
        mouth = abs(float(f[12]) - float(f[10])) / max(w, 1.0)
    return {
        "cx": round(cx, 4),
        "cy": round((y + h / 2) / ih, 4),
        "w": round(w / iw, 4),
        "h": round(h / ih, 4),
        "top": round(y / ih, 4),
        "chin": round((y + h) / ih, 4),
        "mouth": round(mouth, 4),
        "score": round(float(f[14]), 3),
    }


def main():
    src, out_path, ranges_path = sys.argv[1], sys.argv[2], sys.argv[3]
    ranges = json.loads(Path(ranges_path).read_text(encoding="utf8"))
    width, height, fps, origin = probe(src)
    iw, ih = scaled_size(width, height)
    det = cv2.FaceDetectorYN.create(MODEL, "", (iw, ih), 0.6, 0.3, 50)
    result = {"source": [width, height], "fps": fps, "origin": origin, "ranges": []}

    for span in ranges:
        start, end = float(span["start"]), float(span["end"])
        frames = decode_frames(src, start, end, iw, ih, origin)
        times = frame_times(src, start, end, origin)
        n = min(len(frames), len(times)) if times else len(frames)
        if not times or abs(len(times) - len(frames)) > 2:
            # Timestamp list and decoded frames disagree: fall back to constant frame spacing
            # from the requested start, still one sample per decoded frame.
            times = [start + i / max(fps, 1.0) for i in range(len(frames))]
            n = len(frames)
        frames, times = frames[:n], times[:n]
        diffs = []
        long_diffs = []
        grays = []
        prev_gray = None
        samples = []
        next_face = start
        lookback = max(2, int(round(fps * 0.30)))
        for frame, t in zip(frames, times):
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            if prev_gray is not None:
                diffs.append(float(np.mean(cv2.absdiff(gray, prev_gray))))
            if len(grays) >= lookback:
                long_diffs.append(float(np.mean(cv2.absdiff(gray, grays[-lookback]))))
            else:
                long_diffs.append(-1.0)
            grays.append(gray)
            prev_gray = gray
            if t + 1e-3 >= next_face:
                _, faces = det.detect(frame)
                found = []
                if faces is not None:
                    for f in faces:
                        row = face_row(f, iw, ih)
                        if 0.06 <= row["cx"] <= 0.94 and row["w"] >= 0.03:
                            found.append(row)
                    found.sort(key=lambda f: f["cx"])
                samples.append({"t": round(t, 3), "faces": found})
                next_face = t + 1.0 / FACE_FPS
        cut_times = cuts_from_diffs(times, diffs, long_diffs) if times else []
        edges = [round(start, 3), *cut_times, round(end, 3)]
        shots = []
        for a, b in zip(edges, edges[1:]):
            if b - a >= 0.04:
                shots.append({"start": a, "end": b})
        if not shots:
            shots = [{"start": round(start, 3), "end": round(end, 3)}]
        result["ranges"].append({
            "start": round(start, 3), "end": round(end, 3),
            "cuts": cut_times, "shots": shots, "samples": samples,
        })

    Path(out_path).write_text(json.dumps(result), encoding="utf8")
    print(f"podcast vision: {len(result['ranges'])} range(s), {sum(len(r['shots']) for r in result['ranges'])} shot(s)")


if __name__ == "__main__":
    main()
