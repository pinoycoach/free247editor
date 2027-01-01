// Measure a finished podcast render against its source windows.
//   node tools/podcast_qa.mjs <outdir> [--source video] [--transcript scribe.json] [--transcript-dir dir]
//
// Each <id>.json in the output folder names the source, the ranges, the crop, and the captions.
// A clip passes only when start and end A/V stay within 20 ms, no crop flashes, no wide-shot
// reframe that holds for less than 1.5 s, the last word is complete, and no content word is lost.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanCaptionWords, loadWords, pythonBin } from './podcast.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const BACKCHANNEL = /^(yeah|yes|yep|yup|right|ok|okay|mm+|hmm+|mhm+|uh-?huh|mm-?hmm|ah|oh|oof|wow|exactly|sure|true)$/i;
const FILLER = /^(u+m+|u+h+|e+r+|a+h+|h+m+|m+h+m+|erm|huh)$/i;

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || '').slice(-400)}`);
  return r;
}

function probeFps(file) {
  const j = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,nb_frames', '-of', 'json', file]).stdout);
  const [n, d] = String(j.streams[0].r_frame_rate || '24/1').split('/').map(Number);
  return { fps: d ? n / d : 24, frames: Number(j.streams[0].nb_frames) || 0 };
}

function wav(src, dest, extra) {
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...extra, '-i', src, '-vn', '-ac', '1', '-ar', '16000', dest]);
}

function audioOffset(srcWav, outWav) {
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/audio_offset.py'), srcWav, outWav], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'audio offset failed');
  return Number(String(r.stdout).trim());
}

function audioEndOffset(source, output, report, tmp) {
  // Match the last 1.5 s of the clip to the source, then compare with the planned end.
  const srcWav = join(tmp, 'end-src.wav');
  const outWav = join(tmp, 'end-out.wav');
  const end = report.ranges.at(-1)[1];
  wav(source, srcWav, ['-ss', String(Math.max(0, end - 2.4)), '-t', '2.8']);
  wav(output, outWav, []);
  const script = `
import sys, wave, numpy as np
def read(p):
    with wave.open(p) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32), w.getframerate()
src, rate = read(sys.argv[1])
out, _ = read(sys.argv[2])
tail = out[-int(1.5*rate):]
best = None
for off in range(0, max(1, len(src)-len(tail)), 4):
    x = src[off:off+len(tail)]
    c = float(np.dot(x, tail) / (np.linalg.norm(x)*np.linalg.norm(tail) + 1e-9))
    if best is None or c > best[0]:
        best = (c, off/rate)
print(best[1])
`;
  const matchedLocal = Number(String(spawnSync(pythonBin(), ['-c', script, srcWav, outWav], { encoding: 'utf8' }).stdout).trim());
  const matched = (end - 2.4) + matchedLocal;
  const probed = probeFps(output);
  const expected = outputToSource(report.ranges, Math.max(0, probed.frames / probed.fps - 1.5), probed.fps);
  return matched - expected;
}

function frameGray(file, n, vf, dest) {
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', `select=eq(n\\,${n}),${vf}`, '-frames:v', '1', dest]);
}

function sourceGray(file, t, vf, dest) {
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, t).toFixed(4), '-i', file, '-vf', vf, '-frames:v', '1', dest]);
}

function meanAbs(a, b) {
  const r = spawnSync(pythonBin(), ['-c', `
