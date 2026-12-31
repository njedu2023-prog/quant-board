'use strict';
// Build only from the public pages, using exactly the same parser as the browser.
// No prior browser profile, cached board, or previously published snapshot can seed this run.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://njedu2023-prog.github.io';
const board=origin+'/quant-board/';
const root=path.resolve(__dirname,'..');
const out=path.join(root,'_site');
const assets=['index.html','boards.css','boards.js','mark.svg','README.md'];
const keys=['formal','full','dc30'];

async function capture(browser){
  const ctx=await browser.newContext({timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  try{
    const page=await ctx.newPage();
    await ctx.route(board+'**',route=>{
      const name=new URL(route.request().url()).pathname.slice('/quant-board/'.length)||'index.html';
      return assets.includes(name)?route.fulfill({path:path.join(root,name)}):route.fulfill({status:404,body:''});
    });
    await page.goto(board,{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForFunction(()=>document.getElementById('fresh').dataset.state==='ok'||
      document.getElementById('fresh').dataset.state==='warning',null,{timeout:55000});
    const result=await page.evaluate(()=>{
      const boards={};
      for(const b of markets){
        const copy={key:b.key,data:b.data,time:b.readAt};
        if(b.error||b.cached||b.snapshot||b.loading||!validCopy(b,copy)){
          throw Error(b.key+' '+(b.error||'unverified data'));
        }
        for(const index of [b.up,b.pr]){
          const ranks=b.data.rows.map(r=>toRank(r.cells[index].v)).filter(Number.isFinite);
          if(b.data.rows.length&&(!ranks.includes(1)||new Set(ranks).size!==ranks.length))
            throw Error(b.key+' invalid or incomplete ranks');
        }
        boards[b.key]=copy;
      }
      return {version:1,boards};
    });
    assert.deepEqual(Object.keys(result.boards),keys);
    for(const key of keys){
      const {d,t,u,rows}=result.boards[key].data;
      console.log(key,d,t,u,rows.length);
    }
    return result;
  }finally{await ctx.close()}
}

async function verify(browser,packet){
  // With every original unavailable, a cold mobile browser must still render both top tens.
  const ctx=await browser.newContext({viewport:{width:375,height:812},hasTouch:true,isMobile:true});
  try{
    const unexpected=[];
    await ctx.route('**/*',route=>{
      const url=route.request().url();
      const name=new URL(url).pathname.slice('/quant-board/'.length)||'index.html';
      if(url.startsWith(board)&&(assets.includes(name)||name==='latest.json'))
        return route.fulfill({path:path.join(out,name)});
      unexpected.push(url);return route.abort();
    });
    const page=await ctx.newPage();
    await page.goto(board,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.getElementById('fresh').dataset.state==='ok',null,{timeout:8000});
    for(const sort of ['profit','promo']){
      await page.locator('[data-sort="'+sort+'"]').tap();
      for(const key of keys){
        const index=key==='dc30'?(sort==='profit'?3:5):(sort==='profit'?10:8);
        const expected=packet.boards[key].data.rows.filter(r=>/^[1-9]\d*$/.test(r.cells[index].v))
          .sort((a,b)=>Number(a.cells[index].v)-Number(b.cells[index].v)).slice(0,10).map(r=>r.code);
        const codes=await page.locator('#panel-'+key+' .quote').evaluateAll(nodes=>nodes.map(n=>n.dataset.code));
        assert.deepEqual(codes,expected);
      }
    }
    assert.deepEqual(unexpected,[]);
  }finally{await ctx.close()}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    let packet;
    for(let attempt=0;attempt<2;attempt++){
      try{packet=await capture(browser);break}
      catch(e){if(attempt)throw e;console.warn('Retrying with a clean session',e.message)}
    }
    fs.mkdirSync(out,{recursive:true});
    for(const name of assets)fs.copyFileSync(path.join(root,name),path.join(out,name));
    fs.writeFileSync(path.join(out,'latest.json'),JSON.stringify(packet));
    await verify(browser,packet);
    console.log('Mobile snapshot passed both rankings without loading source frames');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
