# Split each chapter's TTS take into its lines, using the transcript's word times.
# Writes assets3/lines.json: [{group, idx, text, wav, start, end, dur, heard}]
import json, os, re, difflib, wave
import numpy as np
from lines import COLD, CHAPTERS
root = os.path.dirname(os.path.abspath(__file__)); A = os.path.join(root, 'assets3')
norm = lambda s: re.sub(r'[^a-z0-9]', '', s.lower())
sim = lambda a, b: difflib.SequenceMatcher(None, a, b).ratio()

def load(path):
    with wave.open(path) as w: return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768, w.getframerate()

out, problems = [], []
OVR = {}   # (chapter, line): the transcriber's merged word, normalised
groups = [('cold', COLD)] + [(str(i), [t for _, _, t in ch]) for i, ch in enumerate(CHAPTERS)]
for name, texts in groups:
    words = json.load(open(os.path.join(A, f'vo_{name}.json'), encoding='utf8'))['words']
    W = [norm(w['text']) for w in words]
    pcm, sr = load(os.path.join(A, f'vo_{name}.wav'))
    # Align the whole script to the transcript; each line starts at the transcript word aligned
    # to its first script word (or the nearest aligned word after it).
    S, owner = [], []
    for li, t in enumerate(texts):
        for x in t.split():
            if norm(x): S.append(norm(x)); owner.append(li)
    sm = difflib.SequenceMatcher(None, S, W, autojunk=False)
    amap = {}
    for blk in sm.get_matching_blocks():
        for d in range(blk.size): amap[blk.a + d] = blk.b + d
    starts = []
    for li in range(len(texts)):
        idx = [i for i, o in enumerate(owner) if o == li]
        hit = next(((amap[i] - (i - idx[0])) for i in idx if i in amap), None)
        if hit is None: problems.append((name, li, texts[li], 'no aligned word')); hit = starts[-1] + 1 if starts else 0
        starts.append(max(hit, starts[-1] + 1 if starts else 0))
    # Hand fixes where the transcriber merged two words into one.
    for (g, li), word in OVR.items():
        if g == name: starts[li] = next(j for j in range(starts[li - 1] + 1, len(W)) if W[j] == word)
    for li, t in enumerate(texts):
        j0 = starts[li]; j1 = (starts[li + 1] - 1) if li + 1 < len(texts) else len(words) - 1
        st = words[j0]['start']; en = words[j1]['end']
        nxt = words[starts[li + 1]]['start'] if li + 1 < len(texts) else len(pcm) / sr
        prv = words[j0 - 1]['end'] if j0 > 0 else 0
        a = max(prv + 0.02, st - 0.08); b = min(nxt - 0.03, en + 0.25)
        seg = pcm[int(a * sr):int(b * sr)].copy()
        # trim to the real voice edges (quiet below -45 dB), keep 30 ms before and 120 ms after
        env = np.convolve(np.abs(seg), np.ones(240) / 240, 'same'); on = np.where(env > 10 ** (-45 / 20))[0]
        if len(on): seg = seg[max(0, on[0] - int(0.03 * sr)):min(len(seg), on[-1] + int(0.12 * sr))]
        f = os.path.join(A, f'line_{name}_{li:02d}.wav')
        with wave.open(f, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((np.clip(seg, -1, 1) * 32767).astype(np.int16).tobytes())
        out.append(dict(group=name, idx=li, text=t, wav=f, dur=round(len(seg) / sr, 3),
                        heard=' '.join(w['text'] for w in words[j0:j1 + 1])))
json.dump(out, open(os.path.join(A, 'lines.json'), 'w', encoding='utf8'), indent=1, ensure_ascii=False)
for o in out: print(f"{o['group']:>4} {o['idx']:2d} {o['dur']:5.2f}s | {o['heard']}")
print('PROBLEMS:', problems or 'none')