import sys
from PIL import Image
import numpy as np
a=np.asarray(Image.open(sys.argv[1]).convert('L'), dtype=np.float32)
b=np.asarray(Image.open(sys.argv[2]).convert('L').resize(a.shape[::-1]), dtype=np.float32)
print(float(np.mean(np.abs(a-b))))
`, a, b], { encoding: 'utf8' });
  return Number(String(r.stdout).trim());
}

function cropAt(report, srcT) {
  let x = report.crop[0]?.x ?? 0;
  const cropW = report.crop[0]?.cropW ?? 608;
  for (const d of report.crop) {
    if (srcT >= d.start - 0.02 && srcT < d.end + 0.02) {
      x = d.x;
      for (const k of d.keys || []) if (k.t <= srcT - d.start + 1e-3) x = k.x;
    }
  }
  return { x, cropW };
}

function rangeFrames(ranges, fps) {
  return ranges.map(([a, b]) => Math.max(1, Math.ceil((b - a) * fps - 1e-6)));
}

function outputToSource(ranges, outT, fps = 24) {
  const counts = rangeFrames(ranges, fps);
  let frame = Math.round(outT * fps);
  for (let i = 0; i < ranges.length; i++) {
    if (frame < counts[i] || i === ranges.length - 1) return ranges[i][0] + Math.max(0, frame) / fps;
    frame -= counts[i];
  }
  return ranges.at(-1)[1];
}

function videoOffsetMs(report, source, output, frameIndex, fps, tmp) {
  const srcT = outputToSource(report.ranges, frameIndex / fps, fps);
  const { x, cropW } = cropAt(report, srcT);
  const outPng = join(tmp, 'out.png');
  frameGray(output, frameIndex, 'scale=120:214', outPng);
  let best = null;
  for (let dn = -3; dn <= 3; dn++) {
    const srcPng = join(tmp, 'src.png');
    sourceGray(source, srcT + dn / fps, `crop=${cropW}:1080:${Math.round(x)}:0,scale=120:214`, srcPng);
    const err = meanAbs(outPng, srcPng);
    if (!best || err < best.err) best = { err, dn };
  }
  return { ms: Math.round(best.dn * 1000 / fps), err: best.err, srcT, best };
}

function cropSchedule(report, fps) {
  const frames = [];
  let outFrame = 0;
  for (const [a, b] of report.ranges) {
    const count = Math.max(1, Math.ceil((b - a) * fps - 1e-6));
    for (let i = 0; i < count; i++) {
      const srcT = a + i / fps;
      frames.push({ frame: outFrame, srcT, x: cropAt(report, srcT).x });
      outFrame += 1;
    }
  }
  return frames;
}

function sourceCuts(source, ranges, tmp) {
  const rangesPath = join(tmp, 'ranges.json');
  const visionPath = join(tmp, 'vision.json');
  writeFileSync(rangesPath, JSON.stringify(ranges.map(([start, end]) => ({ start, end }))));
  run(pythonBin(), [join(ROOT, 'tools/podcast_vision.py'), source, visionPath, rangesPath]);
  const vision = JSON.parse(readFileSync(visionPath, 'utf8'));
  return vision.ranges.flatMap((r) => r.cuts || []);
}

function holds(schedule) {
  const out = [];
  let start = 0;
  for (let i = 1; i <= schedule.length; i++) {
    if (i === schedule.length || Math.abs(schedule[i].x - schedule[start].x) > 8) {
      out.push({ start: schedule[start].frame, end: i, x: schedule[start].x, frames: i - start, srcT: schedule[start].srcT });
      start = i;
    }
  }
  return out;
}

function bare(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9']/g, '');
}

function contentWords(words) {
  return cleanCaptionWords(words).filter((w) => {
    const b = bare(w.text);
    return b && !FILLER.test(b) && !BACKCHANNEL.test(b) && !/^\.+$/.test(w.text);
  });
}

function hookOverlap(output, report, tmp) {
  const font = report.hookFontSize || 58;
  const border = font < 50 ? 12 : 18;
  const step = font < 50 ? 62 : 86;
  const lines = report.hookLayout === 'small-top' || String(report.hook || '').length > 28 ? 2 : 1;
  const y = report.hookY ?? 280;
  const boxTop = y - border;
  const boxBot = y + (lines - 1) * step + font + border;
  const script = `
import cv2, sys
det = cv2.FaceDetectorYN.create(sys.argv[1], "", (540, 960), 0.6, 0.3, 50)
im = cv2.imread(sys.argv[2])
_, faces = det.detect(im)
if faces is None:
    print("none")
else:
    f = max(faces, key=lambda f: f[2]*f[3])
    print(f"{f[1]*2:.1f} {f[3]*2:.1f}")
