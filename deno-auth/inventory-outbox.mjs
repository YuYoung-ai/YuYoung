import {inspectionOwner,stockPart,matchInspectionPart,isInspectionHp} from '../cloudflare/cs-inventory/src/inspection-parts.mjs';

// CS owns these records. Do not put part details or delivery receipts in the
// legacy Sheets mirror. The D1 consumer must deduplicate opId on every attempt.
const key = (...parts) => ['cs-inventory-v1', ...parts];
const manifest = id => key('manifest', id);
const queued = (at, id, revision) => key('queued', at, id, revision);
const deferred = (id,revision) => key('waiting',id,revision);
async function enqueue(kv,tx,payload) {
  // Only the oldest outstanding revision is eligible. Later changes cannot
  // starve retries or overtake a failed delivery.
  const {recordId,revision}=payload;
  const ack=await kv.get(key('delivered',recordId));
  const target=(ack.value||0)===revision-1 ? queued(0,recordId,revision) : deferred(recordId,revision);
  tx.check(ack).set(target,{payload,attempts:0,createdAt:Date.now()});
}
const clean = (v, max = 128) => {
  if (typeof v !== 'string' || v.length > max || /[\x00-\x1f\x7f]/.test(v))
    throw new Error('재고 항목의 길이와 형식을 확인하세요.');
  return v.trim();
};
function id(v) {
  const value = clean(v, 120);
  if (!value) throw new Error('재고 식별자를 확인하세요.');
  return value;
}

function normalize(input, who, old) {
  const actorId = id(who.uid);
  const ownerId = id(input?.ownerId);
  if (who.level < 3 && (ownerId !== actorId || old?.ownerId && old.ownerId !== actorId))
    throw new Error('타인 재고의 사용·정정은 권한이 필요합니다.');
  if (input.baseRevision !== (old?.revision || 0))
    throw new Error('재고 명세가 변경되었습니다. 최신 내용을 다시 불러오세요.');
  if ((input.correctionId||'') !== (old?.correctionId||''))
    throw new Error('관리자 정정이 반영되었습니다. 처리 결과를 다시 열어 주세요.');
  if (!Array.isArray(input.lines) || input.lines.length > 30)
    throw new Error('교체 명세는 한 번에 30행까지 입력하세요.');
  const ids = new Set();
  const lines = input.lines.map(row => {
    const value = {id:id(row?.id),variantId:id(row?.variantId),qty:row.qty};
    if (ids.has(value.id) || !Number.isSafeInteger(value.qty) || value.qty < 1 || value.qty > 100000)
      throw new Error('교체 명세의 행과 수량을 확인하세요.');
    ids.add(value.id);
    for (const field of ['sn','outSn','inVersion','outVersion']) {
      const text = clean(row[field] ?? '', field.includes('Version') ? 40 : 96);
      if (text) value[field] = text;
    }
    // D1 validates individual serial and stock mismatches, so one conflicting
    // SN cannot prevent an unrelated valid line from being recorded.
    return value;
  });
  if (new TextEncoder().encode(JSON.stringify(lines)).length > 30000)
    throw new Error('교체 명세가 너무 큽니다.');
  return {actorId,ownerId,lines};
}

export async function inventoryInfo(kv, recordId) {
  return (await inventoryDetails(kv,[recordId])).get(recordId) || null;
}

// Both Deno KV and the production D1 adapter support at most ten keys per call.
export async function inventoryReadMany(kv,keys) {
  const rows=[];
  for(let i=0;i<keys.length;i+=10){
    const page=keys.slice(i,i+10);
    rows.push(...(typeof kv.getMany==='function'?await kv.getMany(page):await Promise.all(page.map(k=>kv.get(k)))));
  }
  return rows;
}
export async function inventoryDetails(kv,recordIds) {
  const ids=[...new Set(recordIds)];
  const found=(await inventoryReadMany(kv,ids.map(manifest))).filter(entry=>entry.value);
  const acknowledged=await inventoryReadMany(kv,found.map(entry=>key('delivered',entry.key[2])));
  return new Map(found.map(({key:k,value:state},i)=>[k[2],{
    revision:state.revision,ownerId:state.ownerId,lines:state.lines,correctionId:state.correctionId,
    reviewReason:state.reviewReason,queued:(acknowledged[i].value||0)<state.revision,
    ...(state.reviewHp&&state.ownerId?{reviewHp:state.reviewHp}:{}),
    ...(state.awaitingPublication?{awaitingPublication:true}:{})
  }]));
}

