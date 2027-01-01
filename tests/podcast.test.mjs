import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  audioOffsetSeconds, classifyShot, classifyShotTrack, cleanCaptionWords, dropBackchannels,
  loadWords, mapSpeakerSides, phraseCaptions, refineClipWindow, runPodcast, sentenceStartTime,
} from '../tools/podcast.mjs';

const W = (text, start, end, speaker = 'speaker_0') => ({ text, start, end, speaker, type: 'word' });

test('caption phrases break on punctuation and pauses, 2 lines max, and drop the other speaker\'s Yeah', () => {
  const words = [
    W('Ship', 0.0, 0.2, 'speaker_1'),
    W('messy', 0.22, 0.5, 'speaker_1'),
    W('for', 0.52, 0.7, 'speaker_1'),
    W('the', 0.72, 0.82, 'speaker_1'),
    W('enthusiasts.', 0.84, 1.3, 'speaker_1'),
    W('Yeah.', 1.4, 1.55, 'speaker_0'),
    W('The', 1.8, 1.95, 'speaker_1'),
    W('moat', 1.97, 2.2, 'speaker_1'),
    W('is', 2.22, 2.32, 'speaker_1'),
    W('distribution', 2.34, 2.9, 'speaker_1'),
    W('now.', 2.92, 3.2, 'speaker_1'),
  ];
  const kept = dropBackchannels(words);
  assert.equal(kept.some((w) => w.text === 'Yeah.'), false);
  const caps = phraseCaptions(words, { captionsStyle: 'subtitles' });
  assert.ok(caps.length >= 2);
  for (const c of caps) {
    assert.ok(c.lines.length <= 2, JSON.stringify(c.lines));
    for (const line of c.lines) {
      const n = line.split(/\s+/).length;
      assert.ok(n >= 1 && n <= 5, line);
    }
    assert.ok(c.lines.join(' ').split(/\s+/).length <= 10, c.text);
    assert.equal(c.lines.join(' ').includes('Yeah'), false);
  }
  assert.match(caps[0].text, /Ship messy/);
  assert.match(caps[0].text, /enthusiasts/);
  const upper = phraseCaptions(words, { captionsStyle: 'word' });
  assert.equal(upper[0].lines[0], upper[0].lines[0].toUpperCase());
  const endsWeak = phraseCaptions([
    W('We', 0, 0.1), W('need', 0.12, 0.3), W('to', 0.32, 0.4), W('slow', 0.42, 0.7),
    W('the', 0.72, 0.82), W('model', 0.84, 1.1), W('down.', 1.12, 1.4),
  ], { captionsStyle: 'subtitles' });
  for (const c of endsWeak) {
    if (c.lines.length === 2) assert.equal(/^(a|an|the|of|to|for)$/i.test(c.lines[0].split(/\s+/).at(-1)), false);
  }
});

test('end-cut finishes within 0.2s of the chosen speaker and before the next speaker, start on a sentence', () => {
  const words = [
    W('And', 9.4, 9.55, 'speaker_1'),
    W('so', 9.57, 9.7, 'speaker_1'),
    W('we', 9.72, 9.85, 'speaker_1'),
    W('shipped.', 9.87, 10.3, 'speaker_1'),
    W('The', 10.5, 10.65, 'speaker_1'),
    W('first', 10.67, 10.9, 'speaker_1'),
    W('MVP', 10.92, 11.2, 'speaker_1'),
    W('was', 11.22, 11.4, 'speaker_1'),
    W('a', 11.42, 11.5, 'speaker_1'),
    W('mixtape.', 11.52, 12.1, 'speaker_1'),
    W('Wow.', 12.15, 12.35, 'speaker_0'),
    W('Tell', 12.5, 12.7, 'speaker_0'),
    W('me', 12.72, 12.85, 'speaker_0'),
    W('more.', 12.87, 13.2, 'speaker_0'),
  ];
  assert.equal(sentenceStartTime(words, 10.7), 10.5);
  const win = refineClipWindow(words, { id: '05', start: 10.7, end: 12.8 });
  assert.equal(win.start, 10.5);
  assert.ok(win.end <= 12.1 + 0.2 + 1e-9, `end ${win.end}`);
  assert.ok(win.end >= 12.1 - 1e-9, `end ${win.end} before last word`);
  assert.ok(win.end < 12.5, `end ${win.end} ran into the next speaker`);
  assert.equal(win.speaker, 'speaker_1');
  const continued = [
    W('Allow', 1.0, 1.3, 'speaker_1'),
    W('the', 1.32, 1.45, 'speaker_1'),
    W('human', 1.47, 1.8, 'speaker_1'),
    W('longer.', 1.82, 2.2, 'speaker_1'),
    W('And', 2.28, 2.42, 'speaker_1'),
    W("that's", 2.44, 2.7, 'speaker_1'),
    W('why.', 2.72, 3.1, 'speaker_1'),
  ];
  const stop = refineClipWindow(continued, { id: '02', start: 1.0, end: 2.5 });
  assert.ok(stop.end < 2.28, `end ${stop.end} picked up the next sentence`);
  assert.ok(stop.end >= 2.2, `end ${stop.end} cut the last word`);
});

