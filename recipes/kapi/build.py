# Kape Muna, ASEAN explainer: Kapi animated and voiced. Hand-built recipe (Pillow frames -> FFmpeg).
#   python -I build.py sheet [t1,t2,...]   review sheet of frames -> assets/sheet.jpg
#   python -I build.py video [out.mp4]     full render with voice and soft sound effects
# Voice: assets/vo.wav (made by tts.py, word times from tools/transcribe.mjs). Art: assets/kapi.png.
import sys, os, math, wave, array, subprocess
from functools import lru_cache
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.abspath(__file__))
A = os.path.join(ROOT, 'assets')
W, H, FPS = 1080, 1920, 24
MUSIC_DB = -2    # set after measuring the bed so it sits well under the voice
ODUR = 47.75     # scene clock: the first voice take
DUR = 49.19      # output: 'ASEAN yan' slowed, a hold after 'Pasay' and after 'ka ba?'
MAP = [(0, 0), (3.80, 3.80), (4.90, 5.1415), (17.95, 18.1915), (18.40, 19.0415), (45.95, 46.5915), (46.40, 47.8415), (47.75, 49.1915)]
NOW = 0.0
INK, PAPER, CREMA, CARAMEL = (29, 29, 31), (251, 248, 243), (234, 219, 198), (148, 72, 26)
KBROWN, FACE, TONGUE = (59, 42, 32), (244, 230, 208), (236, 132, 122)
GREY = (96, 94, 92)
CUTS = [0, 3.58, 12.08, 18.44, 25.78, 27.82, 28.62, 37.08, 43.44, ODUR + 1]
SS = 3


def clamp(x, a=0.0, b=1.0): return a if x < a else b if x > b else x
def ease_out(x): x = clamp(x); return 1 - (1 - x) ** 3
def ease_io(x): x = clamp(x); return x * x * (3 - 2 * x)
def out_back(x):
    x = clamp(x); c1 = 1.70158; c3 = c1 + 1
    return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2
def pop(t, t0, d=0.22): return 0.0 if t < t0 else out_back((t - t0) / d)
def lerp(a, b, x): return a + (b - a) * x
def _pw(x, i, j):
    for a, b in zip(MAP, MAP[1:]):
        if x < b[i] or b is MAP[-1]:
            return a[j] + (b[j] - a[j]) * clamp((x - a[i]) / (b[i] - a[i]))
def fwd(o): return _pw(o, 0, 1)      # scene clock -> output time
def inv(n): return _pw(n, 1, 0)      # output time -> scene clock


@lru_cache(None)
def font(size, wght=800):
    f = ImageFont.truetype(os.path.join(A, 'Inter.ttf'), size)
    f.set_variation_by_axes([min(32, max(14, size)), wght])
    return f


@lru_cache(None)
def txt(s, size, wght, color, stroke=0, stroke_fill=None, track=0):
    f = font(size, wght)
    asc, desc = f.getmetrics()
    pad = 4 + stroke
    if track:
        w = int(sum(f.getlength(c) + track for c in s)) + 2 * pad
    else:
        w = int(f.getlength(s)) + 2 * pad + 2
    im = Image.new('RGBA', (w, asc + desc + 2 * pad), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if track:
        x = pad
        for c in s:
            d.text((x, pad), c, font=f, fill=color); x += f.getlength(c) + track
    else:
        d.text((pad, pad), s, font=f, fill=color, stroke_width=stroke, stroke_fill=stroke_fill)
    return im


def shape(w, h, fn):
    im = Image.new('RGBA', (w * SS, h * SS), (0, 0, 0, 0))
    fn(ImageDraw.Draw(im), SS)
    return im.resize((w, h), Image.LANCZOS)


def put(fr, sp, x, y, scale=1.0, alpha=1.0, anchor='tl', rot=0):
    if alpha <= 0.01 or scale <= 0.02: return
    if scale != 1.0:
        sp = sp.resize((max(1, round(sp.width * scale)), max(1, round(sp.height * scale))), Image.BICUBIC)
    if rot: sp = sp.rotate(rot, Image.BICUBIC, expand=True)
    if alpha < 1:
        sp = sp.copy(); sp.putalpha(sp.getchannel('A').point(lambda v: int(v * alpha)))
    if anchor == 'c': x -= sp.width / 2; y -= sp.height / 2
    elif anchor == 'bc': x -= sp.width / 2; y -= sp.height
    fr.paste(sp, (round(x), round(y)), sp)


@lru_cache(None)
def rrect(w, h, r, color):
    return shape(w, h, lambda d, k: d.rounded_rectangle((0, 0, w * k - 1, h * k - 1), radius=r * k, fill=color))


@lru_cache(None)
def chip(text, size, fg, bg, wg=700, padx=28, pady=14):
    f = font(size, wg); asc, desc = f.getmetrics()
    w = int(f.getlength(text)) + 2 * padx; h = asc + desc + 2 * pady
    im = rrect(w, h, h // 2, bg).copy()
    ImageDraw.Draw(im).text((padx, pady), text, font=f, fill=fg)
    return im


def popput(fr, sp, cx, cy, t, t0, d=0.22, anchor='c', rot=0):
    if t < t0: return
    put(fr, sp, cx, cy, 0.5 + 0.5 * pop(t, t0, d), clamp((t - t0) / 0.07), anchor, rot)


# ---------- headline: words pop in as Kapi says them ----------
def fit(lines, maxw=912):
    for ln in lines:
        size = ln.get('size', 96); wg = ln.get('wght', 800)
        while True:
            f = font(size, wg)
            tw = sum(f.getlength(w[0]) for w in ln['w']) + f.getlength(' ') * (len(ln['w']) - 1)
            if tw <= maxw or size <= 30: break
            size = min(size - 1, int(size * maxw / tw))
        ln['size'] = size
    return lines


def headline(fr, t, lines, x=84, y=362, color=INK, pill=(CREMA, INK), accent=CARAMEL):
    cy = y
    for ln in lines:
        size = ln['size']; wg = ln.get('wght', 800); f = font(size, wg)
        spw = f.getlength(' '); lh = int(size * 1.16); cx = x
        for w in ln['w']:
            text, t0 = w[0], w[1]; st = w[2] if len(w) > 2 else None
            ww = f.getlength(text)
            if t >= t0:
                sc = 0.6 + 0.4 * pop(t, t0, 0.2); a = clamp((t - t0) / 0.07)
                col = accent if st == 'accent' else pill[1] if st == 'pill' else ln.get('color', color)
                if st == 'pill':
                    pw = int(ww + 2 * size * 0.16)
                    put(fr, rrect(pw, int(size * 1.06), int(size * 0.2), pill[0]), cx + ww / 2, cy + size * 0.68, sc, a, 'c')
                sp = txt(text, size, wg, col)
                put(fr, sp, cx - 4 + sp.width / 2, cy - 4 + sp.height / 2, sc, a, 'c')
            cx += ww + spw
        cy += lh + ln.get('gap', 0)


# ---------- Kapi: the locked art, split into steam, body and a face that can move ----------
_base = Image.open(os.path.join(A, 'kapi.png')).convert('RGBA')
STEAM = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0)); STEAM.paste(_base.crop((0, 0, 1024, 289)), (0, 0))
BODY = _base.copy(); BODY.paste((0, 0, 0, 0), (0, 0, 1024, 289))
_low = BODY.crop((0, 846, 1024, 1024)); _low.putalpha(_low.getchannel('A').point(lambda v: v if v >= 200 else 0))
BODY.paste(_low, (0, 846))                                  # the soft ground shadow is drawn separately
_d = ImageDraw.Draw(BODY)
for box in ((334, 500, 433, 554), (522, 500, 621, 553), (426, 601, 529, 651)):
    _d.rectangle(box, fill=FACE + (255,))                   # eyes and mouth are redrawn every frame