export async function attachInventoryDetails(kv,history,who) {
  const results=history.filter(h=>h.kind==='result'&&h.source?.recordId);
  try {
    const records=await inventoryDetails(kv,results.map(h=>h.source.recordId));
    for(const h of results){
      const info=records.get(h.source.recordId);
      if(info)h.inventory=who&&(who.level>=3||who.uid===info.ownerId||!info.ownerId)?info:{restricted:true};
    }
  } catch {
    // A secondary read failure must not break the CS history or allow a blind edit.
    for(const h of results)h.inventory={restricted:true,unavailable:true};
  }
}

// The CS revision orders user edits. A separate D1 sequence orders corrections
// within that revision. An older response may never replace either newer edit.
export async function syncCorrection(kv,fix) {
  const entry=await kv.get(manifest(fix.recordId)), old=entry.value;
  if(!old || old.revision<fix.revision) return false;
  if(old.revision>fix.revision || old.requestId!==fix.requestId ||
    (old.correctionSequence||0)>=fix.sequence) return true;
  const next={...old,ownerId:fix.ownerId,lines:fix.lines,reviewReason:'',
    correctionId:fix.correctionId,correctionSequence:fix.sequence};
  delete next.reviewHp;
  return (await kv.atomic().check(entry).set(entry.key,next).commit()).ok;
}

