import {inventoryEnabled,inventoryRequest} from './baz-inventory-api.mjs';
import {hpItemId,inspectionChoices,inspectionSn} from '../cloudflare/cs-inventory/src/inspection-parts.mjs';

const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
};
const keyword=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s'’.-]/gu,'');
const hpName="Handpiece Ass'y";

// One transient list for the three existing controls. The original select and
// all four HP inputs remain the sole source for drafts, sheet fields and PDFs.
function suggestionList(){
  const panel=node('div','inspection-stock'),search=node('input','inspection-stock-search');
  const actions=document.getElementById('generateBtn')?.closest('.bottom-bar');
  const list=node('div','inspection-stock-list'),message=node('div','inspection-stock-note');
  panel.hidden=true;
  search.type='text';
  search.autocomplete='off';
  search.placeholder='교환품명 또는 코드 검색';
  search.setAttribute('aria-label','교환품 검색');
  list.setAttribute('role','listbox');
  list.id='inspection-stock-options';
  message.setAttribute('role','status');
  panel.append(search,message,list);
  document.body.append(panel);
  let anchor,field,options=[],index=-1,query='',callback;
  function close(){
    if(!anchor)return;
    field.removeAttribute('aria-activedescendant');
    field.setAttribute('aria-expanded','false');
    panel.hidden=true;
    list.replaceChildren();
    anchor=field=callback=null;
    options=[];
  }
  function place(){
    if(!anchor)return;
    const rect=anchor.getBoundingClientRect(),screen=window.visualViewport;
    const top=screen?.offsetTop||0,height=screen?.height||window.innerHeight;
    const width=Math.min(Math.max(330,rect.width),document.documentElement.clientWidth-24);
    if(rect.bottom<top||rect.top>top+height||anchor.closest('[inert]'))return close();
    panel.style.width=width+'px';
    panel.style.left=Math.max(12,Math.min(rect.left,document.documentElement.clientWidth-width-12))+'px';
    const bottom=Math.min(top+height,actions?.getBoundingClientRect().top||Infinity);
    const labelTop=anchor.closest('.field-group')?.getBoundingClientRect().top??rect.top;
    const above=labelTop-top,below=bottom-rect.bottom;
    const up=below<(search.hidden?220:320)&&above>below;
    panel.style.maxHeight=Math.max(96,Math.min(312,(up?above:below)-12))+'px';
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
    const {rows,scope,note,empty}=callback();
    const term=keyword(query);
    options=rows.filter(item=>!term||[item.label,item.meta,...(item.terms||[])].some(v=>keyword(v).includes(term)));
    message.textContent=[scope,note||(!options.length?empty:'')].filter(Boolean).join('\n');
    message.hidden=!message.textContent;
    list.replaceChildren(...options.map((item,i)=>{
      const row=node('div','inspection-stock-option');
      row.id=list.id+'-'+i;
      row.setAttribute('role','option');
      row.append(node('span','',item.label));
      if(item.meta)row.append(node('small',item.available?'available':'',item.meta));
      row.addEventListener('mousedown',e=>e.preventDefault());
      row.addEventListener('click',()=>choose(i));
      return row;
    }));
    list.scrollTop=0;
    highlight(-1);
    place();
  }
  function keys(e){
    if(!anchor||e.target!==field||e.isComposing)return;
    const n=options.length;
    if(e.key==='Escape'){
      const target=anchor;
      close();
      if(target.tagName==='SELECT')target.focus({preventScroll:true});
    }else if(n&&e.key==='ArrowDown')highlight((index+1)%n);
    else if(n&&e.key==='ArrowUp')highlight(index<=0?n-1:index-1);
    else if(n&&e.key==='Enter'&&(index>=0||field===search))choose(Math.max(0,index));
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
  let stock=noStock(),login,pending,loaded=0,notice='',epoch=0;
  let previous,looking=false,historyNote='',autoIn='',typedIn=false,autoOut,manualOut=false,manualInVersion=false;
  const isHp=()=>[keyword(hpName),'핸드피스'].includes(keyword(part.value))||stock.parts.get(part.value)?.itemId===hpItemId;
  function stockScope(forSn=false){
    if(!login)return '';
    const visitor=visitEngineer();
    const different=visitor!==(login.engineer||login.name);
    const label='내 재고 '+(login.name||login.engineer);
    const scope=different?label+' · 차감 기준 '+visitor:label;
    if(forSn&&part.value&&!isHp())return scope+'\nHP는 차감되지 않습니다.';
    if(forSn&&different)return scope+'\n방문자 보유 S/N만 자동 차감됩니다.';
    return scope;
  }
  function reset(){
    ++epoch;
    menu.close();
    login=pending=previous=autoOut=null;
    looking=manualOut=manualInVersion=typedIn=false;
    autoIn=historyNote=notice='';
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
      uVer.value=autoIn=unit?.variant.version||'';
    }
    if(explicit||unit)save();
    if(unit&&isHp())loadPrevious();
  }
  function matchTyped(){
    const sn=inspectionSn(hpIn.value);
    const rows=stock.serials.filter(s=>s.sn===sn);
    applyIn(rows.length===1?rows[0]:null);
  }
  function loadStock(){
    if(pending||Date.now()-loaded<30000)return;
    const version=epoch,key=identity();
    stock=noStock();
    login=null;
    notice='보유 재고 확인 중…';
    pending=read('cs.form',{}).then(data=>{
      if(version!==epoch||key!==identity()||!allowed())return;
      // A manager can see multiple owners in cs.form. Search only the authenticated
      // account's stock. The published CS engineer still determines consumption.
      login=data.me?.id&&data.people.find(person=>person.id===data.me.id);
      stock=login?inspectionChoices(data,login.id):noStock();
      notice=!login?'로그인 계정의 재고를 확인할 수 없습니다. 기존 항목으로 작성할 수 있습니다.':
        !stock.parts.size?'보유 재고가 없습니다.':'';
      loaded=Date.now();
      if(typedIn&&hpIn.value&&!manualInVersion)matchTyped();
    }).catch(()=>{
      if(version!==epoch)return;
      login=null;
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
  async function loadPrevious(){
    if(!allowed()||looking||!device.value.trim()||!date.value)return;
    const version=epoch,key=identity();
    const current=()=>epoch===version&&key===identity()&&allowed();
    function suggest(){
      if(previous&&isHp()&&!manualOut&&!hpOut.value&&!wVer.value&&current())applyOut(previous);
    }
    if(previous){suggest();return;}
    looking=true;
    historyNote='이 장비의 마지막 장착 이력 확인 중…';
    try{
      const response=await api.get('work_inventory_previous',{requestId:request.id,baseRevision:request.revision,
        deviceSn:device.value.trim(),date:date.value});
      if(!current())return;
      if(!response.success)throw new Error();
      previous=response.installations.find(last=>last.itemId===hpItemId&&last.sn);
      historyNote=previous?'':'장착 이력이 없습니다. 회수품을 직접 입력하세요.';
      suggest();
    }catch{
      if(current())historyNote='장착 이력 조회 지연 · 회수품을 직접 입력하세요.';
    }finally{
      if(version===epoch){looking=false;menu.draw();}
    }
  }
  function partRows(){
    const rows=new Map();
    for(const group of stock.parts.values())rows.set(group.name,{label:group.name,meta:'보유 '+group.qty+'개',terms:group.terms,available:true});
    for(const option of part.options)if(!option.disabled&&!rows.has(option.value))
      rows.set(option.value,{label:option.value||'선택 안 함',meta:''});
    for(const [name,row] of rows)row.pick=()=>{
      if(!allowed()||part.value===name)return;
      if(!Array.from(part.options).some(o=>o.value===name))part.add(new Option(name,name));
      part.value=name;
      part.dispatchEvent(new Event('change',{bubbles:true}));
    };
    return {rows:[...rows.values()],scope:stockScope(),note:notice,empty:'일치하는 교환품이 없습니다.'};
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
  hpIn.placeholder='내 보유 S/N 검색';
  hpOut.placeholder='이력 또는 직접 입력';
  for(const input of [hpIn,hpOut]){
    input.autocomplete='off';
    const open=()=>{
      if(!allowed()||input.readOnly||menu.active(input))return;
      if(input===hpIn){
        loadStock();
        menu.open(hpIn,()=>({
          rows:stock.serials.map(unit=>({label:unit.sn,meta:unit.detail,available:true,pick:()=>applyIn(unit,true)})),
          scope:stockScope(true),note:notice,empty:'일치하는 보유 S/N이 없습니다. 직접 입력할 수 있습니다.'
        }));
      }else{
        loadPrevious();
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
