import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
const p=await b.newPage(); await p.setViewport({width:1440,height:1000});
const errs=[];p.on('pageerror',e=>errs.push(e.message));
await p.goto('http://localhost:3456/',{waitUntil:'networkidle0'});
await p.evaluate(()=>document.querySelector('#app').scrollIntoView({block:'center'}));
const t0=Date.now();
for (const s of [2.2,6.5,9.5,14,19,25,30]) { while(Date.now()-t0<s*1000) await new Promise(r=>setTimeout(r,50)); const e=await p.$('#app'); await e.screenshot({path:`/home/claude/tw/h-${s}.jpg`,type:'jpeg',quality:60}); }
console.log('errors',errs);
await b.close();
