import {check,clean} from './ledger.mjs';
import {beginReturn} from './events.mjs';
import {validateSheet,openingAllocation,planOwners,restrictOpeningCatalog} from './sheet-opening.mjs';

function handoverStock(c,p,reason) {
  const s=c.state, from=clean(p.from), to=clean(p.to);
  c.location(to);
  check(from && from!=='office' && from!==to,'인계 담당자와 받을 위치를 확인하세요.');
  check(!s.transfers.some(t=>t.status==='PENDING' && [t.from,t.to].includes(from)),
    '이동 중인 지급·반납을 먼저 수령 또는 취소하세요.');
  check(!s.stocktakes.some(t=>t.status==='PENDING' && t.locationId===from),'대기 중인 실사를 먼저 처리하세요.');
  const doc=c.id(), ownerId=to==='office'?c.actor.id:to;
  let qty=0,returns=0;
  const quantities=[];
  for(const b of s.balances.filter(b=>b.locationId===from && b.qty>0)){
    quantities.push({variantId:b.variantId,qty:b.qty});
    const {item}=c.product(b.variantId,true);
    const units=item.serial?s.serials.filter(x=>x.variantId===b.variantId && x.locationId===from && x.status==='AVAILABLE'):[null];
    check(!item.serial || units.length===b.qty,'인계 전 SN과 보유 수량을 대조하세요.');
    for(const unit of units){
      const l={variantId:b.variantId,qty:unit?1:b.qty,sn:unit?.sn||''};
      c.issue(doc,l,from,'TRANSFER_OUT',reason);
      c.add(doc,l,to,'TRANSFER_IN',reason,unit);
      qty+=l.qty;
    }
  }
  for(const r of s.returns){
    if(r.ownerId!==from || !['RETURN_PENDING','RECEIVED','REPAIRING'].includes(r.status))continue;
    check(ownerId!==from,'진행 중인 회수품을 맡을 다른 담당자를 선택하세요.');
    Object.assign(r,{ownerId,previousOwnerId:from,updatedAt:c.now,updatedBy:c.actor.id});
    c.log(doc,r,'repair',0,'HANDOVER',reason,r.recordId);
    returns++;
  }
  check(qty||returns,'인계할 보유품 또는 회수품이 없습니다.');
  return {from,to,ownerId,qty,returns,quantities};
}

function postOwners(c,p,source,reason){
  const entries=planOwners(source,p.units,c.state);
  check(Array.isArray(p.confirmed)&&p.confirmed.length===entries.length&&
    entries.every((e,i)=>p.confirmed[i]===e.ownerId),'계정 또는 배정 상태가 변경되었습니다. 파일을 다시 확인하세요.');
  const groups=new Map();
  for(const e of entries){
    if(!e.ownerId)continue;
    if(!groups.has(e.ownerId))groups.set(e.ownerId,[]);
    groups.get(e.ownerId).push(e);
  }
  check(groups.size>0,'새로 배정할 일치 항목이 없습니다.');
  for(const [locationId,rows] of groups){
    for(let i=0;i<rows.length;i+=60){
      const block=rows.slice(i,i+60);
      const lines=block.map(({key,unit,variantId})=>({id:key,variantId,qty:1,sn:unit.sn,inVersion:unit.version}));
      // Reuse the normal opening ledger, including its ceiling, SN and location checks.
      administer(c,'opening.batch',{reference:'SHEET-'+c.id(),locationId,reason,lines});
      c.state.batches.at(-1).sheetRows=block.map(r=>r.key);
    }
  }
}

export function administer(c,action,p) {
  if(!['handover','opening.sheet','opening.owners','opening.batch','return.import'].includes(action))return false;
  c.requireManager();
  const reason=clean(p.reason,300);
  check(reason,'실물 확인 사유를 입력하세요.');
  if(action==='handover'){
    c.handover=handoverStock(c,p,reason);
    return true;
  }
  const source=c.state.batches.find(b=>b.action==='opening.sheet')?.source;
  if(action==='opening.owners'&&source){
    check(JSON.stringify(validateSheet(p.source))===JSON.stringify(source),'등록된 시트 기준과 파일이 다릅니다.');
    postOwners(c,p,source,reason);
    return true;
  }
  if(action==='opening.sheet'||action==='opening.owners'){
    check(!source,'이미 시트 기준을 등록했습니다.');
    check(['balances','movements','serials','events','returns','batches','transfers','stocktakes'].every(k=>!c.state[k].length),
      '재고 이력이 있는 장부에는 시트 기준을 추가할 수 없습니다.');
    const sheet=validateSheet(p.source);
    restrictOpeningCatalog(c.state,sheet);
    c.state.batches.push({id:'opening.sheet',action:'opening.sheet',actorId:c.actor.id,at:c.now,reference:sheet.asOf,
      documentId:c.id(),qty:0,source:sheet});
    if(action==='opening.owners')postOwners(c,p,sheet,reason);
    return true;
  }
  const reference=clean(p.reference,80).toUpperCase(), key=action+'|'+reference;
  check(reference && !c.state.batches.some(b=>b.id===key),'이관 번호를 확인하세요. 이미 등록한 번호는 재사용할 수 없습니다.');
  const doc=c.id(), lines=c.lines(p.lines);
  const batch={id:key,reference,action,actorId:c.actor.id,at:c.now,documentId:doc,qty:0};
  const quantities=new Map();
  for(const l of lines)quantities.set(l.variantId,(quantities.get(l.variantId)||0)+l.qty);
  batch.quantities=Array.from(quantities,([variantId,qty])=>({variantId,qty}));
  if(action==='opening.batch'){
    c.location(p.locationId);
    batch.locationId=p.locationId;
    if(source)batch.allocation=openingAllocation(c,source,p.locationId,lines);
    for(const l of lines){
      check(!l.outSn,'기초 재고에는 탈거 SN을 지정할 수 없습니다.');
      c.add(doc,l,p.locationId,'OPENING',reason,null,reference);
      batch.qty+=l.qty;
    }
  }else{
    const hospitalName=clean(p.hospitalName,300), ownerId=clean(p.ownerId);
    check(hospitalName && c.person(ownerId),'회수처와 담당자를 확인하세요.');
    check(['RETURN_PENDING','RECEIVED','REPAIRING'].includes(p.status),'이관 상태를 확인하세요.');
    const due=clean(p.due,10);
    check(/^\d{4}-\d{2}-\d{2}$/.test(due) && Number.isFinite(Date.parse(due)) &&
      new Date(due).toISOString().slice(0,10)===due,'회수·수리 기한을 확인하세요.');
    batch.locationId=ownerId;
    for(const l of lines){
      const {item,v}=c.product(l.variantId);
      check(item.returnable && !l.outSn,'회수 대상 품목과 회수 SN을 확인하세요.');
      const known=l.sn && c.serial(l.sn);
      check(!known || known.variantId===v.id,'기존 SN의 세부 품목이 다릅니다.');
      const r=beginReturn(c,{...l,outSn:l.sn,outVersion:v.version},
        {recordId:'opening-'+reference,requestId:'',hospitalName,ownerId},doc);
      Object.assign(r,{source:'opening',status:p.status,reason,updatedBy:c.actor.id,
        dueAt:new Date(due+'T23:59:59.999+09:00').toISOString()});
      if(l.sn)c.serial(l.sn).status=p.status;
      if(p.status!=='RETURN_PENDING')c.log(doc,r,'repair',0,p.status,reason,r.recordId);
      batch.qty+=l.qty;
    }
  }
  c.state.batches.push(batch);
  return true;
}
