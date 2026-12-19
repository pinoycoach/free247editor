// Re-plan the full episode from a transcript made with `transcribe.mjs --chunk 100` (the one-piece
// transcript lost the words after 4:00). Run from the repo root.
import {readFileSync,writeFileSync} from 'node:fs'; import {spawnSync} from 'node:child_process';
import {planCuts,readStyle} from '../../../fable.mjs'; import {alignScript} from '../../../tools/script-align.mjs';
const dir='fable/video-projects/my-episode', f=`${dir}/edit.json`, e=JSON.parse(readFileSync(f)), raw=JSON.parse(readFileSync(`${dir}/assets/raw.json`));
const words=raw.words.sort((a,b)=>a.start-b.start);
const r=spawnSync('ffmpeg',['-nostdin','-hide_banner','-nostats','-i',`${dir}/assets/raw.mp4`,'-vn','-af','silencedetect=noise=-35dB:d=0.15','-f','null','-'],{encoding:'utf8'}).stderr;
const s=[...r.matchAll(/silence_start: ([\d.]+)/g)].map(m=>+m[1]), t=[...r.matchAll(/silence_end: ([\d.]+)/g)].map(m=>+m[1]);
// A word timed inside a pause is really said when the pause ends.
let moved=0; for(const w of words) s.forEach((x,i)=>{ if(w.start>=x-.02&&w.start<t[i]-.08&&t[i]-w.start<1.6){ w.start=t[i]-.03; w.end=Math.max(w.end,w.start+.12); moved++; } }); console.log('moved',moved);
const a=alignScript(words,readFileSync('inbox/my-episode.txt','utf8')); console.log(a.stats);
const c=planCuts(words,e.source.duration,readStyle({vertical:true,duration:e.source.duration}),s.map((x,i)=>({start:x,end:t[i]??Infinity})));
e.segments=c.keeps.map(k=>({src0:+k.src0.toFixed(3),src1:+k.src1.toFixed(3)})); e.fixes=a.fixes; e.extra=a.extra;
e.transcription={...e.transcription,words:words.length,missed:[]}; e.removed=c.deletes; e.suggestions=[];
writeFileSync(`${dir}/assets/raw.json`,JSON.stringify({...raw,words},null,2)); writeFileSync(f,JSON.stringify(e,null,2));
console.log(c.keeps.length,'pieces');
