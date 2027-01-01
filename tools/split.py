"""Split-screen reel: a person on the bottom half says the hook, then listens while the top video plays.

  python tools/split.py --top reel.mp4 --hook me.mp4 --listen me-listening.mp4 --out out.mp4
      [--hook-in 0 --hook-out 3.4]    part of the hook clip to keep (its sound is the hook)
      [--listen-in 0 --listen-out 8]  part of the listening clip to loop (forward, backward, forward...)
      [--resume 3.28]                 top-video time where its own sound takes over after the hook
      [--end-at 31.6]                 top-video time where the top video takes the full screen (end card)
      [--top-y 170]                   pixels cut off the top of the top video (default: centre)
      [--hook-caps a.txt --top-caps b.txt]   lines like "0.00-1.86  some words", *stars* make words yellow;
                                              hook-caps use the kept hook's clock, top-caps the top video's
      [--ai-label]                    small "AI-generated presenter" tag, for an AI-made bottom clip

Without --listen the hook's last frame is held. Output is 1080x1920, 30 fps.
"""
import argparse, json, math, os, re, subprocess, sys

FONTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'fable', 'fonts')
Y, W = r'{\c&H4AD8FF&}', r'{\c&HFFFFFF&}'
STEREO = 'aresample=48000,aformat=channel_layouts=stereo'
BOX = 'scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960,setsar=1,format=yuv420p'


def probe(path):
    d = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path],
                                  capture_output=True, text=True, check=True).stdout)
    return float(d['format']['duration'])


def has_audio(path):
    return bool(subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
                                '-of', 'csv=p=0', path], capture_output=True, text=True, check=True).stdout.strip())


def read_caps(path):
    out = []
    for line in open(path, encoding='utf-8-sig'):  # -sig: Notepad and PowerShell add a BOM
        m = re.match(r'\s*([\d.]+)-([\d.]+)\s+(.+)', line)
        if not m and line.strip()[:1].isdigit():
            sys.exit(f'{path}: cannot read this caption line (want "12.30-14.00  words"): {line.strip()}')
        if m:
            text = re.sub(r'\*(.+?)\*', lambda s: Y + s.group(1) + W, m.group(3).strip())
            out.append((float(m.group(1)), float(m.group(2)), text))
    return out


def ts(t):
    return f'{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}'


