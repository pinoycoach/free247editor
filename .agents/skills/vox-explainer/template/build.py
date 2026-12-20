"""Template: the Vogue pose lesson (approved look, 2026-12-19). Copy to a project folder, then rewrite the scenes in frame(), CAPS and sfx().
python build.py <scratch dir with src.mp4, vo12.wav, cut/> <before.jpg> <out.mp4> [t1,t2,... = only save those stills]"""
import sys, math, glob, subprocess, os
from functools import lru_cache
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance
tmp, before, out = sys.argv[1:4]; stills = sys.argv[4] if len(sys.argv) > 4 else ''
W, H, FPS = 1080, 1920, 24
VO, SPEED = 3.30, 1.12
V = lambda s: VO + s / SPEED                       # narration time (original take) -> video time
END = 42.4
YEL, RED, BLUE, PINK, CREAM, INK, GOLD = (255, 220, 40), (226, 48, 40), (70, 150, 235), (255, 120, 165), (243, 236, 222), (24, 22, 20), (222, 168, 40)
rng = np.random.default_rng(7)
NOISE = np.asarray(Image.fromarray(rng.normal(128, 40, (H // 2, W // 2)).clip(0, 255).astype(np.uint8)).resize((W, H)).filter(ImageFilter.GaussianBlur(1))).astype(np.int16)[..., None] // 8 - 16

# Off Windows: the repo's Montserrat (run from the repo root) and a system serif.
ALT = {'ariblk': ['fable/fonts/Montserrat-ExtraBold.ttf'], 'arialbd': ['fable/fonts/Montserrat-Bold.ttf'],
       'times': ['LiberationSerif-Regular.ttf', 'DejaVuSerif.ttf'], 'timesbd': ['LiberationSerif-Bold.ttf', 'DejaVuSerif-Bold.ttf']}
@lru_cache(None)
def font(n, f='ariblk'):
    for p in [f'C:/Windows/Fonts/{f}.ttf'] + ALT[f]:
        try: return ImageFont.truetype(p, n)
        except OSError: pass
    sys.exit(f'no font for {f}: not in Windows, and none of {ALT[f]} either')
@lru_cache(None)
def paper(col, dots=True):
    im = Image.new('RGB', (W, H), col)
    if dots:                                       # halftone corner
        d = ImageDraw.Draw(im); c = tuple(int(v * .86) for v in col)
        for y in range(0, H, 28):
            for x in range(0, W, 28):
                r = 11 * (1 - math.hypot(x - W, y) / 1000)
                if r > 1: d.ellipse([x - r, y - r, x + r, y + r], fill=c)
    return Image.fromarray((np.asarray(im).astype(np.int16) + NOISE).clip(0, 255).astype(np.uint8))

def sticker(im, edge=11):
    """white cut-paper edge + soft shadow baked in"""
    b = 46; big = Image.new('RGBA', (im.width + 2 * b, im.height + 2 * b)); big.paste(im, (b, b))
    a = big.getchannel('A'); h = a.resize((a.width // 2, a.height // 2)).filter(ImageFilter.MaxFilter(edge)).resize(a.size)
    o = Image.new('RGBA', big.size); o.paste((0, 0, 0, 120), (14, 18), h.filter(ImageFilter.GaussianBlur(9)).crop((0, 0, a.width - 14, a.height - 18)))
    o.paste((255, 255, 255, 255), (0, 0), h); o.alpha_composite(big); return o
@lru_cache(None)
def man(t, edge=11): return sticker(Image.open(f'{tmp}/cut/{t}.png'), edge)
@lru_cache(None)
def strip(s, size, bg, fg, f='ariblk'):
    """a label on a torn strip of paper"""
    w = int(font(size, f).getlength(s)) + 56; h = int(size * 1.45)
    im = Image.new('RGBA', (w, h)); d = ImageDraw.Draw(im); r = np.random.default_rng(len(s) + size)
    side = [(x, r.integers(0, 6)) for x in range(0, w, 14)] + [(w - 1, 3)]
    d.polygon(side + [(x, h - 1 - y) for x, y in side[::-1]], fill=bg)
    d.text((w / 2, h / 2), s, font=font(size, f), fill=fg, anchor='mm'); return sticker(im, 3)
def xf(sp, w, rot):
    im = sp.resize((w, max(1, sp.height * w // sp.width)), Image.BILINEAR)
    return im.rotate(rot, Image.BICUBIC, expand=True) if rot else im
def put(im, sp, cx, cy, s=1., rot=0.):
    if s <= .02: return
    p = xf(sp, max(2, int(sp.width * s)), round(rot * 2) / 2); im.paste(p, (int(cx - p.width / 2), int(cy - p.height / 2)), p)
def ease(x): x = min(1, max(0, x)); return 1 - (1 - x) ** 3
def pop(t, t0, d=.28):
    x = (t - t0) / d
    if x <= 0: return 0
    x = min(1, x); return 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2
def jit(t, k, a=1.2): return a * math.sin(int(t * 8) * 2.4 + k)   # stop-motion wobble, 8 poses a second

def rays(im, t, cx, cy, col):
    d = ImageDraw.Draw(im); a0 = int(t * 12) / 12 * .5
    for k in range(14):
        a = a0 + k * math.tau / 14
        d.polygon([(cx, cy)] + [(cx + 2400 * math.cos(b), cy + 2400 * math.sin(b)) for b in (a, a + math.pi / 14)], fill=col)
def marker(d, pts, p, col=RED, w=16):
    L = [math.dist(a, b) for a, b in zip(pts, pts[1:])]; left = p * sum(L)
    for a, b, l in zip(pts, pts[1:], L):
        if left <= 0: break
        k = min(1, left / l); e = (a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k)
        d.line([a, e], fill=col, width=w)
        for q in (a, e): d.ellipse([q[0] - w / 2, q[1] - w / 2, q[0] + w / 2, q[1] + w / 2], fill=col)
        left -= l

BEF = Image.open(before).convert('RGB').crop((440, 30, 1340, 1630)).resize((W, H), Image.LANCZOS)
def zoomed(im, z): w, h = W / z, H / z; return im.resize((W, H), Image.BILINEAR, box=((W - w) / 2, (H - h) * .3, (W + w) / 2, (H - h) * .3 + h))
os.makedirs(f'{tmp}/tv', exist_ok=True)
if not glob.glob(f'{tmp}/tv/*.jpg'):
    subprocess.run(['ffmpeg', '-v', 'error', '-ss', '2', '-i', f'{tmp}/src.mp4', '-t', '6', '-vf', 'fps=12,crop=1080:810:0:130,scale=800:600', '-q:v', '3', f'{tmp}/tv/%03d.jpg'], check=True)
TV = len(glob.glob(f'{tmp}/tv/*.jpg'))             # 72 from a clip of 8 s or more, fewer from a short one
@lru_cache(80)
def tvframe(i): return Image.open(f'{tmp}/tv/{i % TV + 1:03d}.jpg').convert('RGB')
def tv(t, w=900):
    """a 1990 television playing the AI clip"""
    im = Image.new('RGBA', (940, 900)); d = ImageDraw.Draw(im)
    d.line([(470, 150), (300, 10)], fill=INK, width=12); d.line([(470, 150), (650, 10)], fill=INK, width=12)
    d.rounded_rectangle([10, 140, 930, 860], 50, fill=(96, 62, 40)); d.rounded_rectangle([40, 170, 790, 830], 40, fill=(20, 20, 20))
    m = Image.new('L', (700, 600)); ImageDraw.Draw(m).rounded_rectangle([0, 0, 699, 599], 60, fill=255)
    f = tvframe(int(t * 12)).crop((50, 0, 750, 600)); fd = ImageDraw.Draw(f)
    for y in range(0, 600, 6): fd.line([(0, y), (700, y)], fill=(16, 16, 16))
    im.paste(f, (65, 200), m)
    for y in (270, 400): d.ellipse([815, y, 905, y + 90], fill=(200, 190, 170)); d.line([(860, y + 10), (860, y + 45)], fill=INK, width=8)
    for y in range(560, 780, 26): d.line([(820, y), (900, y)], fill=(50, 32, 20), width=8)
    return im.resize((w, w * 900 // 940), Image.BILINEAR)
@lru_cache(None)
def magazine(pose, col):
    im = Image.new('RGBA', (760, 1000), col); d = ImageDraw.Draw(im)
    d.text((380, 10), 'VOGUE', font=font(212, 'times'), fill=INK, anchor='ma')
    m = Image.open(f'{tmp}/cut/{pose}.png').resize((640, 1138)); c = Image.new('RGBA', im.size); c.paste(m, (60, 110)); im.alpha_composite(c)
    d.rectangle([0, 0, 26, 1000], fill=(0, 0, 0, 255)); return sticker(im, 3)
@lru_cache(None)
def trophy():
    im = Image.new('RGBA', (420, 560)); d = ImageDraw.Draw(im)
    for x in (10, 270): d.ellipse([x, 60, x + 140, 250], outline=GOLD, width=26)
    d.pieslice([80, -230, 340, 350], 0, 180, fill=GOLD); d.rectangle([80, 40, 340, 62], fill=(250, 210, 90))
    d.rectangle([190, 340, 230, 440], fill=GOLD); d.rectangle([120, 430, 300, 480], fill=GOLD); d.rectangle([80, 480, 340, 550], fill=INK)
    d.text((210, 190), '1', font=font(130), fill=(255, 240, 190), anchor='mm'); return sticker(im)
@lru_cache(None)
def harlem_map():
    im = Image.new('RGB', (W, H), (176, 206, 222)); d = ImageDraw.Draw(im)
    isl = [(640, 120), (760, 180), (800, 420), (880, 640), (800, 900), (700, 1250), (560, 1620), (440, 1760), (340, 1680), (380, 1300), (470, 900), (560, 480)]
    land = Image.new('L', (W, H)); ImageDraw.Draw(land).polygon(isl, fill=255)
    g = Image.new('RGB', (W, H), (238, 228, 205)); gd = ImageDraw.Draw(g)
    for k in range(-40, 80):
        gd.line([(0, k * 44), (W, k * 44 + 320)], fill=(212, 200, 172), width=5)
        if k % 2: gd.line([(k * 60 + 500, 0), (k * 60 - 20, H)], fill=(212, 200, 172), width=6)
    gd.polygon([(590, 800), (680, 826), (600, 1110), (510, 1084)], fill=(170, 200, 140))   # Central Park
    im.paste(g, (0, 0), land); d.line(isl + [isl[0]], fill=INK, width=8)
    return Image.fromarray((np.asarray(im).astype(np.int16) + NOISE).clip(0, 255).astype(np.uint8))
@lru_cache(None)
def polaroid(which):
    src = BEF if which == 'BEFORE' else Image.open(f'{tmp}/first.jpg')
    im = Image.new('RGBA', (500, 860), (252, 250, 244, 255)); im.paste(src.resize((450, 800)).crop((0, 0, 450, 710)), (25, 25))
    ImageDraw.Draw(im).text((250, 796), which, font=font(60), fill=INK if which == 'BEFORE' else RED, anchor='mm'); return sticker(im, 3)

def poses_bg(im, t, t0, pose, col, word, k):
    im.paste(paper(col)); rays(im, t, 540, 900, tuple(int(c * .93) for c in col))
    s = pop(t, t0, .2); put(im, strip(word, 230, INK, (255, 255, 255)), 540, 270, s, -4 + jit(t, k)); put(im, man(pose), 540, 1290, .5 + .42 * s, jit(t, k + 1))

def frame(t):
    if t < 2.08: return zoomed(BEF, 1 + .07 * t)
    im = Image.new('RGB', (W, H))
    if t < V(1.75):                                  # the reveal, on "Vogue!"
        im.paste(paper(YEL)); rays(im, t, 540, 800, (255, 200, 0)); s = pop(t, 2.2)
        d = ImageDraw.Draw(im); n = int(265 * min(1.05, s)) or 1
        d.text((540, 190), 'VOGUE', font=font(n, 'timesbd'), fill=INK, anchor='mm')
        put(im, man(0.1), 540, 1120 + 500 * (1 - min(1, s)), .9 * s, jit(t, 0))
        if t < 2.36: im = Image.blend(im, Image.new('RGB', (W, H), (255, 255, 255)), min(1, (2.36 - t) / .2))
    elif t < V(4.08):                                # not Madonna's invention
        im.paste(paper(CREAM)); put(im, man(0.1), 540, 1200, .84, jit(t, 0))
        put(im, strip('MADONNA', 150, (255, 255, 255), INK), 540, 260, pop(t, V(1.98)), -3 + jit(t, 2, .7))
        marker(ImageDraw.Draw(im), [(120, 320), (960, 200), (960, 215), (130, 250)], ease((t - V(2.5)) / .35), w=24)
        put(im, strip("DIDN'T INVENT IT", 84, RED, (255, 255, 255)), 540, 450, pop(t, V(2.8)), 2)
    elif t < V(4.96):                                # rewind
        im.paste(paper(INK, False)); p = ease((t - V(4.08)) / (V(4.8) - V(4.08))); d = ImageDraw.Draw(im)
        for k in range(18): y = (k * 130 + int(t * 24) * 90) % H; d.rectangle([0, y, W, y + rng.integers(4, 26)], fill=(60, 56, 50))
        for k in (0, 1): d.polygon([(330 + k * 210, 700), (540 + k * 210, 570), (540 + k * 210, 830)], fill=YEL)
        d.text((540, 1060), str(round(2026 - 56 * p)), font=font(330), fill=(255, 255, 255), anchor='mm')
    elif t < V(6.2):                                 # Harlem
        z = 1 + .5 * ease((t - V(4.96)) / 1.1); m = harlem_map(); w, h = W / z, H / z; cx, cy = 700, 520
        x0, y0 = min(max(0, cx - w / 2), W - w), min(max(0, cy - h * .42), H - h); im = m.resize((W, H), Image.BILINEAR, box=(x0, y0, x0 + w, y0 + h))
        px, py = (cx - x0) * z, (cy - y0) * z; s = pop(t, V(5.0)); d = ImageDraw.Draw(im); y = py - 900 * (1 - min(1, s))
        r = 90 * ((t * 1.6) % 1) + 30; d.ellipse([px - r, py - r * .5, px + r, py + r * .5], outline=RED, width=8)
        d.polygon([(px - 62, y - 130), (px + 62, y - 130), (px, y)], fill=RED); d.ellipse([px - 72, y - 220, px + 72, y - 76], fill=RED); d.ellipse([px - 28, y - 176, px + 28, y - 120], fill=(255, 255, 255))
        put(im, strip('HARLEM, NEW YORK', 76, YEL, INK), 540, 1130, pop(t, V(5.1)), -3); put(im, strip('1960s - 80s', 64, INK, (255, 255, 255)), 540, 1270, pop(t, V(5.5)), 2)
    elif t < V(12.1):                                # the ballroom
        im.paste(paper((52, 24, 74))); d = ImageDraw.Draw(im, 'RGBA')
        for k, c in enumerate([(255, 90, 160, 70), (255, 220, 60, 70), (90, 190, 255, 70)]):
            x = 540 + 420 * math.sin(t * 1.5 + k * 2.1); d.polygon([(200 + k * 340, -20), (x - 230, H), (x + 230, H)], fill=c)
        put(im, strip('THE BALLROOM SCENE', 68, YEL, INK), 540, 220, pop(t, V(6.2)), -2 + jit(t, 1, .6))
        for p, t0, x, y, r in ((2.2, 7.72, 250, 1060, -5), (8.4, 8.08, 830, 1060, 5), (5.9, 8.52, 540, 1180, 0)):
            s = pop(t, V(t0)); put(im, man(p), x, y + 300 * (1 - min(1, s)), .6 * s, r + jit(t, p))
        for k in range(3): put(im, strip('10', 150, (255, 255, 255), RED), 230 + k * 310, 420, pop(t, V(9.96 + k * .2)), (-8, 3, 9)[k] + jit(t, k))
        s = pop(t, V(10.9)); put(im, trophy(), 540, 1290 - 500 * (1 - min(1, s)), .8 * s, jit(t, 5, 3))
    elif t < V(19.6):                                # Paris Dupree and the magazine
        im.paste(paper(CREAM)); d = ImageDraw.Draw(im); k = t - V(17.1)
        put(im, strip('AS THE STORY GOES...', 62, INK, (255, 255, 255)), 540, 190, pop(t, V(12.15)), -2)
        put(im, strip('PARIS DUPREE', 112, PINK, INK), 540, 350, pop(t, V(14.06)), 2 + jit(t, 3, .6))
        s = ease((t - V(15.0)) / .45); x = 540 - 235 * ease(k / .35)
        if t < V(15.0): put(im, strip('?', 420, YEL, INK), 540, 950, pop(t, V(12.4)), jit(t, 1, 4))
        put(im, magazine(3.4, YEL), x, 950 + 1700 * (1 - s), .95 - .28 * ease(k / .35), -5 + jit(t, 2, .8))
        if k > 0: put(im, man(3.4), 810, 1010, .56 * pop(t, V(17.1)), 4 + jit(t, 4)); put(im, strip('COPIED!', 80, RED, (255, 255, 255)), 800, 560, pop(t, V(17.5)), 8)
    elif t < V(20.36): poses_bg(im, t, V(19.64), 5.9, YEL, 'POSE.', 1)
    elif t < V(21.08): poses_bg(im, t, V(20.36), 7.6, PINK, 'POSE.', 2)
    elif t < V(22.0): poses_bg(im, t, V(21.08), 8.4, BLUE, 'POSE!', 3)
    elif t < V(25.25):                               # the name
        im.paste(paper(CREAM)); g = t >= V(24.38); put(im, magazine(7.6, YEL), 540, 760, .98 * pop(t, V(22.02)), 3 + jit(t, 1, .8))
        s = pop(t, V(23.3)); put(im, strip('VOGUE', 150, (255, 255, 255), INK, 'timesbd'), 335 if g else 540, 1330, s, -3)
        if g: put(im, strip('+ING', 125, RED, (255, 255, 255)), 835, 1320, pop(t, V(24.38), .2), 5 + jit(t, 2))
    elif t < V(30.0):                                # 1990, then worldwide
        w = t >= V(28.5)
        if not w:
            im.paste(paper(BLUE)); rays(im, t, 540, 1000, (60, 138, 222)); put(im, strip('1990', 300, YEL, INK), 540, 330, pop(t, V(25.7)), -3 + jit(t, 1))
            s = pop(t, V(26.9)); x = tv(t); put(im, x, 540, 1010, s); put(im, strip('MADONNA: "VOGUE"', 80, (255, 255, 255), INK), 540, 560, pop(t, V(27.2)), 2)
        else:                                        # one TV becomes a wall of them
            im.paste(paper(INK, False)); q = 1 - ease((t - V(28.5)) / .9); sz = int(344 + 560 * q); fr = [tv(t + k * .9, sz) for k in range(3)]
            for r in range(-2, 3):
                for c in range(-1, 2): put(im, fr[(r * 3 + c) % 3], 540 + c * sz * 1.02, 830 + r * sz, 1)
            put(im, strip('WORLDWIDE', 136, YEL, INK), 540, 830, pop(t, V(28.85)), -5 + jit(t, 1))
    elif t < V(37.6):                                # the lesson, traced on the body
        im.paste(paper(YEL if t < V(31.0) else CREAM)); m = man(0.1); im.paste(m, (-46, -46 + 130), m); d = ImageDraw.Draw(im); o = 130
        if t < V(31.0): put(im, strip('YOUR TURN', 132, INK, (255, 255, 255)), 540, 1180, pop(t, V(30.0)), -4 + jit(t, 1))
        for a, b, n, s, pts in ((31.0, 32.8, 1, 'ARM UP', [(165, 820), (25, 390), (560, 222), (785, 520)]), (32.8, 35.05, 2, 'HAND TO JAW', [(520, 960), (590, 1085), (705, 800)]),
                                (35.05, 37.7, 3, 'EYES IN THE LENS', [(350, 530), (725, 530), (725, 700), (350, 700), (350, 530)])):
            if V(a) <= t < V(b):
                marker(d, [(x, y + o) for x, y in pts], ease((t - V(a)) / .7), w=18); z = pop(t, V(a))
                r = 95 * z; d.ellipse([880 - r, 250 - r, 880 + r, 250 + r], fill=RED)
                if z > .5: d.text((880, 250), str(n), font=font(120), fill=(255, 255, 255), anchor='mm')
                put(im, strip(s, 92, INK, (255, 255, 255)), 540, 1310, z, -2 + jit(t, n, .6))
        if t >= V(36.2): put(im, strip('NO SMILE', 80, RED, (255, 255, 255)), 250, 1170, pop(t, V(36.2)), -8)
    elif t < V(39.45):                               # one hard light
        on = t >= V(38.0); m = man(0.1); lay = Image.new('RGB', (W, H), (14, 13, 12)); d = ImageDraw.Draw(lay)
        if on: d.polygon([(470, 120), (610, 120), (1010, H), (70, H)], fill=(96, 88, 60))
        lay = lay.filter(ImageFilter.GaussianBlur(14)); c = Image.open(f'{tmp}/cut/0.1.png'); lay.paste(c, (0, 200), c)
        im = lay if on else ImageEnhance.Brightness(lay).enhance(.16); d = ImageDraw.Draw(im)
        d.rectangle([530, 0, 550, 60], fill=(120, 120, 120)); d.polygon([(480, 50), (600, 50), (660, 170), (420, 170)], fill=(70, 70, 70)); d.ellipse([430, 145, 650, 195], fill=(255, 246, 190) if on else (40, 40, 40))
        put(im, strip('4. ONE HARD LIGHT', 76, YEL, INK), 540, 1310, pop(t, V(37.72)), -2); put(im, strip('UP HIGH', 72, (255, 255, 255), INK), 540, 1190, pop(t, V(38.46)), 3)
    else:                                            # end card
        im.paste(paper(YEL)); rays(im, t, 540, 800, (255, 206, 10)); a = V(39.45)
        put(im, polaroid('BEFORE'), 285, 760, 1.0 * pop(t, a), -5 + jit(t, 1, .6)); put(im, polaroid('AFTER'), 795, 800, 1.0 * pop(t, a + .2), 4 + jit(t, 2, .6))
        put(im, strip('HOLD IT.', 150, INK, (255, 255, 255)), 540, 215, pop(t, V(39.98)), -3)
        put(im, strip('AI-GENERATED', 84, (255, 255, 255), INK), 540, 1380, pop(t, a + .5)); put(im, strip('For entertainment purposes only', 52, (255, 255, 255), INK, 'arialbd'), 540, 1500, pop(t, a + .7))
    return im

CAPS = [(0, 1.56, 'You know this pose.'), (1.56, 4.0, "But Madonna didn't invent it."), (6.18, 7.7, 'The ballroom scene.'), (7.72, 9.96, 'Black and Latino LGBTQ performers'), (9.96, 12.1, 'battling for trophies.'),
    (12.12, 13.34, 'As the story goes,'), (13.34, 14.8, 'a dancer named Paris Dupree'), (14.8, 16.6, 'pulled out a copy of Vogue'), (16.6, 18.6, 'and copied the poses.'), (18.7, 19.6, 'On the beat.'),
    (22.02, 24.38, 'The magazine gave the dance its name:'), (24.38, 25.3, 'voguing.'), (25.3, 27.16, 'Then, 1990.'), (27.16, 28.5, 'Madonna\'s "Vogue" video'), (28.5, 30, 'takes it worldwide.'),
    (31.06, 32.84, 'Frame your head.'), (32.84, 35.05, 'Long fingers.'), (35.08, 37.6, 'Do not smile.')]
def overlay(im, t):
    if t < 2.08: put(im, strip('He was just', 92, (255, 255, 255), INK), 540, 1300, 1, -2); put(im, strip('making coffee.', 92, YEL, INK), 540, 1430, 1, 1)
    for a, b, s in CAPS:
        if V(a) <= t < V(b): put(im, strip(s, 60 if len(s) < 30 else 50, INK, (255, 255, 255), 'arialbd'), 540, 1500)
    if t < V(39.45): ImageDraw.Draw(im).text((40, 60), 'AI-generated', font=font(32, 'arialbd'), fill=(255, 255, 255), stroke_width=4, stroke_fill=(0, 0, 0))
    return im

def sfx():
    """whooshes on scene changes, thumps on stamps; made here, no downloads"""
    sr = 48000; a = np.zeros(int(END * sr)); r = np.random.default_rng(1)
    def add(t, x): i = max(0, int(t * sr)); x = x[:len(a) - i]; a[i:i + len(x)] += x
    n = np.arange(int(.32 * sr)) / sr; w = r.normal(0, 1, len(n)); w = np.convolve(w, np.ones(14) / 14, 'same') * np.sin(np.pi * n / .32) ** 2
    m = np.arange(int(.16 * sr)) / sr; th = np.sin(math.tau * (150 * m - 260 * m ** 2)) * np.exp(-m * 26) + .25 * r.normal(0, 1, len(m)) * np.exp(-m * 90)
    for s in (4.08, 4.96, 6.2, 12.1, 15.0, 17.1, 22.0, 25.25, 28.5, 30.0, 37.6, 39.45): add(V(s) - .14, .42 * w)
    for s in (1.98, 2.8, 5.0, 7.72, 8.08, 8.52, 9.96, 10.16, 10.36, 10.9, 14.06, 17.5, 19.64, 20.36, 21.08, 24.38, 25.7, 28.85, 31.0, 32.8, 35.05, 36.2, 38.0, 39.98): add(V(s), .34 * th)
    (a.clip(-1, 1) * 32767).astype(np.int16).tofile(f'{tmp}/sfx.raw')

if __name__ == '__main__':
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{tmp}/src.mp4', '-frames:v', '1', '-q:v', '2', f'{tmp}/first.jpg'], check=True)
    if stills:
        fs = [overlay(frame(float(x)), float(x)).resize((270, 480)) for x in stills.split(',')]
        c = 8; sh = Image.new('RGB', (270 * c, 480 * -(-len(fs) // c)))
        for i, f in enumerate(fs): sh.paste(f, (i % c * 270, i // c * 480))
        sh.save(out); sys.exit()
    sfx(); src, vo = f'{tmp}/src.mp4', f'{tmp}/vo12.wav'
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-i', src, '-i', src, '-i', vo, '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', f'{tmp}/sfx.raw',
        '-filter_complex',                         # music: voice intro once, then its 16-beat loop, ducked under the narration
        # concat and apad, not acrossfade: on FFmpeg 7.1 the crossfade chain ended the music, and with it the whole mix, at 20 s
        '[1:a]aresample=48000,atrim=0:11.91[a];[2:a]aresample=48000,atrim=4.22:11.91,asetpts=PTS-STARTPTS,asplit=4[b][c][d][e];[a][b][c][d][e]concat=n=5:v=0:a=1,'
        f"volume='if(lt(t,3.2),1.5,0.55)':eval=frame,apad[mus];[3:a]aresample=48000,adelay={int(VO*1000)}:all=1,acompressor=threshold=0.1:ratio=3:attack=5:release=80:makeup=2.2,apad,asplit[v][key];[mus][key]sidechaincompress=threshold=0.03:ratio=4:attack=15:release=250[m];"
        f'[v]aformat=channel_layouts=stereo[v2];[4:a]aformat=channel_layouts=stereo[fx];[m][v2][fx]amix=inputs=3:normalize=0:duration=first,alimiter=limit=0.84:level=0,afade=t=out:st={END-.5:.2f}:d=0.5[o]',
        '-map', '0:v', '-map', '[o]', '-t', f'{END}', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', '-movflags', '+faststart', out], stdin=subprocess.PIPE)
    for i in range(round(END * FPS)): enc.stdin.write(overlay(frame(i / FPS), i / FPS).tobytes())
    enc.stdin.close(); assert enc.wait() == 0
