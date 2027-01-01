import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools');
// tools/clip.py is Python: run one expression in it and read the answer back as JSON.
const py = (expr) => {
  const r = spawnSync('python', ['-c', `import sys, json; sys.path.insert(0, sys.argv[1]); import clip; print(json.dumps(${expr}))`, tools], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test('the face crop holds on the face in each shot and falls back to the center without one', () => {
  const [cw, xs] = py(`clip.crop_xs([(0, 5), (5, 9), (9, 12)], [dict(t=1, cx=0.25), dict(t=2, cx=0.27), dict(t=3, cx=0.9), dict(t=10, cx=0.99)], 1920, 1080)`);
  assert.equal(cw, 606);
  assert.deepEqual(xs, [[5, 215], [9, 657], [12, 1314]]); // median face; no face: center; near the edge: kept inside the frame
});

test('phrase captions: at most 2 lines of 32 characters, timed to the words, split at sentence ends and pauses', () => {
  const said = 'You have to be the right person first. Then the right person shows up in your life and stays there for good okay';
  const words = said.split(' ').map((text, i) => ({ text, start: i * 0.3 + (i > 7 ? 2 : 0), end: i * 0.3 + 0.25 + (i > 7 ? 2 : 0) }));
  const out = py(`clip.phrases(json.loads(${JSON.stringify(JSON.stringify(words))}))`);
  for (const p of out) {
    assert.ok(p.lines.length <= 2 && p.lines.every((l) => l.length <= 32), JSON.stringify(p.lines));
    assert.equal(p.start, p.words[0][1]);
  }
  assert.deepEqual(out[0].lines, ['You have to be the right person', 'first.']);
  assert.equal(out.flatMap((p) => p.lines).join(' '), said);
  out.slice(1).forEach((p, i) => assert.ok(out[i].end <= p.start)); // no two phrases on screen at once
  assert.equal(py(`clip.phrases(json.loads(${JSON.stringify(JSON.stringify(words))}), 22, 1)`).every((p) => p.lines.length === 1), true);
});

test('the podcast-clip preset sets English, face crop, phrase captions and the hook slot; a typed flag still wins', () => {
  const a = py(`vars(clip.options(['x.mp4', '--start', '18:20', '--end', '18:52.43', '--preset', 'podcast-clip']))`);
  assert.deepEqual([a.language, a.crop, a.captions, a.hook_secs], ['en', 'face', 'phrase', 2.5]);
  const b = py(`vars(clip.options(['x.mp4', '--start', '0', '--end', '9', '--preset', 'podcast-clip', '--captions', 'word']))`);
  assert.deepEqual([b.crop, b.captions], ['face', 'word']);
  assert.deepEqual(py(`[clip.secs('18:20'), clip.secs('18:52.43'), clip.secs(7)]`), [1100, 1132.43, 7]);
});

test('the hook goes to the top only when it clears the face there, else onto the chest', () => {
  assert.deepEqual(py(`[clip.hook_y(2, 600), clip.hook_y(2, 300), clip.hook_y(1, 300)]`), [270, 1086, 1170]);
});
