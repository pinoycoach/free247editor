# Text cards for the benta-serye cut: an opaque rounded box in the burned-in caption's slot
# (it hides the old line underneath) with one or two centered lines, white and house yellow.
#   python -I cards.py assets/cards.json     (run from this folder)
import json, sys
from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
BOX = (60, 1200, 1020, 1510)      # covers the old one-line caption even at 1.05x zoom (y 1338-1496)
RADIUS = 28
FILL = (22, 22, 22, 255)
COLORS = {'white': (255, 255, 255, 255), 'yellow': (250, 204, 21, 255)}
FONTS = {'bold': 'assets/bold.ttf', 'xbold': 'assets/xbold.ttf'}
MAX_W = 880
GAP = 14


def fit(text, path, size):
    while size > 24:
        f = ImageFont.truetype(path, size)
        if f.getlength(text) <= MAX_W:
            return f
        size -= 2
    return ImageFont.truetype(path, 24)


def card(spec):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle(BOX, radius=RADIUS, fill=FILL)
    lines = [(l['text'], fit(l['text'], FONTS[l['font']], l['size']), COLORS[l['color']]) for l in spec['lines']]
    heights = [sum(f.getmetrics()) for _, f, _ in lines]
    total = sum(heights) + GAP * (len(lines) - 1)
    y = (BOX[1] + BOX[3]) / 2 - total / 2
    for (text, f, col), h in zip(lines, heights):
        d.text((W / 2, y), text, font=f, fill=col, anchor='ma')
        y += h + GAP
    im.save(spec['out'])
    print(spec['out'], [(t, f.size) for t, f, _ in lines])


for s in json.load(open(sys.argv[1], encoding='utf-8')):
    card(s)
