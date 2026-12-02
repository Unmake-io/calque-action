import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
// pages for tweet 3
for (const [u,n] of [['/solutions/vibe-coders','sol'],['/works-with/cursor','int'],['/features/notes','feat']]) {
  const p=await b.newPage(); await p.setViewport({width:1440,height:900,deviceScaleFactor:2});
  await p.goto('https://getcalque.com'+u,{waitUntil:'networkidle0'}); await wait(4000);
  await p.screenshot({path:`/home/claude/tw/pg-${n}.jpg`,type:'jpeg',quality:92}); await p.close();
}
// flow, all lit
{ const p=await b.newPage(); await p.setViewport({width:1440,height:900,deviceScaleFactor:2});
  await p.goto('https://getcalque.com/',{waitUntil:'networkidle0'}); const e=await p.$('#flow'); await e.scrollIntoView(); await wait(6000);
  await e.screenshot({path:'/home/claude/tw/flow.png'}); await p.close(); }
// code field banner, full frame
{ const p=await b.newPage(); await p.setViewport({width:1600,height:900,deviceScaleFactor:2});
  await p.goto('https://getcalque.com/features/visual-edits',{waitUntil:'networkidle0'});
  await p.evaluate(()=>{const e=document.querySelector('.sl-end');e.scrollIntoView();e.style.cssText='position:fixed;inset:0;margin:0;border-radius:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 24px';document.documentElement.style.overflow='hidden';});
  await wait(2500); await p.mouse.move(1240,130); await wait(700); await p.mouse.move(1243,131); await wait(600);
  await p.screenshot({path:'/home/claude/tw/calque-tweet-5.png'}); await p.close(); }
await b.close();
