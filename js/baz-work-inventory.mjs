import {replacementText} from '../cloudflare/cs-inventory/src/catalog.mjs';

function element(tag, value, props={}) {
  const node = Object.assign(document.createElement(tag),props);
  if (value !== null) node.textContent = value;
  return node;
}
function show(title) {
  if (!document.querySelector('[data-cs-inventory]')) {
    const style = element('link',null,{rel:'stylesheet',href:new URL('../css/baz-work-inventory.css',import.meta.url).href});
    style.dataset.csInventory='';document.head.append(style);
  }
  const dialog=element('dialog',null,{className:'cs-stock-dialog'});
  dialog.setAttribute('aria-label',title);
  const header=element('header'),close=element('button','닫기',{type:'button'});
  header.append(element('h2',title),close);dialog.append(header);
  close.onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
  return dialog;
}

export function chooseRegistration() {
  return new Promise(resolve=>{
    const dialog=show('처리 결과 등록');
    const choices=element('div',null,{className:'cs-stock-choices'});
    for(const [label,description,value] of [
      ['처리 결과 및 교체품 등록','재고 사용 내역을 함께 저장합니다.','direct'],
      ['기존 통합 작성 열기','점검 문서 및 PDF 작성 기능을 이용합니다.','existing']
    ]) {
      const button=element('button',null,{type:'button'});
      button.append(element('strong',label),element('small',description));
      button.onclick=()=>dialog.close(value);choices.append(button);
    }
    dialog.append(choices);
    dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true});
  });
}

function field(label, control) {
  const node=element('label');node.append(element('span',label),control);return node;
}
function input(value='',type='text',maxLength=100) {
  return element('input',null,{type,value,maxLength});
}
function picker(options, selected) {
  const select=element('select');
  for(const [value,label] of options)select.append(new Option(label,value));
  select.value=selected||'';return select;
}
const engineerName=person=>person.engineer||person.name;
const serialKey=value=>String(value||'').normalize('NFKC').trim().toUpperCase();
// A serial identifies its version. Quantity-only items still need a distinct
// choice per SKU. Never infer the version from another unit of the same item.
export function ownerStockChoices({items,variants,balances,serials},ownerId) {
  const products=new Map(items.filter(i=>i.active&&i.csEnabled).map(i=>[i.id,i]));
  const onHand=new Map(balances.filter(b=>b.locationId===ownerId&&b.qty>0).map(b=>[b.variantId,b.qty]));
  const units=new Map();
  for(const s of serials){
    if(s.locationId!==ownerId||s.status!=='AVAILABLE'||!s.sn||!onHand.has(s.variantId))continue;
    if(!units.has(s.variantId))units.set(s.variantId,[]);
    units.get(s.variantId).push(s.sn);
  }
  const groups=new Map(),byVariant=new Map();
  for(const v of variants){
    const item=products.get(v.itemId);
    if(!v.active||!item||!onHand.has(v.id))continue;
    const sns=units.get(v.id)||[];
    if(item.serial&&!sns.length)continue;
    const key=item.serial?JSON.stringify([item.id,v.condition]):JSON.stringify([v.id]);
    if(!groups.has(key)){
      const text=replacementText(item,item.serial?{...v,version:''}:v);
      groups.set(key,{key,item,text,qty:0,variant:item.serial?null:v,bySn:new Map()});
    }
    const group=groups.get(key);
    group.qty+=onHand.get(v.id);
    for(const sn of sns)group.bySn.set(serialKey(sn),v);
    byVariant.set(v.id,group);
  }
  return {groups,byVariant,onHand};
}

