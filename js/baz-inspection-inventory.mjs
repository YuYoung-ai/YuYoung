import {inventoryEnabled,inventoryRequest} from './baz-inventory-api.mjs';
import {hpItemId,inspectionChoices,inspectionSn} from '../cloudflare/cs-inventory/src/inspection-parts.mjs?v=447';

const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
};
const keyword=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s'’.-]/gu,'');
const hpName="Handpiece Ass'y";
const quantity=qty=>Number.isSafeInteger(qty)?qty+'개':'—';

// One transient list for the three existing controls. The original select and
// all four HP inputs remain the sole source for drafts, sheet fields and PDFs.
function suggestionList(){
  const panel=node('div','inspection-stock'),search=node('input','inspection-stock-search');
  const actions=document.getElementById('generateBtn')?.closest('.bottom-bar');
  const list=node('div','inspection-stock-list'),message=node('div','inspection-stock-note');
  const headings=node('div','inspection-stock-head');
  const results=node('div','inspection-stock-results');
  results.id='inspection-stock-results';
  panel.hidden=true;
  search.type='text';
  search.autocomplete='off';
  search.placeholder='교환품명 또는 코드 검색';
  search.setAttribute('aria-label','교환품 검색');
  list.setAttribute('role','listbox');
  list.id='inspection-stock-options';
  message.setAttribute('role','status');
  results.append(message,list);
  panel.append(search,headings,results);
  document.body.append(panel);
  let anchor,field,options=[],index=-1,query='',callback;
  function close(){
    if(!anchor)return;
    field.removeAttribute('aria-activedescendant');
    field.setAttribute('aria-expanded','false');
    panel.hidden=true;
    headings.replaceChildren();
    list.replaceChildren();
    anchor=field=callback=null;
    options=[];
  }
  function place(){
    if(!anchor)return;
    const rect=anchor.getBoundingClientRect(),screen=window.visualViewport;
    const top=screen?.offsetTop||0,height=screen?.height||window.innerHeight;
    const width=Math.min(Math.max(search.hidden?352:408,rect.width),document.documentElement.clientWidth-24);
    if(rect.bottom<top||rect.top>top+height||anchor.closest('[inert]'))return close();
    panel.style.width=width+'px';
    panel.style.left=Math.max(12,Math.min(rect.left,document.documentElement.clientWidth-width-12))+'px';
    const bottom=Math.min(top+height,actions?.getBoundingClientRect().top||Infinity);
    const labelTop=anchor.closest('.field-group')?.getBoundingClientRect().top??rect.top;
    const above=labelTop-top,below=bottom-rect.bottom;
    const up=below<(search.hidden?220:320)&&above>below;
    panel.style.maxHeight=Math.max(96,Math.min(344,(up?above:below)-12))+'px';
    headings.style.marginRight=(list.offsetWidth-list.clientWidth)+'px';
    const y=up?labelTop-panel.offsetHeight-5:rect.bottom+5;
    panel.style.top=Math.max(top+4,Math.min(y,bottom-panel.offsetHeight-4))+'px';
  }
  function highlight(n){
    index=n;
    for(const [i,item] of Array.from(list.children).entries())item.setAttribute('aria-selected',String(index===i));
    const active=list.children[index];
    if(!active)return field.removeAttribute('aria-activedescendant');
    field.setAttribute('aria-activedescendant',active.id);
    if(active.offsetTop<list.scrollTop)list.scrollTop=active.offsetTop;
    else if(active.offsetTop+active.offsetHeight>list.scrollTop+list.clientHeight)
      list.scrollTop=active.offsetTop+active.offsetHeight-list.clientHeight;
  }
  function choose(i){
    const item=options[i],target=anchor;
    if(!item)return;
    close();
    item.pick();
    if(target.tagName==='SELECT')target.focus({preventScroll:true});
  }
  function draw(){
    if(!anchor)return;
    const {rows,columns=[],scope,note,empty,switchOwner}=callback();
    const term=keyword(query);
    options=rows.filter(item=>!term||[item.label,item.meta,...(item.terms||[])].some(v=>keyword(v).includes(term)));
    headings.replaceChildren();
    headings.hidden=!columns.length;
    headings.classList.toggle('hp-summary',search.hidden);
    if(switchOwner){
      headings.setAttribute('role','tablist');
      headings.setAttribute('aria-label','HP 교체품 보유자');
      results.setAttribute('role','tabpanel');
    }else{
      headings.removeAttribute('role');
      headings.removeAttribute('aria-label');
      results.removeAttribute('role');
      results.removeAttribute('aria-labelledby');
    }
    panel.style.setProperty('--stock-columns',String(columns.length||1));
    if(columns.length&&!search.hidden)headings.append(node('span','','교환품'));
    for(const col of columns){
      const heading=node(switchOwner?'button':'div','inspection-stock-person');
      if(switchOwner){
        heading.type='button';
        heading.id='inspection-stock-'+col.owner;
        heading.setAttribute('role','tab');
        heading.setAttribute('aria-controls',results.id);
        heading.setAttribute('aria-selected',String(col.active));
        heading.tabIndex=col.active?0:-1;
        if(col.active)results.setAttribute('aria-labelledby',heading.id);
        heading.addEventListener('mousedown',e=>e.preventDefault());
        heading.addEventListener('click',()=>{
          switchOwner(col.owner);
          field.focus({preventScroll:true});
          draw();
        });
      }
      heading.append(node('span','',col.label),node('strong','',col.name));
      if(search.hidden)heading.append(node('b','',quantity(col.hp)));
      headings.append(heading);
    }
    message.textContent=[scope,note||(!options.length?empty:'')].filter(Boolean).join('\n');
    message.hidden=!message.textContent;
    list.replaceChildren(...options.map((item,i)=>{
      const row=node('div','inspection-stock-option');
      row.id=list.id+'-'+i;
      row.setAttribute('role','option');
      row.append(node('span','',item.label));
      if(item.counts){
        row.classList.add('part-counts');
        const description=[item.label];
        item.counts.forEach((qty,i)=>{
          row.append(node('span','stock-qty'+(qty>0?' available':''),quantity(qty)));
          description.push(columns[i].label+' '+columns[i].name+' '+(qty==null?'수량 미확인':quantity(qty)));
        });
        row.setAttribute('aria-label',description.join(', '));
      }else if(item.meta)row.append(node('small',item.available?'available':'',item.meta));
      row.addEventListener('mousedown',e=>e.preventDefault());
      row.addEventListener('click',()=>choose(i));
      return row;
    }));
    list.scrollTop=0;
    highlight(-1);
    place();
  }
  function keys(e){
    if(!anchor||e.isComposing)return;
    const active=headings.querySelector('[role=tab][aria-selected=true]');
    if(active&&headings.contains(e.target)){
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        const next=headings.querySelector('[aria-selected=false]');
        next.click();
        headings.querySelector('[aria-selected=true]').focus({preventScroll:true});
      }else if(e.key==='Escape'||e.key==='Tab'){
        field.focus({preventScroll:true});
        if(e.key==='Tab'&&!e.shiftKey){close();return;}
        if(e.key==='Escape')close();
      }else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if(e.target!==field)return;
    const n=options.length;
    if(e.key==='Escape'){
      const target=anchor;
      close();
      if(target.tagName==='SELECT')target.focus({preventScroll:true});
    }else if(n&&e.key==='ArrowDown')highlight((index+1)%n);
    else if(n&&e.key==='ArrowUp')highlight(index<=0?n-1:index-1);
    else if(n&&e.key==='Enter'&&(index>=0||field===search))choose(Math.max(0,index));
    else if(e.key==='Tab'&&active&&!e.shiftKey)active.focus({preventScroll:true});
    else if(e.key==='Tab'){close();return;}
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function open(target,render,initial=''){
    close();
    anchor=target;
    callback=render;
    search.hidden=target.tagName!=='SELECT';
    field=search.hidden?target:search;
    query=search.value=initial;
    field.setAttribute('role','combobox');
    field.setAttribute('aria-controls',list.id);
    field.setAttribute('aria-expanded','true');
    field.setAttribute('aria-autocomplete','list');
    panel.hidden=false;
    draw();
    if(field===search)field.focus({preventScroll:true});
  }
  document.addEventListener('keydown',keys,true);
  document.addEventListener('pointerdown',e=>{
    if(anchor&&anchor!==e.target&&!panel.contains(e.target))close();
  },true);
  document.addEventListener('focusin',e=>{
    if(anchor&&anchor!==e.target&&!panel.contains(e.target))close();
  });
  document.addEventListener('input',e=>{
    if(e.target===field){query=field.value;draw();}
  });
  document.addEventListener('scroll',e=>{if(anchor&&!panel.contains(e.target))place();},true);
  window.addEventListener('resize',place);
  window.visualViewport?.addEventListener('resize',place);
  window.visualViewport?.addEventListener('scroll',place);
  window.addEventListener('pagehide',close);
  return {open,draw,close,active:target=>anchor===target};
}

export function mountInspectionStock({request,task,editable,save,selectHp,api=window.BazWorkAPI,read=inventoryRequest}){
  if(!inventoryEnabled())return;
  const field=id=>document.getElementById(id);
  const [part,hpIn,uVer,hpOut,wVer,engineer,device,date]=['replacedPart','combined-hpIn','combined-uVer',
    'combined-hpOut','combined-wVer','csName','serialNo','inspectDate'].map(field);
  if(!part||part.tagName!=='SELECT'||!hpIn||!hpOut||!uVer||!wVer)return;
  const menu=suggestionList();
  const visitEngineer=()=>engineer.value.trim()||request.engineer||window.BazAuth.name();
  const identity=()=>JSON.stringify([task(),date.value,inspectionSn(device.value)]);
  const allowed=()=>inventoryEnabled()&&editable()&&!part.closest('[inert]');
  const noStock=()=>({parts:new Map(),serials:[]});
  const assignedName=(request.engineer||'').trim();
  let stock=noStock(),login,assigned,pending,loaded=0,notice='',epoch=0;
  let serialOwner='assigned';
  const comparing=()=>!!assignedName&&!assigned?.same;
  const selectedSerials=()=>comparing()&&serialOwner==='assigned'?(assigned?.serials||[]):stock.serials;
  let previous,looking=false,historyNote='',previewDate='',autoIn='',typedIn=false,autoOut,manualOut=false,manualInVersion=false;
  const isHp=()=>[keyword(hpName),'핸드피스'].includes(keyword(part.value))||stock.parts.get(part.value)?.itemId===hpItemId;
  function stockHeader(forSn=false){
    if(!login)return {note:notice};
    const columns=[{owner:'mine',label:'내 재고',name:login.name||login.engineer,hp:stock.serials.length}];
    if(comparing())columns.unshift({owner:'assigned',label:'CS 엔지니어',name:assignedName,hp:assigned?.serials.length});
    let switchOwner;
    if(forSn&&comparing()){
      for(const column of columns)column.active=column.owner===serialOwner;
      switchOwner=owner=>{serialOwner=owner;};
    }
    const visitor=visitEngineer(),notes=[];
    if(assignedName&&!assigned)notes.push('CS 엔지니어 재고를 확인할 수 없습니다.');
    if(visitor!==assignedName)notes.push('차감 기준 '+visitor+(assignedName?' · CS 엔지니어와 다릅니다.':''));
    if(forSn&&part.value&&!isHp())notes.push('HP는 차감되지 않습니다.');
    else if(forSn&&visitor===assignedName&&assigned&&!assigned.same&&selectedSerials().length)
      notes.push(serialOwner==='assigned'?'교체에 사용한 S/N을 선택하세요.':'방문자 보유 S/N만 자동 차감됩니다.');
    return {columns,scope:notes.join('\n'),switchOwner};
  }
  function reset(){
    ++epoch;
    menu.close();
    login=assigned=pending=previous=autoOut=null;
    looking=manualOut=manualInVersion=typedIn=false;
    autoIn=historyNote=previewDate=notice='';
    stock=noStock();
    loaded=0;
  }
  function applyIn(unit,explicit=false){
    if(!allowed())return;
    if(explicit){
      hpIn.value=unit.sn;
      typedIn=false;
      manualInVersion=false;
    }
    if(unit&&!part.value)selectHp(unit.name);
    if(!manualInVersion&&(explicit||!uVer.value||uVer.value===autoIn)){
      uVer.value=autoIn=unit?.version||unit?.variant?.version||'';
    }
    if(explicit||unit)save();
    if(unit&&isHp())loadPrevious();
  }
  function matchTyped(){
    const sn=inspectionSn(hpIn.value);
    const rows=selectedSerials().filter(s=>s.sn===sn);
    applyIn(rows.length===1?rows[0]:null);
  }
  function loadStock(){
    if(pending||Date.now()-loaded<30000)return;
    const version=epoch,key=identity();
    stock=noStock();
    login=assigned=null;
    notice='보유 재고 확인 중…';
    pending=read('cs.form',{inspectionRequestId:request.id,assignedEngineer:assignedName}).then(data=>{
      if(version!==epoch||key!==identity()||!allowed())return;
      // Never infer an assignment from other accounts present in an old form.
      login=data.me?.id&&data.people.find(person=>person.id===data.me.id);
      stock=login?inspectionChoices(data,login.id,{includeEmpty:true}):noStock();
      const other=data.assignedStock;
      if(login&&assignedName&&other?.engineer===assignedName){
        const parts=new Map(other.parts.map(p=>[p.name,p.qty]));
        assigned={same:other.same,parts,serials:other.serials||[]};
      }
      notice=login?'':'로그인 계정의 재고를 확인할 수 없습니다. 기존 항목으로 작성할 수 있습니다.';
      loaded=Date.now();
      if(typedIn&&hpIn.value&&!manualInVersion)matchTyped();
    }).catch(()=>{
      if(version!==epoch)return;
      login=assigned=null;
      stock=noStock();
      notice='재고 조회 지연 · 기존 목록과 직접 입력으로 작성할 수 있습니다.';
    }).finally(()=>{
      if(version===epoch){pending=null;menu.draw();}
    });
  }
  function applyOut(last){
    if(!allowed())return;
    hpOut.value=last.sn;
    wVer.value=last.version||'';
    autoOut=last;
    save();
  }
  function clearAutoOut(){
    if(autoOut&&hpOut.value===autoOut.sn&&wVer.value===(autoOut.version||'')){
      hpOut.value=wVer.value='';
    }
    autoOut=null;
  }
  async function loadPrevious(opening=false){
    if(!allowed()||looking||!device.value.trim()||!date.value)return;
    const version=epoch,key=identity();
    const current=()=>epoch===version&&key===identity()&&allowed();
    function suggest(){
      if(!previewDate&&previous&&isHp()&&!manualOut&&!hpOut.value&&!wVer.value&&current())applyOut(previous);
    }
    if(previous&&!(opening&&previewDate)){suggest();return;}
    previous=null;
    previewDate='';
    looking=true;
    historyNote='이 장비의 마지막 장착 이력 확인 중…';
    try{
      const response=await api.get('work_inventory_previous',{requestId:request.id,baseRevision:request.revision,
        deviceSn:device.value.trim(),date:date.value});
      if(!current())return;
      if(!response.success)throw new Error();
      previewDate=response.asOfDate&&response.asOfDate<date.value?response.asOfDate:'';
      previous=response.installations.find(last=>last.itemId===hpItemId&&last.sn);
      const basis=previewDate?previewDate+' 기준 장착 이력 · 방문 준비용':'';
      historyNote=[basis,previous?'':'장착 이력이 없습니다. 회수품을 직접 입력하세요.'].filter(Boolean).join('\n');
      suggest();
    }catch{
      if(current())historyNote='장착 이력 조회 지연 · 회수품을 직접 입력하세요.';
    }finally{
      if(version===epoch){looking=false;menu.draw();}
    }
  }
  function partRows(){
    const rows=new Map();
    const header=stockHeader();
    for(const [name,group] of stock.parts)if(group.qty>0)rows.set(name,{label:name});
    if(assigned)for(const name of assigned.parts.keys())rows.set(name,{label:name});
    for(const option of part.options)if(!option.disabled&&!rows.has(option.value))
      rows.set(option.value,{label:option.value||'선택 안 함',meta:''});
    for(const [name,row] of rows){
      const group=stock.parts.get(name);
      row.terms=group?.terms;
      if(header.columns&&group){
        row.counts=header.columns.map(col=>col.owner==='mine'?group.qty:
          assigned?(assigned.parts.get(name)??0):null);
      }
      row.pick=()=>{
        if(!allowed()||part.value===name)return;
        if(!Array.from(part.options).some(o=>o.value===name))part.add(new Option(name,name));
        part.value=name;
        part.dispatchEvent(new Event('change',{bubbles:true}));
      };
    }
    return {rows:[...rows.values()],...header,empty:'일치하는 교환품이 없습니다.'};
  }
  function openPart(e,first=''){
    if(!allowed()||part.disabled)return;
    e.preventDefault();
    if(menu.active(part))return;
    loadStock();
    menu.open(part,partRows,first);
  }
  part.addEventListener('mousedown',e=>{if(e.button===0)openPart(e);});
  part.addEventListener('click',openPart);
  part.addEventListener('keydown',e=>{
    if(['Enter',' ','ArrowDown','ArrowUp'].includes(e.key))openPart(e);
    else if(e.key.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey)openPart(e,e.key);
  });
  part.addEventListener('change',()=>{
    if(!allowed())return;
    if(isHp())loadPrevious();
    else clearAutoOut();
  });
  part.title='교환품 검색';
  hpIn.placeholder='보유 S/N 검색 또는 입력';
  hpOut.placeholder='이력 또는 직접 입력';
  for(const input of [hpIn,hpOut]){
    input.autocomplete='off';
    const open=()=>{
      if(!allowed()||input.readOnly||menu.active(input))return;
      if(input===hpIn){
        serialOwner='assigned';
        loadStock();
        menu.open(hpIn,()=>({
          rows:selectedSerials().map(unit=>({label:unit.sn,meta:unit.detail,available:true,pick:()=>applyIn(unit,true)})),
          ...stockHeader(true),empty:!assigned&&comparing()&&serialOwner==='assigned'?'S/N을 직접 입력할 수 있습니다.':
            selectedSerials().length?'일치하는 S/N이 없습니다. 직접 입력할 수 있습니다.':'보유한 HP가 없습니다.'
        }));
      }else{
        loadPrevious(true);
        menu.open(hpOut,()=>({
          rows:previous?[{label:previous.sn,meta:['최근 장착',previous.version,previous.date].filter(Boolean).join(' · '),
            available:true,pick:()=>applyOut(previous)}]:[],
          note:historyNote||(!device.value.trim()?'장비 S/N을 먼저 확인하세요.':''),
          empty:'다른 회수품은 직접 입력할 수 있습니다.'
        }));
      }
    };
    input.addEventListener('focus',open);
    input.addEventListener('click',open);
    input.addEventListener('keydown',e=>{if(e.key==='ArrowDown')open();});
  }
  hpIn.addEventListener('input',()=>{typedIn=true;manualInVersion=false;matchTyped();});
  uVer.addEventListener('input',()=>{manualInVersion=true;autoIn='';});
  hpOut.addEventListener('input',()=>{
    manualOut=true;
    if(autoOut&&wVer.value===(autoOut.version||''))wVer.value='';
    autoOut=null;
  });
  wVer.addEventListener('input',()=>{manualOut=true;autoOut=null;});
  for(const input of [date,device])input.addEventListener('input',()=>{
    clearAutoOut();
    reset();
  });
  window.addEventListener('pagehide',reset);
  return {reset,close:menu.close};
}
