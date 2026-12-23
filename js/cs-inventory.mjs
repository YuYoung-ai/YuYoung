import { model, csv, labels, label, statusClass, roles, conditions, splitLines, variantTotals, holdingGroups } from './cs-inventory-model.mjs';
import {readOpeningFile,sheetStatus,sheetGroup} from '../cloudflare/cs-inventory/src/sheet-opening.mjs';
import {replacementText} from '../cloudflare/cs-inventory/src/catalog.mjs';
let inventoryEnabled, inventoryRequest, authenticate;

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const btn = (act, text, id='', primary=false, description='') =>
  `<button type="button" data-act="${esc(act)}" data-id="${esc(id)}"${primary?' class="primary"':''}${description?
    ` title="${esc(description)}" aria-label="${esc(description)}"`:''}>${esc(text)}</button>`;
const opt = (choices, value='') => choices.map(([k,t]) =>
  `<option value="${esc(k)}"${k===value?' selected':''}>${esc(t)}</option>`).join('');
const pill = s => `<span class="pill ${statusClass(s)}">${esc(label(s))}</span>`;
const hint = s => `<p class="hint">${esc(s)}</p>`;
const dateFormatter = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const stamp = value => value && Number.isFinite(Date.parse(value)) ? dateFormatter.format(new Date(value)) : '—';
const newest = rows => [...rows].sort((a,b)=>String(b.at).localeCompare(String(a.at)));
const lineSummary = lines => lines.map(l=>m.name(l.variantId)+' × '+l.qty+(l.sn?' · '+l.sn:'')).join(' / ');
// Preserve the original values for searching and CSV. Only the visible cells use two lines.
class ItemCell {
  constructor(text,html) { this.text=text; this.html=html; }
}
function itemLabel(id,detail=[]) {
  const v=m.variants.get(id);
  const text=replacementText(m.itemOf(id),v);
  const title=v?text.name:m.name(id);
  const meta=[text.detail,...detail].filter(Boolean);
  return `<span class="item-label"><span class="item-name">${esc(title)}</span>${meta.length?
    `<small>${meta.map(part=>`<span>${esc(part)}</span>`).join('')}</small>`:''}</span>`;
}
const variantCell=id=>new ItemCell(m.name(id),itemLabel(id));
const itemLines=(lines,text=lineSummary(lines),quantity=l=>'× '+l.qty)=>new ItemCell(text,
  lines.map(l=>itemLabel(l.variantId,[quantity(l),l.sn])).join(''));
