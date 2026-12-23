// The one-time sheet import is a ceiling for verified opening entries.
// It has no stock effect until locations, versions and serials are confirmed.
import {initialCatalog} from './catalog.mjs';
import {check} from './ledger.mjs';

export function sheetGroup(v){
  return v.itemId==='item-HP'?'HP-'+v.condition:v.sku;
}
const original=initialCatalog();
const originalSku=new Map(original.variants.map(v=>[v.sku,v]));
const groups=new Set(original.variants.map(sheetGroup));
const qty=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
const fields=(row,keys)=>row&&typeof row==='object'&&!Array.isArray(row)&&
  Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const keys=['sku','office','held','received','issued','used','repair'];
export function validateSheet(source){
  const selected=source?.format==='cs-stock-sheet-v2';
  check(fields(source,['format','asOf','repairDate','rows',...(selected?['skus']:[])])&&(selected||source.format==='cs-stock-sheet-v1'),
    '재고 기준 파일 형식을 확인하세요.');
  const {format,asOf,repairDate,rows}=source;
  check(typeof asOf==='string'&&Number.isFinite(Date.parse(asOf))&&new Date(asOf).toISOString()===asOf,
    '원본 수정 시각을 확인하세요.');
  check(repairDate===null||(typeof repairDate==='string'&&/^\d{4}-\d\d-\d\d$/.test(repairDate)&&
    Number.isFinite(Date.parse(repairDate))&&new Date(repairDate).toISOString().slice(0,10)===repairDate),
    '리페어 기준일을 확인하세요.');
  if(selected)check(Array.isArray(source.skus)&&source.skus.length>0&&source.skus.length<=originalSku.size&&
    new Set(source.skus).size===source.skus.length&&source.skus.every(sku=>originalSku.has(sku)),
    '보유 품목과 버전 목록을 확인하세요.');
  const missing=new Set(selected?source.skus.map(sku=>sheetGroup(originalSku.get(sku))):groups);
  check(Array.isArray(rows)&&rows.length===missing.size,'시트의 품목 수를 확인하세요.');
  for(const row of rows){
    check(fields(row,keys)&&missing.delete(row.sku),'품목 코드, 중복 또는 허용되지 않은 열을 확인하세요.');
    const {office,held,received,issued,used,repair,sku}=row;
    if(selected)check(qty(office)&&qty(held)&&office+held>0&&office===received-issued&&held===issued-used,
      '보유 수량이 일치하는 품목만 등록할 수 있습니다.');
    check([received,issued,used].every(qty)&&
      ((office===null&&held===null)||(qty(office)&&qty(held)))&&
      (repair===null||(['HP-NEW','HP-REPAIR'].includes(sku)&&qty(repair)&&repairDate)),
      '시트의 수량과 리페어 기준일을 확인하세요.');
  }
  return {format,asOf,repairDate,rows,...(selected?{skus:source.skus}:{})};
}
// Apply once on a new ledger. Later depletion must keep its safety policy.
export function restrictOpeningCatalog(state,sheet){
  if(!sheet.skus)return;
  const included=new Set(sheet.skus);
  for(const v of state.variants){
    if(included.has(v.sku)||!v.active||v.id!==originalSku.get(v.sku)?.id)continue;
    check(!state.policies.some(p=>p.variantId===v.id)&&
      !state.orders.some(o=>o.lines?.some(l=>l.variantId===v.id)),
      '제외할 품목에 안전재고 또는 발주 설정이 있습니다. '+v.sku);
    v.active=false;
    v.openingDeferred=true;
  }
}
export function sheetStatus(sheet,batches){
  const entries=new Map(sheet.rows.map(r=>[r.sku,{...r,bookedOffice:0,bookedHeld:0,
    ready:r.office!==null&&r.office===r.received-r.issued&&r.held===r.issued-r.used}]));
  for(const batch of batches){
    if(batch.action!=='opening.batch')continue;
    for(const {sku,qty} of batch.allocation||[]){
      const r=entries.get(sku);
      if(r)r[batch.locationId==='office'?'bookedOffice':'bookedHeld']+=qty;
    }
  }
  return entries;
}
export function openingAllocation(c,source,location,lines){
  const entries=sheetStatus(source,c.state.batches), amounts=new Map();
  for(const line of lines){
    const sku=sheetGroup(c.product(line.variantId).v);
    const row=entries.get(sku);
    if(source.skus)check(source.skus.includes(c.product(line.variantId).v.sku),'시트 기준에 포함된 버전만 기초 등록할 수 있습니다.');
    check(row?.ready,'시트에 집계가 없거나 수량 대조가 필요한 품목입니다. '+sku);
    const total=(amounts.get(sku)||0)+line.qty;
    const available=location==='office'?row.office-row.bookedOffice:row.held-row.bookedHeld;
    check(total<=available,'시트의 해당 위치 기초 잔량을 초과합니다. '+sku+' · 남은 수량 '+available);
    amounts.set(sku,total);
  }
  return [...amounts].map(([sku,qty])=>({sku,qty}));
}

