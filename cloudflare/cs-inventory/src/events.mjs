import { check, clean, context } from './ledger.mjs';
import { hpItemId, inspectionOwner, matchInspectionPart } from './inspection-parts.mjs';

export function beginReturn(c, line, event, doc) {
  const {state,product,serial,log,id,now} = c;
  const { item } = product(line.variantId);
  if (!item.returnable) return;
  const sn = line.outSn;
  if (item.serial && !sn) return; // A new installation need not have a removed unit.
  let variantId = line.variantId;
  const previous = sn && serial(sn);
  if (previous) {
    const known = product(previous.variantId,true);
    check(known.item.id === item.id && previous.status === 'INSTALLED', '탈거 SN의 현재 상태 또는 품목을 확인하세요.');
    check(!line.outVersion || known.v.version === line.outVersion,'탈거 SN의 등록 버전과 다릅니다.');
    variantId = previous.variantId;
  } else if (sn) {
    // No condition is inferred for an unknown removed unit. Keep its stated version on the return.
    const matches = state.variants.filter(x => x.itemId === item.id && x.version === line.outVersion);
    if (matches.length === 1) variantId = matches[0].id;
  }
  const start=event.businessDate?Date.parse(event.businessDate+'T23:59:59.999+09:00'):Date.parse(now);
  const r = {id:id(),recordId:event.recordId,requestId:event.requestId,hospitalName:event.hospitalName,
    ownerId:event.ownerId,documentId:doc,lineId:line.id,
    sn,qty:line.qty,variantId,outVersion:line.outVersion,unverified:!!sn && !previous,
    previous:previous ? {...previous} : null,status:'RETURN_PENDING',at:now,
    businessDate:event.businessDate,dueAt:new Date(start + (state.settings[0]?.returnDays ?? 7)*86400000).toISOString()};
  if (sn) {
    const unit = previous || {id:id(),sn,variantId,locationId:''};
    if (!previous) state.serials.push(unit);
    Object.assign(unit,{status:r.status,lastDocumentId:doc,updatedAt:now});
  }
  state.returns.push(r);
  log(doc,r,'return',0,'RETURN_PENDING','',r.recordId);
  return r;
}

function reverse(c,e,old,reason) {
  const doc = c.id();
  for (const r of c.state.returns.filter(r => r.documentId === old.documentId && r.status !== 'CANCELLED')) {
    check(r.status === 'RETURN_PENDING','이미 회수 처리되었습니다. 후속 실물 이력을 먼저 확인하세요.');
    if (r.sn) {
      const unit = c.serial(r.sn);
      check(unit?.lastDocumentId === old.documentId, '이미 변경된 탈거 SN입니다.');
      if (r.previous) Object.assign(unit,r.previous);
      else c.state.serials.splice(c.state.serials.indexOf(unit),1);
    }
    Object.assign(r,{status:'CANCELLED',updatedAt:c.now,updatedBy:c.actor.id});
    c.log(doc,r,'return',0,'RETURN_CANCEL',reason,e.recordId);
  }
  const s = old.sn && c.serial(old.sn);
  check(!old.sn || (s?.status === 'INSTALLED' && s.lastDocumentId === old.documentId),'이미 후속 이동이 발생한 장착 SN입니다.');
  c.add(doc,old,e.applied.ownerId,'REVERSAL',reason,s,e.recordId);
  if(old.businessDate) c.state.movements.at(-1).businessDate=old.businessDate;
}

function same(a,b) {
  return a.variantId === b.variantId && a.qty === b.qty && (!b.inVersion || a.inVersion === b.inVersion) &&
    ['sn','outSn','outVersion'].every(k=>clean(a[k]).toUpperCase()===clean(b[k]).toUpperCase());
}