FX0, FY0, FW, FH = 300, 470, 360, 240
EYES = (383.5, 571.5)


@lru_cache(maxsize=24)
def face(eyes, mouth, lvl, lx, ly):
    def draw(d, k):
        def E(cx, cy, rx, ry, fill): d.ellipse(((cx - rx - FX0) * k, (cy - ry - FY0) * k, (cx + rx - FX0) * k, (cy + ry - FY0) * k), fill=fill)
        for i, ex in enumerate(EYES):
            e = eyes
            if e == 'wink': e = 'happy' if i == 0 else 'dot'
            if e == 'happy':
                R, c = 33, (ex, 552)
                d.arc(((c[0] - R - 7 - FX0) * k, (c[1] - R - 7 - FY0) * k, (c[0] + R + 7 - FX0) * k, (c[1] + R + 7 - FY0) * k), 208, 332, fill=KBROWN, width=14 * k)
                for sgn in (-1, 1):
                    a = math.radians(62); E(c[0] + sgn * R * math.sin(a), c[1] - R * math.cos(a), 7, 7, KBROWN)
            elif e == 'blink':
                d.rounded_rectangle(((ex - 28 - FX0) * k, (526 - FY0) * k, (ex + 28 - FX0) * k, (539 - FY0) * k), radius=6 * k, fill=KBROWN)
            else:
                rx, ry = (22, 27) if e == 'wide' else (17, 21)
                E(ex + lx, 529 + ly, rx, ry, KBROWN)
                E(ex + lx - rx * 0.36, 529 + ly - ry * 0.4, rx * 0.34, rx * 0.34, (255, 255, 255))
                if e == 'wide': E(ex + lx + rx * 0.3, 529 + ly + ry * 0.36, rx * 0.16, rx * 0.16, (255, 255, 255))
        mx = 477.5
        if mouth == 'o':
            E(mx, 628, 15 + lvl * 1.5, 19 + lvl * 2.5, KBROWN)
        elif lvl <= 0:
            c = (mx, 609); rx, ry = 34, 24
            d.arc(((c[0] - rx - 6.5 - FX0) * k, (c[1] - ry - 6.5 - FY0) * k, (c[0] + rx + 6.5 - FX0) * k, (c[1] + ry + 6.5 - FY0) * k), 20, 160, fill=KBROWN, width=13 * k)
            for sgn in (-1, 1):
                a = math.radians(20); E(c[0] + sgn * rx * math.cos(a), c[1] + ry * math.sin(a), 6.5, 6.5, KBROWN)
        else:
            h = 9 + lvl * 7; w = 70 - lvl * 1.6; cy = 613
            d.pieslice(((mx - w / 2 - FX0) * k, (cy - h - FY0) * k, (mx + w / 2 - FX0) * k, (cy + h - FY0) * k), 0, 180, fill=KBROWN)
            d.rounded_rectangle(((mx - w / 2 - 5 - FX0) * k, (cy - 6 - FY0) * k, (mx + w / 2 + 5 - FX0) * k, (cy + 6 - FY0) * k), radius=6 * k, fill=KBROWN)
            if lvl >= 3: E(mx, cy + h * 0.66, w * 0.24, h * 0.22, TONGUE)
    return shape(FW, FH, draw)


