import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--allow-file-access-from-files']});
const p=await b.newPage(); await p.setViewport({width:1920,height:1080});
await p.goto('file:///home/claude/launch/index.html',{waitUntil:'networkidle0'}); await p.evaluate(()=>document.fonts.ready);
const ts=process.argv.slice(2).map(Number);
for(const t of ts){await p.evaluate(t=>render(t),t); await p.screenshot({path:`/home/claude/launch/k-${t}.jpg`,type:'jpeg',quality:80});}
await b.close();