/** Add inventory intent to the caller's atomic CS write. No external I/O. */
export async function stageInventory(kv, tx, options, event, who, input) {
  if (options.inventoryEnabled !== true) {
    if (input !== undefined) throw new Error('재고 기능이 비활성 상태입니다.');
    return;
  }
  const {history,request,before} = event;
  if (!history && (event.kind === 'delete' || request?.status === '취소' && before?.status !== '취소')) {
    // Deleting an administrative record is not evidence of an actual return.
    // Record a durable request-level notice, expanded outside the CS transaction.
    tx.set(key('cancel',event.id),{requestId:request.id,actorId:who.uid || '',id:event.id});
    return;
  }
  if (history?.kind !== 'result' || !history.source?.recordId || history.source.origin === 'flow') return;
  const source = {...history.source,...history.detailEdit};
  const recordId = clean(history.source.recordId,160);
  const publication=who?.inspectionPublication;
  const issued=!before&&source.origin!=='cs-direct'&&input===undefined&&
    publication?.recordId===recordId&&publication.requestId===request.id;
  if(issued&&!stockPart(source.part))return;
  const entry = await kv.get(manifest(recordId)), old = entry.value;
  if(old?.awaitingPublication){
    if(input!==undefined)throw new Error('시트 기록과 PDF 발행 확인 후 재고 명세를 정정하세요.');
    return;
  }
  const previous = before?.source && {...before.source,...before.detailEdit};
  const direct=source.origin==='cs-direct';
  const changed = previous && (direct?['date']:['engineer','part','hpIn','hpOut','uVer','wVer','date']).some(k => (previous[k] || '') !== (source[k] || ''));
  const day=String(source.date||'').slice(0,10);
  const businessDate=/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10)===day?day:'';
  const cutoff=Date.parse(options.inventorySince);
  const predates=Number.isFinite(cutoff) && (Date.parse(source.createdAt)<cutoff ||
    (businessDate && businessDate<new Date(cutoff+32400000).toISOString().slice(0,10)));
  // The existing CS transaction only records intent. No inventory request,
  // catalog validation or retry runs on the sheet/PDF publication path.
  if(issued&&!old){
    const state={recordId,requestId:request.id,revision:1,ownerId:'',lines:[],businessDate,
      engineer:source.engineer||'',hospitalName:request.hospitalName,awaitingPublication:true};
    const payload={...state,actorId:publication.actorId,opId:event.id};
    const inspection={...publication,historyId:history.id,part:source.part,deviceSn:source.sn,
      assignedEngineer:request.engineer||'',
      review:predates||!businessDate||publication.actorId!==who.uid};
    tx.check(entry).set(entry.key,state).set(key('request',request.id,recordId),1)
      .set(queued(0,recordId,1),{payload,inspection,attempts:0,createdAt:Date.now()});
    return;
  }
  let normalized;
  let reason = '';
  if (source.origin==='cs-direct' && source.inventoryDeferred===true && !old && input===undefined) {
    reason='재고 조회 장애 · 교체 명세 추가 확인 필요';
    normalized={ownerId:id(who.uid),lines:[]};
  } else if (input !== undefined) {
    const control=await kv.get(key('control'));
    tx.check(control);
    if(control.value?.writesPaused && (input?.lines?.length || old?.lines?.length))
      throw new Error('재고 입력이 일시 중지되었습니다. CS 결과는 재고 확인 대기로 등록하세요.');
    normalized = normalize(input, who, old);
    if (old && !old.reviewReason && old.ownerId === normalized.ownerId &&
        old.requestId === request.id && JSON.stringify(old.lines) === JSON.stringify(normalized.lines) && !changed) return;
    if (!normalized.lines.length) {
      if (!old?.lines.length && !old?.reviewReason) return;
      reason = '교체 내역 취소 요청 · 실물 반납 확인 필요';
    } else if(predates || !businessDate) reason='전환 이전 또는 처리일 미확인 · 기초 재고 반영 여부 확인 필요';
  } else {
    const postCutover = Date.parse(source.createdAt) >= Date.parse(options.inventorySince);
    if (!old && (!postCutover || !source.part || ['없음','재체결','내부 세척','대체장비입고'].includes(source.part))) return;
    if (old && old.requestId === request.id && !changed) return;
    reason = !old ? '기존 양식 교체품 · 품목 및 실제 처리자 확인 필요' :
      old.requestId !== request.id ? '접수 재연결 · 기존 사용 내역 확인 필요' : '원본 교체품 또는 처리자 변경 · 확인 필요';
  }
  const revision = (old?.revision || 0) + 1;
  const hospitalName = String(request.hospitalName ?? '').normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0,300);
  const state = {recordId,requestId:request.id,hospitalName,revision,businessDate,ownerId:normalized?.ownerId || old?.ownerId || '',
    lines:normalized?.lines.length ? normalized.lines : old?.lines || [],reviewReason:reason,
    engineer:clean(source.engineer || '', 160)};
  const payload = {...state,lines:reason && !normalized?.lines.length ? [] : state.lines,actorId:who.uid || '',opId:event.id};
  return enqueue(kv,tx.check(entry).set(entry.key,state)
    .set(key('request',request.id,recordId),revision),payload);
}

async function expandCancel(kv, entry) {
  const item = entry.value;
  for await (const reference of kv.list({prefix:key('request',item.requestId)})) {
    const recordId = reference.key.at(-1), current = await kv.get(manifest(recordId)), old = current.value;
    if (!old || old.requestId !== item.requestId || old.lastCancel === item.id) continue;
    if(old.awaitingPublication){
      const marked=await kv.atomic().check(entry,current).set(current.key,{...old,lastCancel:item.id}).commit();
      if(!marked.ok)return;
      continue;
    }
    const revision = old.revision + 1;
    const reviewReason = '접수 삭제 또는 취소 · 실물 반납 확인 필요';
    const payload = {requestId:item.requestId,hospitalName:old.hospitalName,recordId,ownerId:old.ownerId,actorId:item.actorId,
      engineer:old.engineer,revision,reviewReason,lines:[],opId:crypto.randomUUID()};
    const tx = kv.atomic().check(entry,current).set(current.key,{...old,revision,reviewReason,lastCancel:item.id});
    await enqueue(kv,tx,payload);
    const result = await tx.commit();
    if (!result.ok) return;
  }
  await kv.atomic().check(entry).delete(entry.key).commit();
}