@lru_cache(maxsize=64)
def shadow(w, h, a):
    return shape(w, h, lambda d, k: d.ellipse((0, 0, w * k - 1, h * k - 1), fill=(60, 41, 32, a)))


def kapi(fr, t, cx, by, s, rot=0.0, eyes='happy', look=(0, 0), amp=0.0, mouth=None, sq=0.0, hop=0.0, shade=45, halo=False):
    lvl = 0 if amp < 0.06 else max(1, int(round(clamp(amp) ** 0.62 * 6)))
    k = STEAM.rotate(4.5 * math.sin(2 * math.pi * 0.55 * t) + rot * 0.25, Image.BICUBIC, center=(478, 292))
    k.alpha_composite(BODY)
    k.alpha_composite(face(eyes, mouth or 'talk', max(lvl, 2) if mouth == 'o' else lvl, int(look[0]), int(look[1])), (FX0, FY0))
    if rot: k = k.rotate(rot, Image.BICUBIC, center=(478, 852))
    sx, sy = s * (1 + sq), s * (1 - sq)
    k = k.resize((max(1, round(1024 * sx)), max(1, round(1024 * sy))), Image.LANCZOS if s < 1 else Image.BICUBIC)
    if shade:
        f = 1 - min(0.5, hop / 260)
        put(fr, shadow(max(8, round(560 * s * f)), max(4, round(60 * s * f)), shade), cx, by + 28 * s, anchor='c')
    if halo:
        m = k.getchannel('A').point(lambda v: 255 if v > 200 else 0).filter(ImageFilter.MaxFilter(21)).filter(ImageFilter.GaussianBlur(1.2))
        fr.paste(PAPER, (round(cx - 478 * sx), round(by - hop - 852 * sy)), m)
    fr.paste(k, (round(cx - 478 * sx), round(by - hop - 852 * sy)), k)


# ---------- voice envelope for the mouth ----------
def voice():
    out = os.path.join(A, 'vo2.wav')
    if os.path.exists(out): return out
    P = 'asetpts=N/SR/TB'
    g = (f"[0:a]atrim=0:3.8,{P}[a];[0:a]atrim=3.8:4.9,{P},atempo=0.82[b];[0:a]atrim=4.9:18.2,{P},apad=pad_dur=0.4[c];"
         f"[0:a]atrim=18.2:46.15,{P},apad=pad_dur=0.8[d];[0:a]atrim=46.15,{P}[e];[a][b][c][d][e]concat=n=5:v=0:a=1[o]")
    subprocess.run(['ffmpeg', '-hide_banner', '-v', 'error', '-y', '-i', os.path.join(A, 'vo.wav'), '-filter_complex', g, '-map', '[o]', '-ar', '48000', '-ac', '1', out], check=True)
    return out


def envelope():
    w = wave.open(voice()); sr = w.getframerate()
    d = array.array('h'); d.frombytes(w.readframes(w.getnframes())); w.close()
    n = int(DUR * FPS) + 2; step = sr // FPS; rms = []
    for i in range(n):
        seg = d[i * step:(i + 1) * step]
        rms.append(math.sqrt(sum(v * v for v in seg[::4]) / max(1, len(seg[::4]))) if len(seg) else 0)
    ref = sorted(rms)[int(len(rms) * 0.9)] or 1
    env = [clamp((v / ref - 0.07) / 0.75) ** 0.75 for v in rms]
    for i in range(1, n): env[i] = max(env[i], env[i - 1] * 0.5)
    return env
ENV = envelope()
def amp_at(t=None): return ENV[min(len(ENV) - 1, max(0, int(NOW * FPS)))]


def presenter(fr, t, lt, eyes='dot', look=(6, -5), rot=-5.0, cx=228, by=1452, s=0.56, hops=(), shade=45):
    amp = amp_at(t)
    sq = 0.07 * math.exp(-5 * lt) * math.cos(16 * lt) + 0.012 * math.sin(2 * math.pi * 1.4 * t) + 0.03 * amp
    hop = 0.0
    for h in hops:
        x = t - h
        if 0 <= x < 0.42: hop = max(hop, 70 * s / 0.5 * math.sin(math.pi * x / 0.42)); eyes = 'happy'
    if eyes == 'dot' and (t % 2.9) < 0.11: eyes = 'blink'
    kapi(fr, t, cx, by, s, rot, eyes, look, amp, sq=sq, hop=hop, shade=shade)


# ---------- Kapi's little hand: appears only to point, tap or wave ----------
@lru_cache(None)
def mitt(r=36):
    def f(d, k):
        d.ellipse((0, 0, 2 * r * k - 1, 2 * r * k - 1), fill=KBROWN); d.ellipse((9 * k, 9 * k, (2 * r - 9) * k, (2 * r - 9) * k), fill=FACE)
    return shape(2 * r, 2 * r, f)


def hand(fr, t, keys, jabs=()):
    if t < keys[0][0] or t > keys[-1][0] + 0.2: return
    x, y = keys[0][1], keys[0][2]
    for (t0, x0, y0), (t1, x1, y1) in zip(keys, keys[1:]):
        if t >= t1 - 0.3:
            e = ease_io((t - (t1 - 0.3)) / 0.3); x = lerp(x0, x1, e); y = lerp(y0, y1, e)
    for tj, dx, dy in jabs:
        u = t - tj
        if 0 <= u < 0.3: p = math.sin(math.pi * u / 0.3); x += dx * p; y += dy * p
    sc = min(pop(t, keys[0][0], 0.2), 1 - clamp((t - keys[-1][0]) / 0.2))
    put(fr, mitt(), x, y, max(sc, 0), 1, 'c')


