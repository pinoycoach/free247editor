// "Ang Secret Massage ni Cashie" (benta-serye, episode 1). The source is a finished AI skit with its
// captions and AI tag already burned in, so this is not an autopilot edit: the clip is kept as it
// is and shaped for the loop. A 1.1 s cold open (the product-in-use shot with the title in the
// caption slot), the skit, a slow push-in on the punchline, one trim inside the pause before the
// last word, then a hold with the sell card. The hold and the cold open are the same shot at the
// same framing, so the loop point reads as one continuous picture.
//   node build.mjs [--final]     (run from this folder)
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const root = join(here, '../../..');
const outbox = join(root, 'outbox');
const SLUG = 'ang-secret-massage-ni-cashie';
const SRC = 'assets/source.mp4';
const FPS = 30, W = 1080, H = 1920;
const final = process.argv.includes('--final');
const same = process.argv.includes('--same'); // overwrite the latest draft instead of adding a version

// The words on the cards. The title is the file name the user gave the clip; the sell card names
// nothing the video does not show (the item is in his hand). Swap these for the real product
// name, price, or call to action when the user gives them.
const TITLE = [{ text: 'ANG SECRET MASSAGE', font: 'xbold', size: 74, color: 'white' },
               { text: 'NI CASHIE', font: 'xbold', size: 74, color: 'yellow' }];
const CTA = [{ text: 'Gusto mo rin para kay puspin mo?', font: 'bold', size: 54, color: 'white' },
             { text: 'LINK SA BIO', font: 'xbold', size: 72, color: 'yellow' }];

const ff = (args) => {
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', ...args], { cwd: here, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(r.stderr.split('\n').slice(-12).join('\n'));
  return r.stderr;
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: here, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r.stdout;
};

mkdirSync(join(here, 'assets'), { recursive: true });

// Timeline in source frames (30 fps). Words from assets/transcript.json:
//   "sa..." ends 21.72, the last word "Technique" is 22.84-23.32, the clip ends 23.89.
const OPEN = [652, 684];          // 21.73-22.80: the pause before "Technique", voice silent, 32 frames
const SKIT = [0, 528];            // 0.00-17.60: everything up to the punchline
const TWIST_A = [528, 658];       // 17.60-21.93: "Inaantok lang pala ang spoiled na puspin sa..."
const TWIST_B = [672, 704];       // 22.40-23.47: "...Technique" (0.47 s of the pause removed)
const HOLD = Math.round(2.3 * FPS); // the sell card
const ZOOM = 1.05;
const nOpen = OPEN[1] - OPEN[0], nSkit = SKIT[1] - SKIT[0], nTwist = (TWIST_A[1] - TWIST_A[0]) + (TWIST_B[1] - TWIST_B[0]);
const holdAt = nOpen + nSkit + nTwist;
const total = holdAt + HOLD;

// Cards (PIL): an opaque box in the caption slot hides the old line underneath.
writeFileSync(join(here, 'assets/cards.json'), JSON.stringify([
  { out: 'assets/title.png', lines: TITLE },
  { out: 'assets/cta.png', lines: CTA },
]));
console.log(run('python', ['-I', 'cards.py', 'assets/cards.json']).trim());

const f = [];
// The burned karaoke line shows "puspin sa technique." from source frame 605, the punchline in gray
// 2.6 s before it is said (Gemini review, 2026-11-06). A box in the caption's own dark covers only
// that word until frame 685 ("Technique" at 22.84 s), so "puspin sa" keeps its live highlight and
// "technique." appears on the word. Measured: word x 530-920, y 1365-1433, inside the box y 1326-1458.
const HIDE = { x: 518, y: 1350, w: 420, h: 98, from: 605, to: 684, color: '0x14110F' };
f.push(`[0:v]drawbox=x=${HIDE.x}:y=${HIDE.y}:w=${HIDE.w}:h=${HIDE.h}:color=${HIDE.color}@1:t=fill:enable='between(n\\,${HIDE.from}\\,${HIDE.to})',split=4[v0][v1][v2][v3]`);
// Cold open at the same 1.05x framing the hold ends on.
const cw = Math.round(W / ZOOM / 2) * 2, ch = Math.round(H / ZOOM / 2) * 2;
f.push(`[v0]trim=start_frame=${OPEN[0]}:end_frame=${OPEN[1]},setpts=PTS-STARTPTS,crop=${cw}:${ch}:${(W - cw) / 2}:${(H - ch) / 2},scale=${W}:${H}:flags=lanczos,setsar=1[open]`);
f.push(`[v1]trim=start_frame=${SKIT[0]}:end_frame=${SKIT[1]},setpts=PTS-STARTPTS,setsar=1[skit]`);
// Punchline: a slow eased push-in from 1.0 to 1.05 across the twist, then the last frame held.
// Upscaled first so zoompan's whole-pixel positions move smoothly at output size.
f.push(`[v2]trim=start_frame=${TWIST_A[0]}:end_frame=${TWIST_A[1]},setpts=PTS-STARTPTS[ta]`);
f.push(`[v3]trim=start_frame=${TWIST_B[0]}:end_frame=${TWIST_B[1]},setpts=PTS-STARTPTS[tb]`);
const p = `(1-cos(PI*min(1,on/${nTwist - 1})))/2`;
f.push(`[ta][tb]concat=n=2:v=1:a=0,scale=${W * 2}:${H * 2}:flags=lanczos,zoompan=z='1+${ZOOM - 1}*${p}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${W}x${H}:fps=${FPS},setpts=N/(${FPS}*TB),setsar=1,tpad=stop_mode=clone:stop_duration=${(HOLD / FPS).toFixed(3)}[twist]`);
f.push(`[open][skit][twist]concat=n=3:v=1:a=0[cat]`);
f.push(`[cat][1:v]overlay=0:0:eof_action=repeat:enable='between(n\\,0\\,${nOpen - 1})'[c1]`);
f.push(`[c1][2:v]overlay=0:0:eof_action=repeat:enable='gte(n\\,${holdAt})',format=yuv420p[v]`);

