"""Frame checks for podcast QA. Reads rendered pixels, not the crop plan.

  python tools/podcast_qa_frames.py faces <video> <fps>
  python tools/podcast_qa_frames.py offset <source> <output> <expected_src_t> <frame_index> <crop_w>
  python tools/podcast_qa_frames.py sourcefaces <source> <times.json>
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL = str(ROOT / "fable" / "models" / "face_detection_yunet_2023mar.onnx")


def probe_video(path):
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=r_frame_rate,nb_frames,width,height,start_time", "-of", "json", path],
        text=True,
    )
    st = json.loads(raw)["streams"][0]
    num, den = str(st.get("r_frame_rate") or "24/1").split("/")
    fps = float(num) / float(den or 1) or 24.0
    return {
        "fps": fps,
        "frames": int(st.get("nb_frames") or 0),
        "width": int(st["width"]),
        "height": int(st["height"]),
        "origin": float(st.get("start_time") or 0),
    }


def pts_list(path):
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "frame=pts_time", "-of", "csv=p=0", path],
        text=True,
    )
    out = []
    for line in raw.splitlines():
        line = line.strip().rstrip(",")
        if line and line != "N/A":
            out.append(float(line))
    return out


def decode_frame_n(path, n, width, height):
    cmd = [
        "ffmpeg", "-v", "error", "-i", path,
        "-vf", f"select=eq(n\\,{int(n)}),scale={width}:{height}",
        "-frames:v", "1", "-fps_mode", "passthrough",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    raw = subprocess.check_output(cmd)
    if len(raw) < width * height * 3:
        raise RuntimeError(f"no frame {n} in {path}")
    return np.frombuffer(raw[: width * height * 3], dtype=np.uint8).reshape((height, width, 3)).copy()


def decode_span(path, start_n, count, width, height):
    cmd = [
        "ffmpeg", "-v", "error", "-i", path,
        "-vf", f"select=gte(n\\,{int(start_n)}),scale={width}:{height}",
        "-frames:v", str(int(count)), "-fps_mode", "passthrough",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    raw = subprocess.check_output(cmd)
    nbytes = width * height * 3
    frames = []
    for i in range(int(count)):
        chunk = raw[i * nbytes : (i + 1) * nbytes]
        if len(chunk) < nbytes:
            break
        frames.append(np.frombuffer(chunk, dtype=np.uint8).reshape((height, width, 3)).copy())
    return frames


def decode_selected(path, step, width, height):
    cmd = [
        "ffmpeg", "-v", "error", "-i", path,
        "-vf", f"select=not(mod(n\\,{int(step)})),scale={width}:{height}",
        "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    nbytes = width * height * 3
    frames = []
    while True:
        buf = proc.stdout.read(nbytes)
        if not buf or len(buf) < nbytes:
            break
        frames.append(np.frombuffer(buf, dtype=np.uint8).reshape((height, width, 3)).copy())
    proc.stdout.close()
    proc.wait()
    return frames


def detect_faces(det, frame, width, height):
    _, faces = det.detect(frame)
    found = []
    if faces is None:
        return found
    for f in faces:
        x, y, w, h = [float(v) for v in f[:4]]
        if w < 16 or h < 16:
            continue
        found.append({
            "cx": round((x + w / 2) / width, 4),
            "cy": round((y + h / 2) / height, 4),
            "w": round(w / width, 4),
            "h": round(h / height, 4),
            "top": round(y / height, 4),
            "score": round(float(f[14]), 3),
        })
    found.sort(key=lambda f: f["cx"])
    return found


def faces_cmd(video, fps):
    step = 6
    width, height = 540, 960
    det = cv2.FaceDetectorYN.create(MODEL, "", (width, height), 0.55, 0.3, 50)
    frames = decode_selected(video, step, width, height)
    rows = []
    for i, frame in enumerate(frames):
        rows.append({
            "frame": i * step,
            "t": round((i * step) / fps, 3),
            "faces": detect_faces(det, frame, width, height),
        })
    json.dump({"step": step, "samples": rows}, sys.stdout)


def sourcefaces_cmd(source, times_path):
    info = probe_video(source)
    pts = pts_list(source)
    times = json.loads(Path(times_path).read_text(encoding="utf8"))
    width, height = 640, 360
    det = cv2.FaceDetectorYN.create(MODEL, "", (width, height), 0.55, 0.3, 50)
    wanted = []
    for t in times:
        target = info["origin"] + float(t)
        idx = min(range(len(pts)), key=lambda i: abs(pts[i] - target)) if pts else 0
        wanted.append((float(t), idx))
    # Decode contiguous runs once. A select=eq per sample would re-read the file.
    frames_by_idx = {}
    if wanted:
        indices = sorted({idx for _, idx in wanted})
        run_start = indices[0]
        prev = indices[0]
        runs = []
        for idx in indices[1:]:
            if idx == prev + 1:
                prev = idx
                continue
            runs.append((run_start, prev))
            run_start = prev = idx
        runs.append((run_start, prev))
        for a, b in runs:
            decoded = decode_span(source, a, b - a + 1, width, height)
            for offset, frame in enumerate(decoded):
                frames_by_idx[a + offset] = frame
    rows = []
    for t, idx in wanted:
        frame = frames_by_idx.get(idx)
        faces = detect_faces(det, frame, width, height) if frame is not None else []
        rows.append({
            "t": round(float(t), 3),
            "pts": round(pts[idx], 4) if pts else None,
            "faces": faces,
        })
    json.dump({"samples": rows}, sys.stdout)


def masked(gray):
    g = gray.astype(np.float32)
    h = g.shape[0]
    g[: int(h * 0.22), :] = 0
    g[int(h * 0.62) :, :] = 0
    return g


def offset_cmd(source, output, expected_t, frame_index, crop_w):
    src_info = probe_video(source)
    out_info = probe_video(output)
    fps = out_info["fps"]
    crop_w = int(crop_w)
    pts = pts_list(source)
    if not pts:
        raise RuntimeError("source has no frame timestamps")
    target = src_info["origin"] + float(expected_t)
    center = min(range(len(pts)), key=lambda i: abs(pts[i] - target))
    lo = max(0, center - 4)
    hi = min(len(pts), center + 5)
    out = decode_frame_n(output, int(frame_index), 108, 192)
    target_img = masked(cv2.cvtColor(out, cv2.COLOR_BGR2GRAY))
    src_frames = decode_span(source, lo, hi - lo, src_info["width"], src_info["height"])
    # Coarse search every candidate frame first. Refining one frame before the
    # others are scored lets an early frame win on a lucky crop x.
    scored = []
    for i, src in enumerate(src_frames):
        gray = cv2.cvtColor(src, cv2.COLOR_BGR2GRAY)
        max_x = max(0, src_info["width"] - crop_w)
        local = None
        for x in range(0, max_x + 1, 8):
            crop = gray[:, x : x + crop_w]
            scaled = cv2.resize(crop, (108, 192), interpolation=cv2.INTER_AREA)
            err = float(np.mean(np.abs(target_img - masked(scaled))))
            if local is None or err < local[0]:
                local = (err, x)
        scored.append((local[0], lo + i, local[1], gray, max_x))
    refined = []
    for err, idx, x0, gray, max_x in scored:
        local = (err, idx, x0)
        for x in range(max(0, x0 - 8), min(max_x, x0 + 8) + 1, 2):
            crop = gray[:, x : x + crop_w]
            scaled = cv2.resize(crop, (108, 192), interpolation=cv2.INTER_AREA)
            err2 = float(np.mean(np.abs(target_img - masked(scaled))))
            if err2 < local[0]:
                local = (err2, idx, x)
        refined.append(local)
    refined.sort(key=lambda row: row[0])
    err, idx, x = refined[0]
    intended = min(range(len(pts)), key=lambda i: abs((pts[i] - src_info["origin"]) - float(expected_t)))
    intended_err = next((row[0] for row in refined if row[1] == intended), None)
    # A nearly still shot can match a neighbor almost as well. Only call a slip
    # when the other frame is clearly closer than the frame that belongs here.
    if intended_err is None or err + 0.25 >= intended_err:
        idx = intended
        err = intended_err if intended_err is not None else err
    matched_media = pts[idx] - src_info["origin"]
    intended_media = pts[intended] - src_info["origin"]
    # Positive means the rendered frame shows a later source moment than expected:
    # the output picture is late. Negative means the output picture is early.
    ms = int(round((matched_media - intended_media) * 1000))
    print(json.dumps({
        "ms": ms,
        "err": round(err, 3),
        "x": int(x),
        "matchedPts": round(pts[idx], 4),
        "expected": round(float(expected_t), 4),
        "fps": fps,
    }))


def crop_cmd(source, output, expected_t, frame_index, crop_w):
    """Find the source crop x that matches one rendered frame at the expected time."""
    src_info = probe_video(source)
    pts = pts_list(source)
    target = src_info["origin"] + float(expected_t)
    idx = min(range(len(pts)), key=lambda i: abs(pts[i] - target))
    crop_w = int(crop_w)
    out = decode_frame_n(output, int(frame_index), 108, 192)
    target_img = masked(cv2.cvtColor(out, cv2.COLOR_BGR2GRAY))
    src = decode_frame_n(source, idx, src_info["width"], src_info["height"])
    gray = cv2.cvtColor(src, cv2.COLOR_BGR2GRAY)
    best = None
    max_x = max(0, src_info["width"] - crop_w)
    for x in range(0, max_x + 1, 4):
        crop = gray[:, x : x + crop_w]
        scaled = cv2.resize(crop, (108, 192), interpolation=cv2.INTER_AREA)
        err = float(np.mean(np.abs(target_img - masked(scaled))))
        if best is None or err < best[0]:
            best = (err, x)
    print(json.dumps({"x": int(best[1]), "err": round(best[0], 3), "pts": round(pts[idx], 4)}))


def best_crop_x(src_bgr, out_bgr, crop_w):
    gray = cv2.cvtColor(src_bgr, cv2.COLOR_BGR2GRAY)
    target = masked(cv2.cvtColor(out_bgr, cv2.COLOR_BGR2GRAY))
    # Match on a downscaled source so the x search stays cheap.
    # crop_w is in source pixels. The decoded frame may already be scaled.
    scale = 480 / 1920
    small = cv2.resize(gray, (480, 270), interpolation=cv2.INTER_AREA)
    cw = max(8, int(round(crop_w * scale)))
    best = None
    for x in range(0, small.shape[1] - cw + 1, 2):
        crop = small[:, x : x + cw]
        scaled = cv2.resize(crop, (108, 192), interpolation=cv2.INTER_AREA)
        err = float(np.mean(np.abs(target - masked(scaled))))
        if best is None or err < best[0]:
            best = (err, int(round(x / scale)))
    return best


def picture_cmd(source, output, spec_path):
    spec = json.loads(Path(spec_path).read_text(encoding="utf8"))
    fps = float(spec["fps"])
    crop_w = int(spec.get("cropW") or 608)
    ranges = spec["ranges"]
    words = spec["words"]
    sides = spec.get("sides") or {}
    step = 6
    out_frames = decode_selected(output, step, 108, 192)
    # Full-size output is only needed for face boxes. Decode a second pass at detector size.
    face_frames = decode_selected(output, step, 540, 960)
    src_info = probe_video(source)
    pts = pts_list(source)
    det_out = cv2.FaceDetectorYN.create(MODEL, "", (540, 960), 0.55, 0.3, 50)
    det_src = cv2.FaceDetectorYN.create(MODEL, "", (640, 360), 0.55, 0.3, 50)

    def source_time(out_t):
        frame = int(round(out_t * fps))
        for a, b in ranges:
            count = max(1, int(np.ceil((b - a) * fps - 1e-6)))
            if frame < count:
                return a + frame / fps
            frame -= count
        return ranges[-1][1]

    wanted = []
    for i in range(min(len(out_frames), len(face_frames))):
        src_t = source_time(i * step / fps)
        target = src_info["origin"] + src_t
        idx = min(range(len(pts)), key=lambda k: abs(pts[k] - target))
        wanted.append((i, src_t, idx))
    frames_by_idx = {}
    if wanted:
        indices = sorted({idx for _, _, idx in wanted})
        run_start = prev = indices[0]
        runs = []
        for idx in indices[1:]:
            if idx == prev + 1:
                prev = idx
                continue
            runs.append((run_start, prev))
            run_start = prev = idx
        runs.append((run_start, prev))
        for a, b in runs:
            decoded = decode_span(source, a, b - a + 1, 640, 360)
            for offset, frame in enumerate(decoded):
                frames_by_idx[a + offset] = frame

    def speaker_at(t):
        best = None
        for w in words:
            if w["start"] - 0.04 <= t <= w["end"] + 0.04:
                return w["speaker"]
            if w["end"] <= t:
                best = w
        return best["speaker"] if best else None

    def speaking(t):
        return any(w["start"] - 0.02 <= t <= w["end"] + 0.08 for w in words)

    def turn_len(speaker, t):
        if not speaker:
            return 0.0
        start = end = t
        for w in words:
            if w["speaker"] != speaker:
                continue
            if w["end"] < t - 0.05:
                continue
            if w["start"] > end + 0.45:
                break
            start = min(start, w["start"])
            end = max(end, w["end"])
        return max(0.0, end - start)

    step_s = step / fps
    empty_run = empty_ms = 0.0
    lag_ms = 0.0
    prev_speaker = None
    change_at = None
    events = []
    for i, src_t, idx in wanted:
        out_t = i * step / fps
        faces = detect_faces(det_out, face_frames[i], 540, 960)
        talking = speaking(src_t)
        has_face = any(f["w"] >= 0.04 and f["score"] >= 0.55 for f in faces)
        if talking and not has_face:
            empty_run += step_s
            empty_ms = max(empty_ms, empty_run * 1000)
        else:
            empty_run = 0.0
        active = speaker_at(src_t)
        if active and prev_speaker and active != prev_speaker:
            change_at = out_t
        if active:
            prev_speaker = active
        src_frame = frames_by_idx.get(idx)
        if src_frame is None or not active or active not in sides:
            continue
        src_faces = detect_faces(det_src, src_frame, 640, 360)
        wide = len(src_faces) >= 2 and (src_faces[-1]["cx"] - src_faces[0]["cx"]) >= 0.22
        if not wide:
            continue
        err, x = best_crop_x(src_frame, out_frames[i], crop_w)
        shown = [f for f in src_faces if (x - 24) <= f["cx"] * 1920 <= (x + crop_w + 24)]
        if len(shown) != 1:
            continue
        shown_side = "left" if shown[0]["cx"] < 0.5 else "right"
        turn = turn_len(active, src_t)
        interjection = 0 < turn < 1.5
        since = 99.0 if change_at is None else out_t - change_at
        if shown_side != sides[active] and not interjection and since > 0.5:
            lag_ms = max(lag_ms, since * 1000)
            if len(events) < 8:
                events.append({"t": round(out_t, 3), "srcT": round(src_t, 3), "active": active, "shownSide": shown_side, "x": x, "err": round(err, 2)})
    json.dump({"emptyMs": int(round(empty_ms)), "speakerLagMs": int(round(lag_ms)), "lagEvents": events, "samples": len(wanted)}, sys.stdout)


def main():
    cmd = sys.argv[1]
    if cmd == "faces":
        faces_cmd(sys.argv[2], float(sys.argv[3]))
    elif cmd == "sourcefaces":
        sourcefaces_cmd(sys.argv[2], sys.argv[3])
    elif cmd == "offset":
        offset_cmd(sys.argv[2], sys.argv[3], float(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6]))
    elif cmd == "crop":
        crop_cmd(sys.argv[2], sys.argv[3], float(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6]))
    elif cmd == "picture":
        picture_cmd(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        raise SystemExit("usage: faces | sourcefaces | offset | crop | picture")


if __name__ == "__main__":
    main()