# ---------- drawings ----------
@lru_cache(None)
def dot(r, fill, ring=None):
    def f(d, k):
        if ring: d.ellipse((0, 0, 2 * r * k - 1, 2 * r * k - 1), fill=ring); d.ellipse((6 * k, 6 * k, (2 * r - 6) * k, (2 * r - 6) * k), fill=fill)
        else: d.ellipse((0, 0, 2 * r * k - 1, 2 * r * k - 1), fill=fill)
    return shape(2 * r, 2 * r, f)


@lru_cache(None)
def star(r, color):
    def f(d, k):
        c = r * k; pts = []
        for i in range(8):
            a = math.pi / 4 * i; rr = c if i % 2 == 0 else c * 0.3
            pts.append((c + rr * math.sin(a), c - rr * math.cos(a)))
        d.polygon(pts, fill=color)
    return shape(2 * r, 2 * r, f)


@lru_cache(None)
def picc():
    def f(d, k):
        P = lambda *p: [(x * k, y * k) for x, y in p]
        d.ellipse((0, 262 * k, 620 * k, 336 * k), fill=CREMA)
        d.polygon(P((34, 96), (586, 96), (566, 262), (54, 262)), fill=CREMA, outline=INK)
        d.polygon(P((48, 62), (78, 34), (542, 34), (572, 62)), fill=CARAMEL)
        d.polygon(P((18, 60), (602, 60), (622, 98), (-2, 98)), fill=INK)
        for i in range(9):
            x = 96 + i * 53.5
            d.rounded_rectangle(((x - 8) * k, 126 * k, (x + 8) * k, 226 * k), radius=5 * k, fill=INK)
        d.rectangle((130 * k, 256 * k, 490 * k, 276 * k), fill=INK)
        d.rectangle((100 * k, 276 * k, 520 * k, 288 * k), fill=CARAMEL)
    return shape(620, 340, f)


