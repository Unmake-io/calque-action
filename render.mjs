import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--allow-file-access-from-files']});
for (const n of ['t2','t3','t4']) { const p=await b.newPage(); await p.setViewport({width:1600,height:900,deviceScaleFactor:2});
  await p.goto(`file:///home/claude/tw/${n}.html`,{waitUntil:'networkidle0'}); await p.evaluate(()=>document.fonts.ready);
  await p.screenshot({path:`/home/claude/tw/calque-tweet-${n.slice(1)}.png`}); await p.close(); }
// tweet 5 again with See pricing
const p=await b.newPage(); await p.setViewport({width:1600,height:900,deviceScaleFactor:2});
await p.goto('https://getcalque.com/features/visual-edits',{waitUntil:'networkidle0'});
await p.evaluate(()=>{const e=document.querySelector('.sl-end');e.scrollIntoView();e.style.cssText='position:fixed;inset:0;margin:0;border-radius:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 24px';document.documentElement.style.overflow='hidden';const g=e.querySelector('.sl-wghost');g.textContent='See pricing';});
await new Promise(r=>setTimeout(r,3000)); await p.screenshot({path:'/home/claude/tw/calque-tweet-5.png'});
await b.close();
