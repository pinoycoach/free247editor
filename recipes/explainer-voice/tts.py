# Google (Gemini) TTS voice: one request per chapter, saved as assets3/vo_<n>.wav.
# Usage: python tts.py [voice] [only-chapter]
import sys, os, json, base64, wave, time, urllib.request, urllib.error
from lines import COLD, CHAPTERS
root = os.path.dirname(os.path.abspath(__file__))
env = os.path.join(root, '..', '..', '..', '.env')
key = next(l.split('=', 1)[1].strip().strip('"') for l in open(env, encoding='utf8') if l.startswith('GEMINI_API_KEY='))
MODEL = 'gemini-3.8-flash-tts'
voice = sys.argv[1] if len(sys.argv) > 1 else 'Charon'
only = sys.argv[2] if len(sys.argv) > 2 else None
os.makedirs(os.path.join(root, 'assets3'), exist_ok=True)
STYLE = ("Read this Filipino news explainer narration. Calm, serious, clear and confident, like a trusted "
         "documentary narrator. Natural Manila Taglish pronunciation. Steady, brisk pace. "
         "Leave a short, clear pause between lines. Read only the lines below, word for word:\n\n")

groups = [('cold', COLD)] + [(str(i), [t for _, _, t in ch]) for i, ch in enumerate(CHAPTERS)]
for name, texts in groups:
    if only is not None and name != only: continue
    out = os.path.join(root, 'assets3', f'vo_{name}.wav')
    body = {"contents": [{"parts": [{"text": STYLE + "\n".join(texts)}]}],
            "generationConfig": {"responseModalities": ["AUDIO"],
                                 "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}}}}
    for attempt in range(5):
        req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
                                     data=json.dumps(body).encode(), headers={"x-goog-api-key": key, "Content-Type": "application/json"})
        try:
            res = json.load(urllib.request.urlopen(req, timeout=240)); break
        except urllib.error.HTTPError as e:
            msg = e.read().decode()[:300]
            if e.code in (429, 500, 503) and attempt < 4:
                print(name, 'HTTP', e.code, '- waiting 40 s'); time.sleep(40); continue
            print(name, 'HTTP', e.code, msg); sys.exit(1)
    part = res['candidates'][0]['content']['parts'][0]['inlineData']
    pcm = base64.b64decode(part['data'])
    with wave.open(out, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm)
    print(name, round(len(pcm) / 48000, 2), 's')