export async function inventoryControl(kv){
  const raw=(await kv.get?.(key('control')))?.value;
  return {writesPaused:!!raw?.writesPaused,deliveryPaused:!!raw?.deliveryPaused,
    version:raw?.version||0,changedAt:raw?.changedAt||0};
}

const HOLD=Number.MAX_SAFE_INTEGER;
// Operational counters only. Never persist identifiers, request bodies or errors.
const healthKinds=['save','previous','form','delivery'];
const kstDay=at=>new Date(at+32400000).toISOString().slice(0,10);
export async function recordInventoryHealth(kv,kind,total,failed,now=Date.now()){
  if(!healthKinds.includes(kind)||!Number.isSafeInteger(total)||total<=0||
     !Number.isSafeInteger(failed)||failed<0||failed>total)return;
  try{
    const day=kstDay(now),expiry={expireIn:8*86400000};
    // Distribute bursts across a bounded set of daily buckets. A failed
    // compare-and-set never committed, so a separate delta is safe on contention.
    const shards=crypto.getRandomValues(new Uint8Array(2));
    for(const shard of shards){
      const bucket=key('health',day,kind,String(shard%16));
      const row=await kv.get(bucket);
      const value={total:(row.value?.total||0)+total,failed:(row.value?.failed||0)+failed};
      if((await kv.atomic().check(row).set(bucket,value,expiry).commit()).ok)return;
    }
    await kv.set(key('health',day,kind,crypto.randomUUID()),{total,failed},expiry);
  }catch{
    // An unknown commit outcome must not be retried as a fresh delta.
    console.warn('재고 운영 집계 일부 누락');
    try{await kv.set(key('health',kstDay(now),'incomplete',kind),true,{expireIn:8*86400000});}catch{}
  }
}
export async function inventoryHealth(kv,now=Date.now()){
  const start=kstDay(now-6*86400000),end=kstDay(now);
  const metrics=Object.fromEntries(healthKinds.map(k=>[k,{total:0,failed:0}]));
  for await(const row of kv.list({prefix:key('health')})){
    if(row.key[2]<start||row.key[2]>end)continue;
    const kind=row.key[3];
    if(kind==='incomplete'&&healthKinds.includes(row.key[4]))metrics[row.key[4]].incomplete=true;
    if(!healthKinds.includes(kind))continue;
    metrics[kind].total+=row.value.total;
    metrics[kind].failed+=row.value.failed;
  }
  // Keep the scheduled heartbeat denominator separate from actual CS requests.
  const job=(await kv.get(key('lastJob'))).value;
  const jobs=metrics.jobs={total:0,failed:0};
  for(const day of job?.days||[]){
    if(day.date<start||day.date>end)continue;
    jobs.total+=day.total;
    jobs.failed+=day.failed;
  }
  if(job?.at&&now-job.at>180000)jobs.incomplete=true;
  for(const m of Object.values(metrics)){
    m.rate=m.total?100*m.failed/m.total:null;
    m.state=m.incomplete?'incomplete':m.failed*100>m.total?'over':m.total<100?'insufficient':'within';
  }
  return {start,end,target:1,metrics};
}
export async function queueStatus(kv) {
  const report={control:await inventoryControl(kv),waiting:0,failed:0,blocked:0,cancellations:0,
    oldest:0,truncated:false,entries:[],health:await inventoryHealth(kv).catch(()=>null),lastDelivery:(await kv.get(key('lastDelivery'))).value||0,
    lastJob:(await kv.get(key('lastJob'))).value||null};
  for(const kind of ['queued','waiting','cancel']){
    let count=0;
    for await(const item of kv.list({prefix:key(kind)},{limit:5001})){
      if(++count>5000){report.truncated=true;break;}
      const v=item.value;
      if(kind==='cancel'){report.cancellations++;continue;}
      if(v.createdAt && (!report.oldest || v.createdAt<report.oldest))report.oldest=v.createdAt;
      const failed=kind==='queued' && v.attempts>0;
      report[failed?'failed':kind==='waiting'?'blocked':'waiting']++;
      if(failed || report.entries.length<30)report.entries.push({
        opId:v.payload.opId,recordId:v.payload.recordId,revision:v.payload.revision,
        attempts:v.attempts,at:v.createdAt||0,kind:failed?'failed':kind,
        code:v.code||'',hold:item.key[2]===HOLD,next:item.key[2]!==HOLD&&kind==='queued'?item.key[2]:0
      });
    }
  }
  report.entries.sort((a,b)=>Number(b.kind==='failed')-Number(a.kind==='failed')||a.at-b.at);
  report.entries=report.entries.slice(0,100);
  report.history=[];
  for await(const entry of kv.list({prefix:key('actionLog')},{limit:40,reverse:true}))report.history.push(entry.value);
  return report;
}
export async function recordInventoryJob(kv,ok,now=Date.now()){
  for(let i=0;i<4;i++){
    const last=await kv.get(key('lastJob'));
    const days=(last.value?.days||[]).filter(d=>d.date>=kstDay(now-6*86400000));
    const date=kstDay(now);
    let day=days.find(d=>d.date===date);
    if(!day){day={date,total:0,failed:0};days.push(day);}
    day.total++;if(!ok)day.failed++;
    const newer=last.value?.at>now;
    const value={ok:newer?last.value.ok:ok,at:newer?last.value.at:now,days};
    if((await kv.atomic().check(last).set(last.key,value).commit()).ok)return;
  }
  throw Error('예약 실행 집계 충돌');
}
// Called only after the BAZ administrator check. Control remains available
// while Worker delivery is down. No request bodies or exception text are logged.
export async function queueCommand(kv,uid,action,p={}) {
  if(action==='queue.health')return inventoryHealth(kv);
  if(action==='queue.status')return queueStatus(kv);
  const marker=await kv.get(key('admin',uid,id(p.opId)));
  if(marker.value)return queueStatus(kv);
  const control=await kv.get(key('control')), prev=control.value||{};
  const tx=kv.atomic().check(marker,control);
  const audit={action,at:Date.now(),actorId:uid,reason:clean(p.reason||'',240)};
  if(!audit.reason)throw new Error('조치 사유를 입력하세요.');
  if(action==='queue.control'){
    if(p.version!==(prev.version||0) || typeof p.writesPaused!=='boolean' || typeof p.deliveryPaused!=='boolean')
      throw new Error('연동 상태를 다시 조회하세요.');
    const next={writesPaused:p.writesPaused,deliveryPaused:p.deliveryPaused,version:p.version+1,changedAt:audit.at};
    tx.set(control.key,next);
    Object.assign(audit,{before:prev,after:next});
  }else if(action==='queue.retry'){
    if(prev.deliveryPaused)throw new Error('자동 전송을 재개한 후 다시 시도하세요.');
    const item=await kv.get(queued(p.due,clean(p.recordId,160),p.revision));
    if(!item.value?.attempts || item.value.payload.opId!==p.target)
      throw new Error('이미 재처리되었거나 대기 상태가 변경되었습니다.');
    const v=item.value;
    tx.delete(item.key).set(queued(0,v.payload.recordId,v.payload.revision),{...v,code:'retry'});
    Object.assign(audit,{recordId:v.payload.recordId,revision:v.payload.revision});
  }else throw new Error('지원하지 않는 관리 작업입니다.');
  if(!(await tx.set(marker.key,true).set(key('actionLog',audit.at,uid,p.opId),audit).commit()).ok)
    throw new Error('상태가 변경되었습니다. 다시 확인하세요.');
  return queueStatus(kv);
}

