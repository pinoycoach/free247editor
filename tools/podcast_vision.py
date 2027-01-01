"""Shot cuts and faces for Fable podcast clips. Local OpenCV + FFmpeg only.

    python tools/podcast_vision.py <video> <out.json> <ranges.json>

ranges.json is [{ "start": 12.0, "end": 40.5 }, ...]. Only those spans are decoded.
Each range returns camera cuts and face samples (YuNet, same model as track_face.py).
Face boxes are fractions of the frame, 0..1.
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL = str(ROOT / "fable" / "models" / "face_detection_yunet_2023mar.onnx")
SAMPLE_FPS = 8.0
FACE_EVERY = 2  # faces at 4 fps
CUT_DIFF = 28.0
MIN_SHOT = 0.80


def probe(src):
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height,r_frame_rate", "-of", "json", src],
        text=True,
    )
    st = json.loads(raw)["streams"][0]
    num, den = (st.get("r_frame_rate") or "30/1").split("/")
    fps = float(num) / float(den or 1)
    return int(st["width"]), int(st["height"]), fps


def scaled_size(width, height, iw=640):
    ih = max(2, int(round(height * iw / width / 2) * 2))
    return iw, ih


def decode_range(src, start, end, iw, ih):
    cmd = [
        "ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", src,
        "-vf", f"fps={SAMPLE_FPS},scale={iw}:{ih}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return proc


def cuts_from_frames(times, diffs, corrs=None):
    """A cut is a local peak in frame difference. Same-set podcast cameras often keep a
    similar histogram, so correlation alone misses the cut; motion inside a shot rarely
    peaks as hard as a camera change."""
    cuts = []
    last = times[0] if times else 0.0
    n = len(diffs)
    for i, (t, diff) in enumerate(zip(times[1:], diffs)):
        prev = diffs[i - 1] if i else 0.0
        nxt = diffs[i + 1] if i + 1 < n else 0.0
        peak = diff >= prev and diff >= nxt
        if peak and diff >= CUT_DIFF and t - last >= MIN_SHOT:
            cuts.append(round(t, 3))
            last = t
    return cuts


def main():
    src, out_path, ranges_path = sys.argv[1], sys.argv[2], sys.argv[3]
    ranges = json.loads(Path(ranges_path).read_text(encoding="utf8"))
    width, height, fps = probe(src)
    iw, ih = scaled_size(width, height)
    det = cv2.FaceDetectorYN.create(MODEL, "", (iw, ih), 0.6, 0.3, 50)
    result = {"source": [width, height], "fps": fps, "sample_fps": SAMPLE_FPS, "ranges": []}

    for span in ranges:
        start, end = float(span["start"]), float(span["end"])
        proc = decode_range(src, start, end, iw, ih)
        frame_bytes = iw * ih * 3
        samples, times, diffs, corrs = [], [], [], []
        prev_gray = None
        i = 0
        while True:
            buf = proc.stdout.read(frame_bytes)
            if not buf or len(buf) < frame_bytes:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape((ih, iw, 3))
            t = start + i / SAMPLE_FPS
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            if prev_gray is not None:
                diff = float(np.mean(cv2.absdiff(gray, prev_gray)))
                hist_a = cv2.calcHist([prev_gray], [0], None, [32], [0, 256])
                hist_b = cv2.calcHist([gray], [0], None, [32], [0, 256])
                cv2.normalize(hist_a, hist_a)
                cv2.normalize(hist_b, hist_b)
                corr = float(cv2.compareHist(hist_a, hist_b, cv2.HISTCMP_CORREL))
                times.append(t)
                diffs.append(diff)
                corrs.append(corr)
            prev_gray = gray
            if i % FACE_EVERY == 0:
                _, faces = det.detect(frame)
                found = []
                if faces is not None:
                    for f in faces:
                        x, y, w, h = [float(v) for v in f[:4]]
                        cx = (x + w / 2) / iw
                        if cx < 0.06 or cx > 0.94:
                            continue
                        found.append({
                            "cx": round(cx, 4),
                            "cy": round((y + h / 2) / ih, 4),
                            "w": round(w / iw, 4),
                            "h": round(h / ih, 4),
                            "top": round(y / ih, 4),
                            "chin": round((y + h) / ih, 4),
                            "score": round(float(f[14]), 3),
                        })
                    found.sort(key=lambda f: f["cx"])
                samples.append({"t": round(t, 3), "faces": found})
            i += 1
        proc.stdout.close()
        proc.wait()
        if not times:
            times = [start]
        cut_times = cuts_from_frames([start] + times, diffs)
        edges = [round(start, 3), *cut_times, round(end, 3)]
        # Drop a trailing edge that landed on the range end twice.
        shots = []
        for a, b in zip(edges, edges[1:]):
            if b - a >= 0.08:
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
