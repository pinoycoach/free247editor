# AI talking head with slides: clean, re-ordered footage for the autopilot (cold open first, his face closer,
# burned captions and tag removed, his mountain behind the flat slides).
# python build.py <source.mp4> <short|full> <out.mp4>
import os, subprocess, sys, tempfile
SRC, WHICH, OUT = sys.argv[1:4]
FPS = 30
# Crops sit under the burned tag (ends y 206) and above the burned captions (start y 1500).
WIDE, TIGHT = (720, 1280, 195, 212), (608, 1080, 251, 290)
EDL = {  # (view, start, end): W/T = him, wide or tight; C = slides; F = my slides over the still-face lines
# His face is a still picture before 43.3 s: never show him there as if he speaks. He moves only in 280-309.
 'short': [('T',294.135,298.1),('F',37.65,42.75),('C',43.8,49.95),('C',125.85,148.75),('C',205.45,222.75),
           ('C',263.8,279.15),('T',301.8,304.95),('W',304.95,308.0),('C',310.6,313.0)],
 'full': [('T',294.135,298.1),('F',2.95,8.6),('F',8.6,14.4),('F',14.4,18.3),('F',18.3,24.2),('F',24.2,26.45),('F',26.45,32.3),
          ('F',32.3,37.67),('F',37.67,42.75),('C',43.8,279.3),('W',280.2,282.4),('T',282.4,287.05),('W',287.05,293.9),
          ('T',293.9,298.5),('W',298.5,301.65),('T',301.65,304.95),('W',304.95,309.5),('C',310.6,313.6)],
}[WHICH]
# Slides for the lines he says as a still picture: text, font, size, color, y, appears, disappears (source seconds).
SERIF, SANS, SYM, CJK = 'georgiab.ttf', 'seguisb.ttf', 'seguisym.ttf', 'simsun.ttc'
INK, DIM, RED, GOLD = '0xF5F0E6', '0xA8A29A', '0xD23B2A', '0xD9A93A'
SLIDES = [   # example rows: write your own, at least one per 'F' segment in EDL
 ('FIRST LINE',SERIF,104,INK,560,3.0,18.3), ('a smaller second line',SERIF,52,DIM,700,3.3,18.3),
 ('NEXT IDEA',SANS,104,GOLD,560,18.3,32.3), ('LAST IDEA',SANS,104,RED,560,32.3,43),
]
def ff(*a): subprocess.run(['ffmpeg','-v','error','-y',*map(str,a)], check=True)
ENC = ['-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p','-r',FPS,'-c:a','pcm_s16le','-ar','48000','-ac','1']
with tempfile.TemporaryDirectory() as tmp:
    plate = os.path.join(tmp,'plate.png')   # blurred, dark, warm still of his own shot
    ff('-ss',30,'-i',SRC,'-frames:v',1,'-vf',
       'crop=900:1270:90:212,scale=1300:2312:force_original_aspect_ratio=increase,crop=1300:2312,gblur=sigma=38,'
       'colorchannelmixer=rr=.34:gg=.25:bb=.23,eq=saturation=.8', plate)
    parts, n0 = [], 0
    for i,(v,a,b) in enumerate(EDL):
        n = round((b-a)*FPS); d = n/FPS; p = os.path.join(tmp,f'{i}.mov'); parts.append(p)
        af = f'afade=t=in:d=0.008,afade=t=out:st={d-.015:.3f}:d=0.015'
        if v == 'C':
            t = f'(n+{n0})/{FPS}'   # one slow drift across all slides
            g = (f"[0:v]drawbox=0:130:300:90:0x101012:fill,drawbox=0:1485:1080:120:0x101012:fill,"
                 "scale=972:1728,pad=1080:1920:54:30:0x101012,format=gbrp,"
                 "lutrgb=r='max(val-17,0)':g='max(val-17,0)':b='max(val-19,0)'[c];"
                 f"[1:v]crop=1080:1920:x='110+105*sin({t}/9)':y='196+185*cos({t}/13)',format=gbrp[p];"
                 "[p][c]blend=all_mode=screen:shortest=1,format=yuv420p[v]")
            ff('-ss',a,'-t',d,'-i',SRC,'-loop',1,'-framerate',FPS,'-i',plate,'-filter_complex',g,
               '-map','[v]','-map','0:a','-af',af,'-frames:v',n,*ENC,p)
            n0 += n
        elif v == 'F':
            t = f'(n+{n0})/{FPS}'
            def word(text, font, size, color, y, at, until, bold=0):
                f = (f"drawtext=fontfile='C\\:/Windows/Fonts/{font}':text='{text}':fontsize={size}:fontcolor={color}:x=(w-tw)/2:y={y}"
                     f":alpha='clip((t+{a}-{at})/.2,0,1)':enable='lt(t+{a},{until})'")
                return f + (f':borderw={bold}:bordercolor={color}' if bold else '')
            g = (f"[0:v]crop=1080:1920:x='110+105*sin({t}/9)':y='196+185*cos({t}/13)',"
                 + ','.join(word(*w) for w in SLIDES if w[5] < b and w[6] > a) + ',format=yuv420p[v]')
            ff('-loop',1,'-framerate',FPS,'-t',d,'-i',plate,'-ss',a,'-t',d,'-i',SRC,'-filter_complex',g,'-map','[v]','-map','1:a','-af',af,'-frames:v',n,*ENC,p)
            n0 += n
        else:
            w,h,x,y = WIDE if v == 'W' else TIGHT
            # The title is drawn here because the autopilot's hook card is fixed at 80 px. Run from the repo root.
            dt = 'drawtext=fontfile=fable/fonts/Montserrat-ExtraBold.ttf:x=(w-tw)/2:borderw=7:bordercolor=black@.85:'
            title = f",{dt}text='TOPIC':fontsize=64:fontcolor=white:y=306,{dt}text='BIG TITLE':fontsize=112:fontcolor=0xF2B544:y=386" if i == 0 else ''
            ff('-ss',a,'-t',d,'-i',SRC,'-vf',f'crop={w}:{h}:{x}:{y},scale=1080:1920:flags=lanczos{title}',
               '-af',af,'-frames:v',n,*ENC,p)
    lst = os.path.join(tmp,'l.txt'); open(lst,'w').write(''.join(f"file '{p}'\n".replace('\\','/') for p in parts))
    ff('-f','concat','-safe',0,'-i',lst,'-c:v','copy','-c:a','aac','-b:a','192k',OUT)
got = float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',OUT]))
want = sum(round((b-a)*FPS)/FPS for _,a,b in EDL)
assert abs(got-want) < .3, (got, want)
print(WHICH, round(got,2), 's')