// One unit per original issue row. Never infer an owner from a partial name,
// or identify an HP solely by its condition when a version is missing.
const normalized=value=>typeof value==='string'?value.normalize('NFKC').trim():'';
export function planOwners(source,units,state){
  check(Array.isArray(units)&&units.length>0&&units.length<=300,'담당자별 출고 행을 확인하세요.');
  const status=sheetStatus(source,state.batches||[]);
  const counts=new Map(), keys=new Set(), sns=new Set(), booked=new Set();
  for(const batch of state.batches||[]){
    if(batch.action==='opening.batch')for(const key of batch.sheetRows||[])booked.add(key);
  }
  const entries=units.map(unit=>{
    check(fields(unit,['owner','sku','version','sn','row']),'허용되지 않은 출고 열입니다.');
    const {owner,sku,version,sn,row}=unit;
    const v=originalSku.get(sku);
    check(v&&version===v.version&&(!source.skus||source.skus.includes(sku)),'시트 품목 코드와 버전을 확인하세요.');
    const group=sheetGroup(v), hp=v.itemId==='item-HP', key=group+'#'+row;
    check(Number.isInteger(row)&&row>=(hp?12:10)&&row<=1000000&&!keys.has(key),'중복되거나 잘못된 시트 행입니다.');
    keys.add(key);
    check(owner===normalized(owner)&&owner.length>0&&owner.length<=100&&!/[\u0000-\u001f]/u.test(owner),'출고 담당자 이름을 확인하세요.');
    check(typeof sn==='string'&&(hp?/^[A-Z0-9][A-Z0-9._-]{2,95}$/.test(sn)&&!sns.has(sn):sn===''),
      '누락·중복 또는 잘못된 출고 SN을 확인하세요.');
    if(sn)sns.add(sn);
    const baseline=status.get(group);
    const n=(counts.get(group)||0)+1;
    check(baseline?.ready&&n<=baseline.held,'시트 담당자 보유 수량을 확인하세요. '+group);
    counts.set(group,n);
    const people=state.people.filter(p=>normalized(p.engineer||p.name)===owner);
    const variant=state.variants.find(x=>x.id===v.id&&x.itemId===v.itemId&&x.sku===sku&&
      x.condition===v.condition&&x.version===version&&x.active);
    const active=variant&&state.items.some(x=>x.id===variant.itemId&&x.active&&x.serial===hp);
    const reason=booked.has(key)?'등록 완료':!active?'품목 또는 버전 확인':
      people.length>1?'동명이인':!people.length||!people[0].id||people[0].id==='office'?'계정 미연결':'';
    return {unit,key,group,variantId:v.id,reason,ownerId:reason?'':people[0].id};
  });
  // A manual opening can have consumed part of a group without a source row.
  // Do not arbitrarily choose which of the remaining units overlaps that opening.
  const pending=new Map();
  for(const e of entries)if(!booked.has(e.key))pending.set(e.group,(pending.get(e.group)||0)+1);
  for(const e of entries){
    const row=status.get(e.group);
    if(!e.reason&&pending.get(e.group)>row.held-row.bookedHeld){
      e.reason='기등록 수량 대조';
      e.ownerId='';
    }
  }
  return entries;
}
export function readOpeningFile(file,state){
  if(file?.format!=='cs-stock-owners-v1')return {source:validateSheet(file),entries:[]};
  check(fields(file,['format','source','units']),'이관 파일의 열을 확인하세요.');
  const source=validateSheet(file.source);
  return {source,entries:planOwners(source,file.units,state)};
}
