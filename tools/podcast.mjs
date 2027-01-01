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
const WEAK_END = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'and', 'or', 'but', 'in', 'on', 'at', 'with', 'from', 'by', 'as', 'is', 'are', 'was', 'be', 'into', 'than', 'nor', 'so', 'yet']);
const BACKCHANNEL = /^(yeah|yes|yep|yup|right|ok|okay|mm+|hmm+|mhm+|uh-?huh|mm-?hmm|ah|oh|oof|wow|exactly|sure|true)$/i;
const FILLER = /^(u+m+|u+h+|e+r+|a+h+|h+m+|m+h+m+|erm|huh)$/i;
const STUTTER_REPEAT = new Set(['a', 'an', 'the', 'and', 'to', 'i', 'of', 'or', 'but', 'so', 'it', 'you', 'we', 'they', 'that']);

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

export function isFiller(text) {
  const raw = String(text || '').trim();
  if (/^\.\.\.?$/.test(raw)) return true;
  return FILLER.test(raw.toLowerCase().replace(/[^a-z]/g, ''));
}

function stutterFragment(text, next) {
  const raw = String(text || '').trim();
  // A hyphen inside a word, "co-founder", is spelling. Only a trailing fragment can be a stutter.
  if (/[A-Za-z]-[A-Za-z]/.test(raw)) return false;
  const m = raw.match(/^([A-Za-z]+)-/);
  if (!m) return false;
  const stem = m[1].toLowerCase();
  if (stem.length <= 2) return true;
  const nxt = bare(next?.text || '');
  return Boolean(nxt && nxt.startsWith(stem) && nxt.length > stem.length);
}

