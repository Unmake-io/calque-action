import puppeteer from 'puppeteer-core';
import { spawn } from 'child_process';
import fs from 'fs';
const S=[[0,4.2],[4.2,8.6],[8.6,12.4],[12.4,21],[21,25.6],[25.6,30],[30,35],[35,40]];
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--allow-file-access-from-files']});
const p=await b.newPage(); await p.setViewport({width:1920,height:1080});
await p.goto('file:///home/claude/launch/index.html',{waitUntil:'networkidle0'}); await p.evaluate(()=>document.fonts.ready);
for (const [i,[a,z]] of S.entries()){
  const tmp=`/home/claude/launch/sc${i}.tmp.mp4`;
  const ff=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','30','-c:v','mjpeg','-i','-','-c:v','libx264','-crf','18','-preset','veryfast','-pix_fmt','yuv420p','-r','30',tmp]);
  const n=Math.round((z-a)*30);
  for(let f=0;f<n;f++){ await p.evaluate(t=>render(t),a+f/30); const buf=await p.screenshot({type:'jpeg',quality:92}); if(!ff.stdin.write(buf)) await new Promise(r=>ff.stdin.once('drain',r)); }
  ff.stdin.end(); const code=await new Promise(r=>ff.on('close',r)); if(code!==0) throw new Error('ffmpeg '+i);
  fs.renameSync(tmp,`/home/claude/launch/sc${i}.mp4`); console.log('scene',i,n);
}
await b.close();
