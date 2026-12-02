import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
for (const [w,n] of [[1440,'d'],[390,'m']]) { const p=await b.newPage(); await p.setViewport({width:w,height:900,deviceScaleFactor:1});
 await p.goto('http://localhost:3456/customers/saasframe',{waitUntil:'networkidle0'}); await new Promise(r=>setTimeout(r,1500));
 console.log(n, await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth), await p.evaluate(()=>document.body.scrollHeight));
 await p.screenshot({path:`/home/claude/tw/cs-${n}.jpg`,type:'jpeg',quality:70,fullPage:true}); }
await b.close();