function captionSpelling(text) {
  return String(text || '').replace(/-+(?=["']*$)/, '').replace(/"+$/g, '');
}

export function cleanCaptionWords(words) {
  const kept = [];
  const src = dropBackchannels(words);
  for (let i = 0; i < src.length; i++) {
    const w = src[i];
    const next = src[i + 1];
    // "you know," is a filler. "you know the answer" is not.
    if (bare(w.text) === 'you' && next && bare(next.text) === 'know' && /,$/.test(String(next.text).trim())) { i += 1; continue; }
    if (isFiller(w.text) || stutterFragment(w.text, next)) continue;
    const prev = kept.at(-1);
    const before = kept.at(-2);
    // "and the and the" is one stuttered restart. A repeated content phrase, "ship messy", stays.
    if (before && prev && next && STUTTER_REPEAT.has(bare(before.text)) && STUTTER_REPEAT.has(bare(prev.text))
      && bare(before.text) !== bare(prev.text)
      && bare(before.text) === bare(w.text) && bare(prev.text) === bare(next.text)
      && w.start - prev.end < 0.55) {
      i += 1;
      continue;
    }
    const third = next && bare(next.text) === bare(w.text);
    // A doubled short word is a stutter. A content word said three times stays.
    if (prev && STUTTER_REPEAT.has(bare(prev.text)) && bare(prev.text) === bare(w.text) && w.start - prev.end < 0.45 && !third && !prev.keptRepeat) {
      prev.end = w.end;
      prev.keptRepeat = true;
      continue;
    }
    kept.push({ ...w, text: captionSpelling(w.text) });
  }
  return kept;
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
  if (i > 0 && words[i].start >= t - 0.02 && SENTENCE_END.test(words[i - 1].text)) {
    // A plan that opens on a backchannel or filler starts on the next spoken sentence.
    while (i < words.length && (isBackchannel(words[i].text) || isFiller(words[i].text))) i += 1;
    return (words[i] || words[words.length - 1]).start;
  }
  while (i > 0 && !SENTENCE_END.test(words[i - 1].text) && words[i].start - words[i - 1].end < 1.25) i -= 1;
  while (i < words.length - 1 && (isBackchannel(words[i].text) || isFiller(words[i].text))) i += 1;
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
    if (isBackchannel(w.text) || isFiller(w.text)) continue;
    if (w.end > lastRangeStart - 0.05) last = w;
  }
  if (!last) last = lastHeard;
  // If the planned end sits on a finished sentence, stop there. Do not take the next sentence.
  const finished = [...words].reverse().find((w) => (!speaker || w.speaker === speaker) && SENTENCE_END.test(w.text) && w.start < planEnd && w.end > lastRangeStart - 0.05);
  if (finished && planEnd <= finished.end + 0.45) last = finished;
  else if (last && !SENTENCE_END.test(last.text)) {
    let idx = words.indexOf(last);
    while (idx >= 0 && idx + 1 < words.length && !SENTENCE_END.test(words[idx].text)) {
      const nxt = words[idx + 1];
      if (speaker && nxt.speaker !== speaker) break;
      if (nxt.start - words[idx].end > 1.0) break;
      idx += 1;
      last = nxt;
    }
  }
  let end = last ? last.end + 0.12 : planEnd;
  const nextWord = last ? words.find((w) => w.start >= last.end - 0.005 && w !== last) : null;
  const nextSpeaker = last ? words.find((w) => w.speaker !== last.speaker && w.start >= last.end - 0.005) : null;
  // Keep the last word complete, then stop before the next word. A short fade covers a tight gap.
  let fadeOut = 0;
  if (last) end = Math.max(end, last.end + 0.04);
  if (nextWord && nextWord.start < end + 0.01) {
    end = Math.min(end, Math.max(last.end + 0.02, nextWord.start - 0.008));
    if (nextWord.start - last.end < 0.16) fadeOut = 0.06;
  }
  if (nextSpeaker && nextSpeaker.start < end) {
    end = Math.min(end, Math.max(last.end + 0.02, nextSpeaker.start - 0.01));
  }
  if (last) end = Math.max(end, last.end + 0.02);
  if (nextWord && end > nextWord.start - 0.004) end = Math.max(last.end, nextWord.start - 0.004);
  end = r3(end);
  ranges[ranges.length - 1][1] = end;
  const cleaned = ranges
    .map(([a, b], i) => [r3(i === 0 ? start : a), r3(i === ranges.length - 1 ? end : b)])
    .filter(([a, b]) => b - a >= 0.2);
  if (!cleaned.length) throw new Error(`clip ${clip.id}: refined window is empty`);
  return { start: cleaned[0][0], end: cleaned[cleaned.length - 1][1], ranges: cleaned, speaker, lastWord: last, fadeOut };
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
  let best = -1, bestScore = Infinity;
  for (let i = minFirst; i <= maxFirst; i++) {
    if (words.length - i > 5) continue;
    const weak = WEAK_END.has(bare(words[i - 1])) ? 20 : 0;
    const score = weak + Math.abs(i - (words.length - i));
    if (score < bestScore) { best = i; bestScore = score; }
  }
  if (best < 1) best = Math.min(5, words.length - 1);
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function phraseCaptions(words, { captionsStyle = 'word', maxWords = 10 } = {}) {
  const src = cleanCaptionWords(words).filter((w) => w.text);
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
      const chars = g.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
      if (speakerChange || gap > 0.42 || sentence || g.length >= maxWords || chars > 42 || clause || (g.length >= 5 && gap > 0.2)) flush();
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
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (group.length <= 5) continue;
    const lines = layoutLines(group);
    const first = lines[0].split(/\s+/);
    if (lines.length < 2 || !WEAK_END.has(bare(first.at(-1)))) continue;
    let cut = -1;
    for (let n = Math.min(5, group.length - 2); n >= 2; n--) {
      if (!WEAK_END.has(bare(group[n - 1].text))) { cut = n; break; }
    }
    if (cut > 0) {
      groups.splice(i, 1, group.slice(0, cut), group.slice(cut));
    }
  }
  // Don't leave a caption event on an article, preposition, or conjunction
  // when that word can start the next event and both still fit.
  const freeSlot = (idx) => {
    if (idx >= groups.length) return false;
    if (groups[idx].length < maxWords) return true;
    if (idx + 1 >= groups.length) return false;
    if (groups[idx][0].speaker !== groups[idx + 1][0].speaker) return false;
    if (!freeSlot(idx + 1)) return false;
    groups[idx + 1].unshift(groups[idx].pop());
    return groups[idx].length < maxWords;
  };
  for (let i = 0; i < groups.length - 1; i++) {
    while (groups[i].length && WEAK_END.has(bare(groups[i].at(-1).text))
      && groups[i][0].speaker === groups[i + 1][0].speaker
      && freeSlot(i + 1)) {
      groups[i + 1].unshift(groups[i].pop());
    }
  }
  for (let i = groups.length - 1; i >= 0; i--) if (!groups[i].length) groups.splice(i, 1);
  return groups.map((group, i) => {
    const lines = layoutLines(group).map((line) => applyCaptionCase(line, captionsStyle));
    const start = r3(Math.max(0, group[0].start - 0.04));
    const next = groups[i + 1]?.[0].start;
    const end = r3(Math.min(next != null ? next - 0.04 : group.at(-1).end + 0.28, group.at(-1).end + 0.55));
    return { start, end: Math.max(end, start + 0.2), lines, text: lines.join(' '), speaker: group[0].speaker, words: group };
  });
}

export function classifyShot(faces) {
  const fs = (faces || []).filter((f) => (f.w || 0) >= 0.03 && (f.w || 0) <= 0.42 && (f.h || 0) >= 0.05 && (f.h || 0) <= 0.85 && (f.cx || 0) >= 0.06 && (f.cx || 0) <= 0.94 && (f.score == null || f.score >= 0.55));
  const sorted = [...fs].sort((a, b) => a.cx - b.cx);
  if (sorted.length >= 2 && sorted[sorted.length - 1].cx - sorted[0].cx >= 0.22) {
    return { kind: 'wide', faces: [sorted[0], sorted[sorted.length - 1]], cx: (sorted[0].cx + sorted[sorted.length - 1].cx) / 2 };
  }
  if (sorted.length >= 1) {
    const f = sorted.reduce((a, b) => ((a.w * a.h) >= (b.w * b.h) ? a : b));
    // One face near the middle is a close-up. Crop to that face, not to an empty center.
    if (sorted.length === 1) return { kind: f.cx < 0.5 ? 'single-left' : 'single-right', faces: [f], cx: f.cx, top: f.top, chin: f.chin };
    // A box in the middle of a two-shot is the gap between the chairs, not a close-up.
    if (Math.abs(f.cx - 0.5) < 0.08) return { kind: 'unknown', faces: [], cx: 0.5 };
    return { kind: f.cx < 0.5 ? 'single-left' : 'single-right', faces: [f], cx: f.cx, top: f.top, chin: f.chin };
  }
  return { kind: 'unknown', faces: [], cx: 0.5 };
}

export function splitShotsOnFaces(shots, samples) {
  const out = [];
  for (const shot of shots || []) {
    const inside = (samples || []).filter((s) => s.t >= shot.start - 0.01 && s.t < shot.end - 0.01);
    let start = shot.start;
    let prev = null;
    let pending = null;
    let pendingAt = 0;
    for (const s of inside) {
      const kind = classifyShot(s.faces).kind;
      if (kind === 'unknown') continue;
      if (!prev) { prev = kind; continue; }
      if (kind === prev) { pending = null; continue; }
      if (pending !== kind) { pending = kind; pendingAt = s.t; continue; }
      if (s.t - pendingAt >= 0.15 && pendingAt - start >= 0.12) {
        out.push({ start, end: pendingAt });
        start = pendingAt;
        prev = kind;
        pending = null;
      }
    }
    if (shot.end - start >= 0.04) out.push({ start, end: shot.end });
  }
  return out.length ? out : shots;
}

export function classifyShotTrack(samples) {
  const votes = { wide: 0, 'single-left': 0, 'single-right': 0, unknown: 0 };
  const classified = (samples || []).map((s) => ({ ...s, shot: classifyShot(s.faces) }));
  for (const s of classified) votes[s.shot.kind] += 1;
  const ranked = Object.entries(votes).filter(([k]) => k !== 'unknown').sort((a, b) => b[1] - a[1]);
  const known = ranked.reduce((n, [, v]) => n + v, 0);
  // A two-shot that the detector sometimes reads as one wide blob is still a wide shot.
  const kind = votes.wide >= 2 && votes.wide >= known * 0.25 ? 'wide' : (ranked[0] && ranked[0][1] > 0 ? ranked[0][0] : 'unknown');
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

export function mapSpeakerSides(shots, words, samples = []) {
  const votes = {};
  const add = (speaker, side, weight = 1) => {
    if (!speaker || !side) return;
    votes[speaker] ||= { left: 0, right: 0 };
    votes[speaker][side] += weight;
  };
  // Wide shots: the face whose mouth changes more is the one talking.
  for (const shot of shots) {
    if (shot.kind !== 'wide') continue;
    const inside = (samples || []).filter((s) => s.t >= shot.start && s.t < shot.end && (s.faces || []).length >= 2);
    for (let i = 1; i < inside.length; i++) {
      const prev = [...inside[i - 1].faces].sort((a, b) => a.cx - b.cx);
      const cur = [...inside[i].faces].sort((a, b) => a.cx - b.cx);
      const dL = Math.abs((cur[0].mouth || 0) - (prev[0].mouth || 0));
      const dR = Math.abs((cur.at(-1).mouth || 0) - (prev.at(-1).mouth || 0));
      if (Math.abs(dL - dR) < 0.004) continue;
      add(speakerAt(words, inside[i].t), dL > dR ? 'left' : 'right', 2);
    }
  }
  // Close-ups vote by where the face sits. A mouth-motion vote on a wide shot is noisy,
  // so a close-up that is even slightly off center counts, and it outweighs the wide vote.
  for (const shot of shots) {
    if (shot.kind === 'wide' || !Number.isFinite(shot.cx)) continue;
    // A close-up framed near the middle does not say which seat the speaker uses.
    if (Math.abs(shot.cx - 0.5) < 0.07) continue;
    const side = shot.cx < 0.5 ? 'left' : 'right';
    add(speakerAt(words, (shot.start + shot.end) / 2), side, 6);
  }
  const speakers = [...new Set(words.map((w) => w.speaker))];
  const sides = {};
  // Wide-shot mouth motion is the seat map. A close-up can be a reaction shot,
  // so it only decides a side when the wide shots did not.
  const wideVotes = {};
  for (const shot of shots) {
    if (shot.kind !== 'wide') continue;
    const inside = (samples || []).filter((s) => s.t >= shot.start && s.t < shot.end && (s.faces || []).length >= 2);
    for (let i = 1; i < inside.length; i++) {
      const prev = [...inside[i - 1].faces].sort((a, b) => a.cx - b.cx);
      const cur = [...inside[i].faces].sort((a, b) => a.cx - b.cx);
      const dL = Math.abs((cur[0].mouth || 0) - (prev[0].mouth || 0));
      const dR = Math.abs((cur.at(-1).mouth || 0) - (prev.at(-1).mouth || 0));
      if (Math.abs(dL - dR) < 0.004) continue;
      const sp = speakerAt(words, inside[i].t);
      wideVotes[sp] ||= { left: 0, right: 0 };
      wideVotes[sp][dL > dR ? 'left' : 'right'] += 1;
    }
  }
  for (const sp of speakers) {
    const wide = wideVotes[sp];
    if (wide && wide.left !== wide.right) sides[sp] = wide.left > wide.right ? 'left' : 'right';
    else {
      const v = votes[sp] || { left: 0, right: 0 };
      sides[sp] = v.left === v.right ? null : (v.left > v.right ? 'left' : 'right');
    }
  }
  if (speakers.length >= 2) {
    const [a, b] = speakers.slice().sort();
    if (sides[a] && sides[b] && sides[a] === sides[b]) {
      const score = (sp) => Math.abs((votes[sp]?.left || 0) - (votes[sp]?.right || 0));
      const weaker = score(a) <= score(b) ? a : b;
      sides[weaker] = sides[weaker] === 'left' ? 'right' : 'left';
    }
    if (speakers.length >= 2 && sides[speakers[0]] && sides[speakers[1]] && sides[speakers[0]] === sides[speakers[1]]) {
      sides[speakers[1]] = sides[speakers[0]] === 'left' ? 'right' : 'left';
    }
    if (!sides[a] && !sides[b]) { sides[a] = 'left'; sides[b] = 'right'; }
    else if (!sides[a]) sides[a] = sides[b] === 'left' ? 'right' : 'left';
    else if (!sides[b]) sides[b] = sides[a] === 'left' ? 'right' : 'left';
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

function speakerHold(words, t) {
  const spoken = speakerAt(words, t);
  const word = words.find((w) => w.speaker === spoken && w.start - 0.04 <= t && t <= w.end + 0.2);
  if (word && BACKCHANNEL.test(String(word.text || '').toLowerCase().replace(/[^a-z']/g, ''))) return null;
  return spoken;
}

function wideKeys({ shot, samples, words, sides, frameW, cropW, track }) {
  // Stay on a speaker until the other person has talked for about 1.5 s.
  // Short answers and backchannels do not pull the crop across the two-shot.
  const step = 1 / 24;
  const samplesAt = [];
  for (let t = shot.start; t < shot.end - 0.001; t = r3(t + step)) {
    const spoken = speakerHold(words, t);
    samplesAt.push({ t, spoken });
  }
  let held = samplesAt.find((s) => s.spoken)?.spoken || speakerAt(words, shot.start);
  let pending = null;
  let pendingSince = 0;
  const sideAt = [];
  for (const s of samplesAt) {
    if (!s.spoken || s.spoken === held) {
      pending = null;
    } else if (pending !== s.spoken) {
      pending = s.spoken;
      pendingSince = s.t;
    } else if (s.t - pendingSince >= 1.5) {
      held = pending;
      pending = null;
    }
    sideAt.push({ t: s.t, side: sides[held] || 'left', speaker: held });
  }
  const keys = [];
  let prevX = null;
  let targetX = null;
  for (const s of sideAt) {
    const sample = nearestSample(samples, s.t);
    const usable = (sample?.faces || []).filter((f) => (f.w || 0) >= 0.03 && (f.w || 0) <= 0.42 && (f.cx < 0.42 || f.cx > 0.58));
    const face = usable.length >= 2 ? faceForSide(usable, s.side) : null;
    // One detected face in a two-shot is not enough to reframe. Hold the last good crop.
    const cx = face ? face.cx : null;
    const want = cx == null ? (prevX ?? targetX ?? clampCrop(s.side === 'right' ? 0.72 : 0.28, frameW, cropW)) : clampCrop(cx, frameW, cropW);
    if (targetX == null) targetX = want;
    // Ease toward the new side over about 10 frames instead of jumping.
    if (Math.abs(want - targetX) > 40) targetX = want;
    // A shot starts on its crop. The ease is only for a speaker change inside the shot.
    let x = prevX == null ? targetX : Math.round(prevX + (targetX - prevX) * 0.28);
    if (prevX != null && Math.abs(targetX - prevX) <= 6) x = targetX;
    keys.push({ t: r3(s.t - shot.start), x, speaker: s.speaker, side: s.side });
    prevX = x;
  }
  if (!keys.length) keys.push({ t: 0, x: clampCrop(track.cx, frameW, cropW), speaker: speakerAt(words, shot.start), side: 'left' });
  return keys;
}

function faceForSide(faces, side) {
  if (!faces?.length) return null;
  const sorted = [...faces].sort((a, b) => a.cx - b.cx);
  return side === 'right' ? sorted[sorted.length - 1] : sorted[0];
}

export function planCrops({ shots, samples, words, frameW, frameH, speakerSides }) {
  const cropW = even(frameH * 9 / 16);
  const cropH = frameH;
  const sides = speakerSides || mapSpeakerSides(shots, words, samples);
  const decisions = [];
  for (const shot of shots) {
    const inside = (samples || []).filter((s) => s.t >= shot.start - 0.01 && s.t < shot.end - 0.01);
    const track = classifyShotTrack(inside);
    const kind = track.kind === 'unknown' ? (shot.kind || 'unknown') : track.kind;
    if (kind === 'wide') {
      const keys = wideKeys({ shot, samples: inside.length ? inside : samples, words, sides, frameW, cropW, track });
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

export function hookY(lines, faceTopPx, chinPx = 0) {
  const block = 36 + Math.max(1, lines.length) * 78;
  const top = 280;
  if (!faceTopPx || top + block + 28 <= faceTopPx) return top;
  const below = Math.round((chinPx || faceTopPx) + 36);
  if (below + block < 1320) return below;
  return top;
}

export function chooseHookY(samples, lines) {
  return chooseHookLayout(samples, lines.join(' ')).y;
}

function hookBox(y, lineCount, fontSize, border, step) {
  const top = y - border;
  const bottom = y + Math.max(0, lineCount - 1) * step + fontSize + border;
  return { top, bottom };
}

function faceHits(faces, box) {
  return faces.filter((f) => {
    const top = (f.top ?? 0.2) * 1920;
    const chin = (f.chin ?? ((f.top ?? 0.2) + (f.h ?? 0.2))) * 1920;
    return box.bottom > top + 4 && box.top < chin - 4;
  }).length;
}

export function chooseHookLayout(samples, hook) {
  const faces = (samples || []).flatMap((s) => s.faces || []);
  const normal = wrapHook(hook);
  const two = wrapHookTwo(hook);
  const candidates = [
    { name: 'top', lines: normal.length ? normal : [''], y: 280, fontSize: 58, border: 18, step: 86 },
    { name: 'small-top', lines: two.length ? two : [''], y: 168, fontSize: 40, border: 12, step: 62 },
    { name: 'lower', lines: normal.length ? normal : [''], y: 1180, fontSize: 58, border: 18, step: 86 },
  ];
  let best = candidates[0];
  let bestHits = Infinity;
  for (const c of candidates) {
    const box = hookBox(c.y, c.lines.length, c.fontSize, c.border, c.step);
    // Captions sit near the bottom. Keep the lower hook above them.
    if (c.name === 'lower' && box.bottom > 1360) continue;
    const hits = faces.length ? faceHits(faces, box) : 0;
    if (hits < bestHits || (hits === bestHits && c.name === 'top')) {
      best = c;
      bestHits = hits;
    }
  }
  return { ...best, hits: bestHits, faces: faces.length };
}

function wrapHookTwo(hook) {
  const text = String(hook || '').trim();
  if (!text) return [];
  const words = text.split(/\s+/);
  if (words.length < 2) return [text];
  let best = 1, score = Infinity;
  for (let i = 1; i < words.length; i++) {
    if (WEAK_END.has(bare(words[i - 1]))) continue;
    const d = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
    if (d < score) { best = i; score = d; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function buildPodcastAss({ captions, hook, duration, hookYPos }) {
  const hookLines = wrapHook(hook);
  const styles = [
    'Style: Cap,Montserrat ExtraBold,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,96,96,400,1',
    'Style: Hook,Montserrat ExtraBold,62,&H00000000,&H00000000,&H00000000,&H004DD8FF,-1,0,0,0,100,100,0,0,3,18,0,8,60,60,0,1',
  ];
  const ev = [];
  if (hookLines.length) {
    ev.push(`Dialogue: 1,${assTime(0)},${assTime(duration)},Hook,,0,0,0,,{\\pos(540,${hookYPos})}${hookLines.map(assEsc).join('\\N')}`);
  }
  for (const c of captions) {
    const longest = Math.max(...c.lines.map((l) => l.length), 1);
    const size = longest > 22 ? Math.max(42, Math.floor(58 * 22 / longest)) : 58;
    ev.push(`Dialogue: 0,${assTime(c.start)},${assTime(Math.min(c.end, duration))},Cap,,0,0,0,,{\\fs${size}}${c.lines.map(assEsc).join('\\N')}`);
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
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,start_time:stream=codec_type,width,height,r_frame_rate,start_time', '-of', 'json', src]);
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.width);
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const starts = [j.format?.start_time, v?.start_time, a?.start_time].map(Number).filter((n) => Number.isFinite(n));
  const rate = String(v.r_frame_rate || '24/1');
  const [num, den] = rate.split('/').map(Number);
  const fps = den ? num / den : 24;
  return { duration: Number(j.format.duration), width: v.width, height: v.height, hasAudio: Boolean(a), origin: starts.length ? Math.min(...starts) : 0, fps: fps > 1 ? fps : 24 };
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

function extractRange(src, start, end, fps, out) {
  // One decode of this span, at the source frame rate, with picture and sound on the same clock.
  // Input -ss seeks to the nearby keyframe and then decodes forward.
  const frames = Math.max(1, Math.ceil((end - start) * fps - 1e-6));
  const dur = (frames / fps).toFixed(4);
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', start.toFixed(3), '-i', src, '-t', dur,
    '-vf', `fps=${fps},setpts=N/${fps}/TB,format=yuv420p`,
    '-af', 'aresample=48000,asetpts=PTS-STARTPTS',
    '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-c:a', 'pcm_s16le', out]);
}

function cropXExpr(decisions, rangeStart, fps) {
  const changes = [];
  for (const d of decisions) {
    const keys = d.keys?.length ? d.keys : [{ t: 0, x: d.x }];
    for (const k of keys) {
      const frame = Math.max(0, Math.round(((d.start - rangeStart) + k.t) * fps));
      if (!changes.length || changes.at(-1).x !== k.x) changes.push({ frame, x: k.x });
    }
  }
  if (!changes.length) return '0';
  let expr = String(changes.at(-1).x);
  for (let i = changes.length - 2; i >= 0; i--) {
    expr = `if(lt(n\\,${changes[i + 1].frame})\\,${changes[i].x}\\,${expr})`;
  }
  return expr;
}

function renderCropped(video, decisions, cropW, cropH, rangeStart, fps, out) {
  // Crop the continuous range. Shot changes are frame numbers on this same file,
  // so a cut cannot land one frame early and the audio stays beside its picture.
  const x = cropXExpr(decisions, rangeStart, fps);
  const vf = `crop=${cropW}:${cropH}:${x}:0,scale=1080:1920:flags=lanczos,setsar=1,format=yuv420p`;
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'copy', out]);
}

function concatAv(parts, out) {
  // Each part already carries its own picture and sound. Join those pairs, not separate streams.
  if (parts.length === 1) {
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', parts[0], '-c', 'copy', out]);
    return;
  }
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  for (const p of parts) args.push('-i', p);
  const fc = parts.map((_, i) => `[${i}:v][${i}:a]`).join('') + `concat=n=${parts.length}:v=1:a=1[v][a]`;
  args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'pcm_s16le', out);
  run('ffmpeg', args);
}

export function audioOffsetSeconds(sourceWav, outputWav) {
  const r = spawnSync(pythonBin(), [join(ROOT, 'tools/audio_offset.py'), sourceWav, outputWav], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'audio offset failed');
  return Number(String(r.stdout).trim());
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
    log(`podcast: extracting ${refined.length} clip window(s)`);
    for (const { clip, window } of refined) {
      log(`podcast: ${clip.id} ${window.start.toFixed(2)}-${window.end.toFixed(2)}s`);
      const clipWords = cleanCaptionWords(wordsInRanges(words, window.ranges)).filter((w) => w.start < window.end - 0.005);
      const shots = [];
      const samples = [];
      const extracted = [];
      for (let r = 0; r < window.ranges.length; r++) {
        const [ra, rb] = window.ranges[r];
        const proxy = join(tmp, `${clip.id}-r${r}.mov`);
        extractRange(source, ra, rb, info.fps, proxy);
        extracted.push({ proxy, ra, rb });
        const rangesPath = join(tmp, `${clip.id}-r${r}-ranges.json`);
        const visionPath = join(tmp, `${clip.id}-r${r}-vision.json`);
        writeFileSync(rangesPath, JSON.stringify([{ start: 0, end: rb - ra }]));
        run(pythonBin(), [join(ROOT, 'tools/podcast_vision.py'), proxy, visionPath, rangesPath]);
        const vr = JSON.parse(readFileSync(visionPath, 'utf8')).ranges[0];
        for (const sh of vr.shots) shots.push({ start: sh.start + ra, end: sh.end + ra });
        for (const s of vr.samples) samples.push({ ...s, t: s.t + ra });
        if (!vr.shots.length) shots.push({ start: ra, end: rb });
      }
      const splitShots = splitShotsOnFaces(shots, samples);
      const classifiedShots = splitShots.map((sh) => {
        const inside = samples.filter((s) => s.t >= sh.start && s.t < sh.end);
        return { ...sh, ...classifyShotTrack(inside) };
      });
      const sides = mapSpeakerSides(classifiedShots, words, samples);
      const cropPlan = planCrops({ shots: classifiedShots, samples, words, frameW: info.width, frameH: info.height, speakerSides: sides });
      const parts = [];
      for (let r = 0; r < extracted.length; r++) {
        const { proxy, ra, rb } = extracted[r];
        const rangeShots = cropPlan.decisions.filter((d) => d.end > ra + 0.02 && d.start < rb - 0.02);
        if (!rangeShots.length) continue;
        const cropped = join(tmp, `${clip.id}-r${r}-crop.mov`);
        renderCropped(proxy, rangeShots, cropPlan.cropW, cropPlan.cropH, ra, info.fps, cropped);
        parts.push(cropped);
      }
      if (!parts.length) throw new Error(`${clip.id}: no crop segments`);
      const cut = join(tmp, `${clip.id}-cut.mov`);
      concatAv(parts, cut);
      const duration = window.ranges.reduce((s, [a, b]) => s + (b - a), 0);
      const caps = phraseCaptions(clipWords.map((w) => ({ ...w, start: toOutputTime(w.start, window.ranges), end: toOutputTime(w.end, window.ranges) })), { captionsStyle })
        .filter((c) => (c.end - c.start) >= 0.3 || (c.start > 0.25 && c.end < duration - 0.25));
      const hookLayout = chooseHookLayout(samples, clip.hook);
      const hookLines = hookLayout.lines;
      const y = hookLayout.y;
      const assPath = join(tmp, `${clip.id}.ass`);
      writeFileSync(assPath, buildPodcastAss({ captions: caps, hook: '', duration, hookYPos: y }));
      const txt = join(tmp, `${clip.id}-txt.mp4`);
      const assFilter = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      const fontsFilter = FONTS.replace(/\\/g, '/').replace(/:/g, '\\:');
      const fontFile = join(FONTS, 'Montserrat-ExtraBold.ttf').replace(/\\/g, '/').replace(/:/g, '\\:');
      const hookFilters = hookLines.map((ln, k) => {
        const text = ln.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\u2019").replace(/%/g, '\\%');
        return `drawtext=fontfile=${fontFile}:text='${text}':fontsize=${hookLayout.fontSize}:fontcolor=black:box=1:boxcolor=0xFFD84D:boxborderw=${hookLayout.border}:x=(w-text_w)/2:y=${y + k * hookLayout.step}`;
      });
      const vf = [`ass=${assFilter}:fontsdir=${fontsFilter}`, ...hookFilters].join(',');
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', cut, '-vf', vf,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'pcm_s16le', txt]);
      const measured = parseLoudnorm(spawnSync('ffmpeg', ['-hide_banner', '-i', txt, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
      const fade = window.fadeOut > 0 ? `,afade=t=out:st=${Math.max(0, duration - window.fadeOut).toFixed(3)}:d=${window.fadeOut.toFixed(3)}` : '';
      const af = `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,alimiter=limit=0.89:level=false,aresample=48000,asetpts=N/SR/TB${fade}`;
      const outMp4 = join(outDir, `${clip.id}.mp4`);
      // Rebuild audio timestamps and stop the sound on the last picture frame.
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', txt, '-af', af, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', duration.toFixed(3), '-movflags', '+faststart', outMp4]);
      let loudness = measureLoudness(outMp4);
      if (loudness.I != null && Math.abs(loudness.I + 14) > 0.4) {
        const bumped = join(tmp, `${clip.id}-gain.mp4`);
        run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', outMp4, '-af', `volume=${(-14 - loudness.I).toFixed(2)}dB,alimiter=limit=0.89:level=false`, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', bumped]);
        run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', bumped, '-c', 'copy', outMp4]);
        loudness = measureLoudness(outMp4);
      }
      const sheet = join(outDir, `${clip.id}-contact.jpg`);
      contactSheet(outMp4, sheet, duration);
      const freezes = detectFreezes(outMp4);
      const still = sourceStill(source, window.ranges);
      const srcWav = join(tmp, `${clip.id}-src.wav`);
      const outWav = join(tmp, `${clip.id}-out.wav`);
      // Offset is measured on the finished file against the source window, before the temp dir goes.
      const probeAv = join(tmp, `${clip.id}-probe.mov`);
      extractRange(source, window.ranges[0][0], window.ranges[0][0] + Math.min(3, window.ranges[0][1] - window.ranges[0][0]), info.fps, probeAv);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', probeAv, '-vn', '-ac', '1', '-ar', '16000', srcWav]);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', outMp4, '-vn', '-ac', '1', '-ar', '16000', outWav]);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', srcWav, '-ac', '1', '-ar', '16000', join(tmp, `${clip.id}-src16.wav`)]);
      const audioOffset = audioOffsetSeconds(join(tmp, `${clip.id}-src16.wav`), outWav);
      const tail = Math.min(2.4, window.ranges.at(-1)[1] - window.ranges.at(-1)[0]);
      const tailStart = window.ranges.at(-1)[1] - tail;
      const tailAv = join(tmp, `${clip.id}-tail.mov`);
      extractRange(source, tailStart, window.ranges.at(-1)[1], info.fps, tailAv);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', tailAv, '-vn', '-ac', '1', '-ar', '16000', join(tmp, `${clip.id}-tailsrc16.wav`)]);
      run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-sseof', String(-tail), '-i', outMp4, '-vn', '-ac', '1', '-ar', '16000', join(tmp, `${clip.id}-tailout.wav`)]);
      const audioOffsetEnd = audioOffsetSeconds(join(tmp, `${clip.id}-tailsrc16.wav`), join(tmp, `${clip.id}-tailout.wav`));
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
        hookLayout: hookLayout.name,
        hookFontSize: hookLayout.fontSize,
        captionsStyle,
        speakerSides: sides,
        crop: cropPlan.decisions.map((d) => ({
          start: d.start, end: d.end, kind: d.kind, x: d.x, cropW: cropPlan.cropW, cropH: cropPlan.cropH,
          keys: d.kind === 'wide' ? d.keys : undefined, hold: false,
        })),
        captions: caps.map((c) => ({ start: c.start, end: c.end, lines: c.lines, text: c.text })),
        loudness,
        audioOffset,
        audioOffsetEnd,
        freezes,
        sourceStill: still,
        rendererHolds: freezes.length > 0 && still.length === 0,
        output: outMp4,
        contact: sheet,
      };
      writeFileSync(join(outDir, `${clip.id}.json`), JSON.stringify(report, null, 2) + '\n');
      reports.push(report);
      log(`  wrote ${basename(outMp4)}  ${loudness.I ?? '?'} LUFS  TP ${loudness.TP ?? '?'}  audio offset ${audioOffset}s end ${audioOffsetEnd}s  shots ${report.crop.length}${report.rendererHolds ? `  HOLD ${freezes.join(',')}` : still.length ? '  source is nearly still' : ''}`);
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
