import { context, warehouse, check, clean } from './ledger.mjs';
import { consumption } from './events.mjs';
import { operate, evaluateAlerts } from './operations.mjs';
import { load, commit, ledgerPage, usageReport } from './storage.mjs';
import { administer } from './administration.mjs';
import { integrityReport } from './integrity.mjs';
import { managers, notify } from './operations-alerts.mjs';
import { readView, collection } from './views.mjs';

function directory(state, accounts) {
  check(Array.isArray(accounts) && accounts.length <= 2000,'사용자 목록을 확인하세요.');
  state.people = accounts.map(({id,name,engineer,admin}) => {
    const role = admin === true ? 'admin' : state.roles.find(r=>r.id===id)?.role || 'staff';
    return {id,name,engineer:engineer||'',role};
  });
}
function correctionState(e){
  const project=({id,variantId,qty,sn,outSn,inVersion,outVersion,state})=>({id,variantId,qty,sn,outSn,inVersion,outVersion,state});
  return {ownerId:e.ownerId,businessDate:e.businessDate,lines:e.lines.map(project),
    posted:(e.applied?.lines||[]).map(project),postedOwner:e.applied?.ownerId};
}
async function fingerprint(action,p) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([action,p])));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
function checkSerialBalances(state) {
  const tracked = new Set(state.items.filter(i=>i.serial).map(i=>i.id));
  const ids = new Set(state.variants.filter(v=>tracked.has(v.itemId)).map(v=>v.id));
  const count = new Map();
  for (const s of state.serials) if (s.status==='AVAILABLE') {
    const key = s.locationId+'|'+s.variantId;
    count.set(key,(count.get(key)||0)+1);
  }
  for (const b of state.balances) if (ids.has(b.variantId)) {
    const key = b.locationId+'|'+b.variantId;
    check((count.get(key)||0)===b.qty,'가용 SN 수량을 확인하세요.');
    count.delete(key);
  }
  check(!count.size,'SN 수량과 보유 위치가 맞지 않습니다.');
}