`;
  let faces = 0, covered = 0;
  const duration = report.duration || 1;
  for (let t = 0.3; t < duration - 0.2; t += 0.5) {
    const jpg = join(tmp, 'face.jpg');
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(2), '-i', output, '-frames:v', '1', '-vf', 'scale=540:960', jpg]);
    const r = spawnSync(pythonBin(), ['-c', script, join(ROOT, 'fable/models/face_detection_yunet_2023mar.onnx'), jpg], { encoding: 'utf8' });
    const line = String(r.stdout || '').trim();
    if (!line || line === 'none') continue;
    const [top, h] = line.split(/\s+/).map(Number);
    faces += 1;
    if (boxBot > top + 4 && boxTop < top + h - 4) covered += 1;
  }
  return { faces, covered };
}

export async function runPodcastQa({ outDir, source, transcriptPath, transcriptDir, log = console.log }) {
  outDir = resolve(outDir);
  const reports = readdirSync(outDir).filter((f) => f.endsWith('.json') && f !== 'podcast-report.json' && f !== 'podcast-qa.json');
  if (!reports.length) throw new Error(`no clip reports in ${outDir}`);
  const tmp = mkdtempSync(join(tmpdir(), 'fable-podcast-qa-'));
  const rows = [];
  try {
    for (const file of reports.sort()) {
      const report = JSON.parse(readFileSync(join(outDir, file), 'utf8'));
      const output = report.output && existsSync(report.output) ? report.output : join(outDir, `${report.id}.mp4`);
      const src = source || report.source;
      if (!src || !existsSync(src)) throw new Error(`${report.id}: source not found`);
      const { fps, frames } = probeFps(output);
      const srcWav = join(tmp, `${report.id}-src.wav`);
      const outWav = join(tmp, `${report.id}-out.wav`);
      wav(src, srcWav, ['-ss', String(report.ranges[0][0]), '-t', '2.2']);
      wav(output, outWav, ['-t', '2.2']);
      const audioStart = audioOffset(srcWav, outWav);
      const audioEnd = audioEndOffset(src, output, report, tmp);
      const videoStart = videoOffsetMs(report, src, output, 2, fps, tmp);
      const videoEnd = videoOffsetMs(report, src, output, Math.max(0, frames - 2), fps, tmp);
      // A nearly still frame can match the neighboring frame almost as well. Don't call that a slip.
      for (const video of [videoStart, videoEnd]) {
        if (video.ms === 0) continue;
        const frameIndex = video === videoStart ? 2 : Math.max(0, frames - 2);
        const srcT = outputToSource(report.ranges, frameIndex / fps, fps);
        const { x, cropW } = cropAt(report, srcT);
        frameGray(output, frameIndex, 'scale=120:214', join(tmp, 'out.png'));
        sourceGray(src, srcT, `crop=${cropW}:1080:${Math.round(x)}:0,scale=120:214`, join(tmp, 'src.png'));
        const zeroErr = meanAbs(join(tmp, 'out.png'), join(tmp, 'src.png'));
        if (Math.abs(zeroErr - video.err) < 0.4) video.ms = 0;
      }
      const cuts = sourceCuts(src, report.ranges, tmp);
      const schedule = cropSchedule(report, fps);
      const cropHolds = holds(schedule);
      const flashes = [];
      for (let i = 0; i < cropHolds.length; i++) {
        const hold = cropHolds[i];
        const prev = cropHolds[i - 1];
        const next = cropHolds[i + 1];
        // A blip: fewer than 12 frames, and not one step of a longer eased move.
        const easing = prev && next && ((hold.x - prev.x) * (next.x - hold.x) > 0) && Math.abs(next.x - prev.x) > 40;
        if (hold.frames < 12 && !easing && hold.start > 0) flashes.push({ kind: 'short-hold', frame: hold.start, frames: hold.frames, x: hold.x });
      }
      for (let i = 1; i < cropHolds.length; i++) {
        const srcT = schedule[cropHolds[i].start]?.srcT;
        const nearCut = cuts.some((c) => Math.abs(c - srcT) <= 2 / fps) || report.ranges.some(([a, b]) => Math.abs(a - srcT) <= 2 / fps || Math.abs(b - srcT) <= 2 / fps);
        const jump = Math.abs(cropHolds[i].x - cropHolds[i - 1].x) > 40;
        const returns = cropHolds[i].frames < 12;
        const easing = cropHolds[i + 1] && ((cropHolds[i].x - cropHolds[i - 1].x) * (cropHolds[i + 1].x - cropHolds[i].x) > 0);
        if (!nearCut && jump && returns && !easing) flashes.push({ kind: 'off-cut', frame: cropHolds[i].start, srcT, x: cropHolds[i].x });
      }
      const swings = [];
      for (let i = 1; i < cropHolds.length; i++) {
        const srcT = schedule[cropHolds[i].start]?.srcT ?? 0;
        const nearCut = cuts.some((c) => Math.abs(c - srcT) <= 2 / fps) || report.ranges.some(([a]) => Math.abs(a - srcT) <= 2 / fps);
        const jump = Math.abs(cropHolds[i].x - cropHolds[i - 1].x) > 80;
        if (!nearCut && jump && cropHolds[i].frames < Math.round(1.5 * fps)) {
          swings.push(cropHolds[i]);
        }
      }
      const last = report.lastWord;
      const next = null;
      const transcriptFile = transcriptPath || (transcriptDir ? join(transcriptDir, `${report.id}.words.json`) : null);
      let lost = [];
      let gap = null;
      if (transcriptFile && existsSync(transcriptFile)) {
        const words = loadWords(JSON.parse(readFileSync(transcriptFile, 'utf8')));
        const inClip = words.filter((w) => report.ranges.some(([a, b]) => w.end > a + 0.01 && w.start < b - 0.005));
        const expected = contentWords(inClip).map((w) => bare(w.text)).filter(Boolean);
        const got = (report.captions || []).flatMap((c) => String(c.text).split(/\s+/)).map(bare).filter(Boolean);
        const bag = [...got];
        for (const word of expected) {
          const at = bag.indexOf(word);
          if (at < 0) lost.push(word);
          else bag.splice(at, 1);
        }
        if (last) {
          const after = words.find((w) => w.start >= last.end - 0.005 && w !== last && bare(w.text) !== bare(last.text));
          const nextSpeaker = words.find((w) => w.speaker !== last.speaker && w.start >= last.end - 0.005);
          gap = {
            lastEnd: last.end,
            clipEnd: report.end,
            afterLastMs: Math.round((report.end - last.end) * 1000),
            nextWord: after ? { text: after.text, start: after.start, gapMs: Math.round((after.start - last.end) * 1000) } : null,
            nextSpeaker: nextSpeaker ? { start: nextSpeaker.start, gapMs: Math.round((nextSpeaker.start - report.end) * 1000) } : null,
          };
        }
      }
      const hook = hookOverlap(output, report, tmp);
      const row = {
        id: report.id,
        audioStartMs: Math.round(audioStart * 1000),
        audioEndMs: Math.round(audioEnd * 1000),
        videoStartMs: videoStart.ms,
        videoEndMs: videoEnd.ms,
        flashes: flashes.length,
        flashDetail: flashes,
        swings: swings.length,
        swingDetail: swings.map((s) => ({ frame: s.start, frames: s.frames, x: s.x })),
        lostWords: lost,
        gap,
        hookCovered: hook.covered,
        hookFaces: hook.faces,
      };
      row.pass = Math.abs(row.audioStartMs) <= 20 && Math.abs(row.audioEndMs) <= 20
        && Math.abs(row.videoStartMs) <= 20 && Math.abs(row.videoEndMs) <= 20
        && row.flashes === 0 && row.swings === 0 && lost.length === 0
        && (!gap || gap.afterLastMs >= 0)
        && (hook.faces === 0 || hook.covered / hook.faces <= 0.05);
      rows.push(row);
      log(`${row.pass ? 'PASS' : 'FAIL'} ${row.id}  audio ${row.audioStartMs}/${row.audioEndMs} ms  video ${row.videoStartMs}/${row.videoEndMs} ms  flashes ${row.flashes}  swings ${row.swings}  lost ${lost.length}  last+${gap ? gap.afterLastMs : '?'} ms  hook ${hook.covered}/${hook.faces}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const table = [
    'clip | audio start/end ms | video start/end ms | flashes | swings | lost words | last-word tail ms | hook faces covered | pass',
    ...rows.map((r) => `${r.id} | ${r.audioStartMs}/${r.audioEndMs} | ${r.videoStartMs}/${r.videoEndMs} | ${r.flashes} | ${r.swings} | ${r.lostWords.length} | ${r.gap ? r.gap.afterLastMs : ''} | ${r.hookCovered}/${r.hookFaces} | ${r.pass ? 'yes' : 'no'}`),
  ].join('\n');
  log(table);
  return { rows, table, pass: rows.every((r) => r.pass) };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const outDir = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--source' && args[args.indexOf(a) - 1] !== '--transcript' && args[args.indexOf(a) - 1] !== '--transcript-dir');
  if (!outDir) {
    console.error('usage: node tools/podcast_qa.mjs <outdir> [--source video] [--transcript scribe.json] [--transcript-dir dir]');
    process.exit(1);
  }
  runPodcastQa({ outDir, source: get('--source'), transcriptPath: get('--transcript'), transcriptDir: get('--transcript-dir') })
    .then((r) => process.exit(r.pass ? 0 : 2))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
