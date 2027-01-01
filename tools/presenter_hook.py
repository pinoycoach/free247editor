"""The AI presenter says one line to camera. ONE PAID Inworld call per run (HeyGen Video 1, 768p, $0.035 a second).

  python tools/presenter_hook.py <out.mp4> "<line>" <picture url> [seconds, 5 to 15, default 5]

The picture must be a public https link (the API refuses local files): upload
fable/video-projects/presenter/presenter.jpg first. Refuses to overwrite a take. The key is read from .env.
"""
import json, sys, time, uuid, urllib.request, urllib.error, pathlib

out, line, pic = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
seconds = int(sys.argv[4]) if len(sys.argv) > 4 else 5
assert not out.exists(), f'{out} exists: delete it yourself to pay for a retake'
assert pic.startswith('https://') and 5 <= seconds <= 15
env = pathlib.Path(__file__).resolve().parents[1] / '.env'
k = [l.strip().split('=', 1)[1].strip('"\' ') for l in open(env, encoding='utf-8-sig')
     if l.startswith('INWORLD_API_KEY=')][-1].removeprefix('Basic ')
H = {'Authorization': 'Basic ' + k, 'Content-Type': 'application/json'}
body = dict(model='heygen/heygen-video-1', seconds=seconds, resolution='768p',
            frame_images=[dict(type='image_url', image_url=dict(url=pic), frame_type='first_frame')],
            prompt='Keep the woman, the microphone, the room and the lighting exactly as shown. Static tripod camera, '
                   'no cuts, no zoom. She looks straight into the lens, talking to the viewer into the microphone. '
                   'Her voice: a bright, warm young American woman, clear studio sound, no music. '
                   f'She says exactly this and nothing else: "{line}" Then she closes her mouth and smiles.')


def call(url, data=None, headers=H):
    try:
        return json.load(urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=120))
    except urllib.error.HTTPError as e:
        sys.exit(f'HTTP {e.code}: {e.read()[:400]!r}')


job = call('https://api.inworld.ai/v1/videos', json.dumps(body).encode(), {**H, 'Idempotency-Key': str(uuid.uuid4())})
print('job', job['id'], job['status'], flush=True)
for _ in range(120):  # 30 minutes, the API's own timeout
    time.sleep(15)
    job = call('https://api.inworld.ai/v1/videos/' + job['id'])
    if job['status'] in ('completed', 'failed', 'cancelled'):
        break
if job['status'] != 'completed':
    sys.exit(f"{job['status']}: {job.get('error')}")
out.parent.mkdir(parents=True, exist_ok=True)
urllib.request.urlretrieve(job['output']['videos'][0]['url'], out)
print(f'saved {out} (about ${seconds * 0.035:.2f})')
