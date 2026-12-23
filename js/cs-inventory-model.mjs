// Display-only projections. Balances and permissions are always determined by the API.
import {replacementText} from '../cloudflare/cs-inventory/src/catalog.mjs';
// A quantity is additive only within one condition and version of an item.
export function variantTotals(lines){
  const byVariant=new Map();
  for(const {variantId,locationId,qty} of lines){
    if(!byVariant.has(variantId))byVariant.set(variantId,{variantId,total:0,locations:new Map()});
    const row=byVariant.get(variantId);
    row.total+=qty;
    row.locations.set(locationId,(row.locations.get(locationId)||0)+qty);
  }
  return [...byVariant.values()];
}

// Keep one row per SKU. A search or owner selection narrows the visible
// rows, never the per-SKU total. Staff snapshots can cover only self + office.
export function holdingGroups(data,m){
  const team=data.me.role!=='staff';
  const visible=id=>team||id==='office'||id===data.me.id;
  const active=id=>id==='office'||m.people.has(id);
  const lines=data.balances.filter(b=>visible(b.locationId));
  const present=new Set(lines.map(b=>b.locationId));
  const locations=m.locations.filter(([id])=>visible(id)&&(id==='office'||present.has(id)||!team))
    .map(([id,name])=>[id,id==='office'?'사무실':name]);
  const groups=new Map(variantTotals(lines.filter(b=>active(b.locationId))).map(g=>
    [g.variantId,{...g,sns:new Map()}]));
  const held=[];
  for(const b of lines){
    if(!active(b.locationId)){if(b.qty)held.push(b);continue;}
  }
  for(const unit of data.units||data.serials){
    const g=groups.get(unit.variantId),loc=unit.locationId;
    if(!g||unit.status!=='AVAILABLE'||!visible(loc)||!active(loc))continue;
    if(!g.sns.has(loc))g.sns.set(loc,[]);
    g.sns.get(loc).push(unit.sn);
  }
  const ordered=[];
  for(const v of data.variants){
    const g=groups.get(v.id);
    if(!g)continue;
    const item=m.itemOf(v.id);
    Object.assign(g,replacementText(item,v));
    g.search=[g.full,v.sku,item?.code,...(item?.aliases||[])].join(' ').toLowerCase();
    ordered.push(g);
  }
  return {locations,held,ordered};
}

export const conditions = { STANDARD:'일반', NEW:'신품', REPAIR:'Repair' };
export const roles = { admin:'시스템 관리자', manager:'재고 관리자', lead:'팀장', staff:'CS 담당자' };
export const labels = {
  AVAILABLE:'사용 가능', IN_TRANSIT:'이동 중', INSTALLED:'장착', RETURN_PENDING:'회수 예정',
  RECEIVED:'수령 완료', REPAIRING:'수리 중', SCRAPPED:'폐기', LOST:'분실', OVERDUE:'기한 초과',
  LOW:'부족', EMPTY:'소진', NORMAL:'정상', NONE:'미설정', OPEN:'열림', RESOLVED:'해결',
  PENDING:'대기', APPROVED:'승인', PARTIAL:'부분 입고', REJECTED:'반려', CANCELLED:'취소',
  APPLIED:'반영 완료', REVIEW:'확인 필요', OPENING:'기초 재고', RECEIPT:'신규 입고',
  TRANSFER:'이동', TRANSFER_OUT:'이동 출고', TRANSFER_IN:'이동 입고', CANCEL_TRANSFER:'이동 취소',
  USE:'사용', CS_USE:'CS 사용', REVERSAL:'정정', ADJUST:'조정', ORDER_RECEIPT:'발주 입고',
  STOCKTAKE:'실사', RETURN:'회수', REPAIR:'수리', REPAIR_IN:'수리 입고',
  TRANSFER_CANCEL:'이동 취소', RETURN_IN:'회수품 정상 입고', RETURN_CANCEL:'회수 취소',
  SN_REPLACED:'SN 변경', REPLACED:'교체됨', PURCHASE:'발주 입고', HANDOVER:'담당자 인계'
};
export const label = value => labels[value] || value || '—';
export const statusClass = status => {
  if (['EMPTY','OVERDUE','LOST','REVIEW','SCRAPPED','REJECTED'].includes(status)) return 'bad';
  if (['LOW','PENDING','IN_TRANSIT','RETURN_PENDING','PARTIAL','REPAIRING'].includes(status)) return 'low';
  if (['AVAILABLE','APPLIED','RESOLVED','RECEIVED','NORMAL','APPROVED'].includes(status)) return 'good';
  return '';
};
export const splitLines = raw => String(raw || '').split(/[\n,]+/).map(s=>s.trim()).filter(Boolean);
export function csv(rows) {
  const quoted = value => {
    const text = String(value ?? '');
    const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@\-]/u.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g,'""') + '"';
  };
  return '\ufeff' + rows.map(row=>row.map(quoted).join(',')).join('\r\n');
}
export function model(data) {
  const {me} = data;
  const manage = ['manager','admin'].includes(me.role);
  const people = new Map([[me.id,me], ...data.people.map(person=>[person.id,person])]);
  const locations = [['office','CS 사무실'], ...Array.from(people.values(),p=>[p.id,p.name])];
  const where = id => ({office:'CS 사무실',total:'전체 보유',transit:'이동 중',system:'자동 반영',return:'회수 대기',repair:'검수·수리'}[id] || people.get(id)?.name || id || '—');
  const items = new Map(data.items.map(item=>[item.id,item]));
  const variants = new Map(data.variants.map(v=>[v.id,v]));
  const itemOf = id => items.get(variants.get(id)?.itemId);
  const name = id => {
    const variant = variants.get(id);
    if (!variant) return id || '—';
    return replacementText(itemOf(id),variant).full;
  };
  const variantOptions = data.variants.filter(v=>v.active && items.get(v.itemId)?.active)
    .map(v=>[v.id, name(v.id)+'  ('+v.sku+')']);
  const balances = new Map();
  const incoming = new Map();
  const key = (v,loc) => JSON.stringify([v,loc]);
  for (const b of data.balances) {
    balances.set(key(b.variantId,b.locationId),b.qty);
    const total = key(b.variantId,b.locationId==='office'||people.has(b.locationId)?'total':'held');
    balances.set(total,(balances.get(total)||0)+b.qty);
  }
  for (const order of data.orders) {
    if (!['APPROVED','PARTIAL'].includes(order.status)) continue;
    for (const line of order.lines) {
      const id = line.variantId;
      incoming.set(id, (incoming.get(id)||0)+Math.max(0,line.qty-(line.received||0)));
    }
  }
  const policies = new Map(data.policies.map(p=>[key(p.variantId,p.locationId),p]));
  const qty = (id,loc='office') => balances.get(key(id,loc)) || 0;
  function stock(id,loc='office') {
    const amount = qty(id,loc);
    const policy = policies.get(key(id,loc));
    const due = ['office','total'].includes(loc) ? incoming.get(id)||0 : 0;
    const status = !amount ? 'EMPTY' : !policy ? 'NONE' : amount <= policy.safety ? 'LOW' : 'NORMAL';
    const shortage = status==='LOW' || status==='EMPTY';
    const recommended = policy && shortage ? Math.max(0,policy.target-amount-due) : 0;
    return {amount,policy,due,status,shortage,recommended};
  }
  const serialsAt = (id,loc) => (data.units||data.serials).filter(s=>s.status==='AVAILABLE' && s.variantId===id && s.locationId===loc).map(s=>s.sn);
  return {manage, people, locations, where, items, variants, itemOf, name, variantOptions, qty, stock, serialsAt};
}