function serialField(label,control) {
  const wrap=field(label,control);
  if (!window.BarcodeDetector || !navigator.mediaDevices?.getUserMedia) return wrap;
  const scan=element('button','코드 스캔',{type:'button'});
  wrap.append(scan);
  scan.onclick=async()=>{
    const modal=show(label+' 스캔'),video=element('video',null,{muted:true,playsInline:true});
    const feedback=element('p','코드를 화면 중앙에 맞춰 주세요.');
    modal.append(video,feedback);
    let stream;
    const stop=()=>stream?.getTracks().forEach(track=>track.stop());
    const hide=()=>{if(document.hidden && modal.open)modal.close();};
    document.addEventListener('visibilitychange',hide);
    modal.addEventListener('close',()=>{
      stop();document.removeEventListener('visibilitychange',hide);
    },{once:true});
    try {
      const detector=new BarcodeDetector();
      stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
      if(!modal.open) return;
      video.srcObject=stream;
      await video.play();
      while(modal.open) {
        const code=(await detector.detect(video))[0]?.rawValue?.trim();
        if(!modal.open) break;
        if(code) {
          if(code.length>96 || /[\u0000-\u001f,]/.test(code)) throw new Error('invalid');
          if(control.tagName==='SELECT'){
            const option=Array.from(control.options).find(o=>o.value&&o.value===serialKey(code));
            if(!option){
              feedback.textContent='선택한 담당자와 교체품의 가용 SN이 아닙니다.';
              await new Promise(done=>setTimeout(done,350));
              continue;
            }
            control.value=option.value;
            control.dispatchEvent(new Event('change',{bubbles:true}));
          }else control.value=code;
          control.dispatchEvent(new Event('input',{bubbles:true}));
          modal.close();
          break;
        }
        await new Promise(done=>setTimeout(done,180));
      }
    } catch {
      feedback.textContent='카메라와 코드를 확인하거나 창을 닫고 직접 입력하세요.';
    } finally {stop();}
  };
  return wrap;
}

