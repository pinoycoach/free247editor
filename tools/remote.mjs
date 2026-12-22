// Run a Fable command on a second computer over SSH and bring what it made back here.
//
//   node tools/remote.mjs <host> edit "<video>"
//   node tools/remote.mjs <host> rebuild <slug>      (or final, check, any fable.mjs command)
//
// <host> is a name in ~/.ssh/config. A file argument is copied to that computer's inbox/ with the
// script or caption file beside it. New files in its outbox/ come back to the save-to folder in
// my-rules.md, or to outbox/. Setup: SECOND-COMPUTER.md.
import { spawnSync } from 'node:child_process';
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStyle } from './style.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'projects/free247editor'; // under the home folder on the second computer

export const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
// In pieces: a long recording can be larger than Node reads in one go (2 GB) or the memory here.
function sha(file) {
  const hash = createHash('sha256'), buf = Buffer.alloc(1 << 20), fd = openSync(file, 'r');
  try { for (let n; (n = readSync(fd, buf)) > 0;) hash.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return hash.digest('hex');
}

// The video plus the script or caption file Fable looks for beside it.
export function withCompanions(file) {
  const { dir, name } = parse(file);
  return [file, ...['.txt', '.md', '.script.txt', '.captions.txt'].map((x) => join(dir, name + x)).filter((f) => f !== file && existsSync(f))];
}

// Notes are rewritten on every run, as Fable does. A video is never overwritten.
export function save(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  if (to.endsWith('.mp4') && existsSync(to)) {
    if (sha(from) === sha(to)) return;
    throw new Error(`${to} already exists and is a different video. Nothing was overwritten.`);
  }
  copyFileSync(from, to, to.endsWith('.mp4') ? constants.COPYFILE_EXCL : 0);
  if (sha(from) !== sha(to)) throw new Error(`${to} does not match the original after copying.`);
}

function main([host, command, ...args]) {
  if (!host || !command) throw new Error('use: node tools/remote.mjs <host> <fable command> [video or slug] [options]');
  const run = (cmd, a, show) => {
    const r = spawnSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'] });
    if (r.error || r.status) throw new Error(`${cmd} failed (${r.error?.message || `exit ${r.status}`})`);
    return r.stdout?.trim();
  };
  // An SSH command does not read ~/.bashrc, so node and ffmpeg in ~/.local/bin need the PATH here.
  const ssh = (line, show) => run('ssh', [host, `export PATH="$HOME/.local/bin:$PATH"; cd ~/${REPO} && ${line}`], show);
  const remoteSha = (path) => ssh(`if [ -e ${quote(path)} ]; then sha256sum < ${quote(path)} | cut -c1-64; fi`);

  const remoteArgs = args.map((a) => {
    if (!existsSync(a) || !statSync(a).isFile()) return a;
    for (const file of withCompanions(resolve(a))) {
      const to = `inbox/${basename(file)}`, there = remoteSha(to);
      if (there === sha(file)) continue;
      if (there) throw new Error(`${host} already has a different ${to}. Rename your file and try again.`);
      console.log(`[remote] sending ${basename(file)}`);
      run('scp', ['-q', file, `${host}:${REPO}/inbox/`]);
      if (remoteSha(to) !== sha(file)) throw new Error(`${basename(file)} did not arrive whole on ${host}.`);
    }
    return `inbox/${basename(a)}`;
  });

  const marker = ssh('mktemp');
  const tmp = mkdtempSync(join(tmpdir(), 'fable-remote-'));
  try {
    ssh(`node fable.mjs ${[command, ...remoteArgs].map(quote).join(' ')}`, true);
    const made = ssh(`find outbox -maxdepth 1 -type f -newer ${marker} -printf '%f\\n'`).split('\n').filter(Boolean);
    const { saveTo } = parseStyle(['my-style.md', 'my-rules.md'].filter((f) => existsSync(join(root, f))).map((f) => ({ name: f, text: readFileSync(join(root, f), 'utf8') }))).style;
    const home = saveTo && existsSync(saveTo) ? saveTo : join(root, 'outbox');
    for (const name of made) {
      run('scp', ['-q', `${host}:${REPO}/outbox/${name}`, tmp]);
      if (sha(join(tmp, name)) !== remoteSha(`outbox/${name}`)) throw new Error(`${name} did not come back whole. It is still on ${host}.`);
      save(join(tmp, name), join(home, name));
      console.log(`[remote] saved ${join(home, name)}`);
    }
    if (!made.length) console.log(`[remote] ${command} made no new files in outbox/`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    ssh(`rm -f ${marker}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`[remote] ${e.message}`); process.exit(1); }
}
