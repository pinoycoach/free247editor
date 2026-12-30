// Whole commands, each run in a throwaway copy of the folder so no real project is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { applyNames, prepareBroll } from '../fable.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = async (f) => {
  const dir = mkdtempSync(join(tmpdir(), 'fable-commands-'));
  try {
    for (const p of ['fable.mjs', 'tools', 'fable/fonts']) cpSync(join(repo, p), join(dir, p), { recursive: true });
    mkdirSync(join(dir, 'fable/node_modules/gsap/dist'), { recursive: true });
    writeFileSync(join(dir, 'fable/node_modules/gsap/dist/gsap.min.js'), '');
    await f(dir, (...args) => spawnSync('node', [join(dir, 'fable.mjs'), ...args], { cwd: dir, encoding: 'utf8' }));
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
};
const clip = (file, color, seconds = 1) => {
  mkdirSync(dirname(file), { recursive: true });
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${color}:s=180x320:r=30:d=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};
const needsFfmpeg7 = { skip: spawnSync('ffmpeg', ['-hide_banner', '-f', 'lavfi', '-i', 'nullsrc=d=0.1', '-/vf', join(repo, 'package.json'), '-f', 'null', '-'], { encoding: 'utf8' }).stderr.includes('Unrecognized option') && 'needs FFmpeg 7' };
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));

test('stitch: the final keeps the tag and caption the draft was given, and they can be changed', () => sandbox((dir, fable) => {
  clip(join(dir, 'in/one.mp4'), 'red');
  const src = join(dir, 'in'), saved = join(dir, 'fable/video-projects/in/stitch.json');
  assert.equal(fable('stitch', src, '--tag', 'AI-generated', '--caption', 'Hello there').status, 0);
  assert.equal(fable('stitch', src, '--final').status, 0);
  assert.deepEqual([json(saved).tag, json(saved).caption], ['AI-generated', 'Hello there']);
  assert.equal(fable('stitch', src, '--caption', '').status, 0);
  assert.deepEqual([json(saved).tag, json(saved).caption], ['AI-generated', null]);
  // Another folder with the same name must not inherit them.
  clip(join(dir, 'other/in/two.mp4'), 'blue');
  const r = fable('stitch', join(dir, 'other/in'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /belongs to another video/);
}));

test('caption: a rerun by video path keeps the tag too', needsFfmpeg7, () => sandbox((dir, fable) => {
  clip(join(dir, 'in/one.mp4'), 'red', 2);
  writeFileSync(join(dir, 'in/one.captions.txt'), '0-1.5 Hello\n');
  for (const extra of [['--tag', 'AI-generated'], ['--final']]) { const r = fable('caption', join(dir, 'in/one.mp4'), ...extra); assert.equal(r.status, 0, r.stderr); }
  assert.equal(json(join(dir, 'fable/video-projects/one/caption.json')).tag, 'AI-generated');
}));

test('edit --slug never replaces a project that exists', () => sandbox((dir, fable) => {
  clip(join(dir, 'in/one.mp4'), 'red');
  const saved = join(dir, 'fable/video-projects/mine/edit.json');
  mkdirSync(dirname(saved), { recursive: true });
  writeFileSync(saved, '{"mine":true}');
  const r = fable('edit', join(dir, 'in/one.mp4'), '--slug', 'mine', '--no-render');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already a project "mine"/);
  assert.equal(readFileSync(saved, 'utf8'), '{"mine":true}');
}));

test('clips --slug --edit gives each clip its own project', needsFfmpeg7, () => sandbox((dir, fable) => {
  const video = join(dir, 'in/talk.mp4'), project = join(dir, 'fable/video-projects/talk');
  mkdirSync(dirname(video), { recursive: true });
  mkdirSync(join(project, 'assets'), { recursive: true });
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=180x320:r=30:d=6', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video]).status, 0);
  writeFileSync(join(project, 'assets/audio.json'), JSON.stringify({ words: [{ text: 'Hi.', start: 1, end: 1.5 }] }));
  writeFileSync(join(project, 'clips.json'), JSON.stringify({ slug: 'talk', source: video, clips: [{ n: 1, name: 'a', start: 0, end: 2 }, { n: 2, name: 'b', start: 3, end: 5 }] }));
  // A stand-in for the speech model, so the test needs no download and no key.
  writeFileSync(join(dir, 'tools/transcribe.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2].replace(/\\.mp4$/, '.json'), JSON.stringify({ words: [] }));");
  const r = fable('clips', 'talk', '--slug', 'talk', '--cut', '1,2', '--edit', '--no-render');
  for (const name of ['talk-clip-01-a', 'talk-clip-02-b']) assert.match(r.stdout, new RegExp(`editing ${name}\\.mp4 as ${name}-`), r.stderr);
  assert.ok(!existsSync(join(project, 'edit.json')));
}));

test('b-roll: dropping one clip leaves the others showing their own picture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fable-broll-'));
  try {
    clip(join(dir, 'assets/broll/pexels-1.mp4'), 'red', 3);
    clip(join(dir, 'assets/broll/pexels-2.mp4'), 'blue', 3);
    const lay = { w: 180, h: 320, foot: { w: 180, h: 320 } };
    const list = [{ src: 'pexels-1.mp4', at: 1, duration: 1 }, { src: 'pexels-2.mp4', at: 5, duration: 1 }];
    const kept = prepareBroll(dir, list, lay)[1].file;
    const after = prepareBroll(dir, [list[1]], lay)[0].file;
    assert.equal(after, kept);
    const [r, , b] = spawnSync('ffmpeg', ['-v', 'error', '-i', join(dir, after), '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
    assert.ok(b > 200 && r < 50, `blue expected, got red ${r} blue ${b}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('names: a long name is corrected, ordinary words near a short name are left alone', () => {
  const words = 'look at the pen on sale Stevi calls'.split(' ').map((text) => ({ text }));
  applyNames(words, ['Ben', 'Dale', 'Stevie']);
  assert.equal(words.map((w) => w.text).join(' '), 'look at the pen on sale Stevie calls');
});

test('watch: a video taken out of the inbox while another is edited does not stop it', { skip: process.platform === 'win32' && 'uses a shell stand-in' }, () => sandbox(async (dir) => {
  const inbox = join(dir, 'inbox');
  mkdirSync(inbox);
  for (const n of ['a.mp4', 'b.mp4']) writeFileSync(join(inbox, n), 'not a video');
  // The first edit fails at ffprobe; this stand-in takes the second file away at that moment.
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/ffprobe'), `#!/bin/sh\nrm -f '${join(inbox, 'b.mp4')}'\nexit 1\n`, { mode: 0o755 });
  const p = spawn('node', [join(dir, 'fable.mjs'), 'watch', '--every', '2'], { cwd: dir, env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` } });
  let out = '', exited = false;
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('exit', () => { exited = true; });
  try {
    for (let i = 0; i < 100 && !exited && !/a\.mp4: /.test(out); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 2500));
    assert.match(out, /a\.mp4: /);
    assert.equal(exited, false, out);
  } finally { p.kill(); }
}));