export async function editInventory({request,existing,today,save,admin,previousInstall}, client) {
  const {inventoryRequest,inventoryEnabled}=client || await import('./baz-inventory-api.mjs');
  if(!inventoryEnabled())return;
  const source=existing && {...existing.source,...existing.detailEdit};
  const linked=!!source&&source.origin!=='cs-direct';
  const old=existing?.inventory;
  const dialog=show(linked?'교체 명세 등록·정정':'처리 결과 및 교체품');
  const message=element('p','사용 가능한 재고를 확인하고 있습니다.',{role:'status'});
  dialog.append(message);
  let data;
  try {
    data=await inventoryRequest('cs.form',{recordId:source?.recordId||''});
    if(data.control?.writesPaused) throw new Error('관리자가 재고 입력을 일시 중지했습니다.');
  }
  catch(error) {
    message.textContent='재고 조회에 실패했습니다. '+error.message;
    if(existing)return;
    const panel=element('form',null,{className:'cs-stock-body'});
    const detail=element('textarea',null,{rows:4,maxLength:4000,required:true});
    const result=input('','text',500);
    result.required=true;
    const button=element('button','결과 저장 후 재고 확인 요청',{type:'submit'});
    panel.append(element('p','로그인한 본인의 오늘 처리 결과를 저장합니다. 자동 차감 없이 교체 명세 확인 대기로 등록됩니다. 담당자와 실제 품목을 재고 복구 후 확인하세요.'),
      field('처리 내용',detail),field('처리 결과',result),button);
    panel.onsubmit=async event=>{
      event.preventDefault();if(button.disabled)return;
      button.disabled=true;
      try{
        const reply=await save({requestId:request.id,baseRevision:request.revision,
          directResult:{date:today,detail:detail.value,result:result.value,engineer:client?.name||window.BazAuth.name(),inventoryDeferred:true}});
        if(!reply||reply.success)dialog.close();
        else message.textContent=reply.error;
      }catch(e){message.textContent=e.message;}
      finally{button.disabled=false;}
    };
    dialog.append(panel);return;
  }
  if(!dialog.open)return;
  message.remove();
  const {me,people,items,variants}=data;
  const canAssign=admin&&['admin','manager'].includes(me.role);
  const owners=[me,...(canAssign?people.filter(p=>p.id!==me.id):[])];
  const assigned=owners.filter(p=>engineerName(p)===(source?.engineer||request.engineer));
  const ownerId=old?.ownerId||(assigned.length===1?assigned[0].id:me.id);
  const owner=picker(owners.map(p=>[p.id,engineerName(p)]),ownerId);
  owner.disabled=!canAssign||linked;
  const form=element('form'),body=element('div',null,{className:'cs-stock-body'});
  const date=input(source?.date||today,'date');date.max=today;
  const detail=element('textarea',null,{rows:3,maxLength:4000,value:source?.detail||''});
  const outcome=input(source?.result||'','text',500);
  const memo=element('textarea',null,{rows:2,maxLength:2000,value:existing?.memo||''});
  const rows=element('div',null,{className:'cs-stock-rows'});
  const preview=element('div',null,{className:'cs-stock-preview',role:'status'});
  const error=element('p','',{className:'cs-stock-error',role:'alert'});
  const controls=[];
  const enabled=variants.filter(v=>v.active&&items.some(i=>i.id===v.itemId&&i.active&&i.csEnabled));
  const itemFor=v=>items.find(i=>i.id===v?.itemId);
  const title=v=>replacementText(itemFor(v),v).full;
  let stock=ownerStockChoices(data,owner.value);
  const available=variantId=>stock.onHand.get(variantId)||0;
  const activeEvent=data.events?.find(e=>e.source==='cs'&&e.recordId===source?.recordId);
  if(activeEvent?.revision===old?.revision && activeEvent?.correctionId && activeEvent.correctionId!==old?.correctionId){
    dialog.append(element('p','관리자 정정 내용이 동기화 중입니다. 잠시 후 CS 상세를 새로고침하고 다시 열어 주세요.'));
    return;
  }
  const statusLabel={APPLIED:'반영 완료',PENDING:'확인 대기',REVIEW:'관리자 확인 필요'};
  const info=element('p',request.hospitalName+' · '+(request.sn||'장비 S/N 미등록'));
  body.append(info);
  const devices=[...new Set(String(request.sn||'').normalize('NFKC').toUpperCase().split(/[,;\s/|、，]+/).filter(Boolean))];
  const device=picker([['','장비 선택'],...devices.map(sn=>[sn,sn])],devices.length===1?devices[0]:'');
  const isNew=!source?.recordId&&!old?.revision;
  if(isNew&&devices.length>1)body.append(field('교체 대상 장비 S/N',device));
  if(linked)body.append(element('p',[source.date,source.engineer,source.part].filter(Boolean).join(' · ')));
  else body.append(field('처리일',date),field('처리 내용',detail),field('처리 결과',outcome),field('보완 메모 (선택)',memo));
  body.append(field('실제 처리자 · 재고 보유자',owner));
  if(old?.reviewReason)body.append(element('p',old.reviewReason,{className:'cs-stock-error'}));
  if(activeEvent) {
    const count=activeEvent.appliedCount??activeEvent.lines.filter(l=>l.state==='APPLIED').length;
    const summary=element('div',null,{className:'cs-stock-preview'});
    summary.append(element('strong','최근 재고 반영 · '+(statusLabel[activeEvent.status]||activeEvent.status)+
      (activeEvent.lines.length?' ('+count+'/'+activeEvent.lines.length+'행)':'')));
    for(const line of activeEvent.lines){
      const v=variants.find(v=>v.id===line.variantId);
      summary.append(element('p',[v?title(v):'미등록 품목',line.sn,line.qty+'개',statusLabel[line.state||activeEvent.status],line.error].filter(Boolean).join(' · ')));
    }
    if(activeEvent.error)summary.append(element('p',activeEvent.error));
    body.append(summary);
  }
  const add=element('button','＋ 교체품 추가',{type:'button'});
  const notice=element('small','',{role:'status'});
  body.append(notice,rows,add,preview,error);
  function availability(){
    add.disabled=!stock.groups.size;
    notice.hidden=!add.disabled;
    notice.textContent=add.disabled?'선택한 담당자에게 사용 가능한 교체품이 없습니다.':'';
  }
  let lookupKey='',lookupState='',installations=new Map(),waiting=false;
  let lookupId=0;
  async function lookup(){
    if(!isNew||!previousInstall)return;
    const key=JSON.stringify([device.value,date.value]);
    if(lookupKey===key)return;
    lookupKey=key;
    const id=++lookupId;
    installations.clear();
    lookupState='';
    if(!device.value||!date.value||date.value>today)return;
    lookupState='loading';
    try{
      const result=await previousInstall({requestId:request.id,baseRevision:request.revision,deviceSn:device.value,date:date.value});
      if(!dialog.open||id!==lookupId)return;
      if(!result?.success||!Array.isArray(result.installations))throw new Error();
      installations=new Map(result.installations.map(x=>[x.itemId,x]));
      lookupState='ready';
    }catch{
      if(!dialog.open||id!==lookupId)return;
      lookupState='failed';
    }
    if(waiting){error.textContent='';waiting=false;}
    refreshOut();
  }
  function refreshOut(){
    if(!isNew||!previousInstall)return;
    const serialRows=controls.filter(c=>c.group()?.item?.serial&&c.group().item.returnable);
    if(!serialRows.length)return;
    lookup();
    const claimed=new Set(controls.flatMap(c=>[c.sn.value,c.manual()?serialKey(c.outSn.value):'']).filter(Boolean));
    for(const c of serialRows){
      const last=installations.get(c.group().item.id);
      const match=last&&!claimed.has(serialKey(last.sn))?last:null;
      let hint='일치하는 장착 이력이 없습니다. 탈거품이 있으면 직접 입력하세요.';
      if(!device.value)hint=devices.length?'장비를 선택하면 마지막 장착 이력을 조회합니다.':'장비 S/N이 없습니다. 탈거품을 직접 입력하세요.';
      else if(lookupState==='loading')hint='마지막 장착 이력 조회 중 · 직접 입력할 수도 있습니다.';
      else if(lookupState==='failed')hint='이력을 불러오지 못했습니다. 탈거품을 직접 입력하세요.';
      else if(last&&!match)hint='이미 선택한 SN입니다. 탈거품을 직접 확인하세요.';
      c.suggest(match,hint);
      if(c.outSn.value)claimed.add(serialKey(c.outSn.value));
    }
  }
  function update(){
    error.textContent='';
    const picked=new Set(controls.map(c=>c.sn.value).filter(Boolean));
    for(const line of controls)line.refresh(picked);
    refreshOut();
    preview.replaceChildren();
    const counts=new Map();
    for(const line of controls) {
      const v=line.variant();
      if(v)counts.set(v,(counts.get(v)||0)+Number(line.qty.value));
    }
    const missing=controls.some(c=>c.group()?.item?.serial&&!c.sn.value);
    if(missing)preview.append(element('p','장착 SN을 선택하면 해당 버전과 차감 수량이 표시됩니다.'));
    if(!counts.size&&!missing)preview.textContent=old?.lines?.length?'교체 내역 취소 요청 · 관리자 확인 후 정정됩니다.':'교체품 없음 · 재고 변동 없음';
    for(const [v,qty] of counts){
      const amount=available(v.id);
      const prior=activeEvent?.applied && activeEvent.applied.ownerId===owner.value?
        activeEvent.applied.lines.filter(l=>l.variantId===v.id).reduce((n,l)=>n+l.qty,0):0;
      const after=amount+prior-qty;
      const summary=element('p');
      summary.append(element('strong',title(v)),document.createTextNode('보유 '+amount+'개 · 요청 '+qty+'개 · '+
        (after<0?'수량 부족, 확인 필요':old?.revision?'수정 내역 확인 후 반영':'반영 예상 '+after+'개')));
      preview.append(summary);
    }
  }
  function addLine(oldLine={},optional=false) {
    if(controls.length>=30){error.textContent='한 번에 30행까지 입력할 수 있습니다.';return;}
    const box=element('fieldset'),remove=element('button','행 삭제',{type:'button'});
    const select=picker([]),choice=element('span',null,{className:'item-choice'}),caption=element('span');
    caption.setAttribute('aria-hidden','true');
    select.setAttribute('aria-label','보유 교체품');
    choice.append(select,caption);
    const qty=input(String(oldLine.qty||1),'number');qty.min='1';qty.max='100000';
    const sn=picker([]),outSn=input(oldLine.outSn,'text',96),outVersion=input(oldLine.outVersion||'','text',40);
    const inVersion=input('','text',40);
    inVersion.readOnly=true;
    inVersion.placeholder='SN 선택 시 자동 입력';
    const identifiers=element('div',null,{className:'cs-stock-sn'});
    identifiers.append(serialField('IN · 장착 SN',sn),field('IN 버전',inVersion),
      serialField('OUT · 탈거 SN',outSn),field('OUT 버전',outVersion));
    const outHint=element('small','',{className:'cs-stock-out-hint',role:'status'});
    identifiers.append(outHint);
    let manual=!!(oldLine.outSn||oldLine.outVersion),autoSn='',autoVersion='';
    const resetOut=()=>{
      manual=false;
      outSn.value=outVersion.value=autoSn=autoVersion='';
      outHint.textContent='';
    };
    function suggest(last,hint){
      if(manual){outHint.textContent='직접 입력 중 · 실물의 SN과 버전을 확인하세요.';return;}
      outSn.value=autoSn=last?.sn||'';
      outVersion.value=autoVersion=last?.version||'';
      outHint.textContent=last?last.date+' 장착 이력 · '+(autoVersion?'실물과 다르면 수정하세요.':'기록된 버전이 없습니다. 직접 입력하세요.'):hint;
    }
    outSn.oninput=()=>{
      if(!manual&&autoSn&&serialKey(outSn.value)!==serialKey(autoSn)&&outVersion.value===autoVersion)outVersion.value='';
      manual=true;
      refreshOut();
    };
    outVersion.oninput=()=>{manual=true;refreshOut();};
    const status=element('small');
    // A posted SN is no longer AVAILABLE. Keep it only on its original
    // history row, so editing notes does not lose an already posted line.
    const original=variants.find(v=>v.id===oldLine.variantId);
    const saved=original&&old?.ownerId===owner.value&&source?.recordId&&old.lines?.includes(oldLine);
    const savedSn=saved?serialKey(oldLine.sn):'';
    const prior=saved&&!stock.byVariant.has(original.id)?{
      key:'prior',item:itemFor(original),text:replacementText(itemFor(original),original),
      qty:0,variant:original,bySn:new Map()
    }:null;
    const first=stock.byVariant.get(oldLine.variantId)||prior;
    const group=()=>select.value==='prior'?prior:stock.groups.get(select.value);
    const variant=()=>{
      const g=group();
      if(!g?.item?.serial)return g?.variant;
      return g===first&&savedSn&&sn.value===savedSn?original:g.bySn.get(sn.value);
    };
    const placeholder=optional?'교체품 선택 (선택 사항)':'교체품 선택';
    select.append(new Option(placeholder,''));
    for(const g of stock.groups.values())select.append(new Option(g.text.full+' · 보유 '+g.qty+'개',g.key));
    if(prior)select.append(new Option('기존 명세 · '+prior.text.full,prior.key));
    select.value=first?.key||'';
    function refresh(picked){
      const g=group(),serial=!!g?.item?.serial;
      caption.textContent=g?.text.name||placeholder;
      if(g?.text.detail)caption.append(element('small',g.text.detail));
      identifiers.hidden=!serial;
      qty.disabled=!g;
      qty.readOnly=serial;
      if(serial)qty.value='1';
      const current=sn.value;
      const options=[];
      if(serial){
        if(g===first&&savedSn&&!g.bySn.has(savedSn))options.push(new Option(savedSn+' · 기존 명세',savedSn));
        for(const [code,v] of g.bySn){
          if(code!==current&&picked.has(code))continue;
          options.push(new Option(code+(v.version?' · '+v.version:''),code));
        }
      }
      sn.replaceChildren(new Option(options.length?'장착 SN 선택':'선택 가능한 SN 없음',''),...options);
      sn.value=options.some(o=>o.value===current)?current:'';
      sn.disabled=!options.length;
      const v=variant();
      inVersion.value=serial&&v?v.version||'미지정':'';
      status.textContent=!g?'':g===prior?'기존 명세 · 현재 가용 재고 없음':
        serial&&v?'선택 버전 보유 '+available(v.id)+'개':'보유 '+g.qty+'개';
    }
    const line={id:oldLine.id||crypto.randomUUID(),group,variant,qty,sn,outSn,outVersion,optional,refresh,
      suggest,resetOut,manual:()=>manual};
    controls.push(line);
    let previousItem=first?.item;
    select.onchange=()=>{
      const nextItem=group()?.item;
      sn.value='';qty.value='1';
      if(!nextItem?.serial||previousItem&&previousItem!==nextItem)resetOut();
      previousItem=nextItem;
      update();
    };
    sn.onchange=update;
    qty.oninput=update;
    remove.onclick=()=>{controls.splice(controls.indexOf(line),1);box.remove();update();};
    box.append(field('보유 교체품',choice),field('사용 수량',qty),status,remove,identifiers);
    rows.append(box);
    refresh(new Set());
    const initial=serialKey(oldLine.sn);
    if(initial&&(savedSn===initial||first?.bySn.get(initial)?.id===oldLine.variantId))sn.value=initial;
    update();
  }
  date.oninput=refreshOut;
  device.onchange=()=>{
    for(const line of controls)line.resetOut();
    refreshOut();
  };
  owner.onchange=()=>{
    stock=ownerStockChoices(data,owner.value);
    controls.length=0;
    rows.replaceChildren();
    availability();
    if(stock.groups.size)addLine({},!old?.lines?.length&&!linked);
    else update();
  };
  availability();
  add.onclick=()=>addLine();
  for(const row of old?.lines||[])addLine(row);
  if(!controls.length&&!old?.correctionId&&linked&&source.part&&!['없음','재체결','내부 세척','대체장비입고'].includes(source.part)){
    const matches=enabled.filter(v=>{
      const item=itemFor(v);
      return stock.byVariant.has(v.id)&&[item?.name,...(item?.aliases||[]),v.legacyName].includes(source.part)&&(!source.uVer||v.version===source.uVer);
    });
    const match=matches.find(v=>stock.byVariant.get(v.id).bySn.get(serialKey(source.hpIn))===v)||
      (matches.length===1?matches[0]:null);
    addLine({variantId:match?.id,sn:source.hpIn,outSn:source.hpOut,outVersion:source.wVer});
  }
  if(!controls.length&&!old?.revision&&!linked&&stock.groups.size)addLine({},true);
  update();
  const footer=element('footer'),submit=element('button',linked?'재고 명세 저장':'결과 등록',{type:'submit',className:'primary'});
  const complete=element('button','등록 후 완료',{type:'submit'});
  footer.append(submit);if(!linked)footer.append(complete);
  form.append(body,footer);dialog.append(form);
  let saving=false;
  form.onsubmit=async event=>{
    event.preventDefault();if(saving)return;
    error.textContent='';
    const person=owners.find(p=>p.id===owner.value);
    if(!person||linked&&source.engineer!==engineerName(person)){
      error.textContent='원본 처리자와 재고 보유자가 일치해야 합니다. 관리자에게 담당자 연결을 요청하세요.';return;
    }
    if(!linked&&(!date.value||!detail.value.trim()||!outcome.value.trim())){error.textContent='처리일과 처리 내용, 결과를 입력하세요.';return;}
    if(linked&&!controls.length&&!old?.lines?.length){error.textContent='교체한 품목을 선택하세요.';return;}
    if(isNew&&devices.length>1&&!device.value&&controls.some(c=>c.group()?.item?.serial)){
      error.textContent='교체 대상 장비 S/N을 선택하세요.';device.focus();return;
    }
    if(lookupState==='loading'&&controls.some(c=>c.group()?.item?.returnable&&c.group().item.serial&&!c.manual())){
      waiting=true;
      error.textContent='장착 이력 조회 후 탈거 SN을 확인하고 등록하세요.';return;
    }
    const lines=[],used=new Set();
    for (const line of controls) {
      if(!line.group()&&line.optional)continue;
      if(line.group()?.item?.serial&&!line.sn.value){error.textContent='보유 중인 장착 SN을 선택하세요.';return;}
      const v=line.variant(),item=itemFor(v);
      if(!v||!item||!enabled.includes(v)){error.textContent='교체품을 선택하세요.';return;}
      const value={id:line.id,variantId:v.id,qty:Number(line.qty.value)};
      if(item.serial) {
        if(used.has(line.sn.value)){error.textContent='이미 선택한 장착 SN입니다.';return;}
        used.add(line.sn.value);
        Object.assign(value,{sn:line.sn.value.trim(),outSn:line.outSn.value.trim(),inVersion:v.version||'',outVersion:line.outVersion.value.trim()});
      }
      lines.push(value);
    }
    if(old?.lines?.length&&!lines.length&&!confirm('교체 내역을 취소 요청할까요? 실물 반납 확인 후 관리자가 정정합니다.'))return;
    const payload={requestId:request.id,baseRevision:request.revision,recordId:source?.recordId||'',
      baseHistoryRevision:existing?.revision||0,inventory:{lines,ownerId:person.id,baseRevision:old?.revision||0,correctionId:old?.correctionId||''}};
    if(linked)payload.inventoryOnly=true;
    else Object.assign(payload,{complete:event.submitter===complete,memo:memo.value,
      directResult:{engineer:engineerName(person),date:date.value,detail:detail.value,result:outcome.value,
        ...(isNew&&devices.length>1&&device.value?{deviceSn:device.value}:{})}});
    saving=true;
    try{
      const result=await save(payload);
      if(!result||result.success)dialog.close();
      else error.textContent=result.error||'저장 결과를 확인하세요.';
    }catch(e){error.textContent=e.message;}
    finally{saving=false;}
  };
}
