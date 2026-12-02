import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
const p = await b.newPage(); await p.setViewport({width:1440,height:900,deviceScaleFactor:2});
await p.goto('https://getcalque.com/',{waitUntil:'networkidle0'});
const info = await p.evaluate(()=>['#app','#flow','#git','#deploys'].map(s=>{const e=document.querySelector(s);if(!e)return [s,null];const r=e.getBoundingClientRect();return [s,Math.round(r.top+scrollY),Math.round(r.height),Math.round(r.width)]}));
console.log(JSON.stringify(info));
for (const [s] of info){ const e=await p.$(s); if(!e) continue; await e.scrollIntoView(); await new Promise(r=>setTimeout(r,5000)); await e.screenshot({path:`/home/claude/tw/peek${s.slice(1)}.jpg`,type:'jpeg',quality:80}); }
await b.close();
