# Kapi's voice: one request to Gemini TTS (free key in .env), saved as assets/vo-raw.wav.
import sys, os, json, base64, wave, urllib.request
root = os.path.dirname(os.path.abspath(__file__))
env = os.path.join(root, '..', '..', '..', '.env')
key = next(l.split('=', 1)[1].strip().strip('"') for l in open(env, encoding='utf8') if l.startswith('GEMINI_API_KEY='))
model = sys.argv[1] if len(sys.argv) > 1 else 'gemini-3.8-flash-tts'
voice = sys.argv[2] if len(sys.argv) > 2 else 'Leda'
out = sys.argv[3] if len(sys.argv) > 3 else 'vo-raw.wav'
style = ("Voice a tiny kawaii coffee-cup mascot named Kapi in a short Filipino explainer reel. "
         "Very cute, high-pitched, bubbly, sweet chibi anime voice, smiling the whole time, playful and warm. "
         "Natural Manila Taglish pronunciation, like a young Filipina voice actress. Lively pace, tiny pauses between sentences. "
         "Say exactly these words:\n\n")
text = open(os.path.join(root, 'vo.txt'), encoding='utf8').read().strip()
body = {"contents": [{"parts": [{"text": style + text}]}],
        "generationConfig": {"responseModalities": ["AUDIO"],
                             "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}}}}
req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                             data=json.dumps(body).encode(), headers={"x-goog-api-key": key, "Content-Type": "application/json"})
try:
    res = json.load(urllib.request.urlopen(req, timeout=180))
except urllib.error.HTTPError as e:
    print('HTTP', e.code, e.read().decode()[:600]); sys.exit(1)
part = res['candidates'][0]['content']['parts'][0]['inlineData']
pcm = base64.b64decode(part['data'])
with wave.open(os.path.join(root, 'assets', out), 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm)
print(part.get('mimeType'), round(len(pcm) / 48000, 2), 's', res.get('usageMetadata', {}).get('totalTokenCount'))
