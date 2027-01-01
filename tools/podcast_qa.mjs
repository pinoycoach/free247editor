// Measure a finished podcast render against its source windows.
//   node tools/podcast_qa.mjs <outdir> [--source video] [--transcript scribe.json] [--transcript-dir dir]
//
// Checks the rendered pixels and the transcript on the real timeline:
// start/end A/V within 20 ms, no empty shot while someone is talking, no wide-shot
// speaker lag past 0.5 s, last word complete, next sentence absent, no lost words.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropBackchannels, isBackchannel, isFiller, loadWords, pythonBin } from './podcast.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const FILLER = /^(u+m+|u+h+|e+r+|a+h+|h+m+|m+h+m+|erm|huh)$/i;
const BACKCHANNEL = /^(yeah|yes|yep|yup|right|ok|okay|mm+|hmm+|mhm+|uh-?huh|mm-?hmm|ah|oh|oof|wow|exactly|sure|true)$/i;

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || '').slice(-400)}`);
  return r;
}

function probeMedia(file) {
  const j = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,r_frame_rate,nb_frames,duration', '-of', 'json', file]).stdout);
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
  const a = (j.streams || []).find((s) => s.codec_type === 'audio') || {};
  const [n, d] = String(v.r_frame_rate || '24/1').split('/').map(Number);
  const fps = d ? n / d : 24;
  const frames = Number(v.nb_frames) || 0;
  const videoDur = Number(v.duration) || (frames && fps ? frames / fps : 0);
  const audioDur = Number(a.duration) || videoDur;
  return { fps, frames, videoDur, audioDur };
}

function wav(src, dest, extra) {
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...extra, '-i', src, '-vn', '-ac', '1', '-ar', '16000', dest]);
}

function audioOffset(srcWav, outWav) {
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/audio_offset.py'), srcWav, outWav], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'audio offset failed');
  return Number(String(r.stdout).trim());
}

function bare(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9']/g, '');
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

function sourceToOutput(ranges, srcT, fps = 24) {
  let acc = 0;
  for (const [a, b] of ranges) {
    const count = Math.max(1, Math.ceil((b - a) * fps - 1e-6));
    if (srcT < a) return acc;
    if (srcT <= b + 1e-3) return acc + Math.max(0, srcT - a);
    acc += count / fps;
  }
  return acc;
}

function renderedSourceEnd(ranges, frames, fps) {
  return outputToSource(ranges, Math.max(0, (frames - 1) / fps), fps) + 1 / fps;
}

function cropMatch(source, output, expectedT, frameIndex, cropW) {
  const r = spawnSync(pythonBin(), [
    join(ROOT, 'tools/podcast_qa_frames.py'), 'crop', source, output,
    String(expectedT), String(frameIndex), String(cropW),
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'crop match failed');
  return JSON.parse(String(r.stdout).trim());
}

function videoOffsetMs(source, output, expectedT, frameIndex, cropW) {
  const r = spawnSync(pythonBin(), [
    join(ROOT, 'tools/podcast_qa_frames.py'), 'offset', source, output,
    String(expectedT), String(frameIndex), String(cropW),
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'video offset failed');
  return JSON.parse(String(r.stdout).trim());
}

function renderedFaces(output, fps) {
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/podcast_qa_frames.py'), 'faces', output, String(fps)], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr || 'face scan failed');
  return JSON.parse(String(r.stdout));
}

function sourceFaces(source, times, tmp) {
  const path = join(tmp, 'src-times.json');
  writeFileSync(path, JSON.stringify(times));
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/podcast_qa_frames.py'), 'sourcefaces', source, path], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr || 'source face scan failed');
  return JSON.parse(String(r.stdout)).samples;
}

function speakerAt(words, t) {
  let best = null;
  for (const w of words) {
    if (w.start - 0.04 <= t && t <= w.end + 0.04) return w.speaker;
    if (w.end <= t) best = w;
  }
  return best?.speaker || null;
}

function speakingAt(words, t) {
  return words.some((w) => !isFiller(w.text) && w.start - 0.02 <= t && t <= w.end + 0.08);
}

function turnLength(words, speaker, t) {
  if (!speaker) return 0;
  let start = t;
  let end = t;
  for (const w of words) {
    if (w.speaker !== speaker || isBackchannel(w.text) || isFiller(w.text)) continue;
    if (w.end < t - 0.05) continue;
    if (w.start > end + 0.45) break;
    if (w.start < start) start = w.start;
    end = Math.max(end, w.end);
  }
  // Walk backward to the start of this turn.
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    if (w.speaker !== speaker || isBackchannel(w.text) || isFiller(w.text)) continue;
    if (w.end < start - 0.45) break;
    if (w.start <= start + 0.05) start = w.start;
  }
  return Math.max(0, end - start);
}

function expectedCaptionWords(words) {
  const kept = [];
  const src = dropBackchannels(words);
  const stutter = /^(a|an|the|and|to|i|of|or|but|so|it|you|we|they|that)$/i;
  let prevEnd = -1;
  for (let i = 0; i < src.length; i++) {
    const w = src[i];
    const next = src[i + 1];
    if (bare(w.text) === 'you' && next && bare(next.text) === 'know' && /,$/.test(String(next.text).trim())) { i += 1; continue; }
    if (isFiller(w.text) || FILLER.test(bare(w.text))) continue;
    const raw = String(w.text || '').trim();
    if (/^\.\.\.?$/.test(raw)) continue;
    // A trailing hyphen fragment is a stutter, not a caption word. "co-founder" stays.
    if (/^[A-Za-z]+-$/.test(raw) && !/[A-Za-z]-[A-Za-z]/.test(raw)) continue;
    const prev = kept.at(-1);
    // A doubled short function word is a stutter. A repeated content word stays.
    if (prev && stutter.test(prev) && bare(prev) === bare(w.text) && w.start - prevEnd < 0.45) continue;
    const prev2 = kept.at(-2);
    // "and the w- and the" keeps the second pair.
    if (prev2 && prev && stutter.test(prev2) && stutter.test(prev) && bare(prev2) === bare(w.text) && next && bare(prev) === bare(next.text) && w.start - prevEnd < 0.7) {
      kept.pop();
      kept.pop();
    }
    const token = bare(raw.replace(/-+$/g, ''));
    if (!token) continue;
    if (token === 'co') { kept.push('co'); prevEnd = w.end; continue; }
    kept.push(token);
    prevEnd = w.end;
  }
  // "co-founder" is one caption token after bare() strips the hyphen.
  const joined = [];
  for (let i = 0; i < kept.length; i++) {
    if (kept[i] === 'co' && kept[i + 1] === 'founder') {
      joined.push('cofounder');
      i += 1;
    } else if (kept[i] !== 'co') joined.push(kept[i]);
  }
  return joined;
}

function cropSchedule(report, fps) {
  const frames = [];
  let outFrame = 0;
  for (const [a, b] of report.ranges) {
    const count = Math.max(1, Math.ceil((b - a) * fps - 1e-6));
    for (let i = 0; i < count; i++) {
      frames.push({ frame: outFrame, srcT: a + i / fps });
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

function holds(schedule, report) {
  const out = [];
  let start = 0;
  const xs = schedule.map((f) => cropAt(report, f.srcT).x);
  for (let i = 1; i <= schedule.length; i++) {
    if (i === schedule.length || Math.abs(xs[i] - xs[start]) > 8) {
      out.push({ start: schedule[start].frame, end: i, x: xs[start], frames: i - start, srcT: schedule[start].srcT });
      start = i;
    }
  }
  return out;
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

function tailHasSpeech(output, fromT, audioDur, tmp) {
  if (!(fromT < audioDur - 0.01)) return false;
  const wavPath = join(tmp, 'tail-speech.wav');
  wav(output, wavPath, ['-ss', String(Math.max(0, fromT)), '-t', String(Math.max(0.02, audioDur - fromT))]);
  const r = spawnSync(pythonBin(), ['-c', `
