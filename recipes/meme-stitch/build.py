# Meme stitch: a news clip (A) + an AI meme (B), with the pet photo in place of the human shots.
import subprocess, sys
from PIL import Image, ImageDraw, ImageFont
ROOT = '../../../inbox/'
A, B = ROOT + 'news-clip.mp4', ROOT + 'meme.mp4'
A_END = 21.0                       # stop after the sentence that makes the point
B_DUR = 22.52
HUMAN = [(1.68, 3.48), (5.04, 6.6), (8.6, 10.2), (11.6, 13.04), (14.96, 16.16), (17.64, 18.68), (20.08, 21.04), (21.04, B_DUR)]
FACE, PAW = (430, 1000), (560, 1380)
# (zoom start, zoom end, centre)
SHOTS = [(1.0, 1.1, None), (1.8, 1.95, FACE), (1.6, 1.7, PAW), (1.15, 1.0, None),
         (2.2, 2.35, FACE), (1.05, 1.15, None), (1.9, 2.1, FACE), (1.4, 1.75, FACE)]
FPS = 25
ENC = ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22', '-pix_fmt', 'yuv420p']

def ff(args):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y'] + args, capture_output=True, text=True)
    if r.returncode: print(r.stderr[-1500:]); sys.exit(1)

# 1. Pet shots
for i, ((s, e), (z0, z1, c)) in enumerate(zip(HUMAN, SHOTS)):
    if __import__("os").path.exists(f"assets/cashie{i}.mp4"): continue
    n = round((e - s) * FPS) + 1
    cx, cy = c or (540, 960)
    z = f"{z0}+({z1}-{z0})*on/{n}"
    x = f"max(0,min(iw-iw/zoom,{cx*2}-iw/zoom/2))"; y = f"max(0,min(ih-ih/zoom,{cy*2}-ih/zoom/2))"
    ff(['-loop', '1', '-framerate', str(FPS), '-i', 'assets/cashie.jpg', '-vf',
        f"scale=2160:3840,zoompan=z='{z}':x='{x}':y='{y}':d={n}:s=1080x1920:fps={FPS},setsar=1",
        '-frames:v', str(n), *ENC, f'assets/cashie{i}.mp4'])

# 2. AI tag for the meme part (the meme is AI-made)
img = Image.new('RGBA', (1080, 1920), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
f = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 30)
d.rounded_rectangle((40, 1560, 40 + f.getlength('AI-generated') + 28, 1606), 10, fill=(0, 0, 0, 150))
d.text((54, 1566), 'AI-generated', font=f, fill=(255, 255, 255, 230))
img.save('assets/ai-tag.png')

# 3. B with the pet over the human shots
inp = ['-i', B, '-i', 'assets/ai-tag.png']; fc = [f"[0:v]scale=1080:1920,fps={FPS},setsar=1[raw]", "[raw][1:v]overlay=0:0[b0]"]  # tag under the pet: only the meme is AI
for i, (s, e) in enumerate(HUMAN):
    inp += ['-i', f'assets/cashie{i}.mp4']
    fc.append(f"[{i+2}:v]setpts=PTS+{s}/TB[c{i}]")
    fc.append(f"[b{i}][c{i}]overlay=enable='between(t,{s},{e})':eof_action=pass[b{i+1}]")
k = len(HUMAN)
fc.append(f"[b{k}]null[vb]")
fc.append("[0:a]loudnorm=I=-16:TP=-1.5,aresample=48000[ab]")
ff([*inp, '-filter_complex', ';'.join(fc), '-map', '[vb]', '-map', '[ab]', '-t', str(B_DUR), *ENC, '-c:a', 'aac', '-b:a', '160k', 'assets/b.mp4'])

# 4. A as vertical: blurred fill behind the full 16:9 frame
ff(['-t', str(A_END), '-i', A, '-filter_complex',
    f"[0:v]fps={FPS},split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30:3,eq=brightness=-0.12[bg];"
    f"[b]scale=1080:-2[fg];[bg][fg]overlay=0:(H-h)/2,setsar=1,fade=t=out:st={A_END-0.15}:d=0.15[v];"
    "[0:a]loudnorm=I=-14:TP=-1.5,aresample=48000[ao]",
    '-map', '[v]', '-map', '[ao]', *ENC, '-c:a', 'aac', '-b:a', '160k', 'assets/a.mp4'])

# 5. Join
open('assets/join.txt', 'w').write("file 'a.mp4'\nfile 'b.mp4'\n")
ff(['-f', 'concat', '-safe', '0', '-i', 'assets/join.txt', '-c', 'copy', 'assets/stitched.mp4'])
print('ok assets/stitched.mp4')
