'use strict';
// The site snapshot and direct readers use the same public tables, one per edition.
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
let compareOpen=false;
// While the source tables load, keep a requested section in view until the user takes over.
function sectionTarget(){
  return /^#(parameters|(?:panel|params)-(formal|full|dc30))$/.test(location.hash)
    ? location.hash.slice(1) : '';
}
let pendingTarget=sectionTarget();
for(const event of ['wheel','pointerdown','touchstart','keydown']){
  window.addEventListener(event,()=>{pendingTarget=''}, {passive:true});
}
window.addEventListener('hashchange',()=>{
  pendingTarget=markets.some(b=>b.loading)?sectionTarget():'';
});
function applyTheme(dark){
  document.documentElement.dataset.theme=dark?'dark':'light';
  const title=dark?'切换浅色模式':'切换深色模式';
  $('theme').innerHTML=icon(dark?'sun':'moon');
  $('theme').title=title;
  $('theme').setAttribute('aria-label',title);
}
try{applyTheme(localStorage.getItem('qb.theme')==='dark')}catch{}
$('theme').onclick=()=>{
  applyTheme(document.documentElement.dataset.theme!=='dark');
  try{localStorage.setItem('qb.theme',document.documentElement.dataset.theme)}catch{}
};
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
  // The full-pool page paints its embedded seed before checking the live feed.
  // A stable DOM, including an offline backup, is not evidence of a successful read.
  if(b.key==='full'&&doc.documentElement.dataset.stream!=='verified'){
    const mode=doc.documentElement.dataset.stream;
    if(mode==='backup'||mode==='update'||(!mode&&text(doc.getElementById('streamStatus')))){
      b.warning='全池原榜未完成在线核验，未采用内置旧榜';
    }
    return null;
  }
  if(b.key==='formal'&&/本次网络读取失败/.test(text(doc.getElementById('footer')))){
    b.warning='正式版原榜仅有缓存，请稍后重试';return null;
  }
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
  const heads=[...head.cells].map(e=>({label:qs(e,'.deskText')?.textContent.trim()||text(e),tip:tips(e)}));
  const rows=[],ids=new Set();
  if(heads.length<(dc?10:16)||!/代码/.test(heads[0].label)||!/盈利/.test(heads[b.pr].label)||!/晋级/.test(heads[b.up].label)){
    b.warning='原榜列结构有变化，请查看原榜';return null
  }
  for(const tr of body.rows){
    if(!tr.getClientRects().length)continue;
    if(tr.cells.length===1&&/(无符合|没有符合|无首板|空池|暂无候选)/.test(text(tr)))continue;
    if(tr.cells.length!==heads.length)return null;
    const cells=[...tr.cells].map(e=>({v:qs(e,'.rankBadge')?.textContent.trim()||text(e),tip:tips(e)}));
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
  const empty=!rows.length&&/(无符合|无首板|没有符合|空池|暂无候选|无候选|合格首板为 0 只)/.test(text(body.closest('section')||body));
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
function riskBadge(r){
  return '<span class="risk risk'+r.risk+'">'+esc(r.cells[2].v||'—')+'</span>';
}
function scoreLabel(b){
  if(b.key!=='dc30')return 'Ridge 原分';
  return b.data?.heads[b.pr+1].label.includes('参考分')?'参考分':'预计净收益';
}
function metric(b,r){
  const is30=b.key==='dc30',v=r.cells[b.pr+1].v;
  const prob=r.cells[b.up+1].v,pct=/%$/.test(prob)?parseFloat(prob):0;
  const rank=r.cells[order==='profit'?b.pr:b.up].v;
  const other=r.cells[order==='profit'?b.up:b.pr].v;
  const otherName=order==='profit'?'晋':'盈';
  const secondary='<small>'+otherName+' '+esc(other)+'</small>';
  const bar='<i><em style="width:'+Math.max(0,Math.min(100,pct||0))+'%"></em></i>';
  const description=[r.name,r.code,'盈 '+r.cells[b.pr].v,'晋 '+r.cells[b.up].v,
    scoreLabel(b),v,'晋级概率',prob,is30?r.cells[8].v:r.cells[2].v,
    !is30&&r.x!=='outside'?'X3 '+r.cells[3].v:'','查看全部参数'].join(' ');
  const last= is30?'<span class="change '+tsClass(r.cells[8].v)+'">'+esc(r.cells[8].v)+'</span>':
    riskBadge(r)+tag(r);
  const dual=r.labels.includes('🔥')?'<span class="fire" title="盈利、晋级均为当日前十">🔥</span>':'';
  return '<button type="button" class="quote" data-board="'+b.key+'" data-code="'+esc(r.code)+'" aria-label="'+esc(description)+'">'+
    '<span class="num '+(Number(rank)<=3?'top r'+rank:'')+'">'+esc(rank)+'</span>'+
    '<span class="stock"><b>'+esc(r.name)+dual+'</b><small>'+esc(r.code)+'</small></span>'+
    '<span class="value" title="'+esc(r.cells[b.pr+1].tip)+'"><b class="'+(is30?tsClass(v):'')+'">'+esc(v)+'</b>'+(order==='promo'?secondary:'')+'</span>'+
    '<span class="prob"><b>'+esc(prob)+'</b>'+(order==='profit'?'<span class="sub">'+bar+secondary+'</span>':bar)+'</span>'+
    '<span class="tail">'+last+'</span></button>';
}
function title(b,detail=false){
  const d=b.data,n=d?.rows.length;
  const recorded=d?.meta?.match(/(\d{4}-\d\d-\d\d)\s+(\d\d:\d\d)/);
  const time=recorded&&recorded[1]===d.d?recorded[2]:'';
  const label=d?(b.cached?'缓存':b.loading?'同步中':query||onlyOverlap?'匹配 '+filterRows(b).length+' 只':n>10?'前十 / 共 '+n+' 只':'共 '+n+' 只'):'';
  const stamp=d?d.d+(time?' '+time:'')+' · '+label:b.line;
  const badge=b.snapshot&&!b.cached?'<span class="snapshot">站内快照</span>':'';
  return '<div class="panel-title"><span class="monogram">'+icon(b.icon)+'</span><div class="heading"><h3>'+b.name+badge+'</h3><small title="'+esc(d?.meta)+'">'+stamp+'</small></div>'+
    (!detail&&b.loading?'<span class="spin"></span>':'')+
    (b.error?'<button class="retry" data-retry="'+b.key+'">重试</button>':'')+source(b,d?.d||requested)+'</div>';
}
function comparison(){
  const [a,b,c]=markets,box=$('compare');
  box.hidden=true;
  if(!a.data||!b.data||a.data.d!==b.data.d||a.cached||b.cached||a.error||b.error)return;
  const full=new Map(filterRows(b).map(r=>[r.code,r]));
  const pairs=filterRows(a).filter(r=>full.has(r.code)).map(r=>[r,full.get(r.code)]);
  if(!pairs.length)return;
  const rated=pairs.filter(([r,s])=>r.risk>0&&s.risk>0);
  const diff=rated.filter(([r,s])=>r.cells[2].v!==s.cells[2].v);
  const space=filterRows(c).length-Math.max(filterRows(a).length,filterRows(b).length);
  const row=qs($('panel-dc30'),'.quote')?.offsetHeight||52;
  // Reserve the panel gap and two headings before fitting compact comparison rows.
  const capacity=matchMedia('(max-width:1019px)').matches?4:
    space>=3?Math.min(6,Math.floor((space*row-82)/27)):0;
  const preview=diff.slice(0,Math.max(0,capacity));
  const list=compareOpen===true?pairs:compareOpen===null?[]:preview;
  const format=(r,m)=>'<span class="pair-ranks"><span>盈 <b>'+esc(r.cells[m.pr].v)+'</b></span><span>晋 <b>'+esc(r.cells[m.up].v)+'</b></span></span>';
  const col=(r,m)=>'<span class="pair-block '+m.key+'">'+format(r,m)+riskBadge(r)+'</span>';
  const line=([r,s])=>'<button class="pair" data-board="formal" data-code="'+r.code+'"><span class="pair-stock">'+esc(r.name)+'<small>'+r.code+'</small></span>'+col(r,a)+col(s,b)+icon('next')+'</button>';
  const caption=(query||onlyOverlap?'筛选后 ':'')+pairs.length+' 只重合'+
    (rated.length<pairs.length?'<i></i>'+(pairs.length-rated.length)+' 只评级不全':'');
  const toggle=list.length===pairs.length?'收起':compareOpen===null?'展开对照':'查看全部';
  box.hidden=false;
  box.innerHTML='<div class="compare-title">'+icon('compare-icon')+'<h3>DC20 同股对照</h3><span>'+caption+'<i></i>风险等级不同 <strong>'+diff.length+'</strong> 只</span>'+
    '<button id="showPairs" aria-expanded="'+(list.length===pairs.length)+'">'+toggle+icon('next')+'</button></div>'+
    (list.length?'<div class="pair labels"><span>股票</span><span>正式版 · 名次与风险</span><span>全池版 · 名次与风险</span></div>'+list.map(line).join(''):'');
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
  const cols='<div class="qhead"><span>名次</span><span>股票 / 代码</span><span>'+(scoreLabel(b))+'</span><span>晋级概率</span><span>'+(is30?'T 日涨跌':'风险等级')+'</span></div>';
  let note=b.error?'<p class="caution">'+esc(b.error)+'</p>':'';
  if(b.data&&b.cached)note+='<p class="caution">缓存于 '+esc(shortTime(b.readAt))+'，尚未确认最新数据</p>';
  const d=b.data;
  return title(b)+note+cols+(rows.length?rows.map(r=>metric(b,r)).join(''):blank(b))+
    (d?'<div class="bottom"><span>T '+d.t.slice(5)+'　T+1 '+d.u.slice(5)+'</span><a href="#params-'+b.key+'">全部 '+d.heads.length+' 列 '+icon('next')+'</a></div>':'');
}
function columnLabel(label){
  const [title,...notes]=label.split('\n');
  return esc(title)+(notes.length?'\n<small class="column-note">'+esc(notes.join('\n'))+'</small>':'');
}
function table(b){
  const d=b.data,rows=filterRows(b);
  let out=title(b,true);
  if(!d||!rows.length)return out+blank(b);
  const info='<div class="meta"><span>'+esc(d.meta)+'</span><div class="pan" hidden><button data-pan="-1" aria-label="查看左侧参数">'+icon('next')+'</button><button data-pan="1" aria-label="查看右侧参数">'+icon('next')+'</button></div></div>';
  out+=info+(b.cached?'<p class="caution">上次读取 · '+esc(shortTime(b.readAt))+'</p>':'');
  const head=d.heads.map((h,i)=>'<th scope="col" title="'+esc(h.tip)+'" class="'+(i===(order==='profit'?b.pr:b.up)?'highlight':'')+'">'+columnLabel(h.label)+'</th>').join('');
  const body=rows.map(r=>'<tr data-code="'+r.code+'" data-board="'+b.key+'">'+r.cells.map((c,i)=>{
    let v=esc(c.v||'—');
    if(i===1)v='<button class="stock-link">'+esc(r.name)+'</button>'+r.labels.map(q=>'<small class="mark">'+esc(q)+'</small>').join('');
    if(b.key!=='dc30'&&i===2)v='<span class="risk risk'+r.risk+'">'+v+'</span>';
    return '<td title="'+esc(c.tip)+'" class="'+(i===b.up||i===b.pr?'rank ':i===3&&r.x==='red'?'warn ':i===b.pr+1&&b.key!=='dc30'?'':tsClass(c.v))+'">'+v+'</td>';
  }).join('')+'</tr>').join('');
  return out+'<div class="scroll" tabindex="0" role="region" aria-label="'+b.name+'全部参数"><table><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table></div>';
}
function shortTime(ms){return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai',hourCycle:'h23'}).format(ms)}
function updatePan(sc){
  const group=qs(sc.closest('.params'),'.pan');
  const limit=sc.scrollWidth-sc.clientWidth;
  group.hidden=limit<2;
  group.firstElementChild.disabled=sc.scrollLeft<2;
  group.lastElementChild.disabled=sc.scrollLeft>=limit-2;
}
function paint(){
  // The native close event arrives later. A pending refresh or filter change
  // must not reopen a dialog that the user already dismissed.
  if(focused&&!$('detail').open)focused=null;
  const active=document.activeElement.closest?.('[data-code]');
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
  const latest=days[days.length-1]||requested;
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
  $('reload').setAttribute('aria-busy',String(loading));
  const confirmed=ok.filter(b=>!b.cached&&!b.error&&!b.loading);
  const snapshots=confirmed.filter(b=>b.snapshot);
  const when=snapshots.length?shortTime(Math.min(...snapshots.map(b=>b.readAt))):confirmed.length?fmtTime(Math.max(...confirmed.map(b=>b.readAt))):'';
  $('fresh').dataset.state=loading?'loading':all?'ok':'warning';
  $('fresh').textContent=loading?'正在同步榜单 '+confirmed.length+'/3':!confirmed.length?'本轮未能更新':
    (all?'三榜已读取':'部分读取完成')+' · '+(snapshots.length?'站内快照 ':'原榜 ')+when;
  $('fresh').title='北京时间 · 站内快照显示最早采集时间，原榜显示读取时间。信号日以各榜为准';
  $('mobileFresh').dataset.state=$('fresh').dataset.state;
  $('mobileFresh').textContent=$('fresh').textContent;
  $('activeFilters').hidden=!query&&!onlyOverlap;
  const num=new Set(ok.flatMap(b=>filterRows(b).map(r=>matchKey(b,r)))).size;
  qs($('activeFilters'),'span').textContent=[onlyOverlap?'同日重合':'',query?'“'+query+'”':'','匹配 '+num+' 只'].filter(Boolean).join(' · ');
  $('export').disabled=!ok.some(b=>filterRows(b).length);
  document.querySelectorAll('[data-sort]').forEach(e=>e.setAttribute('aria-pressed',e.dataset.sort===order));
  for(const b of markets){
    const old=qs($('params-'+b.key),'.scroll')?.scrollLeft||0;
    $('panel-'+b.key).innerHTML=summary(b);
    $('params-'+b.key).innerHTML=table(b);
    const sc=qs($('params-'+b.key),'.scroll');
    if(sc){sc.scrollLeft=old;updatePan(sc);sc.onscroll=()=>updatePan(sc)}
  }
  comparison();
  if(pendingTarget&&pendingTarget===sectionTarget()){
    $(pendingTarget).scrollIntoView({block:'start',behavior:'instant'});
    if(!loading)pendingTarget='';
  }
  nav();
  if(active&&!focused){
    const name=active.classList.contains('pair')?'.pair':active.tagName==='TR'?'tr':'.quote';
    const next=document.querySelector(name+'[data-board="'+active.dataset.board+'"][data-code="'+active.dataset.code+'"]');
    (qs(next,'button')||next)?.focus({preventScroll:true});
  }
  if(focused){
    const open=[...$('inside').querySelectorAll('details')].map(e=>e.open);
    const scroll=$('detail').scrollTop;
    showDetail(...focused);
    $('inside').querySelectorAll('details').forEach((e,i)=>e.open=!!open[i]);
    $('detail').scrollTop=scroll;
  }
}
function showDetail(key,code,day){
  const b=markets.find(e=>e.key===key);
  const r=b.data?.rows.find(r=>r.code===code);
  if(!r||(day&&day!==b.data.d)){$('detail').close();focused=null;return}
  const d=b.data;
  const peers=maps.get(matchKey(b,r))||[];
  const list=filterRows(b),idx=list.findIndex(x=>x.code===code);
  $('position').textContent=b.name+'　'+(idx>=0?(idx+1)+' / '+list.length:'');
  qs($('detail'),'[data-step="-1"]').disabled=idx<=0;
  qs($('detail'),'[data-step="1"]').disabled=idx<0||idx>=list.length-1;
  const tipsShown=new Set();
  const fields=r.cells.map((c,i)=>{
    const h=d.heads[i];
    const notes=[...new Set([c.tip,h.tip].flatMap(t=>t?t.split('\n'):[]))].filter(t=>t&&!tipsShown.has(t));
    notes.forEach(t=>tipsShown.add(t));
    const value=(b.key!=='dc30'&&i===2)?riskBadge(r):esc(c.v||'—');
    return '<div><dt>'+columnLabel(h.label)+'</dt><dd class="'+(i===b.pr+1&&b.key!=='dc30'?'':tsClass(c.v))+'">'+value+'</dd>'+
      (notes.length?'<details><summary>原榜说明</summary><p>'+esc(notes.join('\n'))+'</p></details>':'')+'</div>';
  }).join('');
  const score=r.cells[b.pr+1].v;
  const metrics='<div class="key-metrics"><span>'+(scoreLabel(b))+
    ' · 盈 '+esc(r.cells[b.pr].v)+'<strong class="'+(key==='dc30'?tsClass(score):'')+'">'+esc(score)+'</strong></span>'+
    '<span>晋级概率 · 晋 '+esc(r.cells[b.up].v)+'<strong>'+esc(r.cells[b.up+1].v)+'</strong></span></div>';
  $('inside').innerHTML='<div class="drawer '+key+'"><div class="eyebrow">'+esc(r.cells[b.industry].v)+'　·　信号日 '+d.d+(b.cached?'　缓存':b.snapshot?'　站内快照':'')+'</div>'+
    '<h2 id="detailname">'+esc(r.name)+' <small>'+esc(code)+'</small></h2>'+
    '<div class="drawer-days">T　'+d.t+'　　T+1　'+d.u+'</div>'+metrics+
    (peers.length>1?'<div class="peer">'+peers.map(p=>'<button aria-pressed="'+(p.key===key)+'" data-board="'+p.key+'" data-code="'+code+'">'+p.name+(p.key==='dc30'?'':'<small>'+esc(p.data.rows.find(x=>x.code===code).cells[2].v)+'</small>')+'</button>').join('')+'</div>':'')+
    '<dl>'+fields+'</dl>'+source(b,d.d,'查看原榜与更多说明')+'</div>';
  focused=[key,code,d.d];
  if(!$('detail').open)$('detail').showModal();
}

function step(delta){
  if(!focused)return;
  const [key,code]=focused;
  const list=filterRows(markets.find(b=>b.key===key));
  const idx=list.findIndex(r=>r.code===code),r=list[idx+delta];
  if(idx>=0&&r){showDetail(key,r.code);$('detail').scrollTop=0}
}
// Never promote a pre-fix v2 entry: it may be the embedded full-pool seed.
const cacheKey=b=>'quant.board.v3.'+b.key;
function validCopy(b,copy){
  if(!copy||copy.key!==b.key||!Number.isFinite(copy.time)||copy.time>Date.now()+300000||
      Date.now()-copy.time>7*864e5)return false;
  const {d,t,u,heads,rows,meta}=copy.data||{};
  if(![d,t,u].every(v=>typeof v==='string'&&dateRE.test(v))||!(d<t&&t<u)||
      typeof meta!=='string'||!Array.isArray(heads)||heads.length<(b.key==='dc30'?10:16)||
      !heads.every(h=>typeof h?.label==='string'&&typeof h.tip==='string')||
      !/代码/.test(heads[0].label)||!/盈利/.test(heads[b.pr].label)||!/晋级/.test(heads[b.up].label)||
      !Array.isArray(rows))return false;
  const seen=new Set();
  for(const r of rows){
    if(typeof r?.code!=='string'||!/^\d{6}\.(SH|SZ|BJ)$/.test(r.code)||seen.has(r.code)||
        typeof r.name!=='string'||!r.name||!Number.isInteger(r.risk)||r.risk<0||r.risk>5||
        !Array.isArray(r.labels)||!r.labels.every(v=>typeof v==='string')||
        !Array.isArray(r.cells)||r.cells.length!==heads.length||
        !r.cells.every(c=>typeof c?.v==='string'&&typeof c.tip==='string')||r.cells[0].v!==r.code)return false;
    seen.add(r.code);
  }
  return true;
}
async function siteSnapshot(){
  const ctrl=new AbortController();
  const timeout=setTimeout(()=>ctrl.abort(),4500);
  try{
    const response=await fetch('latest.json?v='+Date.now(),{
      cache:'no-store',credentials:'omit',signal:ctrl.signal,redirect:'error'
    });
    if(!response.ok)return;
    const packet=await response.json();
    if(packet.version===1)return packet.boards;
  }catch{}finally{clearTimeout(timeout)}
}
function remember(b){
  if(requested)return;
  try{localStorage.setItem(cacheKey(b),JSON.stringify({key:b.key,time:b.readAt,data:b.data}))}catch{}
}
function useCopy(b,copy,cached){
  if(!validCopy(b,copy)||b.data?.d>copy.data.d||
      (b.data?.d===copy.data.d&&b.readAt>copy.time))return false;
  b.data=copy.data;b.readAt=copy.time;b.cached=cached;b.snapshot=!cached;
  return true;
}
// Check the small site file on every visit. Force a direct read for manual refresh,
// older snapshots and periods when a new list or a closing result may be due.
function currentSnapshot(b){
  const age=Date.now()-b.readAt;
  if(age<=300000)return true;
  const beijing=new Date(Date.now()+8*3600000).toISOString();
  return age<12*3600000&&b.data.d<=beijing.slice(0,10)&&beijing<b.data.t+'T15:00'&&
    !b.data.rows.some(r=>r.x==='missing'||r.x==='loading');
}
function refreshOne(b,packet,force=true){
  b.abort?.();
  b.error='';b.warning='';b.loading=true;b.snapshot=false;
  if(!requested){
    try{useCopy(b,JSON.parse(localStorage.getItem(cacheKey(b))),true)}catch{}
  }
  b.cached=!!b.data;
  let cancelled=false;
  b.abort=()=>{cancelled=true};
  if(!packet){readOriginal(b);return}
  packet.then(boards=>{
    if(cancelled)return;
    const copy=boards?.[b.key];
    if(useCopy(b,copy,false)){
      remember(b);
      if(!force&&currentSnapshot(b)){
        b.loading=false;paint();return;
      }
      paint();
    }
    readOriginal(b);
  });
}
function readOriginal(b){
  const frame=document.createElement('iframe');
  frame.className='reader';frame.inert=true;frame.tabIndex=-1;
  frame.setAttribute('aria-hidden','true');
  frame.title=b.name+' · 公开数据源';
  const url=new URL(link(b,requested),location.origin);
  url.searchParams.set('page',Date.now());
  frame.src=url.href;
  let last='',handle,closing,changed=0,done=false;
  function stop(){
    done=true;clearInterval(handle);clearTimeout(closing);
    frame.removeEventListener('load',read);frame.remove();b.abort=null;
  }
  b.abort=stop;
  function finish(message=''){
    if(done)return;
    b.loading=false;b.error=message;
    if(message&&b.data)b.cached=true;
    stop();paint();
  }
  function read(){
    if(done)return;
    try{
      const doc=frame.contentDocument;
      if(!doc||!doc.body)return;
      b.warning='';
      const data=readTable(doc,b);
      if(!data){
        if(b.warning)finish(b.warning);
        return;
      }
      if(!requested&&b.data?.d>data.d){
        finish('原榜日期早于上次读取，已保留较新数据');return;
      }
      // Allow asynchronous risk, industry and result cells to settle before
      // replacing a usable copy or writing to local storage.
      const sig=JSON.stringify(data);
      if(sig===last){
        if(Date.now()-changed>=1800&&!data.rows.some(r=>r.x==='loading'||r.cells.some(c=>c.v==='读取中'))){
          b.data=data;b.readAt=Date.now();b.cached=false;b.snapshot=false;
          remember(b);finish();
        }
        return;
      }
      last=sig;changed=Date.now();
      if(!b.data){b.data=data;b.readAt=changed;paint()}
    }catch{b.warning='原榜字段未就绪，请稍后重试'}
  }
  frame.addEventListener('load',read);
  document.body.append(frame);
  handle=setInterval(read,700);
  closing=setTimeout(()=>finish(b.warning||'原榜读取超时，请重试'),45000);
}
function refresh(force=false){
  lastRefresh=Date.now();
  if($('detail').open)$('detail').close();
  focused=null;
  const packet=requested?null:siteSnapshot();
  for(const b of markets)refreshOne(b,packet,force);
  paint();
}
function selectDay(day){
  if(day&&!dateRE.test(day))return;
  requested=day;compareOpen=false;
  const url=new URL(location.href);
  if(day)url.searchParams.set('day',day);else url.searchParams.delete('day');
  history.replaceState(null,'',url);
  for(const b of markets){b.data=null;b.readAt=0}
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
    for(const r of filterRows(b))add([b.name,d,t,u,b.cached?'缓存':b.snapshot?'站内快照':'原榜',...r.cells.map(c=>c.v)]);
    lines.push('');
  }
  if(!lines.length)return;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  a.download='三榜联看_'+(order==='profit'?'盈利':'晋级')+'前十_'+(requested||[...new Set(markets.filter(b=>filterRows(b).length).map(b=>b.data.d))].join('_'))+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
}
$('boards').innerHTML=markets.map(b=>'<section class="panel '+b.key+'" id="panel-'+b.key+'"></section>').join('');
$('boards').insertAdjacentHTML('beforeend','<section id="compare" aria-label="DC20 同股对照" hidden></section>');
$('tables').innerHTML=markets.map(b=>'<section class="params '+b.key+'" id="params-'+b.key+'"></section>').join('');
$('anchors').innerHTML=markets.map(b=>'<a class="'+b.key+'" href="#panel-'+b.key+'">'+b.name+'</a>').join('');
$('clear').onclick=()=>{$('query').value=query='';onlyOverlap=false;paint()};
$('dismiss').onclick=()=>$('detail').close();
$('query').oninput=e=>{
  query=e.target.value.trim().toUpperCase();
  if(window.scrollY>50)window.scrollTo({top:0,behavior:'instant'});
  paint();
};
$('duplicates').onclick=()=>{onlyOverlap=!onlyOverlap;paint()};
$('export').onclick=exportCSV;
$('pick').max=stamp();
$('pick').onchange=e=>selectDay(e.target.value);
$('latest').onclick=()=>selectDay('');
$('reload').onclick=()=>refresh(true);
$('detail').onclose=()=>{if(!$('detail').open)focused=null};
$('detail').onclick=e=>{if(e.target===$('detail'))$('detail').close()};
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-code]'),sort=e.target.closest('[data-sort]'),retry=e.target.closest('[data-retry]');
  const move=e.target.closest('[data-step]'),pan=e.target.closest('[data-pan]');
  if(move)step(Number(move.dataset.step));
  if(pan){
    const sc=qs(pan.closest('.params'),'.scroll');
    const fixed=[...sc.querySelectorAll('th')].filter(th=>getComputedStyle(th).position==='sticky');
    const distance=sc.clientWidth-fixed.reduce((sum,th)=>sum+th.offsetWidth,0)-36;
    sc.scrollBy({left:Number(pan.dataset.pan)*Math.max(100,distance),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  if(e.target.closest('#showPairs')){
    compareOpen=$('showPairs').getAttribute('aria-expanded')==='true'?null:true;
    comparison();$('showPairs').focus({preventScroll:true});
  }
  if(a){showDetail(a.dataset.board,a.dataset.code);$('detail').scrollTop=0}
  if(sort){order=sort.dataset.sort;compareOpen=false;paint()}
  if(retry){refreshOne(markets.find(b=>b.key===retry.dataset.retry),requested?null:siteSnapshot());paint()}
});
document.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
  if($('detail').open&&(e.key==='ArrowRight'||e.key==='ArrowLeft')){
    e.preventDefault();step(e.key==='ArrowRight'?1:-1);
  }
  if(e.key==='/'&&!$('detail').open&&!e.target.matches('input')){e.preventDefault();$('query').focus()}
});
// Highlight a stock across boards only when both the security code and signal date match.
function markPeers(el){
  document.querySelectorAll('.linked').forEach(node=>node.classList.remove('linked'));
  const row=el?.closest?.('[data-code]');
  if(!row||!$('boards').contains(row))return;
  const d=markets.find(b=>b.key===row.dataset.board)?.data?.d;
  if(!d)return;
  for(const node of $('boards').querySelectorAll('[data-code="'+row.dataset.code+'"]')){
    if(markets.find(b=>b.key===node.dataset.board)?.data?.d===d)node.classList.add('linked');
  }
}
for(const type of ['mouseover','focusin'])$('boards').addEventListener(type,e=>{
  if(e.target.closest('[data-code]')!==e.relatedTarget?.closest?.('[data-code]'))markPeers(e.target);
});
for(const type of ['mouseleave','focusout'])$('boards').addEventListener(type,()=>markPeers(null));
function nav(){
  const threshold=document.querySelector('.header').offsetHeight+$('anchors').offsetHeight+36;
  const down=$('parameters').getBoundingClientRect().top<Math.max(threshold,Math.min(innerHeight*.38,300));
  if($('anchors').offsetHeight){
    const prefix=down?'params-':'panel-';
    let key=markets[0].key;
    for(const b of markets)if($(prefix+b.key).getBoundingClientRect().top<threshold)key=b.key;
    if(innerHeight+scrollY>=document.documentElement.scrollHeight-1&&down)key='dc30';
    markets.forEach(({key:k},i)=>{
      const link=$('anchors').children[i];
      if(link.hash!=='#'+prefix+k)link.href='#'+prefix+k;
      link.classList.toggle('current',k===key);
    });
  }
  document.querySelectorAll('nav a').forEach((e,i)=>e.classList.toggle('active',i===Number(down)));
}
window.addEventListener('scroll',nav,{passive:true});
window.addEventListener('resize',()=>{
  document.querySelectorAll('.scroll').forEach(updatePan);
  comparison();nav();
});
function resume(reconnected=false){
  if(document.hidden||focused||requested)return;
  const elapsed=Date.now()-lastRefresh;
  if(elapsed>=60000||((reconnected||markets.some(b=>b.error))&&elapsed>=1500))refresh();
}
document.addEventListener('visibilitychange',()=>resume());
window.addEventListener('pageshow',e=>{if(e.persisted)resume(true)});
window.addEventListener('online',()=>resume(true));
setInterval(()=>{if(!document.hidden&&!requested&&!focused&&Date.now()-lastRefresh>295000)refresh()},30000);
refresh();