// Give each row its own working set. IN and OUT belong to the same unit of work.
// Persist successful rows and rejection reasons in one fenced D1 batch.
function applyRows(c,e,reason,mode) {
  const prior = e.applied?.lines || [];
  const keep = new Set(), ids = new Set();
  const rows = e.lines.map((row,index)=>{
    const lineId = clean(row.id || 'line-'+index,160);
    check(!ids.has(lineId),'교체 행 ID 중복입니다.'); ids.add(lineId);
    const saved = e.applied?.ownerId === e.ownerId && prior.find(l=>l.id===lineId && same(l,row) &&
      (!l.businessDate || l.businessDate===e.businessDate));
    if (saved) {keep.add(saved);return saved;}
    return {id:lineId,variantId:clean(row.variantId,160),qty:row.qty,
      sn:clean(row.sn),outSn:clean(row.outSn),inVersion:clean(row.inVersion),outVersion:clean(row.outVersion)};
  });
  if (mode==='correct') {
    for (const old of prior) if (!keep.has(old)) reverse(c,e,old,reason);
  } else check(prior.every(l=>keep.has(l)),'기존 반영분은 관리자 정정이 필요합니다.');
  const done = rows.filter(l=>keep.has(l));
  const used = new Set(done.flatMap(l=>[l.sn,l.outSn]).filter(Boolean));
  e.lines = rows.map(l=>{
    if (keep.has(l)) return l;
    try {
      check(c.person(e.ownerId),'담당자 계정을 확인하세요.');
      const [line] = c.lines([l]);
      check(!used.has(line.sn) && !used.has(line.outSn),'다른 행에 이미 반영된 SN입니다.');
      check(c.product(line.variantId).item.csEnabled,'CS 사용 대상 품목을 확인하세요.');
      const s=c.state;
      const trial={...s,balances:s.balances.map(b=>({...b})),serials:s.serials.map(x=>({...x})),
        movements:[],returns:[]};
      const tx=context(trial,c.actor,c.now,c.id);
      const documentId = c.id();
      tx.issue(documentId,line,e.ownerId,'USE',reason,e.recordId);
      if(e.businessDate) trial.movements.at(-1).businessDate=e.businessDate;
      beginReturn(tx,line,e,documentId);
      s.balances=trial.balances; s.serials=trial.serials;
      s.movements.push(...trial.movements); s.returns.push(...trial.returns);
      if (line.sn) used.add(line.sn);
      if (line.outSn) used.add(line.outSn);
      const applied = {...line,documentId,state:'APPLIED',appliedAt:c.now,businessDate:e.businessDate};
      done.push(applied);
      return applied;
    } catch (err) {
      if (!(err instanceof Error) || !/[가-힣]/.test(err.message)) throw err;
      return {...l,state:'PENDING',error:clean(err.message,240)};
    }
  });
  const failures = e.lines.filter(l=>l.state==='PENDING');
  // An invalid correction must never remove a previously valid posting on its own.
  if (mode==='correct' && failures.length && keep.size<prior.length)
    throw new Error('기존 반영분 정정 실패 · '+failures[0].error);
  e.applied=done.length?{ownerId:e.ownerId,lines:done}:null;
  e.appliedCount=done.length;
  e.updatedAt=c.now;
  e.status=failures.length?'PENDING':'APPLIED';
  e.error=failures.length?done.length+'건 반영 · '+failures.length+'건 확인 필요 · '+failures[0].error:'';
}

// Only the signed inspection dispatcher supplies an assignment on a new event.
// Recheck the directory and the exact exchange line before applyRows performs
// the normal availability check and debit in the same D1 transaction.
function assignedExchange(c,p,e,who) {
  if(!e.requestId || !e.businessDate || e.revision!==1 || e.lines.length!==1 ||
      !['staff','lead'].includes(who?.role) || inspectionOwner(c.state.people,p.engineer)?.id!==e.ownerId)
    return false;
  const [line]=e.lines;
  if(line.id!=='exchange' || line.qty!==1)return false;
  if(p.assignedPart){
    if(p.assignedHpOwnerId || p.assignedPart.ownerId!==e.ownerId || typeof p.assignedPart.name!=='string' ||
        line.sn || line.outSn || line.inVersion || line.outVersion)return false;
    const resolved=matchInspectionPart(c.state,e.ownerId,{part:p.assignedPart.name});
    return resolved.lines[0]?.variantId===line.variantId;
  }
  if(p.assignedHpOwnerId!==e.ownerId || !line.sn)return false;
  const unit=c.serial(line.sn);
  return unit?.locationId===e.ownerId && unit.status==='AVAILABLE' && unit.variantId===line.variantId &&
    c.state.variants.some(v=>v.id===line.variantId && v.itemId===hpItemId && !v.openingDeferred);
}

