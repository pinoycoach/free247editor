# The short cut: the speaker on screen for 4 s only (the line that says the thing); their full
# speech from the mp3 plays under the meme and the pet. Needs assets/a.mp4 and assets/b.mp4 from build.py.
import subprocess, sys
BED = '../../../inbox/speech-bed.mp3'
L0, L1 = 12.3, 16.3            # the speaker's 4 seconds (same clock as the mp3)
B_DUR = 22.52
DUR = B_DUR + (L1 - L0)        # 26.52: meme 0-12.3, speaker, meme 12.3-end
VOICE_END = 26.0               # at a sentence end
ENC = ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22', '-pix_fmt', 'yuv420p', '-r', '25']
AUD = ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2']
def ff(args):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y'] + args, capture_output=True, text=True)
    if r.returncode: print(r.stderr[-1500:]); sys.exit(1)
ff(['-i', 'assets/b.mp4', '-t', str(L0), *ENC, *AUD, 'assets/p1.mp4'])
ff(['-ss', str(L0), '-i', 'assets/a.mp4', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', str(L1 - L0),
    '-map', '0:v', '-map', '1:a', *ENC, *AUD, 'assets/p2.mp4'])
ff(['-ss', str(L0), '-i', 'assets/b.mp4', *ENC, *AUD, 'assets/p3.mp4'])
open('assets/join2.txt', 'w').write("file 'p1.mp4'\nfile 'p2.mp4'\nfile 'p3.mp4'\n")
ff(['-f', 'concat', '-safe', '0', '-i', 'assets/join2.txt', '-c', 'copy', 'assets/joined2.mp4'])
# Sound: the speech on top, the meme's music low under it (and silent while the speaker is on screen).
ff(['-i', 'assets/joined2.mp4', '-i', BED, '-filter_complex',
    f"[1:a]atrim=0:{VOICE_END + 0.3},afade=t=out:st={VOICE_END - 0.05}:d=0.3,loudnorm=I=-16:TP=-2,aresample=48000[v];"
    f"[0:a]volume=0.22[m];[v][m]amix=inputs=2:normalize=0:duration=longest,atrim=0:{DUR},loudnorm=I=-14:TP=-1.5,aresample=48000[a]",
    '-map', '0:v', '-map', '[a]', '-c:v', 'copy', *AUD, '-t', str(DUR), 'assets/stitched2.mp4'])
print('ok assets/stitched2.mp4', DUR)
