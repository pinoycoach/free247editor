// Fable podcast clip mode: a 16:9 multi-camera recording, a word-level speaker-labeled
// transcript, and a clips plan in; ready-to-post 9:16 clips out. Local FFmpeg + OpenCV only.
//
// Pure helpers (captions, endings, shot class, crop) live here so tests can import them.
// Vision is tools/podcast_vision.py. fable.mjs podcast calls runPodcast().
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = join(ROOT, 'fable', 'fonts');
const r3 = (n) => Math.round(n * 1000) / 1000;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const SENTENCE_END = /[.!?]["')\]]*$/;
const WEAK_END = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'and', 'or', 'but', 'in', 'on', 'at', 'with', 'from', 'by', 'as', 'is', 'are', 'was', 'be', 'into', 'than']);
const BACKCHANNEL = /^(yeah|yes|yep|yup|right|ok|okay|mm+|hmm+|mhm+|uh-?huh|mm-?hmm|ah|oh|oof|wow|exactly|sure|true)$/i;

export function pythonBin() {
  for (const cmd of ['python', 'python3']) {
    const r = spawnSync(cmd, ['-c', 'print(1)'], { encoding: 'utf8' });
    if (r.status === 0) return cmd;
  }
  throw new Error('Python is required for podcast face tracking');
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  if (r.error) throw new Error(`${cmd} could not start: ${r.error.message}`);
  if (r.status !== 0) {
    const tail = `${r.stdout || ''}\n${r.stderr || ''}`.split('\n').filter(Boolean).slice(-12).join('\n');
    throw new Error(`${cmd} failed (${r.status}):\n${tail}`);
  }
  return r;
}