export function consumption(c,action,p) {
  const {state,actor,now,id,requireManager} = c;
  if (action === 'use' || action === 'cs.event') {
    const internal = action === 'cs.event';
    check(!internal || actor.role === 'system','서버 연동 전용 작업입니다.');
    const recordId = clean(p.recordId,160);
    check(recordId && Array.isArray(p.lines) && p.lines.length<=60,'처리결과 ID와 교체품을 확인하세요.');
    const source = internal?'cs':'manual';
    const existing = state.events.find(x=>x.recordId===recordId && x.source===source);
    const ownerId = clean(p.ownerId);
    const revision = internal?p.revision:1;
    check(Number.isSafeInteger(revision) && revision>=1,'재고 변경 순서가 잘못되었습니다.');
    if (!internal) {
      check(!existing,'이미 사용 처리된 기록입니다.'); c.canMove(ownerId);
    } else if (existing && revision <= existing.revision) return true;
    const e = existing || {id:id(),recordId,source,at:now};
    if (!existing) state.events.push(e);
    const lines = p.lines.map(l=>({
      id:clean(l.id),variantId:clean(l.variantId),qty:l.qty,sn:clean(l.sn),outSn:clean(l.outSn),
      inVersion:clean(l.inVersion),outVersion:clean(l.outVersion)
    }));
    const prevRevision = e.revision || 0;
    const requestId = internal ? clean(p.requestId) : '';
    // Only the CS server supplies the hospital. Retries reuse its recorded value.
    const hospitalName = internal
      ? clean(p.hospitalName ?? (e.requestId === requestId ? e.hospitalName : ''),300)
      : '';
    // A corrected pending row can be re-evaluated without touching posted rows.
    // Changed ownership, removed postings and re-links still require explicit approval.
    const resume = existing && e.status==='PENDING' && e.requestId===requestId && (!p.businessDate || !e.businessDate || p.businessDate===e.businessDate) &&
      e.ownerId===ownerId && (e.applied?.lines||[]).every(old=>lines.some(l=>l.id===old.id && same(old,l)));
    const day=internal?clean(p.businessDate||e.businessDate||'',10):'';
    check(!day || (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0,10)===day),'처리일을 확인하세요.');
    delete e.pendingCorrection;
    delete e.correctionId;
    Object.assign(e,{revision,ownerId,lines,requestId,hospitalName,businessDate:day,actorId:internal?clean(p.actorId):actor.id,updatedAt:now});
    if (!internal) {
      check(lines.length>0,'사용 품목을 입력하세요.');
      applyRows(c,e,clean(p.reason,300),'initial');
    }
    else {
      const who = c.person(e.actorId), owner = c.person(ownerId);
      const match = owner && (!p.engineer || (owner.engineer || owner.name) === p.engineer);
      const permitted=who && (who.id===ownerId || ['manager','admin'].includes(who.role) ||
        (!existing && assignedExchange(c,p,e,who)));
      if (p.reviewReason || (existing && !resume) || revision!==prevRevision+1 || !lines.length || !match ||
          !permitted) {
        e.status='REVIEW';
        e.lines = (lines.length?lines:e.applied?.lines || []).map(l=>{
          const saved=e.applied?.ownerId===ownerId && e.applied?.lines.find(x=>x.id===l.id && same(x,l));
          return saved || {...l,state:'REVIEW'};
        });
        e.appliedCount=e.lines.filter(l=>l.state==='APPLIED').length;
        e.error=clean(p.reviewReason || '원본 정정·재연결 또는 담당자 확인이 필요합니다.',240);
      } else applyRows(c,e,'CS 처리결과','initial');
    }
  } else if (['retryEvent','resolveEvent'].includes(action)) {
    requireManager();
    const e = state.events.find(x=>x.id===p.id);
    check(e,'처리결과를 찾을 수 없습니다.');
    if (action==='retryEvent') {
      check(e.status==='PENDING','관리자 확인이 필요한 기록입니다.');
      applyRows(c,e,'CS 확인 대기 재시도','retry');
    } else {
      const reason = clean(p.reason,300);
      check(reason && Array.isArray(p.lines),'실물 확인 후 정정 사유와 교체품을 입력하세요.');
      e.ownerId=clean(p.ownerId || e.ownerId); e.lines=p.lines;
      check(p.lines.length<=(e.source==='cs'?30:60),'교체 명세의 최대 행 수를 확인하세요.');
      applyRows(c,e,reason,'correct');
      e.resolvedBy=actor.id; e.resolution=reason;
      if(e.source==='cs'){
        const corrected=e.lines.map(l=>{
          const value={id:clean(l.id,120),variantId:clean(l.variantId,120),qty:l.qty};
          check(value.id && value.variantId && Number.isSafeInteger(l.qty) && l.qty>0 && l.qty<=100000,'CS 수량 또는 행을 확인하세요.');
          for(const field of ['sn','outSn','inVersion','outVersion']){
            if(field==='inVersion'&&!l.sn)continue;
            const text=clean(l[field],field.includes('Version')?40:96);
            if(text)value[field]=text;
          }
          return value;
        });
        check(new TextEncoder().encode(JSON.stringify(corrected)).length<=30000,'정정 명세가 너무 큽니다.');
        e.correctionId=id();
        e.pendingCorrection={recordId:e.recordId,requestId:e.requestId,revision:e.revision,ownerId:e.ownerId,
          correctionId:e.correctionId,lines:corrected};
      }
    }
  } else return false;
  return true;
}