import sys, wave, numpy as np
with wave.open(sys.argv[1]) as w:
    data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32)
print(float(np.sqrt(np.mean(data*data))) if len(data) else 0.0)
`, wavPath], { encoding: 'utf8' });
  return Number(String(r.stdout).trim()) > 400;
}

function audioEndOffset(source, output, report, lastWord, tmp, fps, audioDur) {
  // Match the last second of rendered speech to the source time of that same
  // output moment. Positive means the output audio is late.
  const lastOut = Math.min(audioDur, sourceToOutput(report.ranges, lastWord.end, fps) + 0.08);
  const win = Math.min(1.2, Math.max(0.6, lastOut - 0.05));
  const outStart = Math.max(0, lastOut - win);
  const srcStart = outputToSource(report.ranges, outStart, fps);
  const srcWav = join(tmp, 'end-src.wav');
  const outWav = join(tmp, 'end-out.wav');
  wav(source, srcWav, ['-ss', String(Math.max(0, srcStart)), '-t', String(win + 0.35)]);
  wav(output, outWav, ['-ss', String(outStart), '-t', String(win)]);
  return audioOffset(srcWav, outWav);
}

function pictureCheck({ output, source, report, words, fps, tmp }) {
  const spec = join(tmp, `${report.id}-picture.json`);
  writeFileSync(spec, JSON.stringify({
    fps,
    cropW: report.crop[0]?.cropW ?? 608,
    ranges: report.ranges,
    sides: report.speakerSides || {},
    words: words.map((w) => ({ text: w.text, start: w.start, end: w.end, speaker: w.speaker })),
  }));
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/podcast_qa_frames.py'), 'picture', source, output, spec], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr || 'picture check failed');
  return JSON.parse(String(r.stdout).trim());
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
      const media = probeMedia(output);
      const { fps, frames } = media;
      const srcWav = join(tmp, `${report.id}-src.wav`);
      const outWav = join(tmp, `${report.id}-out.wav`);
      wav(src, srcWav, ['-ss', String(report.ranges[0][0]), '-t', '2.2']);
      wav(output, outWav, ['-t', '2.2']);
      const audioStart = audioOffset(srcWav, outWav);

      const transcriptFile = transcriptPath || (transcriptDir ? join(transcriptDir, `${report.id}.words.json`) : null);
      if (!transcriptFile || !existsSync(transcriptFile)) throw new Error(`${report.id}: transcript not found`);
      const words = loadWords(JSON.parse(readFileSync(transcriptFile, 'utf8')));
      const renderedEnd = renderedSourceEnd(report.ranges, frames, fps);
      const audioEndSrc = outputToSource(report.ranges, Math.max(0, media.audioDur - 1 / fps), fps) + 1 / fps;

      const inClip = words.filter((w) => report.ranges.some(([a, b]) => w.end > a + 0.01 && w.start < Math.min(b, renderedEnd) - 0.005));
      // The intended close is the last finished word before the planned end.
      // A leaked next word must not become the "last word" and hide the spill.
      const planEnd = report.planned?.end ?? report.end;
      const speaker = report.speaker || null;
      const last = [...words].reverse().find((w) => (!speaker || w.speaker === speaker) && !isBackchannel(w.text) && !isFiller(w.text) && /[.!?]["')\]]*$/.test(w.text) && w.start < planEnd + 0.05 && w.end > (report.ranges.at(-1)[0] - 0.05))
        || [...inClip].reverse().find((w) => !isBackchannel(w.text) && !isFiller(w.text))
        || report.lastWord;
      const next = last ? words.find((w) => w.start >= last.end - 0.005 && bare(w.text) && !isBackchannel(w.text) && !isFiller(w.text)) : null;
      const audioEnd = last ? audioEndOffset(src, output, report, last, tmp, fps, media.audioDur) : 0;

      const cropW = report.crop[0]?.cropW ?? 608;
      const startFrame = 2;
      const midFrame = Math.max(2, Math.floor(frames / 2));
      const endFrame = Math.max(0, frames - 3);
      const videoStart = videoOffsetMs(src, output, outputToSource(report.ranges, startFrame / fps, fps), startFrame, cropW);
      const videoMid = videoOffsetMs(src, output, outputToSource(report.ranges, midFrame / fps, fps), midFrame, cropW);
      const videoEnd = videoOffsetMs(src, output, outputToSource(report.ranges, endFrame / fps, fps), endFrame, cropW);

      const cuts = sourceCuts(src, report.ranges, tmp);
      const schedule = cropSchedule(report, fps);
      const cropHolds = holds(schedule, report);
      const flashes = [];
      for (let i = 0; i < cropHolds.length; i++) {
        const hold = cropHolds[i];
        const prev = cropHolds[i - 1];
        const nextHold = cropHolds[i + 1];
        const easing = prev && nextHold && ((hold.x - prev.x) * (nextHold.x - hold.x) > 0) && Math.abs(nextHold.x - prev.x) > 40;
        if (hold.frames < 12 && !easing && hold.start > 0) flashes.push({ kind: 'short-hold', frame: hold.start, frames: hold.frames, x: hold.x });
      }
      const swings = [];
      for (let i = 1; i < cropHolds.length; i++) {
        const srcT = schedule[cropHolds[i].start]?.srcT ?? 0;
        const nearCut = cuts.some((c) => Math.abs(c - srcT) <= 2 / fps) || report.ranges.some(([a]) => Math.abs(a - srcT) <= 2 / fps);
        const jump = Math.abs(cropHolds[i].x - cropHolds[i - 1].x) > 80;
        if (!nearCut && jump && cropHolds[i].frames < Math.round(1.5 * fps)) swings.push(cropHolds[i]);
      }

      const expected = expectedCaptionWords(inClip);
      const got = (report.captions || []).flatMap((c) => String(c.text).split(/\s+/)).map(bare).filter(Boolean)
        .map((w) => (w === 'cofounder' || w === 'co-founder' ? 'cofounder' : w));
      const bag = [...got];
      const lost = [];
      for (const word of expected) {
        const at = bag.indexOf(word);
        if (at < 0) lost.push(word);
        else bag.splice(at, 1);
      }

      const nextCaption = next ? (report.captions || []).some((c) => {
        const text = bare(c.text);
        return c.start >= sourceToOutput(report.ranges, next.start, fps) - 0.08 && text.includes(bare(next.text));
      }) : false;
      const nextAudio = Boolean(next && next.start < Math.min(renderedEnd, audioEndSrc) - 0.012 && tailHasSpeech(output, sourceToOutput(report.ranges, next.start, fps), media.audioDur, tmp));
      const lastComplete = Boolean(last && last.end <= Math.min(renderedEnd, audioEndSrc) + 0.02);
      const picture = pictureCheck({ output, source: src, report, words, fps, tmp });
      const hook = hookOverlap(output, report, tmp);

      const row = {
        id: report.id,
        audioStartMs: Math.round(audioStart * 1000),
        audioEndMs: Math.round(audioEnd * 1000),
        videoStartMs: videoStart.ms,
        videoMidMs: videoMid.ms,
        videoEndMs: videoEnd.ms,
        flashes: flashes.length,
        swings: swings.length,
        lostWords: lost,
        emptyMs: picture.emptyMs,
        speakerLagMs: picture.speakerLagMs,
        lagEvents: picture.lagEvents,
        nextSentence: nextAudio || nextCaption,
        nextWord: next ? { text: next.text, start: next.start } : null,
        lastWord: last ? { text: last.text, end: last.end } : null,
        renderedEnd: Math.round(renderedEnd * 1000) / 1000,
        lastComplete,
        hookCovered: hook.covered,
        hookFaces: hook.faces,
      };
      row.pass = Math.abs(row.audioStartMs) <= 20 && Math.abs(row.audioEndMs) <= 20
        && Math.abs(row.videoStartMs) <= 20 && Math.abs(row.videoMidMs) <= 20 && Math.abs(row.videoEndMs) <= 20
        && row.flashes === 0 && row.swings === 0 && lost.length === 0
        && lastComplete && !row.nextSentence
        && row.emptyMs <= 500 && row.speakerLagMs <= 500
        && (hook.faces === 0 || hook.covered / hook.faces <= 0.05);
      rows.push(row);
      log(`${row.pass ? 'PASS' : 'FAIL'} ${row.id}  audio ${row.audioStartMs}/${row.audioEndMs} ms  video ${row.videoStartMs}/${row.videoMidMs}/${row.videoEndMs} ms  empty ${row.emptyMs}  lag ${row.speakerLagMs}  lost ${lost.length}  next ${row.nextSentence ? 'yes' : 'no'}  hook ${hook.covered}/${hook.faces}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const table = [
    'clip | audio start/end ms | video start/mid/end ms | empty ms | speaker lag ms | lost words | next sentence | pass',
    ...rows.map((r) => `${r.id} | ${r.audioStartMs}/${r.audioEndMs} | ${r.videoStartMs}/${r.videoMidMs}/${r.videoEndMs} | ${r.emptyMs} | ${r.speakerLagMs} | ${r.lostWords.length}${r.lostWords.length ? ' (' + r.lostWords.slice(0, 6).join(' ') + ')' : ''} | ${r.nextSentence ? 'yes' : 'no'} | ${r.pass ? 'yes' : 'no'}`),
  ].join('\n');
  log(table);
  writeFileSync(join(outDir, 'podcast-qa.json'), JSON.stringify({ rows, pass: rows.every((r) => r.pass) }, null, 2) + '\n');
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
    .catch((e) => { console.error(e.stack || e.message); process.exit(1); });
}
