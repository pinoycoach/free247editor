import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { quote, save, withCompanions } from '../tools/remote.mjs';

const inTemp = (f) => { const dir = mkdtempSync(join(tmpdir(), 'fable-remote-test-')); try { f(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };

test('a file name with spaces, quotes or $ reaches the other computer as one plain word', () => {
  assert.equal(quote("it's $HOME; rm x.mp4"), `'it'\\''s $HOME; rm x.mp4'`);
});

test('the script beside a video travels with it, other files do not', () => inTemp((dir) => {
  for (const f of ['talk.mp4', 'talk.txt', 'other.txt']) writeFileSync(join(dir, f), 'x');
  assert.deepEqual(withCompanions(join(dir, 'talk.mp4')), [join(dir, 'talk.mp4'), join(dir, 'talk.txt')]);
}));

test('a draft that comes back never replaces a different one; notes are refreshed', () => inTemp((dir) => {
  const from = join(dir, 'new'), video = join(dir, 'home', 'a-v1.mp4'), notes = join(dir, 'home', 'a-notes.md');
  writeFileSync(from, 'one'); save(from, video); save(from, video); save(from, notes);
  writeFileSync(from, 'two');
  assert.throws(() => save(from, video), /Nothing was overwritten/);
  assert.equal(readFileSync(video, 'utf8'), 'one');
  save(from, notes);
  assert.equal(readFileSync(notes, 'utf8'), 'two');
}));
