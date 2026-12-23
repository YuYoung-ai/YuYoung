// Read-only transition analysis. Inputs contain counts per legacy inventory tab.
// Never generate receipts, identities, serial numbers or stock movements here.
export function cutoverSummary(catalog,source){
  const count=(v,key)=>{
    if(!Number.isSafeInteger(v)||v<0)throw new Error('수량을 확인하세요. '+key);
    return v;
  };
  const seen=new Set();
  const lookup=new Map(catalog.variants.map(v=>[v.sku,v]));
  const totals={received:0,issued:0,used:0,remaining:0,linked:0,review:0,pending:0};
  const rows=source.map(r=>{
    const {sku}=r;
    if(seen.has(sku))throw new Error('중복된 품목입니다.');
    seen.add(sku);
    const hp=sku==='HP-NEW'||sku==='HP-REPAIR';
    const v=hp?null:lookup.get(sku);
    const item=catalog.items.find(it=>it.id===(hp?'item-HP':v?.itemId));
    if(!item||(!hp&&!v))throw new Error('품목을 찾을 수 없습니다.');
    const received=count(r.received,'입고'),issued=count(r.issued,'지급'),used=count(r.used,'사용');
    const pending=count(r.pending,'반영 대기'),linked=count(r.linked,'연결 후보');
    if(linked>used)throw new Error('연결 후보 수가 사용 수량보다 큽니다.');
    const present=received+issued+used>0;
    const review=used-linked,remaining=issued-used;
    const problems=[];
    if(received<issued||remaining<0)problems.push('음수 잔량');
    if(!present)problems.push('수불 기록 없음');
    if(present&&(r.office!==received-issued||r.held!==remaining||r.open!==remaining))
      problems.push('집계 확인');
    if(r.invalid)problems.push('수량 확인');
    if(hp&&remaining)problems.push('버전·SN 확인');
    if(pending)problems.push('반영 대기');
    if(review)problems.push('이력 확인');
    const entry={sku,name:hp?item.name+(sku==='HP-NEW'?' · 신품':' · 수리품'):v.legacyName,
      received,issued,used,linked,review,remaining,pending,problems,present,
      office:present?received-issued:null};
    for(const key of Object.keys(totals))totals[key]+=entry[key];
    return entry;
  });
  return {totals,rows};
}
