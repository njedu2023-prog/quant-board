'use strict';
// Only public, same-origin, rendered tables. Keep each edition's cells and dates separate.
const $ = id => document.getElementById(id);
const qs = (root,selector) => root?.querySelector(selector);
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon = name => '<svg aria-hidden="true"><use href="#'+name+'"/></svg>';
const markets = [
  {key:'formal',name:'DC20 正式版',path:'/DC20/',icon:'bars',line:'二板 · 三板',pr:10,up:8,industry:4},
  {key:'full',name:'DC20 全池版',path:'/DC20/full-pool/',icon:'layers',line:'二板 · 三板',pr:10,up:8,industry:4},
  {key:'dc30',name:'DC30 首板',path:'/DC30/',icon:'pulse',line:'首板双榜',pr:3,up:5,industry:2}
];
const dateRE=/^\d{4}-\d{2}-\d{2}$/;
const norm=s=>s?.match(/\d{4}[-/.年]\d{2}[-/.月]\d{2}/)?.[0].replace(/\D/g,'-')||'';
const fmtTime=(ts)=>new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Shanghai',hourCycle:'h23'}).format(ts);
const stamp=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
const text=e=>(e?.innerText||'').replace(/\u00a0/g,' ').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').trim();
const xLabels={missing:'待核验',outside:'不适用',red:'触发预警',clear:'未触发',loading:'核对中'};
const toRank=v=>/^[1-9]\d*$/.test(v)?Number(v):Infinity;
let order='profit', onlyOverlap=false, query='', requested=norm(new URLSearchParams(location.search).get('day'));
let maps=new Map(), focused=null, lastRefresh=0;
function link(b,d){return b.path+(d?'?d='+d.replaceAll('-',''):'')}
function source(b,d,word='原榜'){
  return '<a class="source" href="'+link(b,d)+'" target="_blank" rel="noopener noreferrer" aria-label="打开'+b.name+'原榜">'+word+icon('external')+'</a>';
}
function tips(el){
  const all=[el,...el.querySelectorAll('[title],[aria-label]')];
  return [...new Set(all.flatMap(t=>[t.title,t.getAttribute('aria-label')]).filter(Boolean))].join('\n');
}
function readTable(doc,b){
  const dc=b.key==='dc30';
  const [d,t,u]=(dc?['D','T','U']:['signalDate','execDate','exitDate']).map(id=>norm(text(doc.getElementById(id))));
  if(!d||!t||!u||!(d<t&&t<u))return null;
  if(requested&&requested!==d){b.warning='原榜返回 '+d+'，没有显示所选日期';return null}
  const more=doc.getElementById('toggleAll');
  if(dc&&more&&!more.hidden&&more.getAttribute('aria-expanded')==='false'){
    more.click();
  }
  const body=qs(doc,dc?'#rankBody':'tbody[data-three-rank-body]');
  const head=body?.closest('table')?.tHead?.rows[0];
  if(!body||!head)return null;
  const heads=[...head.cells].map(e=>({label:text(e),tip:tips(e)}));
  const rows=[],ids=new Set();
  if(heads.length<(dc?10:16)||!/代码/.test(heads[0].label)||!/盈利/.test(heads[b.pr].label)||!/晋级/.test(heads[b.up].label)){
    b.warning='原榜列结构有变化，请查看原榜';return null
  }
  for(const tr of body.rows){
    if(!tr.getClientRects().length)continue;
    if(tr.cells.length===1&&/(无符合|没有符合|无首板|空池|暂无候选)/.test(text(tr)))continue;
    if(tr.cells.length!==heads.length)return null;
    const cells=[...tr.cells].map(e=>({v:text(e),tip:tips(e)}));
    const code=cells[0].v;
    if(!/^\d{6}\.(SH|SZ|BJ)$/.test(code)||ids.has(code))return null;
    ids.add(code);
    const stock=tr.cells[1],name=text(qs(stock,'.stock'))||stock.querySelector('.company-line')?.firstChild?.textContent?.trim()||cells[1].v.split('\n')[0];
    const labels=[...stock.querySelectorAll('.rank-mark,.dualTopTen')].map(text);
    if(!name)return null;
    let x='',risk=0;
    if(!dc){
      const shield=qs(tr,'.x3-icon');
      x=shield?.dataset.state||'';
      risk=Number(qs(tr,'.risk-band')?.dataset.level)||0;
      if(shield)cells[3].v=xLabels[x]||'待核验';
      const prices=[...tr.querySelectorAll('.x3-grid > span')];
      if(prices.length){
        const exitIndex=[...tr.cells].findIndex(e=>e.dataset.field==='exit-plan');
        if(exitIndex>=0)cells[exitIndex].v=prices.map(e=>[text(qs(e,'small')),text(qs(e,'b')),e.classList.contains('x3-sold')?'已成交':''].join(' ').trim()).join('\n');
      }
    }
    rows.push({code,name,labels,cells,x,risk});
  }
  const empty=!rows.length&&/(无符合|无首板|没有符合|空池|暂无候选|无候选)/.test(text(body.closest('section')||body));
  if(!rows.length&&!empty)return null;
  const n=text(more).match(/共\s*(\d+)\s*只/);
  if(dc&&n&&Number(n[1])!==rows.length)return null;
  const meta=(dc?['freezeTime','rankModel']:['stageGeneratedTime','stageCount']).map(k=>text(doc.getElementById(k))).filter(Boolean).join(' · ');
  return {d,t,u,heads,rows,meta};
}
function topRows(b){
  if(!b.data)return [];
  const idx=order==='profit'?b.pr:b.up;
  return b.data.rows.filter(r=>Number.isFinite(toRank(r.cells[idx].v)))
    .sort((a,c)=>toRank(a.cells[idx].v)-toRank(c.cells[idx].v)).slice(0,10);
}
function matchKey(b,r){return b.data.d+'@'+r.code}
function filterRows(b){
  return topRows(b).filter(r=>(!onlyOverlap||maps.get(matchKey(b,r)).length>1)&&
    (!query||[r.code,r.name,r.cells[b.industry].v].some(s=>s.toUpperCase().includes(query))));
}
function tsClass(v){return /^[+＋]\d/.test(v)?'pos':/^[-−]\d/.test(v)?'neg':''}
function tag(r){
  if(r.x==='red')return '<span class="warn">X3 预警</span>';
  if(r.x==='missing'||r.x==='loading')return '<span class="unknown" title="'+esc(r.cells[3].tip)+'">X3 待核</span>';
  if(r.x==='clear')return '<span class="muted">X3 未触发</span>';
  return '';
}
function metric(b,r){
  const is30=b.key==='dc30',v=r.cells[b.pr+1].v;
  const prob=r.cells[b.up+1].v,pct=/%$/.test(prob)?parseFloat(prob):0;
  const rank=r.cells[order==='profit'?b.pr:b.up].v;
  const other=r.cells[order==='profit'?b.up:b.pr].v;
  const otherName=order==='profit'?'晋':'盈';
  const last= is30?'<span class="change '+tsClass(r.cells[8].v)+'">'+esc(r.cells[8].v)+'</span>':
    '<span class="risk risk'+r.risk+'">'+esc(r.cells[2].v||'—')+'</span>'+tag(r);
  const dual=r.labels.includes('🔥')?'<span class="fire" title="盈利、晋级均为当日前十">🔥</span>':'';
  return '<button type="button" class="quote" data-board="'+b.key+'" data-code="'+esc(r.code)+'" aria-label="'+esc(r.name+' '+r.code+' 查看全部参数')+'">'+
    '<span class="num '+(Number(rank)<=3?'top':'')+'">'+esc(rank)+'</span>'+
    '<span class="stock"><b>'+esc(r.name)+dual+'</b><small>'+esc(r.code)+'</small></span>'+
    '<span class="value" title="'+esc(r.cells[b.pr+1].tip)+'"><b class="'+(is30?tsClass(v):'')+'">'+esc(v)+'</b><small>'+esc(otherName+' '+other)+'</small></span>'+
    '<span class="prob"><b>'+esc(prob)+'</b><i><em style="width:'+Math.max(0,Math.min(100,pct||0))+'%"></em></i></span>'+
    '<span class="tail">'+last+'</span></button>';
}
function title(b,detail=false){
  const d=b.data,n=d?.rows.length;
  return '<div class="panel-title"><span class="monogram">'+icon(b.icon)+'</span><div class="heading"><h3>'+b.name+'</h3><small>'+
    (d?d.d+' · '+(b.cached?'上次读取':b.loading?'正在同步':n+' 只'+(n>10?' · 显示前十':'')):b.line)+'</small></div>'+
    (!detail&&b.loading?'<span class="spin"></span>':'')+
    (b.error?'<button class="retry" data-retry="'+b.key+'">重试</button>':'')+source(b,d?.d||requested)+'</div>';
}
function blank(b){
  if(!b.data&&!b.error)return '<div class="loading" role="status" aria-label="正在读取'+b.name+'">'+('<i></i>'.repeat(6))+'</div>';
  if(!b.data)return '<div class="empty">暂时无法显示，其他榜单仍可查看</div>';
  if(!b.data.rows.length)return '<div class="empty">原榜无符合条件的股票</div>';
  if(!topRows(b).length)return '<div class="empty">本榜暂无有效'+(order==='profit'?'盈利':'晋级')+'名次，请切换排序</div>';
  return '<div class="empty">'+(query?'前十名中没有匹配项':'当前前十名中没有同日重合股票')+'</div>';
}
function summary(b){
  const rows=filterRows(b),is30=b.key==='dc30';
  const cols='<div class="qhead"><span>名次</span><span>股票 / 代码</span><span>'+(is30?'预计净收益':'Ridge 原分')+'</span><span>晋级概率</span><span>'+(is30?'T 日涨跌':'风险等级')+'</span></div>';
  let note=b.error?'<p class="caution">'+esc(b.error)+'</p>':'';
  if(b.data&&b.cached)note+='<p class="caution">缓存于 '+esc(shortTime(b.readAt))+'，尚未确认最新数据</p>';
  const d=b.data;
  return title(b)+note+cols+(rows.length?rows.map(r=>metric(b,r)).join(''):blank(b))+
    (d?'<div class="bottom"><span>T '+d.t.slice(5)+'　T+1 '+d.u.slice(5)+'</span><a href="#params-'+b.key+'">全部 '+d.heads.length+' 列 '+icon('next')+'</a></div>':'');
}
function table(b){
  const d=b.data,rows=filterRows(b);
  let out=title(b,true);
  if(!d||!rows.length)return out+blank(b);
  const info=d.meta?'<p class="meta">'+esc(d.meta)+'</p>':'';
  out+=info+(b.cached?'<p class="caution">上次读取 · '+esc(shortTime(b.readAt))+'</p>':'');
  const head=d.heads.map((h,i)=>'<th scope="col" title="'+esc(h.tip)+'" class="'+(i===(order==='profit'?b.pr:b.up)?'highlight':'')+'">'+esc(h.label)+'</th>').join('');
  const body=rows.map(r=>'<tr data-code="'+r.code+'" data-board="'+b.key+'">'+r.cells.map((c,i)=>{
    let v=esc(c.v||'—');
    if(i===1)v='<button class="stock-link">'+esc(r.name)+'</button>'+r.labels.map(q=>'<small class="mark">'+esc(q)+'</small>').join('');
    if(b.key!=='dc30'&&i===2)v='<span class="risk risk'+r.risk+'">'+v+'</span>';
    return '<td title="'+esc(c.tip)+'" class="'+(i===b.up||i===b.pr?'rank ':i===3&&r.x==='red'?'warn ':i===b.pr+1&&b.key!=='dc30'?'':tsClass(c.v))+'">'+v+'</td>';
  }).join('')+'</tr>').join('');
  return out+'<div class="scroll" tabindex="0" role="region" aria-label="'+b.name+'全部参数"><table><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table></div>';
}
function shortTime(ms){return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai',hourCycle:'h23'}).format(ms)}
function paint(){
  maps=new Map();
  for(const b of markets)for(const r of topRows(b)){
    const key=matchKey(b,r);
    if(!maps.has(key))maps.set(key,[]);
    maps.get(key).push(b);
  }
  const count=[...maps.values()].filter(v=>v.length>1).length;
  $('duplicates').setAttribute('aria-pressed',onlyOverlap);
  qs($('duplicates'),'b').textContent=count;
  const ok=markets.filter(b=>b.data),days=[...new Set(ok.map(b=>b.data.d))].sort();
  const mixed=days.length>1;
  const latest=days.at(-1)||requested;
  $('day').textContent=requested|| (mixed?'日期不同':latest||'最新名单');
  $('pick').value=latest||'';
  $('latest').hidden=!requested;
  const all=markets.every(b=>b.data&&!b.cached&&!b.error),loading=markets.some(b=>b.loading);
  const dates=ok[0]?.data;
  const same=dates&&ok.every(b=>b.data.d===dates.d&&b.data.t===dates.t&&b.data.u===dates.u);
  $('dates').innerHTML=same?'<span>T 竞价 <b>'+dates.t.slice(5)+'</b></span><i></i><span>T+1 退出 <b>'+dates.u.slice(5)+'</b></span>':'';
  $('notice').hidden=!mixed&&(!dates||same)&&!markets.some(b=>b.error);
  $('notice').textContent=(mixed||dates&&!same?'各榜交易日不同，请以各自日期为准。':'')+(markets.some(b=>b.error)?'部分榜单读取未完成，请单独重试。':'');
  $('reload').classList.toggle('busy',loading);
  const times=ok.filter(b=>!b.cached).map(b=>b.readAt);
  $('fresh').textContent=loading?'正在同步公开榜单':!times.length?'本轮未能更新':(all?'三榜已读取':'部分读取完成')+' · '+fmtTime(Math.max(...times))+' 北京时间';
  $('export').disabled=!ok.some(b=>filterRows(b).length);
  document.querySelectorAll('[data-sort]').forEach(e=>e.setAttribute('aria-pressed',e.dataset.sort===order));
  for(const b of markets){
    const old=qs($('params-'+b.key),'.scroll')?.scrollLeft||0;
    $('panel-'+b.key).innerHTML=summary(b);
    $('params-'+b.key).innerHTML=table(b);
    const sc=qs($('params-'+b.key),'.scroll');if(sc)sc.scrollLeft=old;
  }
  if(focused){
    const open=[...$('inside').querySelectorAll('details')].map(e=>e.open);
    const scroll=$('detail').scrollTop;
    showDetail(...focused);
    $('inside').querySelectorAll('details').forEach((e,i)=>e.open=!!open[i]);
    $('detail').scrollTop=scroll;
  }
}
function showDetail(key,code){
  const b=markets.find(e=>e.key===key);
  const r=b.data?.rows.find(r=>r.code===code);
  if(!r){$('detail').close();focused=null;return}
  const d=b.data;
  const peers=maps.get(matchKey(b,r))||[];
  const tipsShown=new Set();
  const fields=r.cells.map((c,i)=>{
    const h=d.heads[i];
    const notes=[c.tip,h.tip].filter(t=>t&&!tipsShown.has(t));
    notes.forEach(t=>tipsShown.add(t));
    return '<div><dt>'+esc(h.label)+'</dt><dd>'+esc(c.v||'—')+'</dd>'+
      (notes.length?'<details><summary>原榜说明</summary><p>'+esc(notes.join('\n'))+'</p></details>':'')+'</div>';
  }).join('');
  $('inside').innerHTML='<div class="drawer '+key+'"><div class="eyebrow">'+b.name+'　·　'+d.d+(b.cached?'　缓存':'')+'</div>'+
    '<h2 id="detailname">'+esc(r.name)+' <small>'+esc(code)+'</small></h2>'+
    '<div class="drawer-days">T　'+d.t+'　　T+1　'+d.u+'</div>'+
    (peers.length>1?'<div class="peer">'+peers.map(p=>'<button aria-pressed="'+(p.key===key)+'" data-board="'+p.key+'" data-code="'+code+'">'+p.name+'</button>').join('')+'</div>':'')+
    '<dl>'+fields+'</dl>'+source(b,d.d,'查看原榜与更多说明')+'</div>';
  focused=[key,code];
  if(!$('detail').open)$('detail').showModal();
}

function refreshOne(b){
  b.abort?.();
  b.error=''; b.warning=''; b.loading=true;
  const cache='quant.board.v2.'+b.key;
  if(requested||b.data?.d!==b.previousDay)b.data=null;
  if(!requested&&!b.data){
    try{
      const prior=JSON.parse(localStorage.getItem(cache));
      if(prior&&Number.isFinite(prior.time)&&Date.now()-prior.time<7*864e5&&
         [prior.data.d,prior.data.t,prior.data.u].every(v=>typeof v==='string'&&dateRE.test(v))&&
         prior.data.heads.length>=(b.key==='dc30'?10:16)&&prior.data.rows.every(row=>/^\d{6}\.(SH|SZ|BJ)$/.test(row.code)&&
         Number.isFinite(row.risk)&&Array.isArray(row.labels)&&row.cells.length===prior.data.heads.length)){
        b.data=prior.data;b.readAt=prior.time;
      }
    }catch{}
  }
  b.cached=!!b.data;
  const frame=document.createElement('iframe');
  frame.className='reader';frame.inert=true;frame.tabIndex=-1;
  frame.setAttribute('aria-hidden','true');
  frame.title=b.name+' · 公开数据源';
  const url=new URL(link(b,requested),location.origin);
  url.searchParams.set('page',Date.now());
  frame.src=url.href;
  let last='',handle,closing,stable=0,done=false;
  function stop(){
    done=true;clearInterval(handle);clearTimeout(closing);frame.remove();
  }
  b.abort=stop;
  function fail(){
    if(done)return;
    if(!b.data||b.cached)b.error=b.warning||'原榜读取超时，请重试';
    b.loading=false;stop();paint();
  }
  function read(){
    if(done)return;
    try{
      const doc=frame.contentDocument;
      if(!doc||!doc.body)return;
      const data=readTable(doc,b);
      if(!data)return;
      if(!requested&&b.data?.d>data.d){b.warning='原榜日期早于上次读取，暂保留缓存';return}
      const sig=JSON.stringify(data);
      if(sig===last){
        if(!stable)stable=Date.now();
        if(b.loading&&Date.now()-stable>1600&&!data.rows.some(r=>r.x==='loading')){
          b.loading=false;paint();
        }
        return;
      }
      last=sig;stable=0;
      b.data=data;b.readAt=Date.now();b.cached=false;b.error='';
      if(!requested){
        b.previousDay=data.d;
        try{localStorage.setItem(cache,JSON.stringify({data,time:b.readAt}))}catch{}
      }
      paint();
    }catch{b.warning='原榜字段未就绪，请稍后重试'}
  }
  frame.addEventListener('load',read);
  document.body.append(frame);
  handle=setInterval(read,650);
  closing=setTimeout(fail,42000);
}
function refresh(){
  lastRefresh=Date.now();
  if($('detail').open)$('detail').close();
  focused=null;
  for(const b of markets)refreshOne(b);
  paint();
}
function selectDay(day){
  if(day&&!dateRE.test(day))return;
  requested=day;
  const url=new URL(location.href);
  if(day)url.searchParams.set('day',day);else url.searchParams.delete('day');
  history.replaceState(null,'',url);
  for(const b of markets){b.data=null;b.previousDay=null}
  refresh();
}
function exportCSV(){
  const lines=[];
  const add=row=>lines.push(row.map(v=>{
    let val=String(v??'');
    if(/^\s*[=+\-@]/.test(val)&&!/^[-+]?\d+\.?\d*%?$/.test(val.trim()))val="'"+val;
    return '"'+val.replaceAll('"','""')+'"';
  }).join(','));
  for(const b of markets){
    if(!b.data||!filterRows(b).length)continue;
    const {d,t,u,heads}=b.data;
    add(['榜单','信号日','竞价日','退出日','读取状态',...heads.map(h=>h.label)]);
    for(const r of filterRows(b))add([b.name,d,t,u,b.cached?'缓存':'原榜',...r.cells.map(c=>c.v)]);
    lines.push('');
  }
  if(!lines.length)return;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  a.download='三榜联看_'+(order==='profit'?'盈利':'晋级')+'前十_'+(requested||stamp())+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
}
$('boards').innerHTML=markets.map(b=>'<section class="panel '+b.key+'" id="panel-'+b.key+'"></section>').join('');
$('tables').innerHTML=markets.map(b=>'<section class="params '+b.key+'" id="params-'+b.key+'"></section>').join('');
$('anchors').innerHTML=markets.map(b=>'<a href="#panel-'+b.key+'">'+b.name+'</a>').join('');
$('query').oninput=e=>{query=e.target.value.trim().toUpperCase();paint()};
$('duplicates').onclick=()=>{onlyOverlap=!onlyOverlap;paint()};
$('export').onclick=exportCSV;
$('pick').max=stamp();
$('pick').onchange=e=>selectDay(e.target.value);
$('latest').onclick=()=>selectDay('');
$('reload').onclick=refresh;
$('detail').onclose=()=>{focused=null};
$('detail').onclick=e=>{if(e.target===$('detail'))$('detail').close()};
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-code]'),sort=e.target.closest('[data-sort]'),retry=e.target.closest('[data-retry]');
  if(a){showDetail(a.dataset.board,a.dataset.code);$('detail').scrollTop=0}
  if(sort){order=sort.dataset.sort;paint()}
  if(retry){refreshOne(markets.find(b=>b.key===retry.dataset.retry));paint()}
});
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!$('detail').open&&!e.target.matches('input')){e.preventDefault();$('query').focus()}
});
function nav(){
  const down=$('parameters').getBoundingClientRect().top<innerHeight*.38;
  document.querySelectorAll('nav a').forEach((e,i)=>e.classList.toggle('active',i===Number(down)));
}
window.addEventListener('scroll',nav,{passive:true});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!requested&&!focused&&Date.now()-lastRefresh>180000)refresh()});
setInterval(()=>{if(!document.hidden&&!requested&&!focused&&Date.now()-lastRefresh>295000)refresh()},30000);
refresh();