// Re-read the two authoritative receipts, in either order. A prepared sheet,
// an uploaded PDF, a browser acknowledgement or closing the tab is not enough.
async function readyInspection(kv,entry,ack,context,now){
  const {payload,inspection:p}=entry.value;
  const {requestId,recordId,actorId}=payload;
  const pause=async(code,delay=60000)=>{
    await kv.atomic().check(entry,ack).delete(entry.key)
      .set(queued(now+delay,recordId,payload.revision),{...entry.value,code}).commit();
    return null;
  };
  const job=(await kv.get(['inspection-publication-v1',requestId,p.operationId])).value;
  if(!job||job.recordId!==recordId||job.actorId!==actorId||job.requestId!==requestId||
     job.state!=='complete'||!job.pdf||!job.sourceLinked||!job.commentAttachedAt)return pause('pdf');
  if(!job.sheet?.sourceVersion){
    const sheet=(await kv.get(['inspection-publication-sheet',requestId,p.operationId])).value;
    if(!job.parallel||!sheet?.receipt?.recordedAt)return sheet?.terminal?pause('sheet-error',300000):pause('sheet');
  }
  const work=(...parts)=>['hospitalwork-v2',...parts];
  const [saved,request,link,history,control]=await inventoryReadMany(kv,[
    manifest(recordId),work('request',requestId),work('link',recordId),
    work('history',requestId,p.historyId),key('control')
  ]);
  if(control.value?.deliveryPaused||control.value?.writesPaused)return pause('paused');
  if(!saved.value?.awaitingPublication||saved.value.revision!==payload.revision||
      saved.value.requestId!==requestId)return pause('source',300000);
  const r=request.value,h=history.value,s={...h?.source,...h?.detailEdit};
  const owner=inspectionOwner(context.accounts,payload.engineer);
  let assignment={};
  let match={ownerId:owner?.id||'',lines:[],reviewReason:''};
  if(p.review||saved.value.lastCancel||!r||r.deletedAt||r.purgedAt||r.status==='취소'||
     r.hospitalName!==payload.hospitalName||link.value?.requestId!==requestId||link.value.historyId!==p.historyId||
     h?.kind!=='result'||h.deletedAt||h.sourceReview?.pending||s.recordId!==recordId||
     s.date!==payload.businessDate||s.sn!==p.deviceSn||s.engineer!==payload.engineer||s.part!==p.part){
    match.reviewReason='접수 상태 또는 발행 당시의 교환품·담당자·처리일을 확인하세요.';
  }else if(!owner||!context.accounts.some(a=>a.id===actorId)){
    match.reviewReason='CS 담당자와 재고 보유 계정의 연결을 확인하세요.';
  }else{
    const view=await context.form(actorId);
    const ownOrManager=actorId===owner.id||['admin','manager'].includes(view.me.role);
    if(view.me.id===actorId&&ownOrManager&&view.people.some(person=>person.id===owner.id)){
      match=matchInspectionPart(view,owner.id,p);
    }else if(view.me.id===actorId&&actorId!==owner.id&&['staff','lead'].includes(view.me.role)&&
        s.origin==='inspection'&&p.assignedEngineer&&p.assignedEngineer===payload.engineer&&
        r.engineer===p.assignedEngineer){
      if(!isInspectionHp(view,p.part)){
        // The catalog is shared. Check the assigned engineer's quantity only
        // in the inventory transaction, without reading their stock list here.
        match=matchInspectionPart(view,owner.id,p);
        if(!match.reviewReason)assignment={assignedPart:{ownerId:owner.id,name:p.part}};
      }else if(p.hpIn?.trim()){
        const assigned=await context.form(owner.id);
        if(assigned.me.id!==owner.id||!isInspectionHp(assigned,p.part)){
          match.reviewReason='접수 엔지니어와 HP 교체품을 확인하세요.';
        }else{
          match=matchInspectionPart(assigned,owner.id,p);
          if(!match.reviewReason)assignment={assignedHpOwnerId:owner.id};
        }
      }else{
        match.reviewReason='접수 엔지니어가 보유한 HP 교체품 S/N을 확인하세요.';
      }
    }else match.reviewReason='다른 담당자 재고의 처리 권한을 확인하세요.';
  }
  // Freeze the resolved payload *before* sending it. A lost response must
  // retry with the same line even if that serial is no longer AVAILABLE.
  const {awaitingPublication,actorId:actor,opId,...base}=payload;
  // Mismatched SNs remain visible for authorized CS correction only. Never
  // present an unverified unit to the ledger as a consumption or return.
  const {reviewHp,...resolved}=match;
  const state={...base,...resolved};
  // Bind only this signed initial event, never the editable CS manifest.
  const next={payload:{...state,actorId:actor,opId,...assignment},attempts:0,createdAt:entry.value.createdAt};
  const result=await kv.atomic().check(entry,ack,saved,request,link,history,control)
    .set(saved.key,reviewHp?{...state,reviewHp}:state).set(entry.key,next).commit();
  if(!result.ok)return null;
  const current=await kv.get(entry.key);
  return current.value?.payload?.opId===opId&&!current.value.inspection?current:null;
}

