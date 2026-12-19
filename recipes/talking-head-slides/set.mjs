import {readFileSync,writeFileSync} from 'node:fs';
const [slug,end]=process.argv.slice(2), f=`fable/video-projects/${slug}/edit.json`, e=JSON.parse(readFileSync(f));
e.style={...e.style,position:'lower',accent:'#f2b544'}; e.hook=null; e.motion=false; e.broll=[]; e.tag='AI-generated';
e.segments.at(-1).src1=+end; writeFileSync(f,JSON.stringify(e,null,2));