// Voice: the skit's own audio, one measured gain to -14 LUFS, a limiter at -1.5 dBTP, moved after
// the cold open. House sound effects, made locally: a soft whoosh under the title, a pop on the card.
const lufs = Number([...ff(['-i', SRC, '-af', 'ebur128', '-f', 'null', '-']).matchAll(/^\s+I:\s+(-?[\d.]+) LUFS/gm)].at(-1)[1]);
const gain = (-14 - lufs).toFixed(2);
const s = (fr) => (fr / FPS).toFixed(4);
f.push(`[0:a]atrim=${s(SKIT[0])}:${s(SKIT[1])},asetpts=PTS-STARTPTS[a1]`);
f.push(`[0:a]atrim=${s(TWIST_A[0])}:${s(TWIST_A[1])},asetpts=PTS-STARTPTS,afade=t=out:st=${s(TWIST_A[1] - TWIST_A[0] - 1)}:d=0.03[a2]`);
f.push(`[0:a]atrim=${s(TWIST_B[0])}:${s(TWIST_B[1])},asetpts=PTS-STARTPTS,afade=t=in:d=0.03[a3]`);
f.push(`[a1][a2][a3]concat=n=3:v=0:a=1,volume=${gain}dB,alimiter=limit=0.84:level=0,adelay=${nOpen * 1600}S|${nOpen * 1600}S,apad=whole_dur=${s(total)}[voice]`);
f.push(`[3:a]volume=0.5,aresample=48000,aformat=channel_layouts=stereo[wh]`);
f.push(`[4:a]volume=1.0,aresample=48000,aformat=channel_layouts=stereo,adelay=${holdAt * 1600}S|${holdAt * 1600}S[pop]`);
f.push(`[voice][wh][pop]amix=inputs=3:normalize=0:duration=longest,atrim=0:${s(total)},alimiter=limit=0.84:level=0,aresample=48000,aformat=channel_layouts=stereo[a]`);
writeFileSync(join(here, 'assets/build.filter'), f.join(';\n'));

const WHOOSH = 'anoisesrc=color=pink:r=48000:d=0.5:a=0.6,highpass=f=250,lowpass=f=3500,afade=t=in:d=0.28:curve=qsin,afade=t=out:st=0.28:d=0.22';
const POP = 'sine=f=900:r=48000:d=0.07,afade=t=out:d=0.065:curve=exp';
const versions = readdirSync(outbox).map((x) => x.match(new RegExp(`^${SLUG}-v(\\d+)\\.mp4$`))).filter(Boolean).map((m) => Number(m[1]));
const n = Math.max(0, ...versions) + (same && versions.length ? 0 : 1);
const out = join(outbox, final ? `${SLUG}-final.mp4` : `${SLUG}-v${n}.mp4`);
const inputs = ['-i', SRC, '-i', 'assets/title.png', '-i', 'assets/cta.png', '-f', 'lavfi', '-i', WHOOSH, '-f', 'lavfi', '-i', POP];
// Light path first on this 8 GB laptop (the GPU encoder), x264 as the fallback.
const hasAmf = /h264_amf/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout);
const encoders = [
  ...(hasAmf ? [['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', final ? '17' : '19', '-qp_p', final ? '17' : '19']] : []),
  ['-c:v', 'libx264', '-preset', final ? 'medium' : 'veryfast', '-crf', final ? '18' : '20'],
];
let used = null, err = null;
for (const enc of encoders) {
  try {
    ff([...inputs, '-/filter_complex', 'assets/build.filter', '-map', '[v]', '-map', '[a]', ...enc, '-r', String(FPS),
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
    used = enc[1]; break;
  } catch (e) { err = e; }
}
if (!used) throw err;

// Review sheets: the first 2.5 s (nine frames), one frame per section plus the cut and the loop seam.
const pick = (frames) => `select='${frames.map((k) => `eq(n\\,${k})`).join('+')}'`;
const open9 = Array.from({ length: 9 }, (_, k) => Math.round(k * 74 / 8));
ff(['-i', out, '-vf', `${pick(open9)},scale=270:-2,tile=9x1`, '-fps_mode', 'passthrough', '-frames:v', '1', '-update', '1', 'assets/review-open.png']);
const shots = [0, nOpen, nOpen + 150, nOpen + 400, nOpen + nSkit, nOpen + nSkit + 129, nOpen + nSkit + 130, holdAt - 1, holdAt, total - 1];
ff(['-i', out, '-vf', `${pick(shots)},scale=270:-2,tile=5x2`, '-fps_mode', 'passthrough', '-frames:v', '1', '-update', '1', 'assets/review-shots.png']);
ff(['-i', out, '-vf', `${pick([total - 1, 0])},scale=540:-2,tile=2x1`, '-fps_mode', 'passthrough', '-frames:v', '1', '-update', '1', 'assets/review-loop.png']);

const info = ff(['-i', out, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
const outLufs = [...info.matchAll(/^\s+I:\s+(-?[\d.]+) LUFS/gm)].at(-1)?.[1];
const outPeak = [...info.matchAll(/Peak:\s+(-?[\d.]+) dBFS/gm)].at(-1)?.[1];
console.log(JSON.stringify({ out, encoder: used, sourceLufs: lufs, gainDb: Number(gain), outLufs: Number(outLufs), outPeakDbtp: Number(outPeak), frames: total, seconds: Number(s(total)), holdAt: Number(s(holdAt)) }));
if (!existsSync(out)) process.exit(1);