export async function flushInventory(kv, send, now = Date.now(), publication) {
  const stats = {delivered:0,retry:0};
  if((await inventoryControl(kv)).deliveryPaused)return stats;
  for await (const entry of kv.list({prefix:key('cancel')},{limit:5})) await expandCancel(kv, entry);
  // A second concurrent sender may race us. Both must use the exact same opId.
  const due = [];
  for await (const entry of kv.list({prefix:key('queued')},{limit:100})) {
    if (entry.key[2] > now) break;
    due.push(entry);
  }
  const forms=new Map();
  const context=publication&&{accounts:publication.accounts,form(uid){
    if(!forms.has(uid))forms.set(uid,publication.form(uid));
    return forms.get(uid);
  }};
  let examined=0;
  for (let entry of due) {
    if (++examined>20) break;
    if((await inventoryControl(kv)).deliveryPaused)break;
    const {recordId,revision} = entry.value.payload;
    const ack = await kv.get(key('delivered',recordId));
    if ((ack.value || 0) !== revision - 1) continue;
    try {
      if(entry.value.inspection){
        if(!context)throw new Error('재고 품목 확인 대기');
        const resolved=await readyInspection(kv,entry,ack,context,now);
        if(!resolved)continue;
        entry=resolved;
      }
      await send(structuredClone(entry.value.payload));
    } catch (error) {
      // Do not retain raw network errors, credentials or response bodies.
      const {attempts}=entry.value;
      const hold=!entry.value.inspection&&error?.status===400;
      const next = hold?HOLD:now + Math.min(900000, 5000 * 2 ** Math.min(8,attempts));
      await kv.atomic().check(ack,entry).delete(entry.key)
        .set(queued(next,recordId,revision),{...entry.value,attempts:attempts+1,
          code:hold?'invalid':error?.status===409?'conflict':'transport'}).commit();
      stats.retry++;
      continue;
    }
    const next = await kv.get(deferred(recordId,revision+1));
    let tx = kv.atomic().check(ack,entry,next).set(ack.key,revision).delete(entry.key).set(key('lastDelivery'),now);
    if(next.value) tx=tx.delete(next.key).set(queued(0,recordId,revision+1),next.value);
    if ((await tx.commit()).ok) stats.delivered++;
  }
  await recordInventoryHealth(kv,'delivery',stats.delivered+stats.retry,stats.retry,now);
  return stats;
}