const lineStatus = (e,l) => l.state || e.status;
const eventReason = e => (e.error||'').replace(/^\d+건 반영\s*·\s*\d+건 확인 필요\s*·\s*/,'');
const eventProgress = e => {
  const applied=e.appliedCount ?? e.lines.filter(l=>lineStatus(e,l)==='APPLIED').length;
  return e.lines.length ? applied+' / '+e.lines.length+'행 반영' : '사용 내역 없음';
};
function eventDetails(e) {
  return hint(m.where(e.ownerId)+' · '+eventProgress(e))+
    hint((e.businessDate?'처리일 '+e.businessDate+' · ':'')+'반영 '+stamp(e.updatedAt||e.at)+(e.syncPending?' · CS 정정 동기화 확인 중':''))+
    e.lines.map(l=>`<section class="panel"><div class="row"><div>${itemLabel(l.variantId,['× '+l.qty])}</div>${pill(lineStatus(e,l))}</div>
      ${l.sn?hint('장착 SN '+l.sn+' · 버전 '+(l.inVersion||'—')):''}
      ${l.outSn?hint('탈거 SN '+l.outSn+' · 버전 '+(l.outVersion||'—')):''}
      ${l.error?hint(l.error):''}</section>`).join('')+
    (eventReason(e) && !e.lines.some(l=>l.error===eventReason(e))?hint(eventReason(e)):'');
}
const tags = (values) => [...new Set(values.filter(Boolean))].map(id=>[id,label(id)]);
const find = (key,id) => (currentRows?.kind===key && currentRows.result?.rows.find(r=>r.id===id)) || data[key].find(row=>row.id===id);
const pages = {
  home:['대시보드','M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'],
  stock:['전체 재고','M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 5l9 5'],
  personal:['보유 재고','M16 7a4 4 0 1 1-8 0a4 4 0 1 1 8 0 M4 21v-3a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v3'],
  transfers:['지급·반납','M4 7h16l-5-5 M20 17H4l5 5'],
  moves:['입출고 이력','M4 3h16v18H4z M8 8h8 M8 12h8 M8 16h4'],
  events:['CS 반영 내역','M3 12h5l3-8 3 16 3-8h4'],
  sn:['SN 조회','M3 5v14 M7 5v14 M10 5v14 M15 5v14 M17 5v14 M21 5v14'],
  returns:['회수·수리','M8 5l-5 5 5 5 M3 10h11a5 5 0 0 1 0 10h-3'],
  alerts:['재고 알림','M6 10a6 6 0 1 1 12 0v4l2 3H4l2-3z M10 20h4'],
  orders:['발주 관리','M3 4h3l3 11h10l2-8H7 M9 20h2 M17 20h2'],
  count:['재고 실사','M8 5H4v16h16V5h-4 M8 3h8v4H8z M8 13l3 3 5-6'],
  stats:['사용 통계','M3 3v18h18 M8 16v-5 M13 16V5 M18 16V9'],
  catalog:['품목 관리','M4 4h9l8 8-9 9-8-8z M9 9h1'],
  rules:['안전재고 설정','M3 6h6 M14 6h7 M3 17h11 M19 17h2 M9 3h5v6H9z M14 14h5v6h-5z'],
  opening:['이관·인계','M3 6h11 M10 2l4 4-4 4 M21 18H10 M14 14l-4 4 4 4 M3 9v9h4 M21 15V6h-4'],
  bridge:['연동 관리','M3 12h4l3-9 4 18 3-9h4'],
  logs:['관리 이력','M3 12a9 9 0 1 0 2-6L3 9 M3 4v5h5 M12 6v6l4 3'],
  access:['권한 관리','M12 2l8 4v6q0 6-8 10Q4 18 4 12V6z M9 12l2 2 5-5']
};
let data, m, page, currentRows, exportRows, busy=false, toastTimer, commit;
const modal = $('modal'), form = $('edit'), query = $('query'), filter = $('filter');
const tabs = () => Object.keys(pages).filter(p => {
  if (['catalog','rules','logs','opening'].includes(p)) return m.manage;
  if (['access','bridge'].includes(p)) return data.me.role==='admin';
  if (p==='orders') return data.me.role!=='staff';
  return true;
});
function showMessage(id, text='') {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function toast(message) {
  clearTimeout(toastTimer);
  showMessage('notice',message);
  toastTimer=setTimeout(()=>showMessage('notice'),3500);
}
function nav() {
  const allowed = tabs();
  page = allowed.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  $('nav').innerHTML=allowed.map(key=>{
    const [title,path]=pages[key];
    const count = key==='alerts' ? data.alerts.filter(a=>a.status==='OPEN').length :
      key==='events' ? data.summary?.waiting ?? data.events.filter(e=>['PENDING','REVIEW'].includes(e.status)).length : 0;
    return `<a href="#${key}"${key===page?' aria-current="page"':''}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>
      ${title}${count?`<em aria-label="${count}건">${count>99?'99+':count}</em>`:''}</a>`;
  }).join('');
  const current=$('nav').querySelector('[aria-current]');
  if(current && $('nav').scrollWidth>$('nav').clientWidth) {
    $('nav').scrollLeft=current.offsetLeft-($('nav').clientWidth-current.offsetWidth)/2;
  }
  $('identity').textContent=data.me.name+' · '+roles[data.me.role];
  $('heading').textContent=pages[page][0];
}
function home() {
  const active = data.variants.filter(v=>v.active && m.itemOf(v.id)?.active);
  const shortage = active.filter(v=>m.stock(v.id).shortage);
  const alerts = newest(data.alerts).filter(a=>a.status==='OPEN');
  const returns = data.returns.filter(r=>['PENDING','RETURN_PENDING','RECEIVED','REPAIRING'].includes(r.status));
  const cards = [
    ['stock','활성 재고 품목',active.length,'버전·구분별 세부 품목',''],
    ['stock','사무실 재고 부족',shortage.length,'소진 '+shortage.filter(v=>!m.qty(v.id)).length+'종 포함','low','short'],
    ['returns','회수·수리 진행',data.summary?.owners.reduce((n,o)=>n+o.n,0)??returns.length,'회수부터 검수까지',''],
    ['alerts','미해결 알림',alerts.length,'확인이 필요한 알림','bad']
  ];
  const panel = (key,title,rows) => `<section class="panel"><h2><a href="#${key}">${title} →</a></h2>
    ${rows.slice(0,5).join('') || hint('표시할 내역이 없습니다.')}</section>`;
  const row = (title,detail,mark) => `<div class="row"><div>${title instanceof ItemCell?title.html:esc(title)}<small>${esc(detail)}</small></div>${mark}</div>`;
  $('view').innerHTML=`<div class="cards">${cards.map(([key,t,n,detail,style,preset])=>
    `<a href="#${key}" class="card"${preset?' data-act="short"':''}>${t}<b class="${n?style:''}">${n.toLocaleString('ko-KR')}</b><small>${detail}</small></a>`).join('')}</div>
    <div class="columns">
      ${panel('stock','보충이 필요한 품목',shortage.sort((a,b)=>m.qty(a.id)-m.qty(b.id)).map(v=>{
        const s=m.stock(v.id);
        return row(variantCell(v.id),'사무실 '+s.amount+' · 안전재고 '+(s.policy?.safety??'미설정'),pill(s.status));
      }))}
      ${panel('alerts','최근 알림',alerts.map(a=>row(a.title,a.message,pill(a.type))))}
      ${panel('moves','최근 입출고',newest(data.movements).slice(0,5).map(r=>row(variantCell(r.variantId),m.where(r.locationId)+' · '+stamp(r.at),pill(r.type)+' '+esc(r.delta))))}
    ${panel('events','CS 확인 대기',(data.summary?.pending??newest(data.events).filter(e=>['PENDING','REVIEW'].includes(e.status))).map(e=>row(e.recordId,eventProgress(e)+' · '+(eventReason(e)||stamp(e.at)),pill(e.status))))}
    </div>`;
}
const row = (cells,actions='',flags=[],extra='') => ({
  cells,actions,flags,extra,values:cells.map(c=>c instanceof ItemCell?c.text:c)
});
function renderRow(r,columns,status,anyActions) {
  if(r.record) return returnRow(r,anyActions);
  const cells=r.cells.map((value,i)=>{
    const content=i===status?pill(r.flags[0]):value instanceof ItemCell?value.html:esc(value??'—');
    return `<td data-label="${esc(columns[i])}"><span>${content}</span></td>`;
  });
  if(anyActions) {
    const buttons=r.actions?`<div class="row-actions">${r.actions}</div>`:'';
    cells.push(`<td class="operations">${buttons}</td>`);
  }
  return `<tr>${cells.join('')}</tr>`;
}
function list(columns,rows,filters=[],status=-1,info='',remote=null) {
  currentRows = {columns,rows,status,info,...remote};
  const previous=filter.value;
  if(remote?.kind&&previous&&!filters.some(([k])=>k===previous))filters.push([previous,label(previous)]);
  filter.innerHTML=opt([['',page==='personal'?'담당자 전체':'전체 보기'],...filters],previous);
  filter.hidden=!filters.length;
  $('filters').hidden=false;
  $('tools').insertAdjacentHTML('beforeend','<div class="actions outputs">'+btn('csv','CSV')+btn('print','인쇄')+'</div>');
  draw();
}
function records(kind,columns,format,status,info=''){
  const remote=data.windows?.[kind]?{kind,format}:null;
  const source=remote?[]:kind==='serials'?data[kind]:newest(data[kind]);
  const choices=kind==='movements'?tags(source.map(r=>r.type)):byStatus(source);
  return list(columns,source.map(format),choices,status,info,remote);
}
function searchArgs(kind,q) {
  const args={kind,expectedRevision:data.revision,filter:filter.value,search:q};
  if(q){
    const matches=value=>value.toLowerCase().includes(q);
    args.variants=data.variants.filter(v=>matches(m.name(v.id)+' '+v.sku)).map(v=>v.id);
    args.people=[...m.people.keys(),'office','transit','system','return','repair'].filter(id=>matches(m.where(id)));
    args.statuses=Object.keys(labels).filter(k=>matches(label(k)));
  }
  return args;
}
let drawTimer,drawVersion=0;
async function draw(offset=0,debounce=false) {
  clearCsv();
  clearTimeout(drawTimer);
  const current=currentRows,version=++drawVersion;
  if(!current)return;
  const q=query.value.trim().toLowerCase();
  const {kind,format}=current;
  const lookup=page==='stock'&&data.windows?.serials&&q;
  if(!kind&&!lookup)return paint(offset);
  current.result=exportRows=null;
  $('view').innerHTML=hint('목록을 조회하고 있습니다.');
  $('count').textContent='';
  if(debounce){drawTimer=setTimeout(()=>draw(),200);return;}
  try{
    const args=lookup?{kind:'serials',lookup:true,expectedRevision:data.revision,search:q}:searchArgs(kind,q);
    if(offset&&current.args?.asOf)args.asOf=current.args.asOf;
    const result=await inventoryRequest('collection',{...args,offset});
    if(currentRows!==current||version!==drawVersion)return;
    if(lookup)return paint(offset,new Set(result.variants));
    current.args={...args,asOf:result.asOf};
    current.result=result;
    current.rows=result.rows.map(format);
    const choices=new Map([...filter.options].map(o=>[o.value,o.text]));
    for(const key of Object.keys(result.counts))if(!['open','closed','overdue'].includes(key)&&!choices.has(key))choices.set(key,label(key));
    filter.innerHTML=opt([...choices],args.filter);
    filter.hidden=choices.size<2;
    paint(offset);
  }catch(error){
    if(currentRows===current&&version===drawVersion)$('view').innerHTML=hint(error.message||'목록을 새로고침해 주세요.');
  }
}
let chosenHolding='';
function showHoldings(offset,q){
  const {locations,ordered,held}=currentRows.holdings;
  const selected=filter.value;
  const filtered=ordered.filter(g=>{
    if(selected&&selected!=='office'&&!g.locations.get(selected))return false;
    if(!q||g.search.includes(q))return true;
    return locations.some(([id,name])=>(!selected||selected===id)&&(
      (g.locations.get(id)>0&&name.toLowerCase().includes(q))||
      g.sns.get(id)?.some(sn=>sn.toLowerCase().includes(q))));
  });
  const paused=held.filter(b=>!selected&&(!q||[m.name(b.variantId),m.where(b.locationId)].join(' ').toLowerCase().includes(q)));
  const start=offset>=0&&offset<filtered.length?offset:0,shown=filtered.slice(start,start+100);
  const part=shown.find(g=>g.variantId===chosenHolding)||shown[0];
  chosenHolding=part?.variantId||'';
  $('count').textContent=filtered.length+'개 세부 품목';
  const totalTitle=data.me.role==='staff'?'사무실 + 나':'품목 합계';
  exportRows=[['세부 품목',...locations.map(([,name])=>name),totalTitle],
    ...filtered.map(g=>[g.full,...locations.map(([id])=>g.locations.get(id)||0),g.total])];
  const pager=filtered.length<=100?'':'<div class="row pager">'+(start?btn('paginate','이전',start-100):'')+
    '<span>'+(start+1)+'–'+(start+shown.length)+' / '+filtered.length+'종</span>'+
    (start+100<filtered.length?btn('paginate','다음',start+100):'')+'</div>';
  const quantity=(name,n,mark)=>'<span class="hold-qty '+mark+'"><span>'+esc(name)+'</span><b>'+esc(n)+'</b></span>';
  const cards=shown.map(g=>'<button type="button" class="hold-item" data-act="holding" data-id="'+esc(g.variantId)+
    '" aria-pressed="'+(g===part)+'" aria-controls="hold-detail"><span class="hold-name"><strong>'+esc(g.name)+'</strong>'+
    '<small>'+esc(g.detail)+'</small><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">'+
    '<path d="m6 3 5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg></span>'+
    '<span class="hold-counts">'+locations.map(([id,name])=>quantity(name,g.locations.get(id)||0,selected===id?'hold-focus':'')).join('')+
    quantity(totalTitle,g.total,'hold-total')+'</span></button>').join('');
  const span=Math.min(5,locations.length+1);
  $('view').innerHTML='<section class="panel hold-panel"><div class="hold-heading"><h2>위치별 가용 재고</h2><span>'+
    filtered.length+'개 세부 품목</span></div>'+pager+(cards?'<div class="hold-list" style="--hold-cols:'+span+'">'+cards+'</div>':
    hint('조건에 맞는 보유 재고가 없습니다.'))+pager+'</section>'+
    '<div id="hold-detail" aria-live="polite">'+holdingDetail(part,locations)+'</div>'+
    (paused.length?'<section class="panel"><h2>비활성 계정 · 가용 재고 제외</h2>'+paused.map(b=>
      '<div class="row"><span>'+esc(m.where(b.locationId))+' · '+esc(m.name(b.variantId))+' × '+esc(b.qty)+'</span>'+btn('details','상세',b.variantId)+'</div>').join('')+'</section>':'');
}
function holdingDetail(g,locations){
  if(!g)return '';
  const snItem=m.itemOf(g.variantId)?.serial;
  return '<section class="panel hold-panel"><div class="hold-heading"><h2>'+esc(g.full)+'</h2>'+
    btn('details','상세',g.variantId)+'</div>'+locations.map(([loc,name])=>{
      const qty=g.locations.get(loc)||0,stock=m.stock(g.variantId,loc);
      const sns=(g.sns.get(loc)||[]).map(sn=>'<span class="hold-sn">••'+esc(sn.slice(-4))+'</span>').join('');
      return '<div class="hold-owner"><strong>'+esc(name)+'</strong><b>'+qty+'개</b><span class="hold-sns">'+
        (sns||(!qty?'보유분 없음':snItem?'SN 확인 필요':'수량 관리'))+'</span><small>안전재고 '+
        esc(stock.policy?.safety??'미설정')+(stock.policy?' · '+esc(label(stock.status)):'')+'</small></div>';
    }).join('')+'</section>';
}
function selectHolding(id){
  const holdings=currentRows?.holdings;
  const group=holdings?.ordered.find(g=>g.variantId===id);
  if(!group)return;
  chosenHolding=id;
  for(const button of $('view').querySelectorAll('.hold-item'))button.setAttribute('aria-pressed',String(button.dataset.id===id));
  $('hold-detail').innerHTML=holdingDetail(group,holdings.locations);
}
function paint(offset,serialMatches) {
  const {columns,rows,status,info,result}=currentRows;
  const q=query.value.trim().toLowerCase();
  if(currentRows.holdings)return showHoldings(offset,q);
  const matches = q&&!result ? rows.filter((r,i)=>serialMatches?.has(data.variants[i].id)||(r.values.join(' ')+' '+r.extra).toLowerCase().includes(q)) : rows;
  const filtered = filter.value&&!result ? matches.filter(r=>r.flags.includes(filter.value)) : matches;
  const total=result?.total??filtered.length;
  const start=Number.isSafeInteger(offset)&&offset>=0&&offset<total?offset:0;
  const shown=result?filtered:filtered.slice(start,start+100);
  const pager=total<=100?'':`<div class="row pager">${start?btn('paginate','이전',start-100):''}
    <span>${start+1}–${start+shown.length} / ${total}건 · CSV는 검색 결과 전체</span>
    ${start+100<total?btn('paginate','다음',start+100):''}</div>`;
  exportRows=[columns,...filtered.map(r=>r.values)];
  $('count').textContent=total+'건';
  const anyActions=filtered.some(r=>r.actions);
  const content = !filtered.length ?
    '<p class="empty">'+(q||filter.value?'검색 조건에 맞는 내역이 없습니다.':'등록된 내역이 없습니다.')+'</p>' :
    `<div class="list" data-page="${page}" tabindex="0" role="region" aria-labelledby="heading"><table aria-labelledby="heading"><thead><tr>${columns.map(t=>'<th scope="col">'+esc(t)+'</th>').join('')}${anyActions?'<th class="operations" scope="col">작업</th>':''}</tr></thead>
      <tbody>${shown.map(r=>renderRow(r,columns,status,anyActions)).join('')}</tbody></table></div>`;
  $('view').innerHTML=(page==='returns'?returnCounts(matches):info)+pager+content+pager;
}
const returnGroups=[
  ['RETURN_PENDING','회수 예정'],['RECEIVED','수령 완료'],['REPAIRING','수리 중'],
  ['closed','종결'],['overdue','기한 초과']
];
const returnDate=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit'});
function returnsList(){
  query.placeholder='병원·품목·SN 검색';
  const now=Date.now();
  const format=r=>{
    const active=['RETURN_PENDING','RECEIVED','REPAIRING'].includes(r.status);
    // Only collection and repair have a running deadline, as in operations-alerts.
    const timed=['RETURN_PENDING','REPAIRING'].includes(r.status) && Number.isFinite(Date.parse(r.dueAt));
    const overdue=timed && Date.parse(r.dueAt)<=now;
    const flags=[r.status,active||r.status==='PENDING'?'open':'closed'];
    if(overdue) flags.push('overdue');
    const name=replacementText(m.itemOf(r.variantId),m.variants.get(r.variantId)).name;
    const item=r.unverified ? name+' · '+(r.outVersion||'버전 미확인')+' (확인 필요)' : m.name(r.variantId);
    const action=m.manage&&active?btn('returnStep','처리',r.id):'';
    return {...row([r.hospitalName||'미기록',item,r.sn||'—',r.qty,m.where(r.ownerId),
      r.recordId,stamp(r.dueAt),label(r.status)],action,flags,r.requestId||''),
      record:r,name,timed,priority:overdue?0:flags.includes('open')?1:2};
  };
  const remote=data.windows?.returns?{kind:'returns',format}:null;
  const rows=remote?[]:newest(data.returns).map(format);
  // Oldest missed deadline first. Otherwise retain the original newest-first order.
  rows.sort((a,b)=>a.priority-b.priority || (a.priority===0?Date.parse(a.record.dueAt)-Date.parse(b.record.dueAt):0));
  const filters=[['open','진행 중'],...returnGroups,...byStatus(data.returns)
    .filter(([key])=>!returnGroups.some(([group])=>group===key))];
  return list(['회수처 (병원)','회수 대상','탈거 SN','수량','담당자','원본 기록','기한','상태'],rows,filters,7,'',remote);
}
function returnCounts(matches){
  const counts=new Map();
  if(currentRows.result)for(const [key,n] of Object.entries(currentRows.result.counts))counts.set(key,n);
  else for(const r of matches)for(const key of r.flags)counts.set(key,(counts.get(key)||0)+1);
  return `<div class="return-counts" role="group" aria-label="검색 결과의 상태별 건수. 다시 선택하면 전체 보기">
    ${returnGroups.map(([key,title])=>`<button type="button" data-act="returnFilter" data-id="${key}"
      aria-pressed="${filter.value===key}"${key==='overdue'?' title="회수 예정과 수리 중 기한이 지난 건"':''}>
      <span>${title}</span><b>${counts.get(key)||0}</b></button>`).join('')}</div>`;
}
function returnRow(entry,anyActions){
  const {record:r,values:v,name,timed,actions,flags}=entry;
  const overdue=flags.includes('overdue');
  const date=timed?returnDate.format(new Date(r.dueAt)).replace(/\s/g,'').replace(/\.$/,''):'—';
  const hospital=esc(v[0]);
  return `<tr class="return-line" data-act="toggleReturn">
    <td class="origin"><button type="button" aria-expanded="false" data-id="${esc(r.id)}" title="${hospital} 상세">
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span>${hospital}</span></button><span class="print-return">${hospital}</span></td>
    <td class="part" title="${esc(v[1])}"><span>${esc(name)}</span>${r.qty>1?`<b>×${esc(r.qty)}</b>`:''}<span class="print-return">${esc(v[1])}</span></td>
    <td class="serial" title="${esc(v[2])}"><span class="serial-full">${esc(v[2])}</span><span class="serial-short" aria-hidden="true">${esc(v[2].length>6?'…'+v[2].slice(-5):v[2])}</span></td>
    <td class="print-return">${esc(r.qty)}</td>
    <td class="owner">${esc(v[4])}</td>
    <td class="print-return">${esc(r.recordId)}</td>
    <td class="deadline${overdue?' bad':''}" title="${esc(v[6])}"><span>${date}${overdue?' 초과':''}</span><span class="print-return">${esc(v[6])}</span></td>
    <td class="state">${pill(r.status)}</td>
    ${anyActions?`<td class="operations">${actions}</td>`:''}
  </tr>`;
}
function toggleReturn(tr){
  const button=tr.querySelector('.origin button');
  if(button.getAttribute('aria-expanded')==='true'){
    if(tr.nextElementSibling?.classList.contains('return-detail')) tr.nextElementSibling.remove();
    button.setAttribute('aria-expanded','false');
    return;
  }
  const entry=currentRows.rows.find(row=>row.record.id===button.dataset.id);
  const detail=entry.values.map((value,i)=>`<div><dt>${esc(currentRows.columns[i])}</dt><dd>${esc(value??'—')}</dd></div>`).join('');
  tr.insertAdjacentHTML('afterend',`<tr class="return-detail"><td colspan="${tr.cells.length}"><dl>${detail}</dl></td></tr>`);
  button.setAttribute('aria-expanded','true');
}
const byStatus = rows => tags(rows.map(r=>r.status));
const snList = id => data.serials.filter(s=>s.variantId===id).map(s=>s.sn).join(' ');
const stockTools = () => (m.manage ? btn('receive','+ 입고','',true) : '')+btn('transfer','재고 이동')+btn('use','사용 등록');
function render(keep=false) {
  if (!data) return;
  clearCsv();
  if (!keep) { query.value=''; filter.value=''; }
  nav();
  const flags=[];
  if(data.storageBlocked)flags.push(hint('저장 확인용 브라우저 기록을 사용할 수 없어 재고 저장을 제한합니다.'));
  if(data.control?.writesPaused)flags.push(hint('재고 입력 중지 중 · 신규 CS 처리 결과는 확인 대기로 저장할 수 있습니다.'));
  if(data.control?.deliveryPaused)flags.push(hint('CS 자동 전송 중지 중 · 미전송 명세는 대기열에 보관됩니다.'));
  for(const w of data.pendingWrites||[])flags.push(`<div class="row">저장 확인 필요 · ${esc(actionTitle(w.action))} · ${stamp(w.at)} ${btn('receiptCheck','영수증 확인',w.opId)}</div>`);
  $('flags').innerHTML=flags.join('');
  $('flags').hidden=!flags.length;
  clearTimeout(drawTimer);
  currentRows=exportRows=null;
  $('filters').hidden=true;
  $('tools').innerHTML='';
  query.placeholder='목록 검색';
  const tool = html => { $('tools').innerHTML='<div class="actions tasks">'+html+'</div>'; };
  const {manage, name, qty, stock, where, itemOf} = m;
  const {me} = data;
  const team=me.role!=='staff';
  const approval=(act,entry)=>data.settings[0]?.separateApproval && entry.actorId===me.id?
    '<small>다른 관리자 승인 필요</small>':btn(act,'승인',entry.id);
  switch (page) {
    case 'home':
      tool(stockTools());
      return home();
    case 'stock':
      query.placeholder='품목명, 코드, SN 검색';
      tool(stockTools());
      return list(['세부 품목','SKU','사무실',team?'담당자 보유':'내 보유',team?'전체 가용':'사무실 + 나','안전재고','입고 예정','권장 발주','상태'],
        data.variants.map(v=>{
          const item=itemOf(v.id),s=stock(v.id);
          const state=v.active && item?.active ? s.status : '사용 중지';
          return row([variantCell(v.id),v.sku,s.amount,qty(v.id,'total')-s.amount,qty(v.id,'total'),s.policy?.safety??'—',team?s.due:'—',team?s.recommended:'—',label(state)],
            btn('details','상세',v.id)+(manage?btn('policy','안전재고',v.id):'')+(manage && s.recommended?btn('order','발주',v.id):''),
            [state,...(s.shortage && state!=='사용 중지'?['short']:[]),v.condition],
            [item?.code,item?.category,item?.aliases?.join(' '),snList(v.id)].join(' '));
        }),[['short','부족·소진'],...tags(['NORMAL','LOW','EMPTY','NONE','사용 중지']),...Object.entries(conditions)],8,
        hint('사무실 가용 수량 기준입니다. 확정된 입고 예정량은 권장 발주량에서 제외합니다.'+
          (team?' 비활성 계정의 보유분은 품목별 가용 수량에서 제외합니다.':'')));
    case 'personal': {
      tool(stockTools());
      query.placeholder='품목명, 코드, SN 끝 4자리';
      const holdings=holdingGroups(data,m);
      return list([],[],holdings.locations,-1,'',{holdings});
    }
    case 'transfers':
      tool(btn('transfer','+ 지급·반납','',true));
      return list(['출발','도착','이동 품목','요청일','상태'],newest(data.transfers).map(t=>{
        const actions=t.status==='PENDING'?
          ((manage||t.to===me.id?btn('accept','수령 확정',t.id):'')+(manage||t.from===me.id?btn('cancelTransfer','취소',t.id):'')):'';
        return row([where(t.from),where(t.to),itemLines(t.lines),stamp(t.at),label(t.status)],actions,[t.status]);
      }),byStatus(data.transfers),4);
    case 'moves':
      tool(stockTools()+(!ledgerDone?btn('older','이전 이력 더 보기'):''));
      return records('movements',['세부 품목','유형','위치','증감','SN','처리자','처리일','반영 시각','원본·전표','사유'],r=>
        row([variantCell(r.variantId),label(r.type),where(r.locationId),r.delta,r.sn||'—',where(r.actorId),r.businessDate||'—',stamp(r.at),r.recordId||r.documentId,r.reason||'—'],'',[r.type],r.documentId),-1,hint('최근 이력부터 조회합니다. 내보내기에는 현재 검색 결과만 포함됩니다.'));
    case 'events':
      tool(btn('use','+ 수동 사용'));
      return records('events',['원본 기록','담당자','교체 명세','진행','반영일','상태','확인 사유'],e=>
        row([e.recordId,where(e.ownerId),itemLines(e.lines),eventProgress(e),stamp(e.updatedAt||e.at),label(e.status),eventReason(e)||'—'],
          btn('eventDetails','행별 상세',e.id)+(manage?btn('resolveEvent','실물 정정',e.id)+(e.status==='PENDING'?btn('retryEvent','재시도',e.id,false,'대기 행 재시도'):''):''),
          [e.status],e.lines.map(l=>[l.outSn,l.error].join(' ')).join(' ')),5);
    case 'sn':
      query.placeholder='SN, 품목, 위치 검색';
      return records('serials',['SN','세부 품목','현재 위치','상태'],s=>
        row([s.sn,variantCell(s.variantId),where(s.locationId),label(s.status)],btn('history','이력',s.id),[s.status]),3);
    case 'returns': return returnsList();
    case 'alerts':
      if (manage) tool(btn('settings','알림 설정'));
      return list(['알림','내용','시점','상태'],newest(data.alerts).map(a=>
        row([a.title,a.message,stamp(a.at),label(a.status)],a.variantId?btn('details','품목 보기',a.variantId):'',[a.status,a.type])),
        [...byStatus(data.alerts),...tags(data.alerts.map(a=>a.type))],3);
    case 'orders':
      tool(btn('order','+ 발주 요청','',true));
      return list(['발주 품목','요청자','요청일','사유','상태'],newest(data.orders).map(o=>{
        const summary=o.lines.map(l=>name(l.variantId)+'  '+(l.received||0)+' / '+l.qty).join(' · ');
        const actions=(manage&&o.status==='PENDING'?approval('order.approve',o)+btn('order.reject','반려',o.id):'')+
          (manage&&['APPROVED','PARTIAL'].includes(o.status)?btn('orderIn','입고',o.id):'')+
          (manage&&['PENDING','APPROVED','PARTIAL'].includes(o.status)?btn('order.cancel','취소',o.id):'');
        return row([itemLines(o.lines,summary,l=>(l.received||0)+' / '+l.qty),where(o.actorId),stamp(o.at),o.reason,label(o.status)],actions,[o.status]);
      }),byStatus(data.orders),4,hint('품목별 누적 입고량 / 발주량을 표시합니다.'));
    case 'count':
      tool(btn('count','+ 실사 등록','',true));
      return list(['위치','실사 품목','실사자','등록일','사유','상태'],newest(data.stocktakes).map(c=>{
        const text=c.lines.map(l=>name(l.variantId)+'  '+l.expected+' → '+l.qty).join(' · ');
        return row([where(c.locationId),itemLines(c.lines,text,l=>l.expected+' → '+l.qty),where(c.actorId),stamp(c.at),c.reason,label(c.status)],btn('compare','상세',c.id)+
          (manage&&c.status==='PENDING'?approval('stocktake.approve',c)+btn('stocktake.reject','반려',c.id):''),[c.status]);
      }),byStatus(data.stocktakes),5);
    case 'stats':
      if(data.serverReports&&!report)return loadPanel('usage');
      return stats();
    case 'opening':
      tool((data.serverReports&&(openingSheet()||(!data.batches?.length&&!data.movements.length&&!data.balances.length))?
        btn('opening.sheet',openingSheet()?'담당자 재대조':'시트 기준 등록'):'')+
        btn('opening.batch','기초 재고','',true,'기초 재고 등록')+btn('return.import','회수·수리품','',false,'기존 회수·수리품 등록')+btn('batches','이관 이력'));
      return openingPage();
    case 'bridge':
      if(!queue)return loadPanel('queue.status');
      tool(btn('queue.control','연동 설정','',true)+btn('queue.history','조치 이력')+btn('queue.refresh','다시 조회'));
      return queuePage();
    case 'catalog':
      tool(btn('item','+ 새 품목','',true)+btn('variant','+ 버전·구분')+
        (data.deferredVariants?.length?btn('includeStock','미보유 품목 추가'):''));
      return list(['품목명','코드','분류','단위','관리','CS 표시','세부 품목','상태'],data.items.map(i=>{
        const state=i.active?'사용':'중지';
        const variants=data.variants.filter(v=>v.itemId===i.id);
        return row([i.name,i.code,i.category,i.unit,i.serial?'SN':'수량',i.csEnabled?'예':'아니요',variants.length,state],
          btn('item','수정',i.id)+btn('variants','버전·구분',i.id),[state,i.category],i.aliases?.join(' '));
      }),tags(data.items.map(i=>i.category)),7);
    case 'rules':
      tool(btn('policy','+ 기준 설정','',true)+btn('settings','운영 설정'));
      return list(['세부 품목','대상','안전재고','목표재고','알림','재알림'],data.policies.map(p=>
        row([variantCell(p.variantId),where(p.locationId),p.safety,p.target,p.enabled?'사용':'중지',p.reminderDays+'일'],
          btn('policyEdit','수정',p.id),[p.locationId])),[['total','전체 보유'],...m.locations]);
    case 'logs':
      tool(btn('integrity','원장 대조'));
      return list(['작업','처리자','일시','사유'],newest(data.audit).map(a=>row([actionTitle(a.action),where(a.actorId),stamp(a.at),a.reason||'—'],
        a.changes?.length?btn('changes','변경 비교',a.id):'')),[],-1,hint('최근 250건까지 표시합니다.'));
    case 'access':
      return list(['사용자','권한'],Array.from(m.people.values(),p=>row([p.name,roles[p.role]],p.role==='admin'?'':btn('role','권한 변경',p.id))));
  }
}

const actionTitle=key=>({'opening.owners':'담당자별 시트 배정','opening.sheet':'시트 기준 등록','opening.batch':'기초 재고 이관','return.import':'회수품 이관',handover:'담당자 인계',
  resolveEvent:'실물 정정',retryEvent:'대기 행 재시도','cs.event':'CS 명세 전달',receive:'입고',transfer:'지급·반납',
  returnStep:'회수품 처리',use:'수동 사용','order.create':'발주 등록','stocktake.create':'실사 등록'}[key]||key);
let report,queue;
async function loadPanel(act){
  const snapshot=data, tab=page;
  $('view').innerHTML=hint('최신 상태를 조회하고 있습니다.');
  try{
    const value=await inventoryRequest(act);
    if(data!==snapshot||tab!==page)return;
    if(act==='usage'){
      if(value.asOfRevision!==data.revision)throw new Error('재고가 변경되었습니다. 새로고침 후 다시 확인하세요.');
      report=value;
    }else{queue=value;data.control=value.control;}
    render(true);
  }catch(e){
    if(data===snapshot && tab===page)$('view').innerHTML=hint(e.message)+btn('refresh','다시 조회');
  }
}
function quantityText(lines){
  return variantTotals(lines).map(r=>m.name(r.variantId)+' × '+r.total).join(' / ');
}
function quantityTable(lines,title,where=m.where){
  if(!lines.length)return '';
  const locations=[...new Set(lines.map(l=>l.locationId))];
  const rows=variantTotals(lines).map(({variantId,total,locations:counts})=>
    '<tr><td>'+esc(m.name(variantId))+'</td>'+locations.map(id=>'<td>'+(counts.get(id)||0)+'</td>').join('')+
    '<td><strong>'+total+'</strong></td></tr>').join('');
  return '<section class="panel"><h2>'+esc(title)+'</h2><div class="list"><table><thead><tr><th>세부 품목</th>'+
    locations.map(id=>'<th>'+esc(where(id))+'</th>').join('')+
    '<th>품목 합계</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
function holding(id){
  const balances=data.balances.filter(b=>b.locationId===id&&b.qty>0);
  const active=data.returns.filter(r=>r.ownerId===id&&['RETURN_PENDING','RECEIVED','REPAIRING'].includes(r.status));
  const transfers=data.transfers.filter(t=>t.status==='PENDING'&&[t.from,t.to].includes(id)).length;
  const counts=data.stocktakes.filter(t=>t.locationId===id&&t.status==='PENDING').length;
  const open=data.summary?.owners.find(o=>o.ownerId===id)?.n??active.length;
  return {balances,active,open,transfers,counts};
}
const openingSheet=()=>data.batches?.find(b=>b.action==='opening.sheet')?.source;
function sheetPanel(source){
  if(!source)return '';
  const rows=[...sheetStatus(source,data.batches||[]).values()];
  const ready=rows.filter(r=>r.ready), missing=rows.filter(r=>r.office===null);
  const pending=rows.filter(r=>!r.ready&&r.office!==null);
  const repairs=rows.filter(r=>r.repair!==null);
  const details=group=>group.map(r=>{
    const v=data.variants.find(v=>sheetGroup(v)===r.sku);
    const name=!v?r.sku:v.itemId==='item-HP'?[replacementText(m.itemOf(v.id),v).name,conditions[v.condition]].join(' · '):m.name(v.id);
    return '<tr><td>'+esc(name)+'</td><td>'+esc(r.office??'—')+'</td><td>'+esc(r.held??'—')+
      '</td><td><strong>'+esc(r.ready?r.office+r.held:'—')+'</strong></td><td>'+esc(r.ready?r.bookedOffice+r.bookedHeld:'—')+'</td><td>'+
      esc(r.ready?r.office+r.held-r.bookedOffice-r.bookedHeld:r.office===null?'미확인':'집계 대조')+'</td></tr>';
  }).join('');
  const table=group=>'<div class="list"><table><thead><tr><th>시트 품목</th><th>사무실</th><th>담당자</th><th>품목 합계</th><th>등록</th><th>남음</th></tr></thead><tbody>'+
    details(group)+'</tbody></table></div>';
  return '<section class="panel"><h2>품목별 기초 재고 이관</h2>'+
    hint('원본 수정 '+stamp(source.asOf)+' · 집계 일치 '+ready.length+'종 · 집계 대조 '+pending.length+'종 · 미확인 '+missing.length+'종')+
    (source.skus?hint('최초 이관은 보유 품목만 포함합니다. 이후 품목 관리에서 미보유 품목을 추가하고 신규 입고로 등록하세요.'):'')+
    hint('시트 기준은 최초 등록 한도입니다. 실물 위치와 버전·SN을 확인해 기초 재고로 등록한 수량만 사용할 수 있습니다.')+
    (repairs.length?hint("Handpiece Ass'y 리페어 별도 보관 · "+source.repairDate+' 기준 · '+repairs.map(r=>conditions[r.sku.slice(3)]+' '+r.repair+'개').join(' / ')):'')+
    table([...ready,...pending])+(missing.length?'<details><summary>집계가 없는 품목 '+missing.length+'종</summary>'+table(missing)+'</details>':'')+'</section>';
}
function assignmentPanel(entries){
  const matched=entries.filter(e=>e.ownerId),waiting=entries.filter(e=>e.reason&&e.reason!=='등록 완료');
  const details=rows=>'<div class="list"><table><thead><tr><th>담당자</th><th>품목 · 버전</th><th>SN</th><th>원본 행</th><th>결과</th></tr></thead><tbody>'+
    rows.map(({unit,variantId,reason,ownerId})=>'<tr><td>'+esc(unit.owner)+'</td><td>'+esc(m.name(variantId))+
      '</td><td>'+esc(unit.sn||'—')+'</td><td>'+esc(unit.row)+'</td><td>'+esc(reason||m.where(ownerId))+'</td></tr>').join('')+'</tbody></table></div>';
  const lines=matched.map(e=>({variantId:e.variantId,locationId:e.unit.owner,qty:1}));
  return quantityTable(lines,'이번 배정 · 담당자별 수량',name=>name)+
    '<section class="panel"><h2>계정 대조 결과</h2>'+
    (!matched.length?hint('새로 배정할 수량이 없습니다.'):hint('일치한 담당자 '+new Set(matched.map(e=>e.ownerId)).size+'명'))+
    (waiting.length?details(waiting)+hint('보류된 행은 계정과 품목을 확인한 뒤 같은 파일로 다시 대조할 수 있습니다.'):'')+
    (matched.length?'<details><summary>일치한 계정과 SN 확인</summary>'+details(matched)+'</details>':'')+'</section>';
}
function sheetDialog(){
  let plan;
  dialog('시트 기준 및 담당자 배정',hint('담당자 파일은 계정이 하나로 일치하는 출고분만 기초 재고에 등록합니다. 수량 기준 파일은 빈 장부에 한 번만 등록할 수 있습니다.')+
    '<label>이관 파일<input id="sheetFile" type="file" accept=".json,application/json" required></label>'+
    '<div id="sheetReview" aria-live="polite"></div>'+reason('확인 사유',true)+
    check('confirm','원본 수정 시각, 담당자와 이번 배정 수량을 확인했습니다.',false,'1','required'),'확인한 내용 등록',()=>{
      if(!plan)throw new Error('이관 파일을 먼저 확인하세요.');
      const {source,entries}=plan;
      const payload={source,reason:value('reason'),reference:source.asOf};
      if(!entries.length)return ['opening.sheet',payload];
      if(!entries.some(e=>e.ownerId))throw new Error('새로 배정할 일치 항목이 없습니다.');
      return ['opening.owners',{...payload,units:entries.map(e=>e.unit),confirmed:entries.map(e=>e.ownerId)}];
    });
  const picker=$('sheetFile'), review=$('sheetReview');
  picker.addEventListener('change',async()=>{
    plan=null;
    review.replaceChildren();
    get('confirm').checked=false;
    showMessage('invalid');
    const file=picker.files[0];
    if(!file)return;
    try{
      if(!/\.json$/i.test(file.name)||file.size>64000)throw new Error('64KB 이하의 JSON 파일을 선택하세요.');
      const next=readOpeningFile(JSON.parse((await file.text()).replace(/^\uFEFF/,'')),data);
      if(picker.files[0]!==file||!picker.isConnected)return;
      const old=openingSheet();
      if(old&&!next.entries.length)throw new Error('담당자 배정 파일을 선택하세요.');
      if(old&&JSON.stringify(old)!==JSON.stringify(next.source))throw new Error('등록된 시트 기준과 파일이 다릅니다.');
      review.innerHTML=(next.entries.length?assignmentPanel(next.entries):'')+sheetPanel(next.source);
      plan=next;
    }catch(e){
      if(picker.files[0]===file&&picker.isConnected)showMessage('invalid',e instanceof SyntaxError?'JSON 파일 형식을 확인하세요.':e.message);
    }
  });
}
function openingPage(){
  const people=new Set([...data.balances.map(b=>b.locationId),...(data.summary?.owners||data.returns).map(r=>r.ownerId),
    ...data.transfers.flatMap(t=>[t.from,t.to]),...data.stocktakes.map(t=>t.locationId)]);
  const rows=[];
  for(const id of [...people].sort((a,b)=>Number(m.people.has(a))-Number(m.people.has(b)))){
    if(!id||id==='office')continue;
    const h=holding(id);
    if(!h.balances.length&&!h.open&&!h.transfers&&!h.counts)continue;
    const state=m.people.has(id)?'활성':'비활성 · 보류';
    const actions=(h.transfers?'<a href="#transfers">이동 확인</a> ':'')+(h.counts?'<a href="#count">실사 확인</a> ':'')+
      (h.transfers||h.counts?'':btn('handover','인계',id));
    rows.push(row([m.where(id),state,quantityText(h.balances)||'—',h.open,h.transfers,h.counts],actions,[state]));
  }
  list(['담당자','계정','품목별 보유량','회수·수리','이동 중','실사 대기'],rows,tags(['비활성 · 보류','활성']),1,
    sheetPanel(openingSheet())+'<section class="panel"><h2>담당자별 인계 현황</h2>'+hint('비활성 보유분은 전체 가용 수량과 안전재고에서 제외합니다. 진행 중인 이동과 실사를 먼저 마친 뒤 실물 확인 후 인계하세요.')+
    hint('기초 재고는 위치별로 등록합니다. 기존 회수품은 병원·담당자·상태별로 별도 등록하고 검수 입고 시점에 가용 재고로 전환합니다.')+'</section>');
}
async function handoverDialog(id){
  const h=holding(id);
  if(h.open&&data.windows?.returns){
    h.active=await allRecords({kind:'returns',ownerId:id,filter:'open',expectedRevision:data.revision});
    if(h.active.length!==h.open)throw new Error('인계할 회수 건수를 다시 확인하세요.');
  }
  const destinations=m.locations.filter(([key])=>key!==id && !(key==='office' && id===data.me.id && h.active.length));
  dialog('담당자 인계 · '+m.where(id),
    hint('보유 품목 '+h.balances.length+'종 · 진행 중인 회수·수리 '+h.active.length+'건')+
    fields(select('to','받을 위치',[['','선택하세요'],...destinations])+reason('실물 확인 사유',true))+
    hint('사무실로 인계하면 회수품은 현재 관리자가 담당합니다. 과거 CS 사용 이력은 원래 담당자로 유지됩니다.')+
    '<section class="panel">'+h.balances.map(b=>itemLabel(b.variantId,['× '+b.qty,...m.serialsAt(b.variantId,id)])).join('')+
    h.active.map(r=>hint([r.hospitalName||'미기록',m.name(r.variantId),r.sn,label(r.status)].filter(Boolean).join(' · '))).join('')+'</section>'+
    check('confirm','위 보유품과 회수 건 전체를 확인했습니다.',false,'1','required'),'전체 인계',
    ()=>['handover',{from:id,to:value('to'),reason:value('reason')}]);
}
function openingDialog(act){
  const returns=act==='return.import', owners=m.locations.filter(([id])=>id!=='office');
  const choices=m.variantOptions.filter(([id])=>!returns||m.itemOf(id).returnable);
  const locations=returns?select('ownerId','담당자',[['','담당자 선택'],...owners])+input('hospitalName','회수처 (병원)','','required maxlength="300"')+
    select('status','현재 상태',tags(['RETURN_PENDING','RECEIVED','REPAIRING']))+input('due','처리 기한','','required type="date"'):
    select('locationId','보유 위치',m.locations);
  dialog(returns?'기존 회수·수리품 등록':'기초 재고 등록',fields(input('reference','이관 번호','','required maxlength="80"')+locations+reason('이관 사유',true))+
    hint('한 번호에 최대 60행입니다. 한 번 등록한 번호는 재사용할 수 없습니다.')+
    fields(select('variantId','세부 품목',[['','품목을 선택해 행 추가'],...choices],'','')+
      input('unit','수량 또는 SN','','maxlength="96"'))+
    '<div class="actions">'+btn('batchLine','목록에 추가')+'</div>'+
    '<label>등록 목록 · SKU, 수량, SN (선택)<textarea name="batch" required rows="5" maxlength="20000" placeholder="쉼표 또는 탭으로 구분해 붙여넣을 수 있습니다."></textarea></label>'+
    hint(returns?'회수품은 가용 재고에 포함되지 않습니다.':'입력한 수량이 현재 보유량에 더해집니다.')+
    '<div id="batchSummary" class="hint" role="status"></div>'+check('confirm','등록 목록과 중복 여부를 확인했습니다.',false,'1','required'),
    '목록 등록',()=>[act,{reference:value('reference'),reason:value('reason'),lines:batchLines(),
      ...(returns?{hospitalName:value('hospitalName'),status:value('status'),ownerId:value('ownerId'),due:value('due')}:{locationId:value('locationId')})}]);
  get('variantId').required=false;
  get('batch').oninput=()=>{
    get('confirm').checked=false;
    const box=$('batchSummary');
    try{
      const lines=batchLines();
      box.textContent=quantityText(lines);
    }catch(e){box.textContent=e.message;}
  };
}
function batchLines(){
  const rows=value('batch').split(/\r?\n/).filter(l=>l.trim());
  if(!rows.length||rows.length>60)throw new Error('1~60행으로 등록하세요.');
  const seen=new Set();
  return rows.map((raw,i)=>{
    const [sku,qty,sn='',...rest]=raw.split(/[,\t]/).map(x=>x.trim());
    const v=data.variants.find(v=>v.sku.toUpperCase()===sku.toUpperCase());
    const item=v&&m.itemOf(v.id);
    if(rest.length||!item?.active||!v.active||!/^\d+$/.test(qty)||Number(qty)<1||Number(qty)>1000000||
       (item.serial?(!sn||Number(qty)!==1||seen.has(sn.toUpperCase())):!!sn)||get('hospitalName')&&!item.returnable)
      throw new Error((i+1)+'행의 SKU, 수량, SN 및 중복 여부를 확인하세요.');
    if(sn)seen.add(sn.toUpperCase());
    return {variantId:v.id,qty:Number(qty),sn};
  });
}
function addBatchLine(){
  const v=m.variants.get(value('variantId')), unit=value('unit');
  if(!v||!unit||/[,\t]/.test(unit))throw new Error('품목과 수량 또는 SN을 입력하세요.');
  const list=get('batch');
  list.value=[list.value.trim(),v.sku+','+(m.itemOf(v.id).serial?'1,':'')+unit].filter(Boolean).join('\n');
  get('unit').value='';
  showMessage('invalid');
  list.oninput();
}

const queueTime=t=>t?stamp(new Date(t).toISOString()):'기록 없음';
function healthPanel(health){
  if(!health?.metrics)return hint('운영 집계를 불러오지 못했습니다.');
  const names={save:'처리결과 등록·정정',previous:'장착 이력 조회',form:'교체품 목록 조회',delivery:'재고 전송',jobs:'예약 작업 실행'};
  return '<section class="panel"><h2>최근 7일 · 문제 발생률 목표 1% 이하</h2>'+
    hint(health.start+' ~ '+health.end+' · 한국 시간')+
    Object.entries(names).map(([kind,label])=>{
      const m=health.metrics[kind];
      if(!m)return '';
      const rate=m.total?Number(m.rate).toFixed(2)+'%':'집계 전';
      const status=m.state==='incomplete'?'집계 누락 · 판정 보류':m.state==='over'?'목표 초과':m.state==='within'?'목표 이내':'표본 부족';
      return '<p><strong>'+label+' · '+rate+'</strong> '+esc(m.failed)+' / '+esc(m.total)+'건 · '+status+'</p>';
    }).join('')+
    hint('서버에 도달한 요청 기준입니다. 등록 실패와 재고 확인 보류를 모두 포함합니다. 재고 전송과 예약 작업은 사용자 요청과 별도로 집계합니다. 항목별 100건 미만은 목표 달성으로 판정하지 않습니다.')+
    '</section>';
}
function queuePage(){
  const q=queue, c=q.control;
  const cards=[['전송 대기',q.waiting],['전송 실패',q.failed],['앞선 수정 대기',q.blocked],['취소 확인 대기',q.cancellations]];
  const status='<div class="cards">'+cards.map(([t,n])=>'<div class="card">'+t+'<b>'+Number(n)+'</b></div>').join('')+'</div>'+
    '<section class="panel"><h2>재고 입력 '+(c.writesPaused?'중지':'허용')+' · CS 자동 전송 '+(c.deliveryPaused?'중지':'가동')+'</h2>'+
    hint('가장 오래된 대기 '+queueTime(q.oldest)+' · 마지막 전달 '+queueTime(q.lastDelivery))+
    hint('최근 예약 실행 '+queueTime(q.lastJob?.at)+(q.lastJob?(q.lastJob.ok?' · 완료':' · 오류'):'')+
      ' · CS 정정 확인 중 '+(data.summary?.syncing??data.events.filter(e=>e.syncPending).length)+'건')+
    hint('재고 반영 완료 '+(data.summary?.applied??data.events.filter(e=>e.source==='cs'&&e.status==='APPLIED').length)+'건 · 일부 반영 '+
      (data.summary?.partial??data.events.filter(e=>e.source==='cs'&&e.status==='PENDING'&&e.appliedCount).length)+'건 · 관리자 확인 '+
      (data.summary?.review??data.events.filter(e=>e.source==='cs'&&e.status==='REVIEW').length)+'건')+
    '<a href="#events">CS 반영 내역 보기</a></section>'+
    healthPanel(q.health)+
    hint((q.truncated?'조회 한도 초과 · 종류별 최대 5,000건 집계. ':'')+'실패 우선 최대 100건을 표시합니다. 재시도는 같은 작업 번호로 다음 전송 주기에 처리합니다.');
  list(['원본 기록','차수','접수 시각','시도','상태','다음 전송'],q.entries.map((x,i)=>{
    const state=x.hold?'입력 오류 · 보류':x.kind==='waiting'?'순서 대기':
      ({pdf:'PDF 발행 대기',sheet:'시트 기록 대기','sheet-error':'시트 기록 확인 필요',paused:'입력 재개 대기',
        source:'원본 확인 필요',conflict:'동시 변경',transport:'연결 오류',retry:'재시도 예약'}[x.code]||
        (x.kind==='failed'?'전송 실패':'대기'));
    return row([x.recordId,x.revision,queueTime(x.at),x.attempts,state,x.hold?'수동 확인':x.next?queueTime(x.next):'다음 주기'],
      x.kind==='failed'&&!c.deliveryPaused&&x.code!=='retry'?btn('queue.retry','재시도',String(i)):'',[state],x.opId);
  }),[],4,status);
}
function queueDialog(act,id){
  const c=queue.control, control=act==='queue.control', item=queue.entries[Number(id)];
  dialog(control?'입력·전송 설정':'전송 재시도',
    (control?check('writesPaused','재고 입력 중지',c.writesPaused)+check('deliveryPaused','CS 자동 전송 중지',c.deliveryPaused)+
      hint('재고 입력을 멈추면 신규 CS 결과는 확인 대기로 저장할 수 있습니다. 전송 중지 시 대기 명세를 보존합니다. 이미 시작된 요청은 완료될 수 있습니다.'):
      hint(item.recordId+' · '+item.revision+'차 명세를 원래 작업 번호로 다시 보냅니다.'))+
      input('reason','조치 사유','','required maxlength="240"'),control?'설정 적용':'재시도 예약',()=>[act,{reason:value('reason'),...(control?
        {version:c.version,writesPaused:get('writesPaused').checked,deliveryPaused:get('deliveryPaused').checked}:
        {recordId:item.recordId,revision:item.revision,target:item.opId,due:item.hold?Number.MAX_SAFE_INTEGER:item.next})}]);
}
// A CS correction reverses the original business day. The append timestamp is retained.
// The time window is defined by Seoul calendar dates, including today.
let reportDays=30, reportVariant='';
function stats(){
  const usage=new Map(), monthly=new Map(), weekly=new Map(), totals=new Map(), earliest=new Map();
  const byPerson=new Map(), users=new Set(), history=report?.usage||data.movements;
  const options=[...new Set(history.filter(r=>['USE','REVERSAL'].includes(r.type)).map(r=>r.variantId))];
  if(!options.includes(reportVariant))reportVariant=options[0]||'';
  const personal=data.me.role==='staff';
  const DAY=86400000;
  const dayOf=t=>new Date(t+9*3600000).toISOString().slice(0,10);
  const now=report?Date.parse(report.asOf+'T12:00:00+09:00'):Date.now(), today=dayOf(now);
  const start=dayOf(now-(reportDays-1)*DAY);
  const bump=(map,k,n)=>map.set(k,(map.get(k)||0)+n);
  for(const h of report?.history||[])earliest.set(h.variantId,h.firstDay);
  for(const r of history){
    const day=r.businessDate||dayOf(Date.parse(r.at));
    if(day>today)continue;
    if(!earliest.has(r.variantId)||day<earliest.get(r.variantId)) earliest.set(r.variantId,day);
    if(!['USE','REVERSAL'].includes(r.type)) continue;
    const week=new Date(day);
    week.setUTCDate(week.getUTCDate()-(week.getUTCDay()+6)%7);
    if(r.variantId===reportVariant){
      bump(weekly,week.toISOString().slice(0,10),-r.delta);
      bump(monthly,day.slice(0,7),-r.delta);
    }
    if(day<start) continue;
    const key=JSON.stringify([r.variantId,r.locationId]);
    if(!usage.has(key)) usage.set(key,{id:r.variantId,loc:r.locationId,issued:0,reversed:0,net:0});
    const u=usage.get(key);
    if(r.type==='USE') u.issued-=r.delta;
    else u.reversed+=r.delta;
    u.net-=r.delta;
    bump(totals,u.id,-r.delta);
    users.add(u.loc);
    if(u.id===reportVariant)bump(byPerson,u.loc,-r.delta);
  }
  const trend=(title,rows)=>{
    const max=Math.max(...rows.map(([,n])=>Math.abs(n)),1);
    return `<section class="panel"><h2>${esc(title)}</h2>${rows.map(([key,n])=>
      `<div class="row"><span>${esc(key)}</span><meter aria-hidden="true" min="0" max="${max}" value="${Math.max(n,0)}"></meter><b>${n}</b></div>`
    ).join('')||hint('사용 이력이 없습니다.')}</section>`;
  };
  const recent=values=>[...values].sort((a,b)=>b[0].localeCompare(a[0])).slice(0,6);
  const ranked=values=>[...values].sort((a,b)=>b[1]-a[1]);
  const summaries=ranked(totals).filter(([,n])=>n>0).slice(0,5);
  const top=summaries.map(([id,n])=>{
    const available=m.qty(id,personal?data.me.id:'total');
    const duration=Math.ceil(available*reportDays/n);
    const forecast=personal?'내 보유 기준':
      earliest.get(id)>start?'품목 이력 부족으로 예상일 미표시':
      !available?'소진':duration>3650?'10년 이상 예상':
      '약 '+duration+'일분 · '+dayOf(now+duration*DAY)+' 소진 예상';
    return `<div class="row"><div>${itemLabel(id)}<small>가용 ${available} · ${forecast}</small></div><b>${n}</b></div>`;
  }).join('');
  const bounds=personal?'내 사용 이력만 집계합니다.':report?'전 기간 원장에서 조회했습니다.':'예시 원장 기준입니다.';
  const header=`<div class="row report-head"><h2>${start} ~ ${today}</h2>
    <label>집계 기간 <select id="period">${opt(['7','30','90'].map(n=>[n,'최근 '+n+'일']),String(reportDays))}</select></label>
    <small>한국 시간 기준으로 오늘을 포함합니다. ${bounds} 이동·지급은 제외합니다. CS 정정은 원래 처리일에 반영하며 처리일이 없으면 원장 반영일을 적용합니다.</small></div>`;
  const lead=header+`<div class="columns">
    ${trend('품목별 순사용 합계',ranked(totals).map(([id,n])=>[m.name(id),n]))}
    <section class="panel"><h2>순사용량 상위 품목</h2>
    ${top||hint('해당 기간에 순사용한 품목이 없습니다.')}
    ${personal?'':hint('품목별 가용재고를 해당 품목의 일평균 순사용량으로 나눴습니다. 예정 입고는 반영하지 않습니다.')}</section></div>
    <div class="row report-head"><label>담당자별 사용량과 추이를 볼 품목
      <select id="reportVariant">${opt(options.map(id=>[id,m.name(id)]),reportVariant)}</select></label></div>
    ${trend('담당자별 순사용량 · '+(reportVariant?m.name(reportVariant):'품목 없음'),ranked(byPerson).map(([id,n])=>[m.where(id),n]))}
    <div class="columns">${trend('최근 월별 추이 · 최대 6개월',recent(monthly))}${trend('최근 주별 추이 · 월요일 시작',recent(weekly))}</div>
    <p class="hint report-note">월별·주별 추이는 조회한 전체 이력에서 사용·정정이 있는 기간을 표시합니다. 검색·필터와 CSV 저장은 아래 상세 내역에 적용됩니다.</p>`;
  list(['세부 품목','구분','버전','사용자','사용','정정','순사용'],
    [...usage.values()].sort((a,b)=>b.net-a.net).map(u=>{
      const v=m.variants.get(u.id);
      return row([v?replacementText(m.itemOf(u.id),v).name:u.id,conditions[v?.condition]||'—',v?.version||'—',m.where(u.loc),u.issued,u.reversed,u.net],
        '',[u.loc,v?.condition],v?.sku);
    }),[...Array.from(users,id=>[id,m.where(id)]),...Object.entries(conditions)],-1,lead);
}

// Native dialog and form helpers. All server labels and identifiers are escaped.
const fields = html => '<div class="fields">'+html+'</div>';
const input = (key,title,value='',attrs='required maxlength="100"') =>
  `<label>${esc(title)}<input name="${key}" value="${esc(value)}" ${attrs}></label>`;
const number = (key,title,value,min=0,max=1000000) =>
  input(key,title,value,`type="number" required min="${min}" max="${max}" step="1" inputmode="numeric"`);
const select = (key,title,choices,value='',attrs='') =>
  `<label>${esc(title)}<select name="${key}" required ${attrs}>${opt(choices,value)}</select></label>`;
// Keep native keyboard, validation and mobile selection. The displayed value can wrap.
function wrapChoice(control) {
  const wrap=document.createElement('span'), caption=document.createElement('span');
  wrap.className='item-choice';
  caption.setAttribute('aria-hidden','true');
  control.replaceWith(wrap);
  wrap.append(control,caption);
  const sync=()=>{
    const selected=control.selectedOptions[0]?.textContent || '';
    const variant=m.variants.get(control.value);
    if(!variant||control.name==='itemId') caption.textContent=selected;
    else {
      const suffix=selected.slice(m.name(control.value).length).trim();
      caption.innerHTML=itemLabel(control.value,[suffix]);
    }
  };
  control.addEventListener('change',sync);
  sync();
}
const check = (key,title,enabled,value='1',attrs='') =>
  `<label class="check"><input type="checkbox" name="${key}" value="${esc(value)}"${enabled?' checked':''} ${attrs}>${esc(title)}</label>`;
const reason = (title='사유 또는 메모',required=false) =>
  input('reason',title,'','maxlength="300"'+(required?' required':''));
const get = key => form.elements.namedItem(key);
const value = key => get(key)?.value?.trim() || '';
const numeric = key => Number(value(key));
function dialog(title,html,saveLabel,fn){
  commit=fn;
  if(title instanceof ItemCell) $('title').innerHTML=title.html;
  else $('title').textContent=title;
  $('body').innerHTML=html;
  $('body').querySelectorAll('select[name="variantId"],select[name="itemId"]').forEach(wrapChoice);
  $('save').textContent=saveLabel || '';
  showMessage('invalid');
  form.querySelector('.foot').hidden=!fn;
  if(!modal.open) modal.showModal();
  modal.scrollTop=0;
}
async function details(id){
  const source=data;
  const movements=data.windows?.movements?(await inventoryRequest('ledger',{variantId:id})).movements:data.movements;
  if(source!==data)return;
  const item=m.itemOf(id), s=m.stock(id);
  const rows=m.locations.map(([loc,title])=>[title,m.qty(id,loc),m.serialsAt(id,loc)]).filter(([,n])=>n);
  if(m.qty(id,'held'))rows.push(['비활성 보유 · 가용 제외',m.qty(id,'held'),[]]);
  const top=hint([item?.category,m.variants.get(id)?.sku,(data.me.role==='staff'?'사무실 + 나 ':'전체 가용 ')+m.qty(id,'total')+' '+item?.unit].join(' · '));
  dialog(variantCell(id),top+`<section class="panel"><h2>보유 위치</h2>${rows.map(([title,n,sns])=>
    `<div class="row"><div>${esc(title)}<small>${esc(sns.join(' · '))}</small></div><b>${n}</b></div>`).join('')||hint('가용 재고가 없습니다.')}</section>
    <section class="panel"><h2>사무실 기준</h2>
    ${hint('안전재고 '+(s.policy?.safety??'미설정')+' · 목표재고 '+(s.policy?.target??'미설정')+' · 입고 예정 '+s.due)}
    ${m.manage?'<div class="actions">'+btn('policy','안전재고 설정',id)+btn('receive','입고',id,true)+'</div>':''}</section>`+
    historyRows(movements.filter(r=>r.variantId===id)));
}
function historyRows(movements){
  return '<section class="panel"><h2>변동 이력</h2>'+hint('현재 불러온 이력에 한합니다. 입출고 이력에서 이전 내역을 추가로 조회할 수 있습니다.')+ (newest(movements).map(r=>
    `<div class="row"><div>${esc(label(r.type))} · ${esc(m.where(r.locationId))}<small>${esc([stamp(r.at),r.sn,r.recordId,r.reason].filter(Boolean).join(' · '))}</small></div><b>${esc(r.delta)}</b></div>`
  ).join('')||hint('변동 이력이 없습니다.'))+'</section>';
}
async function history(id){
  const s=find('serials',id),source=data;
  const movements=data.windows?.movements?(await inventoryRequest('ledger',{sn:s.sn})).movements:data.movements;
  const previous=data.windows?.serials?(await inventoryRequest('collection',{kind:'serials',replacedBy:s.sn,expectedRevision:source.revision})).rows[0]:
    data.serials.find(r=>r.replacedBy===s.sn);
  if(source!==data)return;
  dialog('SN '+s.sn, hint(m.name(s.variantId)+' · '+label(s.status)+' · '+m.where(s.locationId))+
    (s.replacedBy?hint('변경 후 SN '+s.replacedBy):'')+(previous?hint('변경 전 SN '+previous.sn):'')+
    historyRows(movements.filter(r=>r.sn===s.sn)));
}
function variantFields(v={}) {
  return select('condition','제품 구분',Object.entries(conditions),v.condition,v.id?'disabled':'')+
    input('version','버전',v.version,'maxlength="40" '+(v.id?'disabled':''))+
    input('sku','세부 품목 코드 (SKU)',v.sku,'placeholder="미입력 시 자동 생성" maxlength="128"');
}
function variantPayload(){
  return {condition:value('condition'),version:value('version'),sku:value('sku')};
}
function itemDialog(id){
  const i=find('items',id)||{csEnabled:true,active:true};
  const hasVariants=data.variants.some(v=>v.itemId===id);
  const html=fields(input('name','품목명',i.name)+input('code','품목 코드',i.code,'placeholder="미입력 시 자동 생성" maxlength="64"')+
    input('category','대분류',i.category||'기타','required maxlength="60"')+input('unit','단위',i.unit||'EA','required maxlength="16"')+
    input('aliases','동의어 (쉼표로 구분)',i.aliases?.join(', '),'maxlength="3200"')+
    select('tracking','관리 방식',[['qty','수량'],['serial','개별 SN']],i.serial?'serial':'qty',hasVariants?'disabled':'')+
    check('returnable','회수 대상',i.returnable)+check('csEnabled','CS 교체품에 표시',i.csEnabled)+
    check('active','사용 중',i.active))+
    (id?hint('세부 품목을 등록한 후에는 SN 관리 방식을 변경할 수 없습니다.'):
      '<fieldset><legend>첫 세부 품목</legend>'+fields(variantFields())+'</fieldset>'+hint('추가 버전과 안전재고는 등록 후 별도로 설정할 수 있습니다.'));
  dialog(id?'품목 수정':'새 품목 등록',html,'저장',()=>['item.save',{
    id:id||undefined,name:value('name'),code:value('code'),category:value('category'),unit:value('unit'),
    serial:value('tracking')==='serial',aliases:splitLines(value('aliases')),csEnabled:get('csEnabled').checked,
    returnable:get('returnable').checked,active:get('active').checked,
    ...(!id?{variant:{...variantPayload(),active:get('active').checked}}:{})
  }]);
}
function variantDialog(itemId,id){
  const v=find('variants',id)||{active:true};
  const html=fields(select('itemId','상위 품목',data.items.map(i=>[i.id,i.name]),v.itemId||itemId,id?'disabled':'')+
    variantFields(v)+check('active','사용 중',v.active));
  dialog(id?'세부 품목 수정':'버전·구분 추가',html+hint('다른 버전은 새 세부 품목으로 등록하세요.'),'저장',()=>[
    'variant.save',{...variantPayload(),id:id||undefined,itemId:value('itemId'),active:get('active').checked}
  ]);
}
function policyDialog(variantId,entry){
  const choices=[...m.locations,['total','전체 보유']];
  const variants=data.variants.map(v=>[v.id,m.name(v.id)]);
  dialog('안전재고 설정',fields(
    select('variantId','세부 품목',variants,entry?.variantId||variantId)+select('locationId','재고 기준',choices,entry?.locationId)+
    number('safety','안전재고','')+number('target','목표재고','')+number('reminderDays','재알림 간격 (일)',3,1,365)+
    check('enabled','부족 알림 사용',true))+
    '<fieldset><legend>알림 수신자</legend>'+fields(Array.from(m.people.values(),p=>check('recipient',p.name,false,p.id)).join(''))+
      hint('선택하지 않으면 재고 관리자와 시스템 관리자가 받습니다. 개인별 기준은 해당 담당자에게도 알립니다.')+'</fieldset><p id="policyHint" class="hint"></p>',
    '저장',()=>{
      const target=numeric('target'), safety=numeric('safety');
      if(target<safety) throw new Error('목표재고를 안전재고 이상으로 설정하세요.');
      return ['policy.save',{variantId:value('variantId'),locationId:value('locationId'),safety,target,
        reminderDays:numeric('reminderDays'),enabled:get('enabled').checked,recipientIds:new FormData(form).getAll('recipient')}];
    });
  const update=()=>{
    const s=m.stock(value('variantId'),value('locationId')), p=s.policy;
    get('safety').value=p?.safety??'';
    get('target').value=p?.target??'';
    get('reminderDays').value=p?.reminderDays??data.settings[0]?.reminderDays??3;
    get('enabled').checked=p?.enabled??true;
    form.querySelectorAll('[name="recipient"]').forEach(el=>{el.checked=p?.recipientIds?.includes(el.value)??false;});
    $('policyHint').textContent=(p?'기존 설정 수정':'새 기준 추가')+' · 현재고 '+s.amount+'개. 안전재고와 같거나 적을 때 알립니다.';
  };
  get('locationId').onchange=get('variantId').onchange=update;
  update();
}
function returnDialog(id){
  const r=find('returns',id);
  const next={RETURN_PENDING:['RECEIVED','LOST'],RECEIVED:['REPAIRING','AVAILABLE','SCRAPPED','LOST'],REPAIRING:['AVAILABLE','SCRAPPED','LOST']}[r.status];
  const options=m.variantOptions.filter(([v])=>m.itemOf(v)?.id===m.itemOf(r.variantId)?.id);
  const text={RECEIVED:'회수 완료',AVAILABLE:'검수 완료 · 정상 입고',REPAIRING:'수리 시작'};
  dialog('회수품 처리',hint('회수처 (병원) · '+(r.hospitalName||'미기록'))+
    hint('회수 대상 · '+replacementText(m.itemOf(r.variantId),m.variants.get(r.variantId)).name+' · '+r.recordId)+
    hint([r.sn,r.outVersion,r.qty+'개',label(r.status)].filter(Boolean).join(' · '))+
    (r.unverified?hint('등록 이력이 없는 탈거품입니다. 실물과 버전을 확인하세요.'):'')+
    select('status','처리 유형',[['','선택'],...next.map(s=>[s,text[s]||label(s)])])+
    '<fieldset id="restock" hidden disabled><legend>정상 입고</legend>'+
    fields(select('variantId','검수 확인 품목',[['','구분과 버전을 선택하세요'],...options])+
    (r.sn?input('sn','입고 SN',r.sn,'required maxlength="120"'):''))+'</fieldset>'+
    reason('처리 사유',true),'처리 확정',()=>['returnStep',{id,status:value('status'),reason:value('reason'),
      ...(value('status')==='AVAILABLE'?{variantId:value('variantId'),sn:value('sn')}:{} )}]);
  get('status').onchange=()=>{$('restock').hidden=$('restock').disabled=value('status')!=='AVAILABLE';};
}

// Multi-line forms share one editor. Serial rows are expanded for the worker,
// except physical counts which send one set of serials per variant.
let editor,lineSeq=0;
function lineControls(wrap, initial={}){
  const id=wrap.querySelector('[name="variant"]').value;
  const item=m.itemOf(id);
  const serial=item?.serial && editor.act!=='order';
  const consumption=['use','resolveEvent'].includes(editor.act);
  const scanTarget='scan'+(++lineSeq);
  let html='';
  if (serial) {
    const multi=!consumption;
    html=multi?
      `<label class="wide">SN 목록 (줄바꿈 또는 쉼표로 구분)
        <textarea name="sns" id="${scanTarget}" rows="3" maxlength="6100" ${editor.act==='count'?'':'required'}>${esc(initial.sn)}</textarea>
       </label>`:
      input('sn','장착 SN (IN)',initial.sn,`required maxlength="96" id="${scanTarget}" list="${scanTarget}-choices"`)+
      `<datalist id="${scanTarget}-choices"></datalist>`;
    if ('BarcodeDetector' in window) html+=`<div><button type="button" data-act="scan" data-target="${scanTarget}">코드 스캔</button></div>`;
    if (consumption && item.returnable) html+=input('outSn','탈거 SN (OUT)',initial.outSn,'maxlength="96"')+input('outVersion','탈거 버전',initial.outVersion,'maxlength="40"');
  } else if (item) {
    html=number('qty',editor.act==='count'?'실사 수량':'수량',initial.qty??(editor.act==='count'?'':1),editor.act==='count'?0:1);
  }
  wrap.querySelector('.fields').innerHTML=html;
  updatePreview();
}
function addLine(initial={}){
  if ($('lines').childElementCount>=60) throw new Error('한 번에 60행까지 등록할 수 있습니다.');
  const w=document.createElement('fieldset');
  w.className='line';
  w.dataset.lineId=initial.id||'new-'+crypto.randomUUID();
  w.innerHTML=(initial.state?pill(initial.state):'')+(initial.error?hint(initial.error):'')+
    select('variant','세부 품목',[['','품목 선택'],...editor.options],initial.variantId)+
    '<div class="fields"></div><div class="row"><p class="hint"></p>'+btn('remove','행 삭제')+'</div>';
  $('lines').append(w);
  wrapChoice(w.querySelector('select'));
  w.querySelector('select').onchange=()=>lineControls(w);
  lineControls(w,initial);
}
function lineInput(w,key){
  return w.querySelector('[name="'+key+'"]')?.value.trim()||'';
}
function updatePreview(){
  if(!$('lines')) return;
  const from=value('from')||value('ownerId')||value('locationId')||'office';
  const rows=[...$('lines').children];
  for(const w of rows) {
    const v=lineInput(w,'variant');
    const sns=splitLines(lineInput(w,'sns'));
    const n=Number(lineInput(w,'qty'))||sns.length||(lineInput(w,'sn')?1:0);
    const before=m.qty(v,from);
    const parts=[m.where(from)+' 보유 '+before];
    if(['receive','orderIn'].includes(editor.act)) parts.push('입고 +'+n+' → '+(before+n));
    if(['transfer','use'].includes(editor.act)) parts.push('반영 후 '+(before-n));
    if(editor.act==='count') parts.push('실사 '+n+' · 차이 '+(n-before));
    if(editor.act==='order') parts.push('발주 권장 '+m.stock(v).recommended);
    if(editor.act==='orderIn') {
      const line=editor.order.lines.find(l=>l.variantId===v);
      if(line) parts.push('미입고 '+(line.qty-line.received));
    }
    if(m.itemOf(v)?.serial && ['transfer','use','resolveEvent'].includes(editor.act)) {
      const available=m.serialsAt(v,from);
      const datalist=w.querySelector('datalist');
      if(datalist && datalist.dataset.owner!==from) {
        datalist.dataset.owner=from;
        datalist.innerHTML=opt(available.map(sn=>[sn,sn]));
      }
      parts.push('가용 SN '+(available.join(', ')||'없음'));
    }
    w.querySelector('.row .hint').textContent=v?parts.join(' · '):'';
  }
  if($('undo')) $('undo').hidden=!!rows.length;
}
function linesPayload(){
  const {act}=editor;
  const rows=[...$('lines').children];
  if(!rows.length && (act!=='resolveEvent'||!get('undo').checked)) throw new Error('처리할 품목을 추가하거나 전체 정정을 확인하세요.');
  const result=rows.flatMap(w=>{
    const variantId=lineInput(w,'variant'), qty=Number(lineInput(w,'qty'));
    if(!m.itemOf(variantId)) throw new Error('품목을 선택하세요.');
    const identity=act==='resolveEvent'?{id:w.dataset.lineId}:{};
    if(!m.itemOf(variantId).serial || act==='order') return [{...identity,variantId,qty}];
    const sns=splitLines(lineInput(w,'sns'));
    if(act==='count') return [{variantId,qty:sns.length,sns}];
    if(['use','resolveEvent'].includes(act)) return [{
      ...identity,variantId,qty:1,sn:lineInput(w,'sn'),outSn:lineInput(w,'outSn'),outVersion:lineInput(w,'outVersion')
    }];
    if(!sns.length) throw new Error('입고 또는 이동할 SN을 입력하세요.');
    return sns.map(sn=>({variantId,qty:1,sn}));
  });
  if(result.length>60) throw new Error('SN을 포함해 한 번에 60행까지 등록할 수 있습니다.');
  return result;
}
function linesDialog(act,id){
  const own=[[data.me.id,data.me.name]];
  const sources=m.manage?m.locations:own;
  const owners=m.manage?m.locations.filter(([key])=>key!=='office'):own;
  const event=act==='resolveEvent'?find('events',id):null;
  const order=act==='orderIn'?find('orders',id):null;
  const options=m.variantOptions.filter(([v])=>{
    if(order) return order.lines.some(l=>l.variantId===v && l.qty>l.received);
    if(event || act==='use') return m.itemOf(v).csEnabled;
    return true;
  });
  // Allow unchanged historical lines to survive correction of another row.
  if(event) for(const line of event.lines){
    if(line.state==='APPLIED' && !options.some(([v])=>v===line.variantId)){
      options.push([line.variantId,m.name(line.variantId)+' (기존 반영)']);
    }
  }
  const titles={receive:'입고 등록',transfer:'지급·반납·이동',order:'발주 요청',orderIn:'발주 입고',count:'실사 등록',use:'수동 사용 등록',resolveEvent:'실물 확인 후 정정'};
  editor={act,options,order};
  let head='',tail=reason(), initial=[{}];
  if(act==='receive') {
    head=select('type','입고 유형',openingSheet()?[['RECEIPT','신규 입고']]:[['RECEIPT','신규 입고'],['OPENING','기초 재고']]);
    if(id) initial=[{variantId:id}];
  }
  if(act==='transfer') {
    head=fields(select('from','출발',sources)+select('to','수령 위치',[['','선택'],...m.locations]))+
      hint('출발지 수량이 즉시 줄고 수령 확정 후 도착지에 더해집니다.');
  }
  if(act==='count') {
    head=select('locationId','실사 대상',sources)+hint('가용 실물만 입력하세요. SN 관리 품목은 빈 목록을 제출하면 0개로 실사합니다. 승인 후 수량이 조정됩니다.');
    tail=reason('실사 사유 (차이가 있으면 필수)');
  }
  if(act==='order' && id) initial=[{variantId:id,qty:m.stock(id).recommended||1}];
  if(act==='orderIn') {
    head=hint('이번에 도착한 수량만 입력하세요. 아직 받지 않은 품목은 행에서 제외하세요.');
    initial=order.lines.filter(l=>l.received<l.qty).map(l=>({...l,qty:l.qty-l.received}));
    tail='';
  }
  if(act==='use') {
    head=hint('CS 처리결과와 별개의 수동 사용입니다. CS에서 이미 등록한 건은 반영 내역에서 확인하세요.')+
      fields(select('ownerId','실제 사용자',owners,data.me.id)+input('recordId','수동 사용 관리번호','MAN-'+crypto.randomUUID(),'required maxlength="160"'));
    tail=reason('사용 사유',true);
  }
  if(event) {
    head=hint(event.recordId+' · '+(eventReason(event)||'변경할 실물을 확인하세요.'))+
      hint(eventProgress(event)+' · 실제 사용한 품목을 모두 남겨 주세요. 모든 사용을 취소하려면 전체 행을 삭제한 후 확인합니다.')+
      (event.applied?.lines?hint('기존 반영 · '+m.where(event.applied.ownerId)+' · '+lineSummary(event.applied.lines)):'')+
      select('ownerId','실제 사용자',[['','담당자 선택'],...owners],event.ownerId);
    initial=event.lines.length?event.lines:[{}];
    tail='<div id="undo" hidden>'+check('undo','실물 이동을 확인했으며 기존 사용량을 모두 되돌립니다.',false)+'</div>'+reason('실물 확인 및 정정 사유',true);
  }
  dialog(titles[act],head+'<div id="lines"></div><div class="actions">'+btn('add','+ 품목 추가')+'</div><br>'+tail,
    act==='transfer'?'이동 요청':act==='resolveEvent'?'정정 확정':titles[act],()=>{
      const lines=linesPayload(), reason=value('reason');
      switch(act){
        case 'transfer':
          if(value('from')===value('to')) throw new Error('출발지와 수령 위치가 같습니다.');
          return [act,{lines,reason,from:value('from'),to:value('to')}];
        case 'receive': return [act,{type:value('type'),reason,lines}];
        case 'order': return ['order.create',{lines,reason}];
        case 'orderIn': return ['order.receive',{id,lines}];
        case 'count': return ['stocktake.create',{locationId:value('locationId'),lines,reason}];
        case 'use': return [act,{ownerId:value('ownerId'),lines,recordId:value('recordId'),reason}];
        case 'resolveEvent': return [act,{id,ownerId:value('ownerId'),lines,reason}];
      }
    });
  initial.forEach(addLine);
}
function countSummary(c){
  return hint(m.where(c.locationId)+' · '+c.reason)+c.lines.map(l=>
    `<section class="panel"><h2>${esc(m.name(l.variantId))}</h2>
    ${hint('장부 '+l.expected+' → 실사 '+l.qty+' (차이 '+(l.qty-l.expected)+')')}
    ${m.itemOf(l.variantId)?.serial ? hint('장부 SN · '+(l.expectedSns?.join(', ')||'없음'))+hint('실사 SN · '+(l.sns?.join(', ')||'없음')):''}</section>`
  ).join('');
}
function confirmDialog(act,id){
  const titles={accept:'수령 확정',cancelTransfer:'재고 이동 취소',retryEvent:'CS 반영 재시도',
    'order.approve':'발주 승인','order.reject':'발주 반려','order.cancel':'발주 취소','stocktake.approve':'실사 승인 및 재고 조정','stocktake.reject':'실사 반려'};
  const t=titles[act];
  if(!t) return;
  let html='';
  if(act.startsWith('stocktake.')) html=countSummary(find('stocktakes',id));
  else {
    const key=act.startsWith('order.')?'orders':act==='retryEvent'?'events':'transfers';
    const entry=find(key,id);
    if(key==='transfers') html=hint(m.where(entry.from)+' → '+m.where(entry.to));
    html+=key==='events'?eventDetails(entry)+hint('대기 중인 행만 다시 반영합니다.'):hint(lineSummary(entry.lines));
  }
  dialog(t,html+hint('선택한 내용으로 처리하시겠습니까?'),t,()=>[act,{id}]);
}
function settingsDialog(){
  const s=data.settings[0]||{};
  dialog('운영 설정',fields(number('returnDays','회수 기한 (일)',s.returnDays??7,1,365)+
    number('reminderDays','기본 재알림 간격 (일)',s.reminderDays??3,1,365))+
    check('dailySummary','관리자 일일 요약 받기 (한국 시간 오전 9시 이후)',s.dailySummary)+
    check('separateApproval','발주·실사 등록자의 본인 승인 차단',s.separateApproval,'1',data.me.role==='admin'?'':'disabled')+
    hint('승인 분리는 시스템 관리자가 설정할 수 있습니다. 승인 권한이 있는 관리자가 두 명 이상 필요합니다.')+
    hint('새 회수 건과 별도 재알림 간격을 정하지 않은 알림에 사용됩니다.'),'저장',
    ()=>['settings.save',{dailySummary:get('dailySummary').checked,separateApproval:get('separateApproval').checked,
      returnDays:numeric('returnDays'),reminderDays:numeric('reminderDays')}]);
}

let cursor, ledgerDone;
function setBusy(v) {
  busy=v;
  $('main').setAttribute('aria-busy',String(v));
  $('save').disabled=v;
  document.querySelector('[data-act=refresh]').disabled=v;
  $('body').inert=v;
}
async function older() {
  // Compatibility with snapshots from before server-side paging.
  setBusy(true);
  try {
    const got=new Set(data.movements.map(r=>r.id));
    let added=[];
    for(let i=0;i<4 && !added.length && !ledgerDone;i++) {
      const response=await inventoryRequest('ledger',cursor?{before:cursor}:{});
      cursor=response.before;
      ledgerDone=!cursor;
      added=response.movements.filter(r=>!got.has(r.id));
    }
    data.movements.unshift(...added.reverse());
    render(true);
    toast('이전 이력 '+added.length+'건을 추가했습니다.');
  }finally{setBusy(false);}
}
async function allRecords(args){
  const current=currentRows,source=data,rows=[],ids=new Set(),version=drawVersion;
  let total,asOf=args.asOf;
  do{
    const result=await inventoryRequest('collection',{...args,asOf,offset:rows.length});
    if(currentRows!==current||source!==data||version!==drawVersion||result.kind!==args.kind||
      result.offset!==rows.length||result.asOfRevision!==args.expectedRevision||
      !Number.isSafeInteger(result.total)||result.total<0||!Array.isArray(result.rows)||
      (total!==undefined&&result.total!==total)||(!result.rows.length&&result.total>rows.length)||
      rows.length+result.rows.length>result.total)
      throw new Error('목록이 변경되었습니다. 새로고침 후 다시 시도하세요.');
    for(const r of result.rows){
      if(!r.id||ids.has(r.id))throw new Error('중복되거나 누락된 기록이 있습니다. 새로고침 후 다시 시도하세요.');
      ids.add(r.id);
    }
    asOf=result.asOf;
    total=result.total;
    rows.push(...result.rows);
  }while(rows.length<total);
  return rows;
}
let preparedCsv;
function clearCsv(){
  if(!preparedCsv)return;
  const {link,panel,timer}=preparedCsv;
  preparedCsv=null;
  clearTimeout(timer);
  panel.remove();
  URL.revokeObjectURL(link.href);
}
window.addEventListener('pagehide',clearCsv);
async function saveCsvAs(){
  const file=preparedCsv;
  if(!file)return;
  let writer;
  try{
    const handle=await window.showSaveFilePicker({suggestedName:file.link.download,
      types:[{description:'CSV',accept:{'text/csv':['.csv']}}]});
    if(file!==preparedCsv)return;
    writer=await handle.createWritable();
    await writer.write(file.blob);
    await writer.close();
    toast('CSV 파일을 저장했습니다.');
    if(file===preparedCsv)clearCsv();
  }catch(error){
    if(writer)await writer.abort().catch(()=>{});
    if(error.name==='AbortError'&&!writer)return;
    throw new Error('파일을 저장할 수 없습니다. CSV 다운로드 링크를 사용하세요.');
  }
}
async function download(){
  if (!exportRows || exportRows.length<2) throw new Error('내보낼 내역이 없습니다.');
  clearCsv();
  let content=exportRows;
  if(currentRows.result?.total>currentRows.rows.length){
    const {columns,args,format}=currentRows;
    setBusy(true);
    try{
      const rows=await allRecords(args);
      if(content!==exportRows||rows.length!==currentRows.result.total)throw new Error('검색 조건이 바뀌었습니다. 다시 내보내세요.');
      content=[columns,...rows.map(r=>format(r).values)];
    }finally{setBusy(false);}
  }
  // Async paging may outlive the click. Keep a real link for a fresh gesture
  // and offer an explicit save dialog without transferring data to any server.
  const blob=new Blob([csv(content)],{type:'text/csv;charset=utf-8'});
  const link=document.createElement('a'),panel=document.createElement('div');
  link.download=pages[page][0]+'-'+new Date(Date.now()+9*3600000).toISOString().slice(0,10)+'.csv';
  link.href=URL.createObjectURL(blob);
  link.textContent='CSV 다운로드';
  panel.className='panel actions csv-ready';
  panel.setAttribute('role','status');
  panel.append('CSV '+(content.length-1).toLocaleString('ko-KR')+'건 준비됨',link);
  if(typeof window.showSaveFilePicker==='function')
    panel.insertAdjacentHTML('beforeend',btn('csv.save','다른 이름으로 저장'));
  panel.insertAdjacentHTML('beforeend',btn('csv.close','닫기'));
  $('filters').before(panel);
  preparedCsv={blob,link,panel,timer:setTimeout(clearCsv,300000)};
  if(navigator.userActivation?.isActive===false)link.focus();
  else link.click();
}
const scanner=$('scanner'),video=scanner.querySelector('video');
let scanGeneration=0;
function stopScan(){
  scanGeneration++;
  video.srcObject?.getTracks().forEach(t=>t.stop());
  video.srcObject=null;
}
async function scan(target){
  if(!window.BarcodeDetector || !navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서 스캔을 지원하지 않습니다. 직접 입력하세요.');
  const generation=++scanGeneration;
  scanner.showModal();
  $('scanStatus').textContent='카메라를 준비하고 있습니다.';
  try{
    const reader=new BarcodeDetector();
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if(generation!==scanGeneration) {stream.getTracks().forEach(t=>t.stop());return;}
    video.srcObject=stream;
    await video.play();
    $('scanStatus').textContent='QR 또는 바코드의 문자만 입력합니다.';
    while(generation===scanGeneration && scanner.open){
      const results=await reader.detect(video);
      if(generation!==scanGeneration || !scanner.open) return;
      const code=results[0]?.rawValue?.trim();
      if(code){
        if(code.length>96 || /[\u0000-\u001f,]/.test(code)) throw new Error('invalid');
        target.value=target.tagName==='TEXTAREA' && target.value.trim()?target.value.trim()+'\n'+code:code;
        target.dispatchEvent(new Event('input',{bubbles:true}));
        scanner.close();
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,180));
    }
  }catch{
    if(generation===scanGeneration){
      stopScan();
      $('scanStatus').textContent='카메라 또는 코드를 확인하세요. 창을 닫고 직접 입력할 수도 있습니다.';
    }
  }
}
scanner.addEventListener('close',stopScan);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden && scanner.open) scanner.close();
});
function install(next){
  report=queue=null;
  data=next;
  m=model(next);
  cursor=null;
  ledgerDone=!!data.windows||data.movements.length<1000;
  $('updated').textContent=stamp(new Date().toISOString())+' 기준';
  showMessage('error');
  render(true);
}
async function refresh(){
  clearCsv();
  setBusy(true);
  try{
    if(!inventoryEnabled()) {
      $('view').innerHTML='<section class="panel"><h2>재고 관리 연결 대기</h2>'+
        hint('관리자가 재고 기능을 활성화하기 전에는 재고 데이터를 조회하거나 변경하지 않습니다.')+'</section>';
      document.querySelector('[data-act=refresh]').hidden=true;
      return;
    }
    await authenticate();
    if(new URLSearchParams(location.search).get('view')==='health'){
      // Dedicated admin view for monitoring without requesting any stock,
      // hospital, serial, staff, or queue-entry data.
      $('heading').textContent='재고 연동 운영 지표';
      $('tools').replaceChildren();
      const health=await inventoryRequest('queue.health');
      $('updated').textContent=stamp(new Date().toISOString())+' 기준';
      $('view').innerHTML=healthPanel(health);
      showMessage('error');
      return;
    }
    install(await inventoryRequest('snapshot'));
  }catch(err){
    data=m=currentRows=exportRows=null;
    for(const id of ['view','nav','identity','tools','flags']) $(id).replaceChildren();
    $('flags').hidden=true;
    if(new URLSearchParams(location.search).get('view')!=='health')$('tools').innerHTML=btn('emergency','관리자 전송 설정');
    $('filters').hidden=true;
    $('updated').textContent='연결을 확인하세요';
    showMessage('error',err.message || '재고를 불러오지 못했습니다. 새로고침하세요.');
  }finally{setBusy(false);}
}
async function action(button){
  const {act,id,target}=button.dataset;
  if(busy) return;
  switch(act) {
    case 'refresh': return refresh();
    case 'paginate': await draw(Number(id));$('view').scrollIntoView({block:'start'});return;
    case 'receiptCheck': {
      setBusy(true);
      try{install(await inventoryRequest('checkReceipt',{opId:id}));toast('영수증을 확인했습니다. 이미 반영된 작업입니다.');}
      finally{setBusy(false);}
      return;
    }
    case 'emergency': queue=await inventoryRequest('queue.status');return queueDialog('queue.control');
    case 'queue.refresh': queue=null;return render(true);
    case 'queue.history': return dialog('연동 조치 이력 · 최근 40건',(queue.history||[]).map(a=>
      '<section class="panel"><h2>'+(a.after?'연동 설정 변경':'재시도 예약')+'</h2>'+
      hint(m.where(a.actorId)+' · '+queueTime(a.at))+
      hint(a.after?'입력 '+(a.after.writesPaused?'중지':'허용')+' · 전송 '+(a.after.deliveryPaused?'중지':'가동'):a.recordId+' · '+a.revision+'차')+
      hint(a.reason)+'</section>').join('')||hint('조치 내역이 없습니다.'));
    case 'queue.control': case 'queue.retry': return queueDialog(act,id);
    case 'handover': return handoverDialog(id);
    case 'opening.sheet': return sheetDialog();
    case 'return.import': case 'opening.batch': return openingDialog(act);
    case 'batchLine': return addBatchLine();
    case 'batches': return dialog('이관 이력',newest(data.batches||[]).map(b=>
      '<section class="panel"><h2>'+esc(b.reference)+' · '+esc(actionTitle(b.action))+'</h2>'+
      hint((b.action==='opening.sheet'?'수량 기준 · ':m.where(b.locationId)+' · ')+m.where(b.actorId)+' · '+stamp(b.at))+
      (b.quantities?hint(quantityText(b.quantities)):'')+'</section>').join('')||hint('등록한 이관 전표가 없습니다.'));
    case 'integrity': {
      const report=await inventoryRequest('integrity');
      return dialog('입출고 원장 대조',hint('품목·위치 '+report.checked+'건 대조 · 불일치 '+report.errors+'건')+
        report.examples.map(x=>hint(m.name(x.variantId)+' · '+m.where(x.locationId)+' · 현재고 '+x.balance+
          ' / 원장 '+x.ledger+(m.itemOf(x.variantId)?.serial?' / 가용 SN '+x.sns:''))).join('')+
        hint('전체 원장과 현재고, SN 관리 품목의 가용 SN 수량을 확인합니다. 불일치는 최대 20건까지 표시하며 수량을 자동 변경하지 않습니다.'));
    }
    case 'csv': return download();
    case 'csv.save': return saveCsvAs();
    case 'csv.close': return clearCsv();
    case 'print': return window.print();
    case 'older': return older();
    case 'scan': return scan($(target));
    case 'stop': scanner.close();return;
    case 'close': modal.close();return;
    case 'short':
      location.hash='stock';
      render();
      filter.value='short';
      draw();return;
    case 'holding': return selectHolding(id);
    case 'details': return details(id);
    case 'eventDetails': {
      const e=find('events',id);
      return dialog('교체 명세 · '+e.recordId,eventDetails(e));
    }
    case 'changes': return dialog('변경 비교',find('audit',id).changes.map(c=>{
      if(c.table==='events')return [c.before,c.after].map((s,i)=>'<section class="panel"><h2>'+(i?'정정 후':'정정 전')+
        '</h2>'+hint(m.where(s.ownerId)+' · '+(s.businessDate||'처리일 미기록'))+hint('명세 · '+(lineSummary(s.lines)||'없음'))+
        hint('반영 · '+(lineSummary(s.posted)||'없음'))+'</section>').join('');
      if(c.table==='handover')return hint(m.where(c.before.from)+' → '+m.where(c.after.to)+' · 회수 '+c.after.returns+'건')+
        (c.after.quantities?.length?hint(quantityText(c.after.quantities)):'');
      return '<section class="panel"><h2>'+esc(c.table)+'</h2>'+hint('변경 전 · '+JSON.stringify(c.before))+hint('변경 후 · '+JSON.stringify(c.after))+'</section>';
    }).join(''));
    case 'history': return history(id);
    case 'item': return itemDialog(id);
    case 'variants': return dialog(m.items.get(id).name,'<section class="panel">'+data.variants
      .filter(v=>v.itemId===id).map(v=>`<div class="row"><div>${itemLabel(v.id,[v.sku,v.active?'사용':'중지'])}</div>${btn('editVariant','수정',v.id)}</div>`).join('')+
      '</section>'+btn('variant','+ 세부 품목 추가',id));
    case 'includeStock': return dialog('미보유 품목 추가',
      select('deferredId','품목 및 버전',[['','품목 선택'],...data.deferredVariants.map(v=>[v.id,v.name+' · '+v.sku])])+
      hint('재고 목록에 추가합니다. 실제 수량은 신규 입고에서 등록하세요.'),'품목 추가',()=>{
        const id=value('deferredId');
        if(!data.deferredVariants.some(v=>v.id===id))throw new Error('추가할 품목을 선택하세요.');
        return ['variant.save',{id,active:true}];
      });
    case 'variant': return variantDialog(id);
    case 'editVariant': return variantDialog(null,id);
    case 'settings': return settingsDialog();
    case 'policy': return policyDialog(id);
    case 'policyEdit': return policyDialog('',find('policies',id));
    case 'role': return dialog('권한 변경',select('role',m.where(id),Object.entries(roles).filter(([k])=>k!=='admin'),m.people.get(id).role),'권한 변경',()=>['role.save',{id,role:value('role')}]);
    case 'returnFilter': {
      const scrolled=$('view').getBoundingClientRect().top<0;
      filter.value=filter.value===id?'':id;
      await draw();
      if(scrolled) $('view').scrollIntoView({block:'start'});
      $('view').querySelector(`[data-act="returnFilter"][data-id="${id}"]`)?.focus({preventScroll:true});
      return;
    }
    case 'toggleReturn': return toggleReturn(button);
    case 'returnStep': return returnDialog(id);
    case 'compare': return dialog('실사 상세',countSummary(find('stocktakes',id)));
    case 'receive': case 'transfer': case 'use': case 'resolveEvent': case 'order': case 'orderIn': case 'count': return linesDialog(act,id);
    case 'add': return addLine();
    case 'remove': button.closest('fieldset').remove();updatePreview();return;
    default: return confirmDialog(act,id);
  }
}
document.addEventListener('click',event=>{
  if(event.target.matches?.('.skip')){
    event.preventDefault();
    $('heading').focus();
    return;
  }
  const button=event.target.closest('[data-act]');
  if(!button) return;
  event.preventDefault();
  action(button).catch(error=>showMessage(modal.open?'invalid':'error',error.message));
});
form.addEventListener('input',updatePreview);
$('view').addEventListener('change',event=>{
  const id=event.target.id;
  if(page!=='stats'||!['period','reportVariant'].includes(id))return;
  if(id==='period')reportDays=Number(event.target.value);
  else reportVariant=event.target.value;
  render(true);
  $(id).focus({preventScroll:true});
});
modal.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy || !commit) return;
  showMessage('invalid');
  setBusy(true);
  try{
    const [act,payload]=commit();
    const next=await inventoryRequest(act,payload);
    modal.close();
    if(act.startsWith('queue.')){
      queue=next;
      if(data){data.control=queue.control;render(true);}
      toast(act==='queue.retry'?'원래 작업 번호로 재시도를 예약했습니다.':'입력·전송 설정을 저장했습니다.');
      return;
    }
    install(next);
    if(next.recovered){toast('이미 처리된 영수증을 확인했습니다. 중복 반영하지 않았습니다.');return;}
    const changed=next.focusEvent||(act==='use'?data.events.find(e=>e.source==='manual' && e.recordId===payload.recordId):
      ['retryEvent','resolveEvent'].includes(act)?find('events',payload.id):null);
    if(changed && changed.status!=='APPLIED'){
      dialog('처리 결과 · '+changed.recordId,eventDetails(changed)+
        hint('반영된 행은 그대로 유지됩니다. 대기 중인 행은 재고와 SN을 확인한 후 CS 반영 내역에서 다시 처리하세요.'));
    } else toast('재고 내역을 저장했습니다.');
  }catch(error){
    showMessage(modal.open?'invalid':'error',error.message||'저장 결과를 확인하지 못했습니다. 같은 내용으로 다시 시도하세요.');
  }finally{setBusy(false);}
});
query.addEventListener('input',()=>draw(0,true));
filter.addEventListener('change',()=>draw());
window.addEventListener('hashchange',()=>{
  if(!busy && modal.open) modal.close();
  if(page!==location.hash.slice(1)) render();
});
document.querySelector('[data-target="query"]').hidden=!window.BarcodeDetector;
export function startInventory({enabled, request, authorize}){
  if (inventoryRequest) throw new Error('이미 실행 중입니다.');
  inventoryEnabled=enabled;
  inventoryRequest=request;
  authenticate=authorize;
  return refresh();
}