export function loadWords(transcript) {
  const raw = Array.isArray(transcript) ? transcript : (transcript?.words || []);
  return raw
    .filter((w) => w && (w.type == null || w.type === 'word') && String(w.text || '').trim())
    .map((w) => ({
      text: String(w.text).trim(),
      start: Number(w.start),
      end: Number(w.end),
      speaker: w.speaker_id || w.speaker || 'speaker_0',
    }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

export function loadPlan(plan) {
  const clips = Array.isArray(plan) ? plan : (plan?.clips || []);
  if (!clips.length) throw new Error('the clips plan has no clips');
  return clips.map((c, i) => {
    const start = Number(c.start), end = Number(c.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error(`clip ${c.id || i + 1}: start and end must be seconds`);
    const ranges = Array.isArray(c.ranges) && c.ranges.length ? c.ranges.map(([a, b]) => [Number(a), Number(b)]) : [[start, end]];
    return { id: String(c.id || `clip-${String(i + 1).padStart(2, '0')}`), start, end, hook: c.hook ? String(c.hook) : '', speaker: c.speaker || null, ranges };
  });
}

export function isBackchannel(text) {
  return BACKCHANNEL.test(String(text || '').toLowerCase().replace(/[^a-z'-]/g, ''));
}

export function dropBackchannels(words) {
  return words.filter((w, i) => {
    if (!isBackchannel(w.text)) return true;
    const prev = [...words.slice(0, i)].reverse().find((x) => !isBackchannel(x.text));
    const next = words.slice(i + 1).find((x) => !isBackchannel(x.text));
    let active = null;
    if (prev && next && prev.speaker === next.speaker) active = prev.speaker;
    else if (next && (!prev || (next.start - w.end) <= (w.start - prev.end))) active = next.speaker;
    else active = prev?.speaker || next?.speaker || null;
    return !active || w.speaker === active;
  });
}

export function sentenceStartTime(words, t) {
  if (!words.length) return t;
  let i = words.findIndex((w) => w.end > t - 0.02);
  if (i < 0) return words[words.length - 1].start;
  if (i > 0 && words[i].start >= t - 0.02 && SENTENCE_END.test(words[i - 1].text)) return words[i].start;
  while (i > 0 && !SENTENCE_END.test(words[i - 1].text) && words[i].start - words[i - 1].end < 1.25) i -= 1;
  return words[i].start;
}

export function refineClipWindow(words, clip) {
  const ranges = (clip.ranges || [[clip.start, clip.end]]).map(([a, b]) => [a, b]);
  const start = r3(Math.max(0, sentenceStartTime(words, ranges[0][0])));
  ranges[0][0] = start;
  const planEnd = ranges[ranges.length - 1][1];
  const lastRangeStart = ranges[ranges.length - 1][0];
  const inLast = words.filter((w) => w.end > lastRangeStart - 0.02 && w.start < planEnd);
  const content = inLast.filter((w) => !isBackchannel(w.text));
  const counts = {};
  for (const w of content) counts[w.speaker] = (counts[w.speaker] || 0) + 1;
  const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  const lastHeard = content[content.length - 1] || inLast[inLast.length - 1];
  // A plan that overshoots into the next speaker still ends on the person who carried the clip.
  const speaker = clip.speaker || dominant || lastHeard?.speaker || null;
  let last = null;
  for (const w of words) {
    if (w.start >= planEnd) break;
    if (speaker && w.speaker !== speaker) continue;
    if (isBackchannel(w.text) && w.speaker !== speaker) continue;
    if (w.end > lastRangeStart - 0.05) last = w;
  }
  if (!last) last = lastHeard;
  if (last) {
    let idx = words.indexOf(last);
    while (idx >= 0 && idx + 1 < words.length) {
      const nxt = words[idx + 1];
      if (SENTENCE_END.test(words[idx].text)) break;
      if (speaker && nxt.speaker !== speaker) break;
      if (nxt.start - words[idx].end > 1.0) break;
      idx += 1;
      last = nxt;
    }
  }
  let end = last ? last.end + 0.2 : planEnd;
  const nextOther = last ? words.find((w) => w.speaker !== last.speaker && w.start >= last.end - 0.01 && !isBackchannel(w.text)) : null;
  if (nextOther) end = Math.min(end, Math.max(last.end, nextOther.start - 0.02));
  if (last) end = Math.max(end, last.end);
  end = r3(end);
  ranges[ranges.length - 1][1] = end;
  const cleaned = ranges
    .map(([a, b], i) => [r3(i === 0 ? start : a), r3(i === ranges.length - 1 ? end : b)])
    .filter(([a, b]) => b - a >= 0.2);
  if (!cleaned.length) throw new Error(`clip ${clip.id}: refined window is empty`);
  return { start: cleaned[0][0], end: cleaned[cleaned.length - 1][1], ranges: cleaned, speaker, lastWord: last };
}

export function applyCaptionCase(text, captionsStyle) {
  return captionsStyle === 'subtitles' ? text : String(text).toUpperCase();
}

function bare(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9']/g, '');
}

function layoutLines(group) {
  const words = group.map((w) => w.text);
  if (words.length <= 5) return [words.join(' ')];
  const maxFirst = Math.min(5, words.length - 1);
  const minFirst = Math.max(1, words.length - 5);
  let best = Math.min(5, Math.ceil(words.length / 2));
  for (let i = Math.min(maxFirst, Math.max(best, minFirst)); i >= minFirst; i--) {
    if (words.length - i <= 5 && !WEAK_END.has(bare(words[i - 1]))) { best = i; break; }
  }
  if (words.length - best > 5) best = words.length - 5;
  if (best > 5) best = 5;
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function phraseCaptions(words, { captionsStyle = 'word', maxWords = 10 } = {}) {
  const src = dropBackchannels(words).filter((w) => w.text);
  const groups = [];
  let g = [];
  const flush = () => { if (g.length) { groups.push(g); g = []; } };
  for (const w of src) {
    if (g.length) {
      const prev = g[g.length - 1];
      const gap = w.start - prev.end;
      const speakerChange = w.speaker !== prev.speaker;
      const sentence = SENTENCE_END.test(prev.text);
      const clause = /[,;:]["')\]]*$/.test(prev.text) && g.length >= 3;
      if (speakerChange || gap > 0.42 || sentence || g.length >= maxWords || clause || (g.length >= 5 && gap > 0.2)) flush();
      else if (g.length >= 8 && /[,;:]["')\]]*$/.test(prev.text) === false && SENTENCE_END.test(w.text) && g.length + 1 > maxWords) flush();
    }
    g.push(w);
  }
  flush();
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].length === 1 && i > 0 && groups[i][0].speaker === groups[i - 1].at(-1).speaker
      && !SENTENCE_END.test(groups[i - 1].at(-1).text)) {
      if (groups[i - 1].length + 1 <= maxWords) {
        groups[i - 1] = groups[i - 1].concat(groups[i]);
        groups.splice(i, 1);
        i -= 1;
      } else if (groups[i - 1].length >= 6) {
        const moved = groups[i - 1].splice(-2);
        groups[i] = moved.concat(groups[i]);
      }
    }
  }
  return groups.map((group, i) => {
    const lines = layoutLines(group).map((line) => applyCaptionCase(line, captionsStyle));
    const start = r3(Math.max(0, group[0].start - 0.04));
    const next = groups[i + 1]?.[0].start;
    const end = r3(Math.min(next != null ? next - 0.04 : group.at(-1).end + 0.28, group.at(-1).end + 0.55));
    return { start, end: Math.max(end, start + 0.2), lines, text: lines.join(' '), speaker: group[0].speaker, words: group };
  });
}

export function classifyShot(faces) {
  const fs = (faces || []).filter((f) => (f.w || 0) >= 0.04 && (f.h || 0) >= 0.05 && (f.cx || 0) >= 0.06 && (f.cx || 0) <= 0.94 && (f.score == null || f.score >= 0.55));
  const sorted = [...fs].sort((a, b) => a.cx - b.cx);
  if (sorted.length >= 2 && sorted[sorted.length - 1].cx - sorted[0].cx >= 0.22) {
    return { kind: 'wide', faces: [sorted[0], sorted[sorted.length - 1]], cx: (sorted[0].cx + sorted[sorted.length - 1].cx) / 2 };
  }
  if (sorted.length >= 1) {
    const f = sorted.reduce((a, b) => ((a.w * a.h) >= (b.w * b.h) ? a : b));
    return { kind: f.cx < 0.5 ? 'single-left' : 'single-right', faces: [f], cx: f.cx, top: f.top, chin: f.chin };
  }
  return { kind: 'unknown', faces: [], cx: 0.5 };
}

export function classifyShotTrack(samples) {
  const votes = { wide: 0, 'single-left': 0, 'single-right': 0, unknown: 0 };
  const classified = (samples || []).map((s) => ({ ...s, shot: classifyShot(s.faces) }));
  for (const s of classified) votes[s.shot.kind] += 1;
  const ranked = Object.entries(votes).filter(([k]) => k !== 'unknown').sort((a, b) => b[1] - a[1]);
  const kind = ranked[0] && ranked[0][1] > 0 ? ranked[0][0] : 'unknown';
  const used = classified.filter((s) => s.shot.kind === kind);
  const cxVals = used.map((s) => s.shot.cx).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  const mid = cxVals.length ? cxVals[Math.floor(cxVals.length / 2)] : 0.5;
  const kept = cxVals.filter((n) => Math.abs(n - mid) <= 0.12);
  const cx = kept.length ? kept[Math.floor(kept.length / 2)] : mid;
  const tops = used.flatMap((s) => s.shot.faces.map((f) => f.top)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  const chins = used.flatMap((s) => s.shot.faces.map((f) => f.chin)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  return {
    kind, cx, votes, samples: classified,
    top: tops.length ? tops[Math.floor(tops.length * 0.1)] : 0.15,
    chin: chins.length ? chins[Math.floor(chins.length * 0.9)] : 0.55,
  };
}

export function mapSpeakerSides(shots, words) {
  const votes = {};
  const add = (speaker, side) => {
    if (!speaker || !side) return;
    votes[speaker] ||= { left: 0, right: 0 };
    votes[speaker][side] += 1;
  };
  for (const shot of shots) {
    if (shot.kind !== 'single-left' && shot.kind !== 'single-right') continue;
    const side = shot.kind === 'single-left' ? 'left' : 'right';
    const mid = (shot.start + shot.end) / 2;
    const spoken = speakerAt(words, mid);
    add(spoken, side);
  }
  const speakers = [...new Set(words.map((w) => w.speaker))];
  const sides = {};
  for (const sp of speakers) {
    const v = votes[sp] || { left: 0, right: 0 };
    sides[sp] = v.left === v.right ? null : (v.left > v.right ? 'left' : 'right');
  }
  const known = Object.values(sides).filter(Boolean);
  if (speakers.length >= 2 && known.length < 2) {
    const ordered = speakers.slice().sort();
    if (!sides[ordered[0]]) sides[ordered[0]] = 'left';
    if (!sides[ordered[1]]) sides[ordered[1]] = sides[ordered[0]] === 'left' ? 'right' : 'left';
  }
  for (const sp of speakers) if (!sides[sp]) sides[sp] = 'left';
  return sides;
}

export function speakerAt(words, t) {
  let best = null;
  for (const w of words) {
    if (w.start - 0.04 <= t && t <= w.end + 0.04) return w.speaker;
    if (w.end <= t) best = w;
  }
  return best?.speaker || words[0]?.speaker || 'speaker_0';
}

function clampCrop(cx, frameW, cropW) {
  const x = Math.round(cx * frameW - cropW / 2);
  return Math.max(0, Math.min(frameW - cropW, x));
}

function faceForSide(faces, side) {
  if (!faces?.length) return null;
  const sorted = [...faces].sort((a, b) => a.cx - b.cx);
  return side === 'right' ? sorted[sorted.length - 1] : sorted[0];
}

export function planCrops({ shots, samples, words, frameW, frameH, speakerSides }) {
  const cropW = even(frameH * 9 / 16);
  const cropH = frameH;
  const sides = speakerSides || mapSpeakerSides(shots, words);
  const decisions = [];
  for (const shot of shots) {
    const inside = (samples || []).filter((s) => s.t >= shot.start - 0.01 && s.t < shot.end - 0.01);
    const track = classifyShotTrack(inside);
    const kind = track.kind === 'unknown' ? (shot.kind || 'unknown') : track.kind;
    if (kind === 'wide') {
      const keys = [];
      let prevX = null;
      const step = 0.1;
      for (let t = shot.start; t < shot.end - 0.001; t = r3(t + step)) {
        const sample = nearestSample(inside, t) || nearestSample(samples, t);
        const spoken = speakerAt(words, t + 0.05);
        const side = sides[spoken] || 'left';
        const face = faceForSide(sample?.faces, side);
        const cx = face ? face.cx : (side === 'right' ? 0.72 : 0.28);
        let x = clampCrop(cx, frameW, cropW);
        if (prevX != null) x = Math.round(prevX + 0.35 * (x - prevX));
        if (prevX != null && Math.abs(x - prevX) < 6) x = prevX;
        keys.push({ t: r3(t - shot.start), x, speaker: spoken, side });
        prevX = x;
      }
      if (!keys.length) keys.push({ t: 0, x: clampCrop(track.cx, frameW, cropW), speaker: speakerAt(words, shot.start), side: 'left' });
      decisions.push({
        start: shot.start, end: shot.end, kind: 'wide', cropW, cropH,
        x: keys[0].x, keys, top: track.top, chin: track.chin, hold: false,
      });
    } else {
      const cx = Number.isFinite(track.cx) ? track.cx : 0.5;
      const x = clampCrop(kind === 'unknown' ? 0.5 : cx, frameW, cropW);
      decisions.push({
        start: shot.start, end: shot.end, kind, cropW, cropH, x, keys: [{ t: 0, x }],
        top: track.top, chin: track.chin, hold: false,
      });
    }
  }
  return { cropW, cropH, decisions, speakerSides: sides };
}

function nearestSample(samples, t) {
  if (!samples?.length) return null;
  let best = samples[0], dist = Math.abs(samples[0].t - t);
  for (const s of samples) {
    const d = Math.abs(s.t - t);
    if (d < dist) { best = s; dist = d; }
  }
  return best;
}

export function cropSendcmd(decision) {
  const lines = [];
  for (const k of decision.keys) lines.push(`${k.t.toFixed(3)} crop x ${k.x};`);
  return lines.join('\n') + '\n';
}

function assTime(t) {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function assEsc(s) {
  return String(s).replace(/[{}\\]/g, '').replace(/\n/g, '\\N');
}

export function wrapHook(hook) {
  const text = String(hook || '').trim();
  if (!text) return [];
  if (text.length <= 28) return [text];
  const words = text.split(/\s+/);
  let best = 1, score = Infinity;
  for (let i = 1; i < words.length; i++) {
    if (WEAK_END.has(bare(words[i - 1]))) continue;
    const d = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
    const punct = /[:–—-]$/.test(words[i - 1]) ? -8 : 0;
    if (d + punct < score) { best = i; score = d + punct; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function hookY(lines, faceTopPx) {
  const block = 36 + Math.max(1, lines.length) * 78;
  const top = 280;
  if (!faceTopPx || top + block + 24 <= faceTopPx) return top;
  return 1180;
}

export function buildPodcastAss({ captions, hook, duration, hookYPos }) {
  const hookLines = wrapHook(hook);
  const styles = [
    'Style: Cap,Montserrat ExtraBold,68,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,6,2,2,70,70,420,1',
    'Style: Hook,Montserrat ExtraBold,62,&H00000000,&H00000000,&H00000000,&H004DD8FF,-1,0,0,0,100,100,0,0,3,18,0,8,60,60,0,1',
  ];
  const ev = [];
  if (hookLines.length) {
    ev.push(`Dialogue: 1,${assTime(0)},${assTime(duration)},Hook,,0,0,0,,{\\pos(540,${hookYPos})}${hookLines.map(assEsc).join('\\N')}`);
  }
  for (const c of captions) {
    ev.push(`Dialogue: 0,${assTime(c.start)},${assTime(Math.min(c.end, duration))},Cap,,0,0,0,,${c.lines.map(assEsc).join('\\N')}`);
  }
  return [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1080', 'PlayResY: 1920', 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles, '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...ev, '',
  ].join('\n');
}

function probe(src) {
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', src]);
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.width);
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  return { duration: Number(j.format.duration), width: v.width, height: v.height, hasAudio: Boolean(a) };
}

function parseLoudnorm(stderr) {
  const i = stderr.lastIndexOf('{');
  const j = stderr.lastIndexOf('}');
  return JSON.parse(stderr.slice(i, j + 1));
}

function measureLoudness(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
  const text = `${r.stderr || ''}`;
  const summary = text.slice(text.lastIndexOf('Integrated loudness'));
  const I = summary.match(/I:\s+(-?[\d.]+) LUFS/);
  const peak = summary.match(/Peak:\s+(-?[\d.]+) dBFS/) || summary.match(/True peak:\s+(-?[\d.]+) dBTP/) || text.match(/Peak:\s+(-?[\d.]+) dBFS/g);
  let tp = null;
  const tpm = text.match(/True peak:\s+(-?[\d.]+) dBTP/g);
  if (tpm?.length) tp = Number(tpm[tpm.length - 1].match(/(-?[\d.]+)/)[1]);
  else if (typeof peak === 'object' && peak?.[1]) tp = Number(peak[1]);
  return { I: I ? Number(I[1]) : null, TP: tp };
}

function detectFreezes(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-vf', 'freezedetect=n=0.0008:d=0.45', '-an', '-f', 'null', '-'], { encoding: 'utf8' });
  return [...String(r.stderr || '').matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
}

function sourceStill(src, ranges) {
  const hits = [];
  for (const [a, b] of ranges) {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-ss', String(a), '-t', String(b - a), '-i', src, '-vf', 'freezedetect=n=0.0008:d=0.45', '-an', '-f', 'null', '-'], { encoding: 'utf8' });
    hits.push(...[...String(r.stderr || '').matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1])));
  }
  return hits;
}

function wordsInRanges(words, ranges) {
  return words.filter((w) => ranges.some(([a, b]) => w.end > a + 0.01 && w.start < b - 0.01));
}

function toOutputTime(t, ranges) {
  let acc = 0;
  for (const [a, b] of ranges) {
    if (t < a) return acc;
    if (t <= b) return acc + (t - a);
    acc += b - a;
  }
  return acc;
}

function renderRange({ src, start, end, decision, cropW, cropH, out, tmp, tag }) {
  const dur = end - start;
  const cmdFile = join(tmp, `${tag}.cmd`);
  writeFileSync(cmdFile, cropSendcmd(decision));
  const vf = `sendcmd=f=${cmdFile.replace(/\\/g, '/')},crop=${cropW}:${cropH}:${decision.x}:0,scale=1080:1920:flags=lanczos,setsar=1,fps=30,format=yuv420p`;
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', start.toFixed(3), '-i', src, '-t', dur.toFixed(3),
    '-vf', vf, '-af', 'aresample=48000', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out]);
}

function concatParts(parts, out, tmp) {
  const list = join(tmp, 'concat.txt');
  writeFileSync(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
}

function contactSheet(video, out, duration) {
  const n = 9;
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', video,
    '-vf', `fps=${(n / Math.max(duration, 0.5)).toFixed(4)},scale=270:-1,tile=3x3`, '-frames:v', '1', out]);
}

export async function runPodcast({ source, transcriptPath, planPath, outDir, captionsStyle = 'word', log = console.log }) {
  source = resolve(source);
  if (!existsSync(source)) throw new Error(`not found: ${source}`);
  if (!existsSync(transcriptPath)) throw new Error(`transcript not found: ${transcriptPath}`);
  if (!existsSync(planPath)) throw new Error(`clips plan not found: ${planPath}`);
  const words = loadWords(JSON.parse(readFileSync(transcriptPath, 'utf8')));
  if (!words.length) throw new Error('the transcript has no words');
  const plan = loadPlan(JSON.parse(readFileSync(planPath, 'utf8')));
  const info = probe(source);
  if (!info.hasAudio) throw new Error(`${basename(source)} has no sound`);
  mkdirSync(outDir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'fable-podcast-'));
  const reports = [];
  try {
    const refined = plan.map((clip) => ({ clip, window: refineClipWindow(words, clip) }));
    const rangesPath = join(tmp, 'ranges.json');
    const visionPath = join(tmp, 'vision.json');
    writeFileSync(rangesPath, JSON.stringify(refined.flatMap(({ window }) => window.ranges.map(([start, end]) => ({ start, end })))));
    log(`podcast: reading shots and faces in ${refined.length} clip window(s)`);
    run(pythonBin(), [join(ROOT, 'tools/podcast_vision.py'), source, visionPath, rangesPath]);
    const vision = JSON.parse(readFileSync(visionPath, 'utf8'));
    let rangeIndex = 0;
    for (const { clip, window } of refined) {
      log(`podcast: ${clip.id} ${window.start.toFixed(2)}-${window.end.toFixed(2)}s`);
      const clipWords = dropBackchannels(wordsInRanges(words, window.ranges));
      const visionRanges = window.ranges.map(() => vision.ranges[rangeIndex++]);
      const shots = [];
      const samples = [];
      visionRanges.forEach((vr, i) => {
        const [a] = window.ranges[i];
        for (const sh of vr.shots) shots.push({ start: sh.start, end: sh.end });
        for (const s of vr.samples) samples.push(s);
        if (!vr.shots.length) shots.push({ start: a, end: window.ranges[i][1] });
      });
      const classifiedShots = shots.map((sh) => {
        const inside = samples.filter((s) => s.t >= sh.start && s.t < sh.end);
        return { ...sh, ...classifyShotTrack(inside) };
      });
      const sides = mapSpeakerSides(classifiedShots, words);
      const cropPlan = planCrops({ shots: classifiedShots, samples, words, frameW: info.width, frameH: info.height, speakerSides: sides });
      const parts = [];
      let partN = 0;
      for (let r = 0; r < window.ranges.length; r++) {
        const [ra, rb] = window.ranges[r];
        const rangeShots = cropPlan.decisions.filter((d) => d.end > ra + 0.02 && d.start < rb - 0.02);
        for (const d of rangeShots) {
          const a = Math.max(d.start, ra), b = Math.min(d.end, rb);
          if (b - a < 0.08) continue;
          const local = { ...d, keys: d.keys.map((k) => ({ ...k, t: Math.max(0, k.t - (a - d.start)) })) };
          if (local.keys.length) local.x = local.keys[0].x;
          const part = join(tmp, `${clip.id}-p${partN++}.mp4`);
          renderRange({ src: source, start: a, end: b, decision: local, cropW: cropPlan.cropW, cropH: cropPlan.cropH, out: part, tmp, tag: `${clip.id}-${partN}` });
          parts.push(part);
        }
      }
      if (!parts.length) throw new Error(`${clip.id}: no crop segments`);
      const cut = join(tmp, `${clip.id}-cut.mp4`);
      if (parts.length === 1) run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', parts[0], '-c', 'copy', cut]);
      else concatParts(parts, cut, tmp);
      const duration = window.ranges.reduce((s, [a, b]) => s + (b - a), 0);
      const caps = phraseCaptions(clipWords.map((w) => ({ ...w, start: toOutputTime(w.start, window.ranges), end: toOutputTime(w.end, window.ranges) })), { captionsStyle });
      const faceTopPx = Math.round((cropPlan.decisions[0]?.top ?? 0.18) * 1920);
      const hookLines = wrapHook(clip.hook);
      let y = hookY(hookLines.length ? hookLines : [''], faceTopPx);
      const chinPx = Math.round((cropPlan.decisions[0]?.chin ?? 0.55) * 1920);
      if (y !== 280 && chinPx + 30 < 1400) y = Math.max(y, chinPx + 36);
      const assPath = join(tmp, `${clip.id}.ass`);
      writeFileSync(assPath, buildPodcastAss({ captions: caps, hook: '', duration, hookYPos: y }));
      const txt = join(tmp, `${clip.id}-txt.mp4`);
      const assFilter = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      const fontsFilter = FONTS.replace(/\\/g, '/').replace(/:/g, '\\:');
      const fontFile = join(FONTS, 'Montserrat-ExtraBold.ttf').replace(/\\/g, '/').replace(/:/g, '\\:');
      const hookFilters = hookLines.map((ln, k) => {
        const text = ln.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\u2019").replace(/%/g, '\\%');
        return `drawtext=fontfile=${fontFile}:text='${text}':fontsize=58:fontcolor=black:box=1:boxcolor=0xFFD84D:boxborderw=18:x=(w-text_w)/2:y=${y + k * 86}`;
      });
      const vf = [`ass=${assFilter}:fontsdir=${fontsFilter}`, ...hookFilters].join(',');
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', cut, '-vf', vf,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'pcm_s16le', txt]);
      const measured = parseLoudnorm(spawnSync('ffmpeg', ['-hide_banner', '-i', txt, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
      const af = `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,alimiter=limit=0.89:level=false,aresample=48000`;
      const outMp4 = join(outDir, `${clip.id}.mp4`);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', txt, '-af', af, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outMp4]);
      const sheet = join(outDir, `${clip.id}-contact.jpg`);
      contactSheet(outMp4, sheet, duration);
      const loudness = measureLoudness(outMp4);
      const freezes = detectFreezes(outMp4);
      const still = sourceStill(source, window.ranges);
      const report = {
        id: clip.id,
        source,
        planned: { start: clip.start, end: clip.end, ranges: clip.ranges },
        start: window.start,
        end: window.end,
        ranges: window.ranges,
        duration: r3(duration),
        speaker: window.speaker,
        lastWord: window.lastWord,
        hook: clip.hook || null,
        hookY: y,
        captionsStyle,
        speakerSides: sides,
        crop: cropPlan.decisions.map((d) => ({
          start: d.start, end: d.end, kind: d.kind, x: d.x, cropW: cropPlan.cropW, cropH: cropPlan.cropH,
          keys: d.kind === 'wide' ? d.keys : undefined, hold: false,
        })),
        captions: caps.map((c) => ({ start: c.start, end: c.end, lines: c.lines, text: c.text })),
        loudness,
        freezes,
        sourceStill: still,
        rendererHolds: freezes.length > 0 && still.length === 0,
        output: outMp4,
        contact: sheet,
      };
      writeFileSync(join(outDir, `${clip.id}.json`), JSON.stringify(report, null, 2) + '\n');
      reports.push(report);
      log(`  wrote ${basename(outMp4)}  ${loudness.I ?? '?'} LUFS  TP ${loudness.TP ?? '?'}  shots ${report.crop.length}${report.rendererHolds ? `  HOLD ${freezes.join(',')}` : still.length ? '  source is nearly still' : ''}`);
    }
    const summary = join(outDir, 'podcast-report.json');
    writeFileSync(summary, JSON.stringify({ source, clips: reports.map((r) => ({ id: r.id, start: r.start, end: r.end, duration: r.duration, loudness: r.loudness, shots: r.crop.length, freezes: r.freezes })) }, null, 2) + '\n');
    return { outDir, reports, summary };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  const source = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--transcript' && args[args.indexOf(a) - 1] !== '--plan' && args[args.indexOf(a) - 1] !== '--out' && args[args.indexOf(a) - 1] !== '--captions');
  const transcriptPath = get('--transcript');
  const planPath = get('--plan');
  const outDir = get('--out') || join(ROOT, 'outbox', 'podcast');
  const captionsStyle = get('--captions') || 'word';
  if (!source || !transcriptPath || !planPath) {
    console.error('usage: node tools/podcast.mjs <video> --transcript scribe.json --plan clips_plan.json [--out dir] [--captions word|subtitles]');
    process.exit(1);
  }
  runPodcast({ source, transcriptPath, planPath, outDir, captionsStyle }).catch((e) => { console.error(e.message); process.exit(1); });
}
