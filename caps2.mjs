import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--allow-file-access-from-files']});
for (const [u,n] of [['/solutions/vibe-coders','sol'],['/works-with/cursor','int'],['/features/notes','feat']]) {
  const p=await b.newPage(); await p.setViewport({width:1000,height:1110,deviceScaleFactor:2});
  await p.goto('https://getcalque.com'+u,{waitUntil:'networkidle0'}); await new Promise(r=>setTimeout(r,4000));
  await p.screenshot({path:`/home/claude/tw/pg-${n}.jpg`,type:'jpeg',quality:92}); await p.close(); }
const p=await b.newPage(); await p.setViewport({width:1600,height:900,deviceScaleFactor:2});
await p.goto('file:///home/claude/tw/t3.html',{waitUntil:'networkidle0'}); await p.evaluate(()=>document.fonts.ready);
await p.screenshot({path:'/home/claude/tw/calque-tweet-3.png'}); await b.close();
