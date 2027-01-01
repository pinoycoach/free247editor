"""Seconds the output audio lags the source window. Positive means output audio is late.

    python tools/audio_offset.py source.wav output.wav
"""
import sys
import wave

import numpy as np


def read(path):
    with wave.open(path) as w:
        rate = w.getframerate()
        data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32)
        if w.getnchannels() > 1:
            data = data.reshape(-1, w.getnchannels()).mean(axis=1)
    return data, rate


def offset(src, out, max_lag=0.8):
    a, rate = read(src)
    b, rate_b = read(out)
    if rate_b != rate:
        raise SystemExit("sample rates differ")
    win = min(len(a), len(b), int(rate * 2.5))
    if win < rate // 2:
        return 0.0
    a = a[:win]
    max_n = int(max_lag * rate)
    best_c, best_lag = -1.0, 0
    # lag > 0: output sample j matches source sample j-lag, so output is late
    for lag in range(-max_n, max_n + 1, 2):
        if lag >= 0:
            x, y = a[: win - lag], b[lag:win]
        else:
            x, y = a[-lag:win], b[: win + lag]
        n = min(len(x), len(y))
        if n < rate // 2:
            continue
        x, y = x[:n], y[:n]
        denom = float(np.linalg.norm(x) * np.linalg.norm(y)) + 1e-9
        c = float(np.dot(x, y) / denom)
        if c > best_c:
            best_c, best_lag = c, lag
    return round(best_lag / rate, 3)


if __name__ == "__main__":
    print(offset(sys.argv[1], sys.argv[2]))