@lru_cache(None)
def calcard():
    im = rrect(660, 410, 38, CREMA).copy()
    s = txt('NOBYEMBRE 2026', 34, 800, CARAMEL, track=3)
    im.alpha_composite(s, ((660 - s.width) // 2, 28))
    return im


@lru_cache(None)
def tile(num, day):
    im = rrect(180, 250, 26, PAPER).copy()
    a = txt(num, 118, 800, INK); im.alpha_composite(a, ((180 - a.width) // 2, 28))
    b = txt(day, 30, 800, CARAMEL, track=2); im.alpha_composite(b, ((180 - b.width) // 2, 184))
    return im


@lru_cache(None)
def road():
    def f(d, k):
        P = lambda *p: [(x * k, y * k) for x, y in p]
        d.polygon(P((262, 0), (298, 0), (540, 400), (20, 400)), fill=CREMA)
        d.line(P((262, 0), (20, 400)), fill=INK, width=5 * k); d.line(P((298, 0), (540, 400)), fill=INK, width=5 * k)
        y = 14
        while y < 392:
            d.line(P((280, y), (280, min(392, y + 22))), fill=INK, width=5 * k); y += 44
    return shape(560, 402, f)


@lru_cache(None)
def car(color):
    def f(d, k):
        d.rounded_rectangle((0, 0, 34 * k - 1, 50 * k - 1), radius=10 * k, fill=color)
        d.rounded_rectangle((6 * k, 8 * k, 28 * k, 20 * k), radius=4 * k, fill=PAPER)
    return shape(34, 50, f)


@lru_cache(None)
def panel(i):
    bg = [(196, 120, 84), (201, 160, 96), (143, 158, 128)][i]
    def f(d, k):
        d.rounded_rectangle((0, 0, 92 * k - 1, 260 * k - 1), radius=8 * k, fill=bg)
        if i == 0:
            d.ellipse((24 * k, 30 * k, 68 * k, 100 * k), fill=PAPER); d.rectangle((26 * k, 130 * k, 66 * k, 228 * k), fill=CREMA)
        elif i == 1:
            d.polygon([(46 * k, 28 * k), (72 * k, 130 * k), (46 * k, 232 * k), (20 * k, 130 * k)], fill=INK)
        else:
            d.rectangle((22 * k, 26 * k, 70 * k, 84 * k), fill=PAPER); d.rectangle((22 * k, 170 * k, 70 * k, 232 * k), fill=CARAMEL)
    return shape(92, 260, f)


@lru_cache(None)
def arch():
    return shape(170, 300, lambda d, k: d.rounded_rectangle((0, 0, 170 * k - 1, 420 * k), radius=85 * k, outline=CARAMEL, width=24 * k))


# ---------- scenes ----------
GIANT = (540, 1700, 2.0)      # Kapi's face fills the frame: first and last frame, so the video loops
HOME = (470, 1480, 0.92)

Q1 = fit([{'w': [('Bakit', 1.40), ('may', 1.74)], 'size': 112},
          {'w': [('LONG', 1.88, 'pill'), ('WEEKEND', 2.16, 'pill')], 'size': 112, 'gap': 6},
          {'w': [('sa', 2.48), ('Metro', 2.62), ('Manila?', 2.94)], 'size': 112}], 880)


def kape_muna(fr, t0_alpha=1.0, scale=1.0):
    sp = txt('Kape muna!', 168, 900, PAPER, 14, CARAMEL)
    put(fr, sp, 84 - 18 + sp.width / 2, 330 + sp.height / 2, scale, t0_alpha, 'c')


def s1(fr, t, lt):
    amp = amp_at(t)
    e = out_back(t / 0.55)
    cx, by, s = (lerp(GIANT[i], HOME[i], e) for i in range(3))
    if t < 1.36:
        eyes, look, rot = ('wide' if t < 0.3 else 'happy'), (0, 0), 0
    else:
        eyes, look, rot = 'dot', (3, -7), 8 * ease_out((t - 1.36) / 0.3)
        if 2.2 < t < 2.31: eyes = 'blink'
    sq = 0.012 * math.sin(2 * math.pi * 1.4 * t) + 0.035 * amp
    hop = 60 * math.sin(math.pi * (t - 0.32) / 0.4) if 0.32 <= t < 0.72 else 0
    kapi(fr, t, cx, by, s, rot, eyes, look, amp, sq=sq, hop=hop, shade=40)
    if t < 1.36:
        kape_muna(fr, 1.0, 0.9 + 0.1 * out_back(t / 0.2))
    else:
        headline(fr, t, Q1, y=340, color=PAPER, pill=(CREMA, INK))
        popput(fr, txt('?', 260, 900, CREMA), 905, 930, t, 2.94, 0.3, rot=-14)


DOTS = [(-150, -150), (-55, -190), (45, -160), (135, -100), (-185, -50), (-70, -65), (35, -70), (-115, 45), (0, 40), (105, 20), (190, 100)]
H2 = fit([{'w': [('ASEAN:', 3.88)], 'size': 124},
          {'w': [('11', 4.98, 'accent'), ('countries', 5.40, 'accent')], 'size': 104},
          {'w': [('sa', 5.78), ('Southeast', 5.90), ('Asia.', 6.28)], 'size': 84}])


def s2(fr, t, lt):
    c = (640, 975); g = ease_io((t - 8.18) / 0.6)
    for i, (dx, dy) in enumerate(DOTS):
        t0 = 4.98 + i * 0.13
        if t < t0: continue
        a = 2 * math.pi * i / 11 - math.pi / 2 + 0.25 * max(0, t - 8.18)
        x = lerp(c[0] + dx, c[0] + 150 * math.cos(a), g); y = lerp(c[1] + dy, c[1] + 10 + 150 * math.sin(a), g)
        ph = i == 3 and t >= 7.18
        sc = (0.5 + 0.5 * pop(t, t0, 0.2)) * (1 + (0.25 * pop(t, 7.18, 0.25) if ph else 0))
        put(fr, dot(32, CARAMEL, INK if ph else None), x, y, sc, 1, 'c')
        if i == 3 and 7.18 <= t < 8.3:
            popput(fr, chip('Pilipinas', 44, PAPER, INK), x + 110, y - 74, t, 7.18)
    if t >= 8.18: popput(fr, txt('leaders', 40, 800, GREY), c[0], c[1] + 10, t, 8.8)
    for text, t0, x, y in (('trade', 9.94, 500, 1196), ('peace', 10.42, 700, 1196), ('cooperation', 11.02, 500, 1296)):
        sp = chip(text, 50, PAPER, CARAMEL)
        popput(fr, sp, x + sp.width / 2, y + sp.height / 2, t, t0)
    headline(fr, t, H2)
    presenter(fr, t, lt, hops=(7.18,), look=(7, -6))
    hand(fr, t, [(5.0, 430, 1140), (5.3, 440, 1070), (7.0, 440, 1070), (7.4, 430, 1150)], [(5.4, 32, -8), (5.75, 32, -8), (6.1, 32, -8), (6.45, 32, -8)])


H3 = fit([{'w': [('49th', 12.90), ('ASEAN', 13.52), ('Summit', 13.82)], 'size': 92},
          {'w': [('Nov.', 14.50, 'accent'), ('15–17', 14.72, 'accent')], 'size': 132},
          {'w': [('sa', 16.12), ('PICC,', 16.38), ('Pasay.', 17.32)], 'size': 104}])


def s3(fr, t, lt):
    e = out_back((t - 12.2) / 0.45)
    put(fr, picc(), 610, 1092 + (1 - e) * 500, 1, clamp((t - 12.2) / 0.1), 'bc')
    for i, (x, y, r) in enumerate(((300, 830, 20), (960, 800, 26), (965, 1010, 16))):
        tw = 0.5 + 0.5 * math.sin(2 * math.pi * 0.9 * t + i * 2.1)
        if t > 12.7: put(fr, star(r, CARAMEL), x, y, 0.4 + 0.6 * tw, 1, 'c')
    sp = chip('Host tayo!', 56, PAPER, CARAMEL)
    popput(fr, sp, 500 + sp.width / 2, 1250, t, 12.18, rot=-4)
    headline(fr, t, H3)
    presenter(fr, t, lt, hops=(12.18,), look=(7, -6))
    hand(fr, t, [(12.6, 430, 1140), (12.9, 352, 1004), (18.1, 352, 1004)], [(13.0, 30, -22), (16.38, 30, -22), (16.8, 30, -22), (17.4, 30, -22)])


H4 = fit([{'w': [('Special', 18.76), ('non-working', 19.20)], 'size': 100},
          {'w': [('days', 19.74), ('sa', 19.94), ('Metro', 20.10), ('Manila', 20.40)], 'size': 100}])


def s4(fr, t, lt):
    put(fr, calcard(), 540, 852, 0.6 + 0.4 * out_back(lt / 0.25), clamp(lt / 0.08), 'c')
    for i, (n, d, t0) in enumerate((('16', 'LUN', 21.14), ('17', 'MAR', 21.56), ('18', 'MIY', 21.95))):
        popput(fr, tile(n, d), 540 + (i - 1) * 204, 880, t, t0, rot=(i - 1) * -2)
    if t >= 22.52:
        popput(fr, txt('Sa klase:', 56, 800, INK), 500 + txt('Sa klase:', 56, 800, INK).width / 2, 1180, t, 22.52)
        sp = txt('hindi automatic.', 56, 800, CARAMEL)
        popput(fr, sp, 500 + sp.width / 2, 1250, t, 23.36)
        sp = chip('Check sa school mo!', 44, PAPER, INK)
        popput(fr, sp, 500 + sp.width / 2, 1360, t, 24.40, rot=-2)
    rot = -5.0; look = (6, -6)
    if 23.36 <= t < 24.3: rot = 7 * math.sin(2 * math.pi * 2.6 * (t - 23.36)); look = (0, 0)
    headline(fr, t, H4)
    presenter(fr, t, lt, rot=rot, look=look, hops=(24.40,))
    hand(fr, t, [(20.8, 430, 1140), (21.14, 386, 1024), (21.56, 590, 1024), (21.95, 794, 1024), (22.4, 794, 1024)], [(21.14, 0, -30), (21.56, 0, -30), (21.95, 0, -30)])


H5A = fit([{'w': [('Akala', 25.90), ('mo', 26.24)], 'size': 84},
           {'w': [('SARADO', 26.36, 'pill'), ('LAHAT', 26.72, 'pill')], 'size': 124, 'gap': 8},
           {'w': [('ng', 26.94), ('kalsada?!', 27.04)], 'size': 104}], 880)


def s5a(fr, t, lt):
    jx = 7 * math.sin(2 * math.pi * 11 * t) if 26.36 <= t < 27.0 else 0
    headline(fr, t, H5A, x=84 + jx * 0.6, color=PAPER, pill=(CARAMEL, PAPER))
    amp = amp_at(t)
    sq = 0.09 * math.exp(-5 * lt) * math.cos(16 * lt) - 0.02 * amp
    kapi(fr, t, HOME[0] + jx, HOME[1], 0.88, 0, 'wide', (0, -3), amp, mouth='o', sq=sq, shade=0, halo=True)


def s5b(fr, t, lt):
    sp = txt('HINDI.', 290, 900, INK)
    put(fr, sp, 540, 520, 1.5 - 0.5 * out_back(lt / 0.2), clamp(lt / 0.05), 'c')
    amp = amp_at(t)
    kapi(fr, t, HOME[0], HOME[1], 0.88, 8 * math.sin(2 * math.pi * 3.0 * lt), 'happy', (0, 0), amp, sq=0.02 * amp)


H5C = fit([{'w': [('Walang', 28.68), ('general', 29.16)], 'size': 104},
           {'w': [('road', 29.44), ('closures.', 29.78)], 'size': 104},
           {'w': [('— sabi ng MMDA', 30.28, 'accent')], 'size': 56, 'wght': 700, 'gap': 0}])


def block(fr, t, t0, x, y, l1, l2):
    if t < t0: return
    a = clamp((t - t0) / 0.1); dx = (1 - ease_out((t - t0) / 0.25)) * 40
    put(fr, rrect(18, 18, 5, CARAMEL), x + dx, y + 24, 1, a)
    put(fr, txt(l1, 48, 800, INK), x + 32 + dx, y, 1, a)
    put(fr, txt(l2, 38, 500, GREY), x + 32 + dx, y + 58, 1, a)


def s5c(fr, t, lt):
    rx, ry = 410, 690
    put(fr, road(), rx + 280, ry + 201, 0.7 + 0.3 * out_back(lt / 0.25), clamp(lt / 0.08), 'c')
    if t >= 31.8:
        w = int(300 * ease_out((t - 31.8) / 0.3))
        if w > 20: put(fr, rrect(w, 18, 9, CARAMEL), rx + 280, ry + 232, anchor='c')
    if t >= 34.32:
        e = ease_out((t - 34.32) / 0.8)
        for i, x in enumerate((rx + 232, rx + 330)):
            put(fr, car(INK), x, ry + 420 - e * (104 + i * 0) + i * 14, 1, clamp((t - 34.32) / 0.1), 'c')
    if 35.2 <= t < 36.9:
        e = (t - 35.2) / 1.6
        for i in range(3):
            put(fr, dot(15, CARAMEL, INK), rx + 60 + e * 560 - i * 46, ry + 196, anchor='c')
    block(fr, t, 31.8, 500, 1180, 'Security zones', 'sa paligid ng PICC')
    block(fr, t, 34.32, 500, 1310, 'Titigil sandali', 'kapag may convoy')
    headline(fr, t, H5C)
    presenter(fr, t, lt, look=(7, -6), hops=(30.28,))
    hand(fr, t, [(31.6, 430, 1140), (31.9, 512, 936), (34.2, 512, 936), (34.5, 560, 1090), (36.8, 560, 1090)], [(31.95, 26, 0), (33.18, 26, 0), (34.55, 26, -10), (36.04, 26, -10)])


H6 = fit([{'w': [('Ang', 37.40), ('linis', 37.62, 'accent'), ('bigla!', 37.94)], 'size': 124},
          {'w': [('ng', 38.26), ('ilang', 38.38), ('daan', 38.68), ('malapit', 38.88), ('sa', 39.28), ('venue', 39.40)], 'size': 62, 'wght': 700, 'color': GREY}])


def s6(fr, t, lt):
    gy = 1084
    put(fr, rrect(600, 26, 13, CREMA), 400, gy, 1, clamp(lt / 0.1))
    for i in range(3):
        popput(fr, panel(i), 650 + i * 108, gy + 4, t, 40.18 + i * 0.26, anchor='bc')
    if t >= 41.10:
        e = ease_io((t - 41.10) / 0.85); x1 = 430 + e * 540
        put(fr, rrect(max(20, int(x1 - 420)), 12, 6, CARAMEL), 420, gy + 7)
        if e < 1: put(fr, rrect(26, 40, 8, INK), x1, gy + 13, anchor='c')
    popput(fr, arch(), 505, gy + 4, t, 42.10, 0.3, anchor='bc')
    for i, (x, y, r) in enumerate(((380, 800, 26), (960, 720, 32), (700, 700, 18), (990, 960, 20), (400, 960, 16))):
        tw = 0.5 + 0.5 * math.sin(2 * math.pi * 1.1 * t + i * 1.7)
        if t > 37.5 + i * 0.12: put(fr, star(r, CARAMEL), x, y, 0.3 + 0.7 * tw, 1, 'c')
    for text, t0, y in (('art barriers', 40.18, 1176), ('bagong pintura', 41.10, 1268), ('welcome arches', 42.10, 1360)):
        sp = chip(text, 44, PAPER, CARAMEL)
        popput(fr, sp, 500 + sp.width / 2, y + sp.height / 2, t, t0)
    headline(fr, t, H6)
    sway = math.sin(2 * math.pi * 0.45 * lt)
    presenter(fr, t, lt, eyes='wide' if t < 40 else 'dot', look=(7 * sway, -6), rot=-6 * sway, hops=(42.10,))
    hand(fr, t, [(40.0, 430, 1140), (40.3, 590, 1010), (41.0, 590, 1010), (41.3, 470, 1128), (42.0, 470, 1128), (42.3, 396, 980), (43.2, 396, 980)], [(40.3, 0, -24), (41.3, 0, -20), (42.3, 0, -24)])


Q7 = fit([{'w': [('Ikaw,', 44.72)], 'size': 124},
          {'w': [('naapektuhan', 45.30, 'pill')], 'size': 124, 'gap': 6},
          {'w': [('ka', 45.70), ('ba?', 45.84)], 'size': 124}], 880)


def s7(fr, t, lt):
    amp = amp_at(t); sip = False
    e = ease_io((t - 46.75) / 0.95)
    cx, by, s = (lerp(HOME[i], GIANT[i], e) for i in range(3))
    if t < 44.6: eyes, look, rot = 'happy', (0, 0), 0
    elif t < 46.4:
        eyes, look, rot = 'dot', (0, 0), -8 * ease_out((t - 44.6) / 0.3)
        if 45.5 < t < 45.61: eyes = 'blink'
        if 45.97 <= t < 46.40:           # the sip: cup tips back, eyes closed
            p = math.sin(math.pi * (t - 45.97) / 0.43); rot = -8 * (1 - p) + 17 * p; eyes = 'happy'; sip = p > 0.25
    else:
        eyes, look, rot = ('happy' if t < 47.4 else 'wide'), (0, 0), -8 * (1 - ease_out((t - 46.4) / 0.25))
    sq = 0.08 * math.exp(-5 * lt) * math.cos(16 * lt) + 0.012 * math.sin(2 * math.pi * 1.4 * t) * (1 - e) + 0.035 * amp
    hop = 60 * math.sin(math.pi * (t - 43.5) / 0.4) if 43.5 <= t < 43.9 else 0
    kapi(fr, t, cx, by, s, rot, eyes, look, amp, mouth='o' if sip else None, sq=sq, hop=hop, shade=40)
    if t < 44.62:
        sp = txt('Kaya pala!', 168, 900, PAPER)
        popput(fr, sp, 84 - 4 + sp.width / 2, 330 + sp.height / 2, t, 43.5)
    elif t < 46.4:
        headline(fr, t, Q7, y=340, color=PAPER, pill=(CREMA, INK))
    else:
        kape_muna(fr, clamp((t - 46.4) / 0.07), 0.6 + 0.4 * pop(t, 46.4, 0.22))


SCENES = [(s1, CARAMEL), (s2, PAPER), (s3, PAPER), (s4, PAPER), (s5a, INK), (s5b, PAPER), (s5c, PAPER), (s6, PAPER), (s7, CARAMEL)]


def render(tn):
    global NOW
    NOW = tn; t = inv(tn)
    i = max(k for k in range(len(SCENES)) if t >= CUTS[k])
    fn, bg = SCENES[i]
    fr = Image.new('RGB', (W, H), bg)
    dark = bg != PAPER
    fn(fr, t, t - CUTS[i])
    put(fr, txt('KAPE MUNA', 34, 900, CREMA if dark else CARAMEL, track=4), 80, 270)
    put(fr, txt('DigitallyManila', 27, 600, (236, 226, 212) if dark else GREY), 80, 312)
    put(fr, chip('Illustrations made with AI.', 28, INK, CREMA, 600, 16, 7), 70, 1474)
    return fr


# ---------- soft sound effects, made here ----------
def sfx(path):
    sr = 24000; n = int(DUR * sr); buf = array.array('d', [0.0]) * n
    def add(t0, f0, f1, dur, vol, decay):
        ph = 0.0; i0 = int(t0 * sr)
        for i in range(int(dur * sr)):
            x = i / sr; ph += 2 * math.pi * (f0 + (f1 - f0) * x / dur) / sr
            if i0 + i < n: buf[i0 + i] += vol * math.sin(ph) * math.exp(-x * decay) * min(1, x / 0.004)
    for c in CUTS[1:-1]:
        if abs(c - 27.82) > 0.01: add(fwd(c), 420, 760, 0.09, 0.22, 28)
    add(fwd(27.84), 1320, 1320, 0.5, 0.13, 9); add(fwd(27.84), 1980, 1980, 0.5, 0.07, 11)
    for c in (9.94, 10.42, 11.02, 21.14, 21.56, 21.95, 40.18, 41.10, 42.10, 7.18, 2.94, 12.18, 24.40, 31.8, 34.32):
        add(fwd(c), 880, 1180, 0.05, 0.12, 45)
    for hl in (Q1, H2, H3, H4, H5A, H5C, H6, Q7):          # a light pop as each line of text lands
        for ln in hl: add(fwd(ln['w'][0][1]), 700, 980, 0.045, 0.085, 50)
    add(fwd(43.5), 700, 980, 0.045, 0.085, 50); add(fwd(46.4), 700, 980, 0.045, 0.085, 50)
    w = wave.open(path, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    for i in range(0, n, sr): w.writeframes(array.array('h', (int(clamp(v, -1, 1) * 32000) for v in buf[i:i + sr])).tobytes())
    w.close()


def music(path):
    # A soft cafe bed made here (no samples, nothing to license): four jazz chords, a round bass, a brush.
    import random
    sr = 24000; n = int(DUR * sr); buf = array.array('d', [0.0]) * n; beat = 60 / 84
    N = lambda m: 440 * 2 ** ((m - 69) / 12)
    chords = [(41, (53, 57, 60, 64)), (40, (52, 55, 59, 62)), (38, (50, 53, 57, 60)), (36, (52, 55, 59, 60))]
    def tone(t0, f, dur, vol, dec, h2=0.3):
        i0 = int(t0 * sr); w = 2 * math.pi * f / sr
        for i in range(min(int(dur * sr), n - i0)):
            x = i / sr
            buf[i0 + i] += vol * math.exp(-x * dec) * min(1, x / 0.008) * (math.sin(w * i) + h2 * math.sin(2 * w * i))
    rnd = random.Random(7); bar = 0; t = 0.0
    while t < DUR:
        root, notes = chords[bar % 4]
        for k, m in enumerate(notes):
            tone(t + k * 0.014, N(m), 2.4, 0.05, 1.5); tone(t + beat * 2.5 + k * 0.01, N(m), 1.2, 0.03, 2.5)
        tone(t, N(root), 1.3, 0.10, 2.0, 0.1); tone(t + beat * 2, N(root + 7), 1.0, 0.06, 2.5, 0.1)
        for b in range(8):
            i0 = int((t + b * beat / 2) * sr); v = 0.014 if b % 2 else 0.006; prev = 0.0
            for i in range(min(int(0.05 * sr), n - i0)):
                r = rnd.uniform(-1, 1); buf[i0 + i] += v * (r - prev) * math.exp(-i / sr * 70); prev = r
        t += beat * 4; bar += 1
    w = wave.open(path, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    for i in range(0, n, sr): w.writeframes(array.array('h', (int(clamp(v, -1, 1) * 32000) for v in buf[i:i + sr])).tobytes())
    w.close()


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else 'sheet'
    if mode == 'sheet':
        ts = [float(x) for x in sys.argv[2].split(',')] if len(sys.argv) > 2 else [0, 0.2, 0.6, 1.2, 2.3, 3.4, 5.6, 7.6, 9.0, 11.6, 13.0, 15.5, 17.9, 20.0, 22.2, 25.2, 26.5, 27.6, 28.0, 30.0, 33.0, 36.0, 38.5, 41.0, 43.2, 43.9, 45.9, 46.9, 47.4, 47.7]
        cols = 6 if len(ts) > 6 else len(ts); tw, th = (270, 480) if len(ts) > 6 else (432, 768)
        rows = (len(ts) + cols - 1) // cols
        sheet = Image.new('RGB', (cols * tw, rows * th), (40, 40, 40))
        for i, t in enumerate(ts):
            sheet.paste(render(fwd(t)).resize((tw - 4, th - 4), Image.LANCZOS), ((i % cols) * tw + 2, (i // cols) * th + 2))
        out = os.path.join(A, sys.argv[3] if len(sys.argv) > 3 else 'sheet.jpg')
        sheet.save(out, quality=88); print(out)
        return
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'render.mp4')
    enc = sys.argv[3] if len(sys.argv) > 3 else 'libx264'
    sfx(os.path.join(A, 'sfx.wav'))
    if mode == 'audio' or not os.path.exists(os.path.join(A, 'music.wav')): music(os.path.join(A, 'music.wav'))
    if mode == 'audio': return
    vcodec = ['-c:v', 'libx264', '-preset', 'superfast', '-tune', 'zerolatency', '-threads', '1', '-g', '48', '-crf', '17']   # no lookahead: this laptop has almost no free memory if enc == 'libx264' else ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22']
    cmd = ['ffmpeg', '-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
           '-i', voice(), '-i', os.path.join(A, 'sfx.wav'), '-i', os.path.join(A, 'music.wav'),
           '-filter_complex', f'[3:a]aresample=48000,lowpass=f=4200,aecho=0.8:0.5:70:0.22,volume={MUSIC_DB}dB,afade=t=in:d=0.4,afade=t=out:st={DUR - 0.9}:d=0.9[m];[1:a][2:a][m]amix=inputs=3:normalize=0,alimiter=limit=0.84:level=0[a]', '-map', '0:v', '-map', '[a]',
           *vcodec, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', str(DUR), '-movflags', '+faststart', out]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(round(DUR * FPS))
    for i in range(n):
        p.stdin.write(render(i / FPS).tobytes())
        if i % 120 == 0: print(f'{i}/{n}', flush=True)
    p.stdin.close(); p.wait(); print('done', out, p.returncode)


if __name__ == '__main__':
    main()