test('fillers and immediate repeated words are dropped from captions', () => {
  const words = [
    W('Um,', 0, 0.2, 'speaker_1'),
    W('ship', 0.22, 0.5, 'speaker_1'),
    W('messy.', 0.52, 0.9, 'speaker_1'),
    W('And,', 1.1, 1.25, 'speaker_1'),
    W('and', 1.27, 1.4, 'speaker_1'),
    W('to', 1.42, 1.55, 'speaker_1'),
    W('ship.', 1.57, 1.9, 'speaker_1'),
  ];
  const cleaned = cleanCaptionWords(words).map((w) => w.text);
  assert.deepEqual(cleaned, ['ship', 'messy.', 'And,', 'to', 'ship.']);
  const caps = phraseCaptions(words, { captionsStyle: 'subtitles' });
  assert.equal(caps.some((c) => /\bUm\b/i.test(c.text)), false);
  assert.equal(caps.some((c) => /\bAnd, and\b/i.test(c.text)), false);
});

test('speaker sides stay opposite when close-up faces sit near the middle', () => {
  const shots = [
    { start: 0, end: 2, kind: 'wide', cx: 0.5 },
    { start: 2, end: 4, kind: 'single-left', cx: 0.46 },
    { start: 4, end: 6, kind: 'single-left', cx: 0.48 },
  ];
  const samples = [
    { t: 0.2, faces: [{ cx: 0.28, mouth: 0.20 }, { cx: 0.74, mouth: 0.18 }] },
    { t: 0.6, faces: [{ cx: 0.28, mouth: 0.34 }, { cx: 0.74, mouth: 0.18 }] },
    { t: 1.0, faces: [{ cx: 0.28, mouth: 0.21 }, { cx: 0.74, mouth: 0.19 }] },
    { t: 1.4, faces: [{ cx: 0.28, mouth: 0.22 }, { cx: 0.74, mouth: 0.36 }] },
    { t: 1.8, faces: [{ cx: 0.28, mouth: 0.20 }, { cx: 0.74, mouth: 0.22 }] },
  ];
  const words = [
    W('Host', 0.3, 0.9, 'speaker_0'),
    W('talks.', 0.9, 1.2, 'speaker_0'),
    W('Guest', 1.3, 1.8, 'speaker_1'),
    W('answers.', 1.8, 2.2, 'speaker_1'),
  ];
  const sides = mapSpeakerSides(shots, words, samples);
  assert.equal(sides.speaker_0, 'left');
  assert.equal(sides.speaker_1, 'right');
});

test('shot classification: single left, single right, wide two-shot, and a false two-face sample does not win the shot', () => {
  assert.equal(classifyShot([{ cx: 0.27, cy: 0.4, w: 0.12, h: 0.22, score: 0.9 }]).kind, 'single-left');
  assert.equal(classifyShot([{ cx: 0.74, cy: 0.4, w: 0.12, h: 0.22, score: 0.9 }]).kind, 'single-right');
  assert.equal(classifyShot([
    { cx: 0.28, cy: 0.4, w: 0.11, h: 0.2, score: 0.9 },
    { cx: 0.73, cy: 0.41, w: 0.11, h: 0.2, score: 0.88 },
  ]).kind, 'wide');
  // A tiny second detection beside one face is not a two-shot.
  assert.equal(classifyShot([
    { cx: 0.24, cy: 0.4, w: 0.14, h: 0.24, score: 0.92 },
    { cx: 0.31, cy: 0.42, w: 0.03, h: 0.04, score: 0.7 },
  ]).kind, 'single-left');
  const samples = [
    { t: 26.6, faces: [{ cx: 0.73, cy: 0.4, w: 0.13, h: 0.22, score: 0.9 }] },
    { t: 26.8, faces: [{ cx: 0.74, cy: 0.4, w: 0.13, h: 0.22, score: 0.9 }] },
    { t: 27.0, faces: [{ cx: 0.72, cy: 0.41, w: 0.12, h: 0.21, score: 0.9 }] },
    { t: 27.2, faces: [{ cx: 0.28, cy: 0.4, w: 0.1, h: 0.2, score: 0.8 }, { cx: 0.74, cy: 0.4, w: 0.12, h: 0.21, score: 0.85 }] },
    { t: 27.4, faces: [{ cx: 0.73, cy: 0.4, w: 0.13, h: 0.22, score: 0.9 }] },
  ];
  const track = classifyShotTrack(samples);
  assert.equal(track.kind, 'single-right', JSON.stringify(track.votes));
});