def esc(path):  # a Windows path inside an ffmpeg filter
    assert "'" not in os.path.abspath(path), f"an apostrophe in the path breaks ffmpeg's filter: {path}"
    return "'" + os.path.abspath(path).replace('\\', '/').replace(':', r'\:') + "'"


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ('top', 'hook', 'out'):
        p.add_argument('--' + name, required=True)
    for name in ('listen', 'hook-caps', 'top-caps'):
        p.add_argument('--' + name)
    for name in ('hook-in', 'listen-in', 'resume'):
        p.add_argument('--' + name, type=float, default=0)
    for name in ('hook-out', 'listen-out', 'end-at', 'top-y'):
        p.add_argument('--' + name, type=float)
    p.add_argument('--ai-label', action='store_true')
    a = p.parse_args()

    top_dur = probe(a.top)
    h0, h1 = a.hook_in, a.hook_out or probe(a.hook)
    hook, resume = h1 - h0, a.resume
    shift = hook - resume                       # top-video time -> output time
    total = hook + top_dur - resume
    end = a.end_at if a.end_at is not None else top_dur
    assert 0 < hook and 0 <= resume < end <= top_dur + 0.01, 'check --hook-in/out, --resume and --end-at'
    fade = end + shift - 0.15                   # output time where the full-screen take-over starts
    ass, pong = a.out + '.ass', a.out + '.listen.mp4'

    events = [(s, min(e, hook), t) for s, e, t in (read_caps(a.hook_caps) if a.hook_caps else []) if s < hook]
    events += [(max(s + shift, hook), min(e, end) + shift, t)
               for s, e, t in (read_caps(a.top_caps) if a.top_caps else []) if e > resume and s < end]
    assert all(s < e for s, e, _ in events), 'a caption ends before it starts'
    with open(ass, 'w', encoding='utf-8') as f:
        f.write('[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\n\n[V4+ Styles]\n'
                'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\n'
                'Style: Cap,Montserrat ExtraBold,72,&H00FFFFFF,&H00000000,&H00000000,0,1,7,0,5,60,60,0\n'
                'Style: Tag,Montserrat ExtraBold,28,&H30FFFFFF,&H00000000,&H00000000,0,1,3,0,3,30,30,30\n\n'
                '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n')
        for s, e, t in events:
            f.write(f'Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{{\\pos(540,960)}}{t}\n')
        if a.ai_label:
            f.write(f'Dialogue: 0,{ts(0)},{ts(min(fade + 0.3, total))},Tag,,0,0,0,,AI-generated presenter\n')

    silence = 'anullsrc=r=48000:cl=stereo,atrim=0:{}'
    a1 = (f'[1:a]atrim={h0}:{h1},asetpts=N/SR/TB,loudnorm=I=-14:TP=-1.5' if has_audio(a.hook) else silence.format(hook))
    a2 = (f'[0:a]atrim={resume},asetpts=N/SR/TB,afade=t=in:d=0.25' if has_audio(a.top)
          else silence.format(top_dur - resume))
    try:
        enc = ['-c:v', 'h264_amf', '-b:v', '5000k']
        inputs = ['-i', a.top, '-i', a.hook]
        talk = f'[1:v]trim={h0}:{h1},setpts=PTS-STARTPTS,fps=30,{BOX}'
        if a.listen:
            # forward+backward pass rendered once, then looped from disk: looping in memory is too heavy for 8 GB
            l0 = a.listen_in
            l1 = a.listen_out or min(probe(a.listen), l0 + 8)  # reversing holds every frame in memory: 8 s is ~370 MB
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a.listen, '-filter_complex',
                            f'[0:v]trim={l0}:{l1},setpts=PTS-STARTPTS,fps=30,{BOX},split[f][r0];[r0]reverse[r];[f][r]concat=n=2:v=1:a=0',
                            '-an', *enc, pong], check=True)
            inputs += ['-stream_loop', '-1', '-i', pong]
            bottom = (f'{talk}[talk];[2:v]fps=30,setpts=N/30/TB,fps=30,format=yuv420p[listen];'
                      f'[talk][listen]xfade=transition=fade:duration=0.4:offset={hook - 0.4:.3f}[bot];')
        else:
            bottom = f'{talk},tpad=stop_mode=clone:stop_duration={math.ceil(total)}[bot];'

        # during the hook the top shows the video's own lead-in, stretched to the hook's length (or its first frame)
        lead = (f'[ra]trim=0:{resume},setpts=(PTS-STARTPTS)*{hook / resume:.5f},fps=30' if resume > 0.05 else
                f'[ra]trim=end_frame=1,setpts=PTS-STARTPTS,fps=30,tpad=stop_mode=clone:stop_duration={hook},trim=0:{hook}')
        crop_y = '' if a.top_y is None else f':(iw-1080)/2:{a.top_y}'
        full = (f'[xf]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,format=yuva420p,'
                f'fade=t=in:st={fade:.3f}:d=0.3:alpha=1[full];[split][full]overlay=shortest=1,format=yuv420p[v];'
                if a.end_at is not None else '[xf]nullsink;[split]null[v];')
        fc = (f'[0:v]split[ra][rb];{lead},setsar=1,format=yuv420p[x1];'
              f'[rb]trim={resume},setpts=PTS-STARTPTS,fps=30,setsar=1,format=yuv420p[x2];'
              f'[x1][x2]concat=n=2:v=1:a=0,split[xt][xf];'
              f'[xt]scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960{crop_y}[top];'
              f'{bottom}'
              f'[top][bot]vstack=shortest=1,drawbox=0:956:1080:8:white@0.9:fill,'
              f'subtitles={esc(ass)}:fontsdir={esc(FONTS)}[split];{full}'
              f'{a1},{STEREO},apad,atrim=0:{hook}[a1];'   # padded to the hook's length so the top's sound cannot start early
              f'{a2},{STEREO}[a2];'
              f'[a1][a2]concat=n=2:v=0:a=1,alimiter=limit=0.84:level=0[a]')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *inputs, '-filter_complex', fc, '-map', '[v]', '-map', '[a]',
                        *enc, '-c:a', 'aac', '-b:a', '192k', '-t', f'{total:.3f}', a.out], check=True)
    finally:
        for scratch in (ass, pong):
            if os.path.exists(scratch):
                os.remove(scratch)
    got = probe(a.out)
    assert abs(got - total) < 0.3, f'output is {got:.2f} s, expected {total:.2f} s'
    print(f'{a.out}: {got:.2f} s (hook {hook:.2f} s, then the top video from {resume:.2f} s)')


if __name__ == '__main__':
    sys.exit(main())