// Only additive receipts may be replayed against a newer revision. The D1
// fence aborts the whole batch on contention. Each retry reloads permissions,
// stock, SNs and the original receipt, including its request fingerprint.
export async function execute(db,input,now=new Date().toISOString()) {
  const retryable=!input.internal && input.action==='receive' && input.payload?.type==='RECEIPT';
  const deadline=Date.now()+5000;
  for(let i=0;;i++){
    try{return await attempt(db,input,now);}
    catch(error){
      const delay=5+Math.floor(Math.random()*Math.min(300,30*2**i));
      if(!retryable || i>=11 || !String(error?.message).includes('INVENTORY_CONFLICT') ||
        Date.now()+delay>=deadline)throw error;
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  }
}

// Only the work server may supply these references. Check the posted line and
// current unit in one snapshot. A delivery receipt alone is not a posting.
async function installedUnits(db,candidates) {
  check(Array.isArray(candidates)&&candidates.length<=250,'장착 이력 범위를 확인하세요.');
  const {results}=await db.prepare(`
    SELECT c.key AS n, json_extract(v.body,'$.itemId') AS itemId,
           json_extract(v.body,'$.version') AS version,
           json_extract(s.body,'$.variantId') AS currentVariant,
           json_extract(s.body,'$.status') AS status,
           json_extract(s.body,'$.lastDocumentId') AS doc, e.body AS event
    FROM json_each(?) AS c
    LEFT JOIN inventory_variants v ON v.id=json_extract(c.value,'$.variantId')
    LEFT JOIN inventory_serials s ON json_extract(s.body,'$.sn')=json_extract(c.value,'$.sn')
    LEFT JOIN inventory_events e ON json_extract(e.body,'$.source')='cs'
      AND json_extract(e.body,'$.recordId')=json_extract(c.value,'$.recordId')
    ORDER BY c.key`).bind(JSON.stringify(candidates)).all();
  return results.map(({n,itemId,version,currentVariant,status,doc,event})=>{
    const c=candidates[n];
    // Handover predates the stock ledger. Never suggest a legacy unit that
    // already has an independent lifecycle in inventory.
    if(!c.variantId)return {itemId:'item-HP',valid:!status&&!event};
    const e=event&&JSON.parse(event);
    const valid=status==='INSTALLED' && currentVariant===c.variantId && !!doc && e?.requestId===c.requestId &&
      e.revision===c.revision && e.businessDate===c.date && !e.pendingCorrection &&
      (e.correctionId||'')===(c.correctionId||'') && ['APPLIED','PENDING'].includes(e.status) &&
      e.applied?.lines.some(l=>l.documentId===doc && l.variantId===c.variantId &&
        l.sn===c.sn && l.state==='APPLIED' && l.inVersion===version);
    return {itemId,version,valid:!!valid};
  });
}

async function attempt(db,{action,payload:p={},accounts,actorId,internal=false},now) {
  const maintenance = action==='tick' || action==='ack';
  check(typeof action==='string' && !!p && !Array.isArray(p) && typeof p==='object','요청을 확인하세요.');
  check(internal === (maintenance || action==='cs.event' || action==='cs.installed' || action==='cs.inspection'),'잘못된 호출 경로입니다.');
  if(!internal && p.accountId)check(p.accountId===actorId,'계정이 변경되었습니다. 새로고침하세요.');
  if(['snapshot','cs.form','cs.inspection','cs.installed','collection','receipt','usage','ledger','integrity'].includes(action)){
    const partial={roles:(await db.prepare('SELECT body FROM inventory_roles').all()).results.map(r=>JSON.parse(r.body))};
    directory(partial,accounts);
    const actor=partial.people.find(a=>a.id===actorId);
    check(actor?.id,'재고 접근 권한이 없습니다.');
    if(action==='cs.installed')return installedUnits(db,p.candidates);
    const scope=['admin','manager','lead'].includes(actor.role)?null:actor.id;
    if(action==='snapshot')return readView(db,actor,partial.people);
    if(action==='cs.inspection')return readView(db,actor,partial.people,{form:true,inspectionEngineer:p.engineer||''});
    if(action==='cs.form')return readView(db,actor,partial.people,{form:true,recordId:p.recordId});
    if(action==='collection')return collection(db,actor,p,now);
    if(action==='ledger')return ledgerPage(db,p,scope);
    if(action==='usage')return usageReport(db,scope,now);
    if(action==='receipt'){
      const key=JSON.stringify([actor.id,clean(p.opId,300)]);
      const receipt=(await db.prepare('SELECT revision,at FROM inventory_receipts WHERE operation=?').bind(key).all()).results[0];
      return {receipt:receipt||null};
    }
    check(['admin','manager'].includes(actor.role),'재고관리 권한이 필요합니다.');
    return integrityReport(db);
  }
  if (!maintenance) check(typeof p.opId==='string' && p.opId.length>=8 && p.opId.length<=300,'작업 번호가 필요합니다.');
  const operation = maintenance ? '' : JSON.stringify([internal?'system':actorId,p.opId]);
  const hash = operation ? await fingerprint(action,p) : '';
  const view = await load(db,operation,{action,p,now});
  const s=view.state;
  directory(s,accounts);
  const actor = internal?{id:'system',role:'system'}:s.people.find(a=>a.id===actorId);
  check(actor?.id,'재고 접근 권한이 없습니다.');
  const response=async()=>{
    try{
      return await readView(db,actor,s.people,{
        focusId:['resolveEvent','retryEvent'].includes(action)?p.id:'',
        manualId:action==='use'?p.recordId:'',syncId:action==='resolveEvent'?p.id:''
      });
    }catch{
      // Keep the browser's operation number if a committed result cannot be read.
      throw new Error('INVENTORY_READBACK_FAILED');
    }
  };
  if (view.fingerprint) {
    check(view.fingerprint===hash,'같은 작업 번호의 요청 내용이 변경되었습니다.');
    return internal ? {accepted:true} : response();
  }
  const ctx=context(s,actor,now,()=>crypto.randomUUID());
  if (action==='ack') {
    check(Array.isArray(p.ids) && p.ids.length<=100,'알림 처리 수량을 확인하세요.');
    for (const n of s.notifications) if (p.ids.includes(n.id)) n.deliveredAt=now;
    check(!p.corrected || (Array.isArray(p.corrected) && p.corrected.length<=10),'정정 처리 수량을 확인하세요.');
    for(const e of s.events)if(e.pendingCorrection && p.corrected?.includes(e.pendingCorrection.correctionId))delete e.pendingCorrection;
  } else {
    if (!maintenance) {
      if (!internal && ['item.save','variant.save','role.save','policy.save','settings.save','resolveEvent','stocktake.create','handover','opening.sheet','opening.owners','opening.batch','return.import'].includes(action))
        check(p.expectedRevision===view.revision,'재고가 변경되었습니다. 새로고침 후 다시 확인하세요.');
      check(warehouse(ctx,action,p) || consumption(ctx,action,p) || administer(ctx,action,p) || operate(ctx,action,p),'지원하지 않는 재고 작업입니다.');
      const correction=action==='resolveEvent' && s.events.find(e=>e.id===p.id);
      if(correction?.pendingCorrection)correction.pendingCorrection.sequence=view.revision+1;
      if (action==='role.save') directory(s,accounts);
      checkSerialBalances(s);
      s.audit.push({id:ctx.id(),actorId:actor.id,at:now,action,reason:clean(p.reason,300),
        targetId:clean(p.id || p.recordId || p.reference,160),revision:view.revision+1,
        changes: correction?[{table:'events',before:correctionState(JSON.parse(view.before.events.get(p.id))),after:correctionState(correction)}]:
          ctx.handover?[{table:'handover',before:{from:p.from},after:ctx.handover}]:
          ['item.save','variant.save','role.save','policy.save','settings.save'].includes(action)
          ? ['items','variants','roles','policies','settings'].flatMap(t=>s[t].filter(x=>JSON.stringify(x)!==view.before[t].get(x.id))
              .map(x=>({table:t,before:JSON.parse(view.before[t].get(x.id)||'null'),after:x}))) : undefined});
    }
    evaluateAlerts(ctx);
    const options=s.settings[0];
    if(action==='tick' && options?.dailySummary) {
      const local=new Date(Date.parse(now)+9*3600000).toISOString();
      const day=local.slice(0,10);
      if (local.slice(11,13)>='09' && options.summaryDay!==day && managers(s).length) {
        const count=kind=>s.alerts.filter(a=>a.status==='OPEN' && a.type===kind).length;
        notify(ctx,managers(s),'CS 재고 일일 요약',
          day+' · 부족 '+count('LOW')+'건 · 소진 '+count('EMPTY')+'건 · 회수·수리 지연 '+count('OVERDUE')+'건 · CS 확인 '+count('REVIEW')+'건','daily-'+day);
        options.summaryDay=day;
      }
    }
  }
  await commit(db,view,operation,hash,now);
  if (internal) return action==='tick'?{notifications:s.notifications.filter(n=>!n.deliveredAt).slice(0,50),
    corrections:s.events.filter(e=>e.pendingCorrection).slice(0,10).map(e=>e.pendingCorrection)}:{accepted:true};
  return response();
}