test('Scribe spacing tokens are ignored and speaker_id is kept', () => {
  const words = loadWords({
    words: [
      { text: 'Hey,', start: 0.1, end: 0.3, type: 'word', speaker_id: 'speaker_0' },
      { text: ' ', start: 0.3, end: 0.4, type: 'spacing', speaker_id: 'speaker_0' },
      { text: 'there.', start: 0.4, end: 0.7, type: 'word', speaker_id: 'speaker_0' },
    ],
  });
  assert.deepEqual(words.map((w) => w.text), ['Hey,', 'there.']);
  assert.equal(words[0].speaker, 'speaker_0');
});

test('vision finds a hard cut between two solid shots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fable-shot-'));
  const src = join(dir, 'cuts.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=8:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=8:d=1.2',
    '-filter_complex', '[0][1]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const ranges = join(dir, 'ranges.json');
  const out = join(dir, 'vision.json');
  writeFileSync(ranges, JSON.stringify([{ start: 0, end: 2.4 }]));
  const py = spawnSync('python', [join(dirname(fileURLToPath(import.meta.url)), '..', 'tools/podcast_vision.py'), src, out, ranges], { encoding: 'utf8' });
  try {
    assert.equal(py.status, 0, py.stderr);
    const vision = JSON.parse(spawnSync('python', ['-c', `import json; print(open(${JSON.stringify(out)}).read())`], { encoding: 'utf8' }).stdout);
    assert.ok(vision.ranges[0].cuts.length >= 1, JSON.stringify(vision.ranges[0].cuts));
    assert.ok(vision.ranges[0].shots.length >= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audio stays aligned on a source with offset timestamps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fable-sync-'));
  const src = join(dir, 'offset.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=24:d=5',
    '-f', 'lavfi', '-i', 'aevalsrc=0.6*sin(2*PI*(400+180*t)*t):s=48000:d=5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'base.mp4')], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const shifted = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, 'base.mp4'), '-c', 'copy', '-output_ts_offset', '1.7', src], { encoding: 'utf8' });
  assert.equal(shifted.status, 0, shifted.stderr);
  const probed = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', src], { encoding: 'utf8' });
  assert.ok(Number(probed.stdout) > 1, probed.stdout);
  const transcript = join(dir, 'words.json');
  const plan = join(dir, 'plan.json');
  writeFileSync(transcript, JSON.stringify({ words: [
    { text: 'Stay', start: 0.4, end: 0.8, type: 'word', speaker_id: 'speaker_0' },
    { text: 'with', start: 0.85, end: 1.1, type: 'word', speaker_id: 'speaker_0' },
    { text: 'the', start: 1.15, end: 1.3, type: 'word', speaker_id: 'speaker_0' },
    { text: 'sound.', start: 1.35, end: 1.8, type: 'word', speaker_id: 'speaker_0' },
    { text: 'Keep', start: 2.2, end: 2.5, type: 'word', speaker_id: 'speaker_0' },
    { text: 'going.', start: 2.55, end: 3.1, type: 'word', speaker_id: 'speaker_0' },
  ] }));
  writeFileSync(plan, JSON.stringify([{ id: 'sync', start: 0.4, end: 3.15, hook: 'Stay with the sound' }]));
  try {
    const outDir = join(dir, 'out');
    await runPodcast({ source: src, transcriptPath: transcript, planPath: plan, outDir, captionsStyle: 'subtitles', log: () => {} });
    const report = JSON.parse(spawnSync('python', ['-c', `import json; print(open(${JSON.stringify(join(outDir, 'sync.json'))}).read())`], { encoding: 'utf8' }).stdout);
    assert.ok(Math.abs(report.audioOffset) <= 0.05, `audio offset ${report.audioOffset}s`);
    assert.ok(Math.abs(report.audioOffsetEnd) <= 0.06, `end audio offset ${report.audioOffsetEnd}s`);
    const srcWav = join(dir, 'src.wav'), outWav = join(dir, 'out.wav');
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, 'base.mp4'), '-ss', String(report.start), '-t', String(report.duration), '-ac', '1', '-ar', '16000', srcWav]);
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', join(outDir, 'sync.mp4'), '-t', String(report.duration), '-ac', '1', '-ar', '16000', outWav]);
    const offset = audioOffsetSeconds(srcWav, outWav);
    assert.ok(Math.abs(offset) <= 0.05, `measured offset ${offset}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
