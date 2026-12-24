// Shared work data only. Authentication keys and databases are never changed here.
import {parseFlowRow,matchFlowHospital,flowName} from './work-flow.ts';
import {createWorkMemos} from './work-memos.ts';
import {createWorkRoster} from './work-roster.ts';
import {requestNotifications,appendNotification,notificationActivation,notificationKey,removeRequestNotifications} from './work-notifications.ts';
import {sourceReview,pdfBasis} from './work-source-review.ts';
import {createWorkIndexes,updateRequestIndexes} from './work-indexes.ts';
import {createInspectionLinks} from './work-inspection-links.ts';
import {createWorkMatching} from './work-matching.ts';
import {createHandoverReview,reviewBody,bodyHash} from './work-handover-review.ts';
import {inventoryDetails,attachInventoryDetails,stageInventory} from './inventory-outbox.mjs';
type Obj = Record<string, any>;
type Actor = {name:string;level:number;engineer?:string;uid?:string};
const NS='hospitalwork-v2',STATES=['접수','방문예정','처리중','결과확인','완료','보류','취소'];
const key=(...parts:any[])=>[NS,...parts];
const copy=(v:any)=>JSON.parse(JSON.stringify(v));
const text=(v:any,max:number,label:string)=>{const s=String(v??'').trim();if(s.length>max)throw new Error(label+'은 '+max+'자 이하로 입력하세요.');return s;};
const live=(r:Obj)=>!r.deletedAt&&!r.purgedAt;
const active=(r:Obj)=>live(r)&&!['완료','취소'].includes(r.status);
const inspectionOwner=(r?:Obj)=>!!r&&live(r)&&r.status!=='취소';
const inspectionResult=(h:Obj|undefined,recordId:string)=>h?.kind==='result'&&!h.deletedAt&&h.source?.recordId===recordId&&h.source.origin!=='flow';
const sameInspectionFile=(a:Obj|undefined,b:Obj)=>a?.fileId===b.fileId&&a?.revision===b.revision&&a?.sha256===b.sha256;
const serials=(v:any)=>[...new Set(String(v||'').normalize('NFKC').toUpperCase().split(/[,;\s/|、，]+/).filter(Boolean))];
const serialMatch=(a:any,b:any)=>serials(a).some(sn=>serials(b).includes(sn));
function inventoryDevice(r:Obj,selected:unknown){
 const devices=serials(r.sn),sn=String(selected||'').normalize('NFKC').trim().toUpperCase();
 if(sn&&!devices.includes(sn))throw new Error('접수 장비 S/N을 다시 확인하세요.');
 return sn||(devices.length===1?devices[0]:'');
}
const workKind=(v:any)=>{const s=String(v||'').normalize('NFKC').trim();return /^a\s*\/?\s*s$/i.test(s)?'A/S':s;};
const kind=(s:Obj)=>['A/S','점검'].includes(workKind(s.gubun));
function inspectionPdf(value:any){
 if(!value)return null;
 const id=text(value.fileId,150,'PDF 파일 ID'),url=text(value.url,500,'PDF 링크');
 if(!/^[A-Za-z0-9_-]+$/.test(id)||!/^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]+\/view(?:\?resourcekey=[A-Za-z0-9_-]+)?$/.test(url)||!url.includes('/'+id+'/'))throw new Error('PDF Drive 링크가 올바르지 않습니다.');
 if(!Number.isSafeInteger(value.bytes)||value.bytes<1||value.bytes>7*1024*1024||!Number.isSafeInteger(value.revision)||value.revision<1||!/^[a-f0-9]{64}$/.test(value.sha256))throw new Error('PDF 파일 정보를 확인하세요.');
 return {kind:'inspection_pdf',fileId:id,url,filename:text(value.filename,240,'PDF 파일명'),bytes:value.bytes,sha256:value.sha256,revision:value.revision,uploadedAt:text(value.uploadedAt,40,'PDF 저장 시각'),uploadedBy:text(value.uploadedBy,80,'PDF 등록자'),uploadId:text(value.uploadId,90,'PDF 전송 ID'),...(pdfBasis(value.sourceBasis)?{sourceBasis:pdfBasis(value.sourceBasis)}:{})};
}
function savedInstant(value:unknown){
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
}
function autoSources(r:Obj,all:Obj[],records:Obj[]){
 const day=r.visitAt?.slice(0,10),same=all.filter(x=>live(x)&&x.status!=='취소'&&x.hospitalName===r.hospitalName&&x.visitAt?.slice(0,10)===day);
 const receivedAt=savedInstant(r.createdAt);
 let matches=records.filter(s=>s.date===day&&kind(s)&&savedInstant(s.createdAt)>=receivedAt);
 if(!matches.length)return {matches,ambiguous:false};
 if(same.length>1){
  matches=matches.filter(s=>serialMatch(r.sn,s.sn)&&same.filter(x=>serialMatch(x.sn,s.sn)).length===1);
  return {matches:matches.length===1?matches:[],ambiguous:matches.length>1};
 }
 if(same.length!==1)return {matches:[],ambiguous:true};
 // Hospital/date uniquely identify the visit. A DB serial correction must not block it.
 if(matches.length===1)return {matches,ambiguous:false};
 // A single hospital visit can include several devices, but only distinct, recorded serials prove that.
 const sns=matches.flatMap(s=>serials(s.sn));
 if(matches.some(s=>!serials(s.sn).length)||new Set(sns).size!==sns.length)return {matches:[],ambiguous:true};
 return {matches,ambiguous:false};
}
const clash=(current:Obj)=>({success:false,conflict:true,current,error:'다른 사용자가 수정했습니다. 최신 내용과 입력 내용을 비교하세요.'});
function datetime(v:any,required:boolean,label:string){
 const s=String(v||'');if(!s&&!required)return '';
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s))throw new Error(label+' 날짜와 시간을 확인하세요.');
 const d=new Date(s+':00+09:00');
 if(!Number.isFinite(+d)||new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d).replace(' ','T')!==s)throw new Error(label+' 날짜가 올바르지 않습니다.');return s;
}
async function hash(v:any){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v))))].map(b=>b.toString(16).padStart(2,'0')).join('');}
function bounded(v:any){if(new TextEncoder().encode(JSON.stringify(v)).length>48000)throw new Error('기록이 너무 큽니다. 내용을 줄여주세요.');return v;}
// A valid 4,000-character symptom and comment can exceed 48 kB in UTF-8.
// Keep the cell character guard and leave room below the 65,536-byte value limit.
function commentEvent(e:Obj){
 return ['comment_add','comment_update','comment_delete','comment_restore'].includes(e.kind);
}
function fitsCommentJournal(value:Obj){
 const json=JSON.stringify(value),bytes=new TextEncoder().encode(json).length;
 return bytes<=48000||(json.length<=44000&&bytes<=64000);
}
function mirrorEvent(e:Obj){
 // The optional response is a copy of fields already on the event. Restore only that exact shape.
 if(commentEvent(e)&&!e.response&&e.request&&e.history)
  return {...e,response:{success:true,request:e.request,history:e.history}};
 return e;
}
function hospitalReferenceValue(h:Obj){return JSON.stringify(h,Object.keys(h).sort());}

export function createWorkStore(kv:any,options:Obj={}){
 const memos=createWorkMemos(kv);
 const roster=createWorkRoster(kv);
 const indexes=createWorkIndexes(kv);
 const matching=createWorkMatching(kv);
 const review=createHandoverReview(kv,options);
 async function get(...parts:any[]){return kv.get(key(...parts));}
 async function values(parts:any[],options:Obj={}){const out:Obj[]=[];for await(const e of kv.list({prefix:key(...parts)},options))out.push(e.value);return out;}
 async function status(){return (await get('meta')).value||{ready:false,seq:0};}
 async function refs(){return (await get('refs')).value;}
 async function hospitalReferences(){
  const [hospitals,reference]=await Promise.all([values(['hospitalRef']),refs()]);
  return {hospitals,engineers:reference.engineers};
 }
 async function access(who:Actor){const r=await refs();if(!r||!who.name||who.level<(Number(r.minimumLevel)||1))throw new Error('업무관리 접근 권한이 없거나 기준 정보가 준비되지 않았습니다.');return r;}
 async function request(id:any,deleted=false){const e=await get('request',String(id));if(!e.value)throw new Error('요청을 찾지 못했습니다.');if(e.value.purgedAt){const x:any=new Error('영구 삭제된 접수입니다. 복원할 수 없습니다.');x.deleted=true;x.purged=true;x.current=e.value;throw x;}if(!deleted&&!live(e.value)){const x:any=new Error('삭제된 접수입니다. 동기화하거나 휴지통에서 복원하세요.');x.deleted=true;x.current=e.value;throw x;}return e;}
 async function hospitalRequests(id:string){return values(['hospital',id]);}
 async function history(id:string){return values(['history',id]);}
 async function sources(name:string){return values(['source',name]);}
 // A read-only projection for one current CS request. Never accept hospital,
 // owner, inventory line or arbitrary record IDs as lookup criteria.
 async function previousInstall(p:Obj,who:Actor){
  if(!who.uid||options.inventoryEnabled!==true)throw new Error('재고 연동을 사용할 수 없습니다.');
  const r=(await request(p.requestId)).value,device=inventoryDevice(r,p.deviceSn);
  const day=text(p.date,10,'처리일');
  datetime(day+'T12:00',true,'처리일');
  if(r.status==='취소'||String(r.revision)!==String(p.baseRevision))
   throw new Error('접수와 처리일을 다시 확인하세요.');
  // A future visit may look up the current installation for preparation.
  const today=new Date(Date.now()+32400000).toISOString().slice(0,10);
  const asOfDate=day>today?today:day;
  const empty={success:true,asOfDate,installations:[]};
  if(!r.hospitalId||!r.hospitalName||!device||/^(?:[-.?]+|없음|미등록|미확인|UNKNOWN|N\/A)$/i.test(device))return empty;
  const boundedList=async(parts:string[])=>{
   const rows=await values(parts,{limit:251});
   if(rows.length>250)throw new Error('이력이 많습니다. 탈거품을 직접 확인하세요.');
   return rows;
  };
  const [visits,originals]=await Promise.all([boundedList(['hospital',r.hospitalId]),boundedList(['source',r.hospitalName])]);
  const records=new Map<string,Obj>(),linked=new Set<string>();
  const current=new Map(originals.map(s=>[s.recordId,s]));
  const eligible=(s:Obj)=>s?.recordId&&s.origin!=='flow'&&!s.deletedAt&&
   (!s.hospitalId||s.hospitalId===r.hospitalId)&&(!s.hospitalName||s.hospitalName===r.hospitalName)&&
   (!s.sourceHospitalName||s.sourceHospitalName===r.hospitalName)&&
   serials(s.sn).length===1&&serials(s.sn)[0]===device&&/^\d{4}-\d\d-\d\d$/.test(s.date)&&s.date<=asOfDate;
  const same=visits.filter(v=>live(v)&&v.status!=='취소'&&v.hospitalId===r.hospitalId&&v.hospitalName===r.hospitalName);
  // Keep a small bound on concurrent KV reads. Never choose from a truncated prefix.
  for(let i=0;i<same.length;i+=8){
   await Promise.all(same.slice(i,i+8).map(async v=>{
    for(const h of await boundedList(['history',v.id])){
     if(h.kind!=='result'||!h.source?.recordId)continue;
     const id=h.source.recordId;
     linked.add(id);
     const source=h.source.origin==='cs-direct'?h.source:current.get(id)||h.source;
     const s={...source,...h.detailEdit};
     if(h.deletedAt||!eligible(s))continue;
     records.set(id,{s,requestId:v.id,blocked:!!h.sourceReview?.pending});
    }
   }));
  }
  // Never treat a link from a cancelled, deleted or different hospital as
  // an unlinked Handover with a similar name.
  const unlinked=originals.filter(s=>!linked.has(s.recordId)&&eligible(s)&&s.origin!=='cs-direct');
  for(let i=0;i<unlinked.length;i+=8){
   await Promise.all(unlinked.slice(i,i+8).map(async s=>{
    if(!(await get('link',s.recordId)).value)records.set(s.recordId,{s});
   }));
  }
  const candidates:Obj[]=[],order:Obj[]=[];
  const entries=[...records.values()];
  const stock=await inventoryDetails(kv,entries.filter(r=>r.requestId).map(r=>r.s.recordId));
  for(let i=0;i<entries.length;i+=8){
   await Promise.all(entries.slice(i,i+8).map(async({s,requestId,blocked})=>{
    const info=requestId?stock.get(s.recordId):null;
    const add=(sn:any,variantId?:string)=>{
     const code=String(sn||'').normalize('NFKC').trim().toUpperCase();
     const version=String(s.uVer||s.verIn||'').trim();
     candidates.push({recordId:s.recordId,requestId,date:s.date,variantId,sn:code,
      revision:info?.revision,correctionId:info?.correctionId});
     order.push({date:s.date,time:savedInstant(s.createdAt),version:version.length<=40?version:'',
      blocked:blocked||info?.queued||info?.reviewReason||!code||code.length>96||
       /[,;\s/|、，]|^(?:[-.?]+|없음|미등록|미확인|UNKNOWN|NONE|NULL)$/.test(code)});
    };
    if(info?.lines?.length){
     for(const line of info.lines)if(line.sn||line.outSn)add(line.sn,line.variantId);
    }else if(s.origin!=='cs-direct'&&(s.hpIn||s.hpOut||/handpiece\s*ass|핸드피스(?!\s*거치대)/i.test(s.part||''))){
     // OUT-only and incomplete replacements deliberately block older values.
     add(s.hpIn);
    }
   }));
  }
  if(!candidates.length)return empty;
  if(candidates.length>250||!options.installedUnits)throw new Error('이력을 직접 확인하세요.');
  const checked=await options.installedUnits(candidates,who.uid);
  if(!Array.isArray(checked)||checked.length!==candidates.length)throw new Error('장착 이력을 확인하세요.');
  const byItem=new Map<string,Obj[]>();
  for(const [i,c] of candidates.entries()){
   const {itemId,version,valid}=checked[i];
   if(!itemId)throw new Error('이력 품목을 확인하세요.');
   const list=byItem.get(itemId)||[];
   list.push({...order[i],sn:c.sn,version:c.variantId?version:order[i].version,valid});
   byItem.set(itemId,list);
  }
  const installations=[];
  for(const [itemId,list] of byItem){
   const lastDay=list.reduce((day,x)=>x.date>day?x.date:day,'');
   const latest=list.filter(x=>x.date===lastDay).sort((a,b)=>b.time-a.time);
   if(latest.length>1&&(latest.some(x=>!Number.isFinite(x.time))||latest[0].time===latest[1].time))continue;
   const x=latest[0];
   if(!x.blocked&&x.valid)installations.push({itemId,sn:x.sn,version:x.version||'',date:x.date});
  }
  return {success:true,asOfDate,installations};
 }
 async function handoverTarget(id:string){
  const r=(await request(id)).value;
  const ids=[...new Set((await history(id)).filter(h=>h.kind==='result'&&!['flow','cs-direct'].includes(h.source?.origin)&&h.source?.recordId).map(h=>h.source.recordId))];
  if(ids.length>100)throw new Error('연동된 Handover가 많습니다. 전체 동기화로 확인하세요.');
  return {requestId:r.id,hospitalName:r.hospitalName,visitDate:String(r.visitAt||'').slice(0,10),recordIds:ids};
 }
 async function sourceLink(recordId:string){
  const entry=await get('link',recordId),owner=entry.value?await get('request',entry.value.requestId):null;
  // Old links remain as trash history. Only an explicitly deleted owner permits reuse.
  // A missing owner is not proof of deletion, so keep that link protected.
  return {entry,owner,inUse:!!entry.value&&(!owner?.value||live(owner.value))};
 }
 function completionFields(r:Obj,previous:string,who:Actor,now:string){
  if(r.status==='완료'){if(previous!=='완료'||!r.completedAt){r.completedAt=now;r.completedBy=who.name;}}
  else{r.completedAt='';r.completedBy='';}
 }
 async function mutate(p:Obj,who:Actor,build:any){
  const op=text(p.operationId,90,'저장 식별자');if(!/^[A-Za-z0-9_-]{8,90}$/.test(op))throw new Error('저장 식별자가 없습니다. 다시 시도하세요.');
  const clean={...p};delete clean.token;delete clean.__ua;
  const fingerprint=await hash({actor:who.name,payload:clean});
  for(let attempt=0;attempt<12;attempt++){
   const previous=await get('operation',op);
   if(previous.value){
    const old=previous.value;if(old.actor!==who.name||!(old.fingerprint===fingerprint||(old.legacy&&old.fingerprint===fingerprint.slice(0,24))))throw new Error('같은 저장 식별자에 다른 내용이 전달되었습니다.');
    const current=old.response.request?.id?(await get('request',old.response.request.id)).value:null;
    if(current?.purgedAt&&p.action!=='work_purge')return {success:false,deleted:true,purged:true,current,error:'영구 삭제된 접수입니다. 복원할 수 없습니다.'};return copy(old.response);
   }
   const meta=await get('meta');if(!meta.value?.ready)throw new Error('업무 데이터 전환 중입니다. 잠시 후 다시 시도하세요.');
   const ev=await build();if(ev.response?.success===false)return ev.response;
   const seq=Number(meta.value.seq||0)+1,now=new Date().toISOString();
   const checks=ev.checks||[];delete ev.checks;
   // The builder rereads this exact request on each retry. Check its version on
   // commit and keep the KV entry out of the audit, outbox and reply.
   const requestEntry=ev.requestEntry;delete ev.requestEntry;
   ev.id=op;ev.seq=seq;ev.actor=who.name;ev.at=now;
   const mirrorPending=ev.history?.source?.origin!=='cs-direct'&&ev.kind!=='inventory_edit';
   const response=copy({...ev.response,event:{id:ev.id,kind:ev.kind,at:ev.at,actor:ev.actor,before:ev.before,requestBefore:ev.requestBefore,after:ev.history||ev.request},storage:'kv',mirrorPending});
   if(ev.compactResponse){
    // The audit/mirror retains full sources. The operation receipt already has the
    // full updated history; duplicate clinical snapshots are unnecessary there.
    response.event.before=ev.before?{id:ev.before.id,sourceReview:ev.before.sourceReview,source:{recordId:ev.before.source?.recordId,detail:String(ev.before.source?.detail||'').slice(0,300)}}:null;
    response.event.after={id:ev.history?.id,kind:ev.history?.kind,sourceReview:ev.history?.sourceReview};
    delete ev.response;delete ev.compactResponse;
   }
   const receipt={actor:who.name,fingerprint,response};
   if(commentEvent(ev)){
    // Never truncate the original, revision history or idempotent reply. Only the optional
    // duplicate on a large audit/outbox value may be omitted, as for compact results.
    if(!fitsCommentJournal(receipt))throw new Error('기록이 너무 큽니다. 내용을 줄여주세요.');
    if(!fitsCommentJournal(ev)){
     if(JSON.stringify(ev).length>44000||JSON.stringify(ev.response)!==JSON.stringify({success:true,request:ev.request,history:ev.history}))
      throw new Error('기록이 너무 큽니다. 내용을 줄여주세요.');
     delete ev.response;
     if(!fitsCommentJournal(ev))throw new Error('기록이 너무 큽니다. 내용을 줄여주세요.');
    }
   }else{bounded(ev);bounded(receipt);}
   let tx=kv.atomic().check(meta,previous).set(key('meta'),{...meta.value,seq})
    .set(key('operation',op),receipt)
    .set(key('change',seq),{seq,request:ev.request})
    .set(key('audit',ev.request.id,seq),ev)
    .set(key('request',ev.request.id),ev.request)
    .set(key('hospital',ev.request.hospitalId,ev.request.id),ev.request);
   if(mirrorPending)tx=tx.set(key('outbox',seq),ev);
   if(ev.history)tx=tx.set(key('history',ev.history.requestId,ev.history.id),ev.history);
   if(ev.link)tx=tx.set(key('link',ev.link),{requestId:ev.request.id,historyId:ev.history.id});
   if(ev.pdfPending)tx=tx.set(key('pdfPending',ev.pdfPending.recordId),ev.pdfPending);
   if(ev.hospital)tx=tx.set(key('hospitalRef',ev.hospital.key),ev.hospital);
   if(ev.flowImport)tx=tx.set(key('flowImport',ev.flowImport.sourceId),{...ev.flowImport,requestId:ev.request.id});
   if(checks.length)tx=tx.check(...checks);
   const previousRequest=requestEntry??await get('request',ev.request.id);
   if(options.inventoryEnabled===true){
    await stageInventory(kv,tx,options,ev,who,p.action==='work_result_save'?p.inventory:undefined);
   }
   tx=updateRequestIndexes(tx.check(previousRequest),previousRequest.value,ev.request);
   if(['request_create','request_update','restore','delete','purge','status_change'].includes(ev.kind))tx=matching.enqueue(tx,[previousRequest.value,ev.request]);
   const indexState=await indexes.writeState(Number(meta.value.seq||0),seq);
   tx=tx.check(indexState.entry).set(indexState.entry.key,indexState.value);
   if(previousRequest.value?.hospitalId&&previousRequest.value.hospitalId!==ev.request.hospitalId)tx=tx.delete(key('hospital',previousRequest.value.hospitalId,ev.request.id));
   if(ev.kind==='purge')tx=tx.set(key('purgeCleanup',ev.request.id),ev.request).delete(key('hospital',ev.request.hospitalId,ev.request.id));
   for(const alert of requestNotifications(ev)){
    if(alert.kind==='pdf'&&!(ev.history?.attachment?.uploadedAt>=(await notificationActivation(kv)).since))continue;
    if(alert.id.length>90)alert.id='notice_'+await hash(alert.id);tx=appendNotification(tx,alert);
   }
   if((await tx.commit()).ok)return response;
  }
  const e:any=new Error('다른 저장과 겹쳤습니다. 같은 기록으로 다시 시도하세요.');e.retrySameOperation=true;throw e;
 }
 async function conflicts(r:Obj){
  if(await indexes.ready())return indexes.conflicts(r);
  const all=await values(['request']);return {duplicates:all.filter(x=>x.id!==r.id&&active(x)&&x.hospitalId===r.hospitalId),overlaps:all.filter(x=>x.id!==r.id&&active(x)&&r.engineer&&r.visitAt&&x.engineer===r.engineer&&x.visitAt===r.visitAt)};
 }
 async function save(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const original=p.id?await request(p.id):null,old=original?.value;
  if(p.action==='work_request_edit'&&!old)throw new Error('수정할 접수를 선택하세요.');
  if(old&&String(old.revision)!==String(p.baseRevision))return {response:clash(old)};
  const f=p.form||{},reference=await refs();
  let selected=await get('hospitalRef',text(f.hospitalKey,500,'병원'));
  if(!selected.value&&old&&f.hospitalKey===old.hospitalKey){
   const candidates=(await values(['hospitalRef'])).filter(h=>h.origin!=='flow'&&h.name===old.hospitalName&&String(h.region||'')===String(old.region||''));
   if(candidates.length===1)selected=await get('hospitalRef',candidates[0].key);
  }
  const h=selected.value;
  if(!h)throw new Error('병원 원본 목록에 없습니다. 동기화한 뒤 다시 선택하세요.');
  if(h.origin==='flow'&&(!old||old.hospitalKey!==h.key))throw new Error('신규 접수는 병원정보DB의 병원을 선택하세요.');
  const id=old?.id||crypto.randomUUID(),now=new Date().toISOString();
  const r:Obj={id,hospitalId:h.id,hospitalKey:h.key,hospitalName:h.name,sn:h.sn||'',region:h.region||'',symptom:text(f.symptom,4000,'접수 증상'),cs:text(f.cs,60,'CS 담당자'),engineer:text(f.engineer,60,'엔지니어'),sales:text(f.sales,60,'영업 담당자'),registeredAt:datetime(f.registeredAt,true,'등록일시'),visitAt:datetime(f.visitAt,false,'방문일시'),deadline:datetime(f.deadline,false,'마감'),status:String(f.status||'접수'),createdAt:old?.createdAt||now,createdBy:old?.createdBy||who.name,updatedAt:now,updatedBy:who.name,revision:(old?.revision||0)+1,latest:old?.latest||'',completedAt:old?.completedAt||'',completedBy:old?.completedBy||'',gubun:old?.gubun||''};
  if(!r.symptom||!r.cs)throw new Error('접수 증상과 CS 담당자를 입력하세요.');
  if(old?.flowImport)r.flowImport=copy(old.flowImport);
  if(old?.handoverReviewCount)r.handoverReviewCount=old.handoverReviewCount;
  r.hospitalReferenceSN=h.sn||'';
  if(old?.serviceOverrides)r.serviceOverrides=copy(old.serviceOverrides);
  if(p.action==='work_request_edit'){
   r.gubun=workKind(f.gubun||old.gubun||'A/S');
   if(!['A/S','점검'].includes(r.gubun))throw new Error('A/S 또는 점검을 선택하세요.');
   // The request follows the selected current DB row. Saved source snapshots and audit
   // events retain the original equipment serials independently.
   if(Object.hasOwn(f,'serviceOverrides')){
    const overrides:Obj={},db=(await values(['hospitalRef'])).filter(x=>x.origin!=='flow');
    for(const field of ['asType','ncare']){
     const value=text(f.serviceOverrides?.[field],120,field==='asType'?'AS 유/무상':'N-CARE');
     if(value&&!db.some(x=>String(x[field]||'').trim()===value)&&value!==old.serviceOverrides?.[field])throw new Error('병원정보DB에 없는 서비스 조건입니다. 최신 DB에서 선택하세요.');
     if(value)overrides[field]=value;
    }
    r.serviceOverrides=overrides;
   }
   if(old.hospitalKey!==h.key&&(old.hospitalName!==h.name||String(old.region||'')!==String(h.region||''))&&!p.acknowledgeHospitalChange)throw new Error('병원 변경 후에도 기존 댓글과 처리 결과가 유지됩니다. 변경할 병원을 확인하세요.');
  }
  if(!STATES.includes(r.status))throw new Error('알 수 없는 상태입니다.');
  completionFields(r,old?.status||'',who,now);
  if(['방문예정','처리중'].includes(r.status)&&(!r.visitAt||!r.engineer))throw new Error('방문 일시와 엔지니어가 필요합니다.');
  if(r.engineer&&!reference.engineers.includes(r.engineer)&&r.engineer!==old?.engineer)throw new Error('엔지니어 원본 목록에 없습니다. 동기화하세요.');
  if(r.sales&&r.sales!==old?.sales&&r.sales!==String(h.origin==='flow'?'':h.sales||'').trim()&&!(await values(['hospitalRef'])).some(x=>x.origin!=='flow'&&String(x.sales||'').trim()===r.sales))throw new Error('병원정보DB 영업 담당자 목록에서 선택하세요.');
  if(old&&old.hospitalId!==h.id&&(old.hospitalName!==h.name||String(old.region||'')!==String(h.region||''))&&p.action!=='work_request_edit'&&(await history(id)).length)throw new Error('이력이 있는 요청의 병원은 목록의 수정 모드에서 변경하세요.');
  const {duplicates,overlaps}=await conflicts(r);
  if((duplicates.length||overlaps.length)&&!p.acknowledgeDuplicates)return {response:{success:false,duplicate:true,candidates:duplicates,overlaps,error:'진행 중인 요청 또는 같은 엔지니어의 동일 방문 일시가 있습니다. 확인 후 저장하세요.'}};
  return {kind:old?'request_update':'request_create',before:old||null,request:r,hospital:h,requestEntry:original,checks:[selected],response:{success:true,request:r}};
 });}
 async function comment(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const original=await request(p.requestId),r=copy(original.value),oldEntry=p.historyId?await get('history',r.id,String(p.historyId)):null,old=oldEntry?.value;
  if(p.historyId&&(!old||old.kind!=='comment'))throw new Error('댓글을 찾지 못했습니다.');
  if(old&&old.author!==who.name&&who.level<3)throw new Error('본인 댓글 또는 관리자만 수정할 수 있습니다.');
  if(old&&String(old.revision)!==String(p.baseHistoryRevision))return {response:clash(old)};
  const lifecycle=typeof p.deleted==='boolean';
  if(old?.attachment?.kind==='inspection_pdf'&&!lifecycle)throw new Error('PDF 댓글은 내역서를 다시 생성하면 갱신됩니다.');
  if(lifecycle&&!old)throw new Error('삭제하거나 복원할 댓글을 찾지 못했습니다.');
  if(old?.deletedAt&&!lifecycle)throw new Error('삭제된 댓글입니다. 먼저 복원하세요.');
  const body=lifecycle?old.body:text(p.body,4000,'댓글');if(!body)throw new Error('댓글을 입력하세요.');const now=new Date().toISOString(),before=copy(r);
  const h={id:old?.id||crypto.randomUUID(),requestId:r.id,kind:'comment',body,author:old?.author||who.name,createdAt:old?.createdAt||now,updatedAt:now,updatedBy:who.name,revision:(old?.revision||0)+1};
  if(old?.attachment)Object.assign(h,{attachment:old.attachment,sourceRecordId:old.sourceRecordId});
  if(lifecycle)Object.assign(h,{deletedAt:p.deleted?now:'',deletedBy:p.deleted?who.name:''});
  r.revision++;r.updatedAt=now;r.updatedBy=who.name;
  const latest=(await history(r.id)).filter(x=>x.id!==h.id&&!x.deletedAt).concat(p.deleted?[]:[h]).sort((a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt)))[0];
  r.latest=latest?String(latest.source?.result||latest.body||'').slice(0,120):'';
  return {kind:lifecycle?(p.deleted?'comment_delete':'comment_restore'):old?'comment_update':'comment_add',before:old||null,requestEntry:original,checks:oldEntry?[oldEntry]:[],requestBefore:before,request:r,history:h,response:{success:true,request:r,history:h}};
 });}
 async function claim(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const reference=await refs(),engineer=who.engineer;
  if(!engineer||!reference.engineers.includes(engineer))throw new Error('앱 설치·알림 설정에서 본인의 담당자 연결을 먼저 확인하세요.');
  if(p.expectedEngineer!==engineer)throw new Error('담당자 연결이 변경되었습니다. 화면을 새로고침한 뒤 다시 가져오세요.');
  const original=await request(p.requestId),r=copy(original.value);
  if(String(r.revision)!==String(p.baseRevision)||r.engineer)return {response:clash(r)};
  if(!active(r))throw new Error('진행 중인 미배정 접수만 가져올 수 있습니다.');
  const before=copy(r);r.engineer=engineer;
  const {overlaps}=await conflicts(r);
  if(overlaps.length&&!p.acknowledgeDuplicates)return {response:{success:false,duplicate:true,candidates:[],overlaps,error:'같은 담당자의 방문 일정이 겹칩니다. 확인 후 다시 가져오세요.'}};
  r.revision++;r.updatedAt=new Date().toISOString();r.updatedBy=who.name;
  return {kind:'request_update',before,request:r,requestEntry:original,response:{success:true,request:r}};
 });}
 async function changeStatus(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const original=await request(p.requestId),r=copy(original.value);
  if(String(r.revision)!==String(p.baseRevision))return {response:clash(r)};
  const next=String(p.status||'');if(!STATES.includes(next))throw new Error('알 수 없는 상태입니다.');
  const before=copy(r),now=new Date().toISOString();r.status=next;completionFields(r,before.status,who,now);
  r.revision++;r.updatedAt=now;r.updatedBy=who.name;
  return {kind:'status_change',before,request:r,requestEntry:original,response:{success:true,request:r}};
 });}
 async function directResult(p:Obj,who:Actor){
  return mutate(p,who,async()=>{
   const original=await request(p.requestId),r=copy(original.value);
   if(String(r.revision)!==String(p.baseRevision))return {response:clash(r)};
   if(!who.uid||r.status==='취소')throw new Error('처리 권한과 접수 상태를 확인하세요.');
   const data=p.directResult,recordId=p.recordId?text(p.recordId,150,'기록 ID'):'cs_'+crypto.randomUUID();
   const link=await get('link',recordId);
   const existing=link.value?.requestId===r.id?await get('history',r.id,link.value.historyId):null;
   const old=existing?.value;
   if(p.recordId&&(!old||old.deletedAt||old.kind!=='result'||old.source?.recordId!==recordId||old.source.origin==='flow'))
    throw new Error('처리 결과와 연결된 원본을 선택하세요.');
   if(old&&String(old.revision)!==String(p.baseHistoryRevision))return {response:clash(old)};
   if(p.inventoryOnly){
    if(!old||old.source.origin==='cs-direct'||!p.inventory)throw new Error('교체 명세를 확인하세요.');
    const before=copy(r),now=new Date().toISOString();
    const h={...old,updatedBy:who.name,updatedAt:now,revision:old.revision+1};
    r.updatedAt=now;r.updatedBy=who.name;r.revision++;
    return {kind:'inventory_edit',compactResponse:true,before:old,requestEntry:original,requestBefore:before,
     request:r,history:h,checks:[link,existing],response:{success:true,request:r,history:h}};
   }
   if(old&&old.source.origin!=='cs-direct')throw new Error('직접 등록한 처리 결과를 선택하세요.');
   if(old&&!p.inventory)throw new Error('기존 교체 내역을 확인하세요.');
   const deferred=!old&&!p.inventory&&data.inventoryDeferred===true;
   if(!p.inventory&&!deferred)throw new Error('재고 명세 또는 확인 대기 여부를 선택하세요.');
   const date=text(data.date,10,'처리일'),engineer=text(who.level<3?who.engineer||who.name:data.engineer,80,'실제 처리자');
   datetime(date+'T12:00',true,'처리일');
   if(date>new Date(Date.now()+32400000).toISOString().slice(0,10))throw new Error('처리일은 한국 시간 기준 오늘까지 입력할 수 있습니다.');
   if(!engineer||who.level<3&&engineer!==(who.engineer||who.name))throw new Error('본인 처리 내역만 등록할 수 있습니다.');
   if(old&&who.level<3&&old.source.authorId!==who.uid)throw new Error('본인이 등록한 처리 결과만 수정할 수 있습니다.');
   const now=new Date().toISOString(),before=copy(r);
   const source={origin:'cs-direct',recordId,version:crypto.randomUUID(),authorId:old?.source.authorId||who.uid,
    date,engineer,gubun:r.gubun==='점검'?'점검':'A/S',sn:old?.source.sn??(data.deviceSn?inventoryDevice(r,data.deviceSn):r.sn||''),
    hospitalId:old?.source.hospitalId||r.hospitalId,createdAt:old?.createdAt||now,
    detail:text(data.detail,4000,'처리 내용'),result:text(data.result,500,'처리 결과'),
    inventoryDeferred:deferred,part:deferred?'재고 확인 대기':p.inventory?.lines?.length?'재고 명세 '+p.inventory.lines.length+'행':'없음'};
   if(!source.detail||!source.result)throw new Error('처리 내용과 결과를 입력하세요.');
   const h={id:old?.id||crypto.randomUUID(),requestId:r.id,kind:'result',source,body:source.detail,
    memo:text(p.memo,2000,'보완 메모'),author:old?.author||who.name,createdAt:old?.createdAt||now,
    updatedBy:who.name,updatedAt:now,revision:(old?.revision||0)+1};
   r.status=p.complete||r.status==='완료'?'완료':'결과확인';
   r.updatedAt=now;r.updatedBy=who.name;r.revision++;r.latest=source.result;r.gubun=source.gubun;
   completionFields(r,before.status,who,now);
   return {kind:'result_save',compactResponse:true,before:old||null,requestEntry:original,requestBefore:before,
    request:r,history:h,link:recordId,checks:[link,...(existing?[existing]:[])],response:{success:true,request:r,history:h}};
  });
 }
 async function result(p:Obj,who:Actor,automatic=false){return mutate(p,who,async()=>{
  const original=await request(p.requestId),r=copy(original.value);
  if(String(r.revision)!==String(p.baseRevision))return {response:clash(r)};
  const src=await get('source',r.hospitalName,String(p.recordId)),s=src.value;
  if(!s||!kind(s))throw new Error('A/S 또는 점검 기록을 선택하세요.');
  if(s.version!==p.sourceVersion)throw new Error('Handover 원본이 바뀌었습니다. 다시 불러와 확인하세요.');
  if(p.action==='work_field_result_link'&&(!Number.isFinite(Date.parse(s.observedAt||''))||Date.now()-Date.parse(s.observedAt)>120000))throw new Error('저장된 Handover 원본을 먼저 확인하세요.');
  const binding=await sourceLink(s.recordId),linked=binding.entry;
  if(automatic){
   const same=await indexes.ready()?await indexes.visits(r.hospitalName,r.visitAt?.slice(0,10)||''):await values(['request']);
   const plan=autoSources(r,same,await sources(r.hospitalName)),hs=(await history(r.id)).filter(h=>h.kind==='result'&&h.source?.origin!=='cs-direct');
   if(!['접수','방문예정','처리중','결과확인'].includes(r.status)||!plan.matches.some(x=>x.recordId===s.recordId)||!s.result||hs.some(h=>!plan.matches.some(x=>x.recordId===h.source.recordId)||h.source.recordId===s.recordId)||binding.inUse)return {response:{success:false,skipped:true}};
  }
  if(binding.inUse&&linked.value.requestId!==r.id)throw new Error('이 결과는 다른 접수에 연결되어 있습니다. 해당 접수를 먼저 확인하세요.');
  const oldEntry=linked.value?.requestId===r.id?await get('history',r.id,linked.value.historyId):null,old=oldEntry?.value;
  if(old&&String(old.revision)!==String(p.baseHistoryRevision||0))return {response:clash(old)};
  const now=new Date().toISOString(),before=copy(r),h:Obj={id:old?.id||crypto.randomUUID(),requestId:r.id,kind:'result',source:s,body:s.detail||'',memo:automatic||p.action==='work_field_result_link'?old?.memo||'':text(p.memo,2000,'보완 메모'),auto:automatic||old?.auto||false,author:old?.author||who.name,createdAt:old?.createdAt||now,updatedAt:now,updatedBy:who.name,revision:(old?.revision||0)+1};
  if(old){const review=await sourceReview(old,s,r.status==='완료',now);if(review)h.sourceReview=review;r.handoverReviewCount=Math.max(0,Number(r.handoverReviewCount||0)+(review?.pending?1:0)-(old.sourceReview?.pending?1:0));}
  r.revision++;r.updatedAt=now;r.updatedBy=who.name;r.latest=s.result||s.detail?.slice(0,120)||'';r.gubun=workKind(s.gubun);
  r.status=p.complete||r.status==='완료'?'완료':p.action==='work_field_result_link'&&['보류','취소'].includes(r.status)?r.status:'결과확인';
  if(p.complete){r.completedAt=r.completedAt||now;r.completedBy=r.completedBy||who.name;}
  return {kind:automatic?'result_auto':'result_save',...(p.action==='work_field_result_link'?{compactResponse:true}:{}),before:old||null,requestEntry:original,requestBefore:before,request:r,history:h,link:s.recordId,...(s.pdf?{pdfPending:{hospitalName:s.hospitalName,recordId:s.recordId}}:{}),checks:[src,linked,...(binding.owner?[binding.owner]:[]),...(oldEntry?[oldEntry]:[])],response:{success:true,request:r,history:h}};
 });}
 async function lifecycle(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const original=await request(p.requestId,p.action==='work_restore'),r=copy(original.value);
  if(String(r.revision)!==String(p.baseRevision))return {response:clash(r)};
  const before=copy(r),now=new Date().toISOString();
  if(p.action==='work_complete'){
   r.status='완료';completionFields(r,before.status,who,now);
  }else{
   if(who.level<3&&r.createdBy!==who.name)throw new Error('접수 등록자 또는 관리자만 삭제·복원할 수 있습니다.');
   if(p.action==='work_restore'){
    if(!r.deletedAt)throw new Error('휴지통에 있는 접수가 아닙니다.');
    r.deletedAt='';r.deletedBy='';r.restoredAt=now;r.restoredBy=who.name;
    const {duplicates:candidates,overlaps}=await conflicts(r);
    if((candidates.length||overlaps.length)&&!p.acknowledgeDuplicates)return {response:{success:false,duplicate:true,candidates,overlaps,error:'복원하면 진행 중인 요청 또는 방문 일정과 겹칩니다. 확인 후 복원하세요.'}};
   }else{r.deletedAt=now;r.deletedBy=who.name;}
  }
  r.revision++;r.updatedAt=now;r.updatedBy=who.name;
  return {kind:p.action.slice(5),before,requestEntry:original,request:r,response:{success:true,request:r}};
 });}
 async function cleanupPurge(r:Obj){
  await kv.delete(key('inspectionLinks',r.id));
  await removeRequestNotifications(kv,r.id);
  // Primary records and old retry payloads are removed in bounded, resumable transactions.
  for await(const e of kv.list({prefix:key('history',r.id)})){
   const binding=e.value.source?.recordId?await get('link',e.value.source.recordId):null;
   let tx=kv.atomic().check(e).delete(e.key);
   if(binding?.value?.requestId===r.id)tx=tx.check(binding).delete(binding.key);
   if(!(await tx.commit()).ok)throw new Error('삭제 정리를 다시 시도합니다.');
  }
  for await(const e of kv.list({prefix:key('audit',r.id)}))if(e.value.kind!=='purge')if(!(await kv.atomic().check(e).delete(e.key).commit()).ok)throw new Error('삭제 이력 정리를 다시 시도합니다.');
  for(const table of ['operation','change','outbox'])for await(const e of typeof kv.purgeRelated==='function'
   ?await kv.purgeRelated(key(table),r.id):kv.list({prefix:key(table)})){
   const target=table==='operation'?e.value.response?.request:e.value.request;
   if(target?.id!==r.id||target.purgedAt)continue;
   const clean=table==='operation'?{...e.value,response:{success:false,deleted:true,purged:true,current:r,error:'영구 삭제된 접수입니다. 복원할 수 없습니다.'}}:table==='change'?{seq:e.value.seq,request:r}:{id:e.value.id,seq:e.value.seq,actor:e.value.actor,at:e.value.at,kind:'purge',request:r,response:{success:true,request:r}};
   if(!(await kv.atomic().check(e).set(e.key,clean).commit()).ok)throw new Error('삭제 전달 기록 정리를 다시 시도합니다.');
  }
  const task=await get('purgeCleanup',r.id);if(task.value)await kv.atomic().check(task).delete(task.key).commit();
 }
 async function purge(p:Obj,who:Actor){
  if(who.level<3)throw new Error('관리자만 휴지통을 비울 수 있습니다.');
  if(p.confirmPermanentDelete!==true)throw new Error('영구 삭제 대상과 복원 불가 안내를 확인하세요.');
  const output=await mutate(p,who,async()=>{
   const original=await request(p.requestId,true),r=original.value;
   if(!r.deletedAt)throw new Error('휴지통의 접수만 영구 삭제할 수 있습니다.');
   if(String(r.revision)!==String(p.baseRevision))return {response:clash(r)};
   const now=new Date().toISOString(),marker={id:r.id,hospitalId:r.hospitalId,revision:r.revision+1,deletedAt:r.deletedAt,purgedAt:now,purgedBy:who.name,updatedAt:now};
   return {kind:'purge',request:marker,checks:[original],response:{success:true,request:marker,purged:true}};
  });
  if(output.success&&typeof kv.purgeRelated!=='function')try{await cleanupPurge(output.request);}catch{output.cleanupPending=true;}
  return output;
 }
 async function drainPurgeCleanup(){
  for(const r of await values(['purgeCleanup'],{limit:2})){
   try{await cleanupPurge(r);}catch{console.warn('work_purge_cleanup_pending');}
  }
 }
 async function detail(p:Obj,reference?:Obj,who?:Actor){
  const e=await request(p.id,true),r=e.value;
  const limit=100,his=kv.list({prefix:key('history',r.id)},{limit,cursor:p.historyCursor||undefined}),audit=kv.list({prefix:key('audit',r.id)},{limit,cursor:p.auditCursor||undefined,reverse:true});
  const hs:Obj[]=[],logs:Obj[]=[];for await(const x of his){const h=x.value;if(h.kind==='result'&&h.source?.recordId){const doc=(await get('document',h.source.recordId)).value;if(doc)h.source={...h.source,pdf:doc.pdf};}hs.push(h);}for await(const x of audit){const ev=x.value;logs.push({id:ev.id,kind:ev.kind,at:ev.at||ev.request.updatedAt,actor:ev.actor||ev.request.updatedBy,before:ev.before,requestBefore:ev.requestBefore,after:ev.history||ev.request});}
  logs.reverse();const ref=reference??await refs();
  if(options.inventoryEnabled===true)await attachInventoryDetails(kv,hs,who);
  return {success:true,request:r,history:hs,logs,requests:(await hospitalRequests(r.hospitalId)).filter(live),historyCursor:hs.length===limit?his.cursor:null,auditCursor:logs.length===limit?audit.cursor:null,updatedAt:new Date().toISOString(),sourceCheckedAt:ref?.sourceCheckedAt||'',storage:'kv'};
 }
 async function bootstrap(p:Obj,who:Actor,meta:Obj,reference:Obj){
  const it=kv.list({prefix:key('request')},{limit:200,cursor:p.pageCursor||undefined}),requests:Obj[]=[];
  for await(const e of it)requests.push(e.value);
  return {...await roster.read(p.rosterMonth),success:true,storage:'kv',requests,revision:String(p.snapshotSeq??meta.seq),pageCursor:requests.length===200?it.cursor:null,hospitals:await values(['hospitalRef']),engineers:reference.engineers,who,referencesIncluded:true,queryIndexReady:await indexes.ready(),updatedAt:new Date().toISOString(),sourceCheckedAt:reference.sourceCheckedAt||'',bridgeStatus:(await get('bridgeStatus')).value};
 }
 async function sync(p:Obj,meta:Obj,reference:Obj){
  const after=Number(p.revision||0),upper=Number(p.snapshotSeq??meta.seq);
  if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(upper)||upper<after||upper>meta.seq)return {success:false,code:'REVISION_INVALID',error:'동기화 기준이 잘못됐습니다. 전체 동기화를 실행하세요.'};
  const rows:Obj[]=[],it=kv.list({start:key('change',after+1),end:key('change',upper+1)},{limit:100});for await(const e of it)rows.push(e.value);
  const map=new Map();rows.filter(x=>x.request).forEach(x=>map.set(x.request.id,x.request));const revision=rows.length?rows.at(-1)!.seq:after;
  return {...await roster.read(p.rosterMonth),success:true,storage:'kv',requests:[...map.values()],revision:String(revision),snapshotSeq:String(upper),nochange:!rows.length,more:revision<upper,queryIndexReady:await indexes.ready(),hospitals:await values(['hospitalRef']),engineers:reference.engineers,updatedAt:new Date().toISOString(),sourceCheckedAt:reference.sourceCheckedAt||'',bridgeStatus:(await get('bridgeStatus')).value};
 }
 async function flowContext(writing=false){return {hospitals:await values(['hospitalRef']),requests:writing?null:await values(['request']),imports:writing?null:new Map((await values(['flowImport'])).map(r=>[r.sourceId,r]))};}
 async function flowPlan(row:Obj,context:Obj){
  const parsed=parseFlowRow(row),occurrence=Number(row.occurrence||1);if(!Number.isSafeInteger(occurrence)||occurrence<1||occurrence>100)throw new Error('원본 중복 순번을 확인하세요.');
  const sourceId=await hash([row.hospitalName,row.content,row.status,row.engineer,row.visitAt,row.cs,occurrence]);
  const previous=context.imports?context.imports.get(sourceId):(await get('flowImport',sourceId)).value;
  const found=matchFlowHospital(parsed,context.hospitals);
  const legacyId='flow_h_'+(await hash([flowName(parsed.hospitalName),parsed.source.sn])).slice(0,32);
  const hospital=found.hospital||{id:legacyId,key:legacyId,name:parsed.hospitalName,sn:parsed.source.sn,region:'',sales:'',asType:'',ncare:'',origin:'flow'};
  const candidates=(context.requests||await hospitalRequests(hospital.id)).filter((r:Obj)=>live(r)&&!r.flowImport&&r.hospitalId===hospital.id&&r.visitAt?.slice(0,10)===parsed.visitAt.slice(0,10));
  const exact=candidates.filter((r:Obj)=>r.visitAt===parsed.visitAt);
  return {sourceId,parsed,hospital,match:found.match,previous,target:exact.length===1?exact[0]:null,candidates:exact.length===1?[]:candidates};
 }
 async function flowPreview(p:Obj,who:Actor){
  if(who.level<3)throw new Error('관리자만 Flow 데이터를 이전할 수 있습니다.');
  if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>1000)throw new Error('이전할 원본 1~1000건을 선택하세요.');
  const context=await flowContext(),items=[],ids=new Set(),targets=new Set();
  for(const row of p.rows){const plan=await flowPlan(row,context);if(ids.has(plan.sourceId))throw new Error('원본 중복 순번이 겹칩니다.');ids.add(plan.sourceId);
   let target=plan.target;if(target&&targets.has(target.id)){plan.candidates=[target];target=null;}if(target)targets.add(target.id);
   items.push({sourceId:plan.sourceId,sourceRow:row.sourceRow,hospitalName:plan.parsed.hospitalName,canonicalName:plan.hospital.name,match:plan.match,gubun:plan.parsed.gubun,status:plan.parsed.status,visitAt:plan.parsed.visitAt,symptom:plan.parsed.symptom,engineer:plan.parsed.engineer,cs:plan.parsed.cs,alreadyImported:!!plan.previous,targetRequestId:target?.id||'',targetRevision:target?.revision||0,candidates:plan.candidates.map((r:Obj)=>({id:r.id,hospitalName:r.hospitalName,visitAt:r.visitAt,status:r.status,engineer:r.engineer,revision:r.revision,symptom:r.symptom}))});
  }return {success:true,items};
 }
 async function flowImport(p:Obj,who:Actor){
  if(who.level<3)throw new Error('관리자만 Flow 데이터를 이전할 수 있습니다.');
  if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>10)throw new Error('한 번에 1~10건씩 이전하세요.');
  const context=await flowContext(true),results=[];
  for(const input of p.rows){
   try{
    const plan=await flowPlan(input.row,context);
    if(plan.previous){results.push({success:true,skipped:true,sourceId:plan.sourceId,requestId:plan.previous.requestId});continue;}
    const targetId=input.targetRequestId||'';
    if(plan.candidates.length&&!targetId&&!input.separateRequest)throw new Error('같은 병원·날짜의 기존 접수를 확인하세요.');
    if(plan.target&&!targetId&&!input.separateRequest)throw new Error('같은 방문일시의 기존 접수를 선택하세요.');
    const operation={action:'work_flow_import',row:input.row,targetRequestId:targetId,targetRevision:input.targetRevision||0,separateRequest:!!input.separateRequest,operationId:'flow_'+plan.sourceId};
    const output=await mutate(operation,who,async()=>{
     const marker=await get('flowImport',plan.sourceId);if(marker.value)return {response:{success:false,error:'다른 관리자에 의해 이미 이전되었습니다. 다시 미리보기를 확인하세요.'}};
     const original=targetId?await request(targetId):null,old=original?.value;
     if(old&&(old.hospitalId!==plan.hospital.id||old.visitAt?.slice(0,10)!==plan.parsed.visitAt.slice(0,10)))throw new Error('기존 접수의 병원·날짜가 다릅니다.');
     if(old&&Number(old.revision)!==Number(input.targetRevision))return {response:clash(old)};
     const now=new Date().toISOString(),x=plan.parsed,id=old?.id||'flow_'+plan.sourceId,r=old?copy(old):{id,hospitalId:plan.hospital.id,hospitalKey:plan.hospital.key,hospitalName:plan.hospital.name,sn:plan.hospital.sn||'',region:plan.hospital.region||'',symptom:x.symptom,cs:x.cs,engineer:x.engineer,sales:plan.hospital.sales||'',registeredAt:x.visitAt,visitAt:x.visitAt,deadline:'',status:x.status,createdAt:now,createdBy:x.cs,updatedAt:now,updatedBy:who.name,revision:0,latest:'',completedAt:'',completedBy:'',gubun:x.gubun,flowImport:{sourceId:plan.sourceId,sourceHospitalName:x.hospitalName,sourceRow:input.row.sourceRow,sourceStatus:input.row.status,importedAt:now,importedBy:who.name}};
     r.revision++;r.updatedAt=now;r.updatedBy=who.name;
     const origin={sourceId:plan.sourceId,sourceRow:input.row.sourceRow,hospitalName:x.hospitalName,status:input.row.status,engineer:x.engineer,cs:x.cs,visitAt:x.visitAt};
     const rawBody='[Flow 이전 원문]\n원본 병원: '+x.hospitalName+'\n원본 상태: '+input.row.status+'\n담당 엔지니어: '+(x.engineer||'미기록')+'\n접수 담당: '+x.cs+'\n방문일시: '+x.visitAt+'\n\n'+x.raw;
     const h:Obj={id:'flow_history_'+plan.sourceId,requestId:id,kind:old||x.status!=='완료'?'comment':'result',author:x.cs,createdAt:new Date(x.visitAt+':00+09:00').toISOString(),updatedAt:now,updatedBy:who.name,revision:1,flowImport:origin};
     if(h.kind==='result'){h.source={...x.source,hospitalName:r.hospitalName,recordId:'flow_'+plan.sourceId,version:plan.sourceId};h.body=x.source.detail;h.memo=rawBody;h.auto=false;}
     else h.body=rawBody;
     if(!old)r.latest=x.source.result||x.source.detail.slice(0,120)||x.symptom.slice(0,120);
     return {kind:'flow_import',before:old||null,request:r,history:h,hospital:plan.hospital,flowImport:origin,checks:[marker,...(original?[original]:[])],response:{success:true,request:r,history:h,sourceId:plan.sourceId,merged:!!old}};
    });
    results.push(output);
    if(!output.success&&output.retrySameOperation)break;
   }catch(e:any){results.push({success:false,error:e.message,sourceRow:input.row?.sourceRow});}
  }return {success:true,results};
 }
 async function relinkPlan(input:Obj,hospitals:Obj[],context?:Obj){
  const sourceId=text(input.sourceId,64,'Flow 원본 식별자');
  if(!/^[a-f0-9]{64}$/.test(sourceId))throw new Error('Flow 원본 식별자를 확인하세요.');
  const marker=context?context.imports.get(sourceId):(await get('flowImport',sourceId)).value;
  const entry=marker?.requestId?(context?{value:context.requests.get(marker.requestId)}:await get('request',marker.requestId)):null,r=entry?.value;
  if(!r||!live(r))return {skip:'삭제되었거나 이전되지 않은 접수',sourceId};
  if(r.id!=='flow_'+sourceId&&r.flowImport?.sourceId!==sourceId)return {skip:'기존 접수에 추가한 이력은 병원을 변경하지 않습니다.',sourceId};
  const originalName=r.flowImport?.sourceHospitalName||marker.hospitalName;
  if(/데모/i.test(originalName||r.hospitalName))return {skip:'데모 장비 제외',sourceId};
  if(originalName!==input.originalName)throw new Error('보정 파일과 엑셀 원본 병원명이 다릅니다.');
  const candidates=hospitals.filter(h=>h.origin!=='flow'&&h.name===input.targetName);
  if(!candidates.length)throw new Error('병원 기준에 없는 이름입니다: '+input.targetName);
  const h=candidates.find(h=>h.key===input.targetKey)||candidates.find(h=>h.sn===r.sn)||candidates.sort((a,b)=>String(a.key).localeCompare(String(b.key)))[0];
  if(input.targetKey&&h.key!==input.targetKey)throw new Error('병원 기준 정보가 변경되었습니다. 다시 확인하세요.');
  if(r.hospitalId===h.id&&r.hospitalKey===h.key&&r.hospitalName===h.name)return {skip:'이미 연결됨',sourceId};
  return {sourceId,entry,r,h};
 }
 async function flowRelinkPreview(p:Obj,who:Actor){
  if(who.level<3)throw new Error('관리자만 Flow 병원 연결을 보정할 수 있습니다.');
  if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>1000)throw new Error('보정할 원본 1~1000건을 선택하세요.');
  const hospitals=await values(['hospitalRef']),context={imports:new Map((await values(['flowImport'])).map(x=>[x.sourceId,x])),requests:new Map((await values(['request'])).map(x=>[x.id,x]))},items=[],skipped=[],errors=[],seen=new Set();
  for(const input of p.rows){try{
   if(seen.has(input.sourceId))throw new Error('중복된 원본 식별자입니다.');seen.add(input.sourceId);
   const plan=await relinkPlan(input,hospitals,context);
   if(plan.skip){skipped.push({sourceId:plan.sourceId,reason:plan.skip});continue;}
   items.push({...input,requestId:plan.r.id,baseRevision:plan.r.revision,targetKey:plan.h!.key,previousName:plan.r.hospitalName,visitAt:plan.r.visitAt,sn:plan.r.sn});
  }catch(e:any){errors.push({sourceId:input.sourceId,error:e.message});}}
  return {success:true,items,skipped,errors};
 }
 async function flowRelink(p:Obj,who:Actor){
  if(who.level<3)throw new Error('관리자만 Flow 병원 연결을 보정할 수 있습니다.');
  if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>10)throw new Error('한 번에 1~10건씩 보정하세요.');
  const hospitals=await values(['hospitalRef']),results=[];
  for(const input of p.rows){try{
   const operation={...input,action:'work_flow_relink',operationId:'relink_'+(await hash(input)).slice(0,64)};
   const result=await mutate(operation,who,async()=>{
    const plan=await relinkPlan(input,hospitals);
    if(plan.skip)return {response:{success:false,error:plan.skip}};
    const {r:old,entry}=plan,reference=await get('hospitalRef',plan.h!.key);
    if(!reference.value||reference.value.id!==plan.h!.id||reference.value.name!==plan.h!.name||reference.value.origin==='flow')throw new Error('병원 기준 정보가 변경되었습니다. 다시 확인하세요.');
    const h=reference.value;
    if(old.id!==input.requestId)throw new Error('이전 접수 식별자가 변경되었습니다.');
    if(Number(old.revision)!==Number(input.baseRevision))return {response:clash(old)};
    const r={...copy(old),hospitalId:h.id,hospitalKey:h.key,hospitalName:h.name,region:h.region||'',sales:old.sales||h.sales||'',revision:old.revision+1,updatedAt:new Date().toISOString(),updatedBy:who.name};
    // Historical device serials, request fields, histories and source ownership remain intact.
    return {kind:'hospital_relink',before:old,request:r,hospital:h,checks:[entry,reference],response:{success:true,request:r,sourceId:input.sourceId}};
   });results.push(result);
  }catch(e:any){results.push({success:false,sourceId:input.sourceId,error:e.message});}}
  return {success:true,results};
 }
 async function reviewSource(p:Obj,who:Actor){return mutate(p,who,async()=>{
  const current=await request(p.requestId),r=current.value,entry=await get('history',r.id,text(p.historyId,120,'처리 이력'));
  if(r.revision!==p.baseRevision||entry.value?.revision!==p.baseHistoryRevision)return {response:clash(r)};
  const old=entry.value;
  if(old?.kind!=='result'||old.source?.origin==='flow'||!old.sourceReview?.pending)throw new Error('확인할 Handover 변경이 없습니다.');
  const src=await get('source',old.source.hospitalName,old.source.recordId),owner=await sourceLink(old.source.recordId);
  if(src.value?.version!==p.sourceVersion||old.source.version!==p.sourceVersion||owner.entry.value?.requestId!==r.id)throw new Error('원본이 다시 변경되었습니다. 최신 내용과 비교한 뒤 확인하세요.');
  const checked=Date.parse(src.value.observedAt||'');
  if(!Number.isFinite(checked)||Date.now()-checked>120000||checked>Date.now()+60000)throw new Error('최신 Handover 원본을 먼저 확인하세요.');
  const now=new Date().toISOString(),next={...copy(r),revision:r.revision+1,updatedAt:now,updatedBy:who.name,handoverReviewCount:Math.max(0,Number(r.handoverReviewCount||0)-1)};
  const h={...copy(old),revision:old.revision+1,updatedAt:now,updatedBy:who.name,sourceReview:{...old.sourceReview,pending:false,reviewedAt:now,reviewedBy:who.name}};
  return {kind:'result_source_review',compactResponse:true,before:old,requestBefore:r,request:next,history:h,checks:[current,entry,src,owner.entry],response:{success:true,request:next,history:h}};
 });}
 async function documentStatus(p:Obj){
  const r=(await request(p.requestId)).value;
  if(!p.recordId){
   const entries=await history(r.id);
   const attached=new Set(entries.filter(h=>!h.deletedAt&&h.kind==='comment'&&h.attachment?.kind==='inspection_pdf').map(h=>h.sourceRecordId));
   const records=entries.filter(h=>!h.deletedAt&&h.kind==='result'&&!['flow','cs-direct'].includes(h.source?.origin)).map(h=>({recordId:h.source.recordId,sn:h.source.sn||'',date:h.source.date||'',hasPdf:attached.has(h.source.recordId)}));
   if(records.length>100)throw new Error('연결된 현장 기록이 많습니다. 처리 이력에서 해당 장비를 선택하세요.');
   return {success:true,request:r,records};
  }
  const recordId=text(p.recordId,120,'원본 기록'),registered=await get('document',recordId),owner=await sourceLink(recordId);
  if(registered.value){const doc=registered.value;if(doc.requestId&&doc.requestId!==r.id||owner.inUse&&owner.entry.value?.requestId!==r.id)throw new Error('이 문서는 다른 접수에 연결되어 있습니다.');const comment=(await get('history',r.id,'pdf_'+await hash(recordId))).value,pdf=doc.pdf,matches=!p.sha256||pdf.sha256===p.sha256;return {success:true,request:r,source:{...((await get('source',doc.context.hospitalName,recordId)).value||doc.context),recordId,pdf},documentVersions:await values(['documentVersion',recordId]),sourceLinked:owner.entry.value?.requestId===r.id,documentRegistered:true,pdfStored:matches,commentAttached:!!(matches&&!comment?.deletedAt&&comment?.attachment?.sha256===pdf.sha256),commentDeleted:!!comment?.deletedAt,documentChanged:!!(p.sha256&&pdf.sha256!==p.sha256)};}
  if(owner.entry.value?.requestId!==r.id)throw new Error('해당 현장 기록이 이 접수에 연결되어 있지 않습니다. 원본 연결을 확인하세요.');
  const h=(await get('history',r.id,owner.entry.value.historyId)).value;
  if(h?.kind!=='result'||h.source?.recordId!==recordId||h.source.origin==='flow')throw new Error('연결된 Handover 처리 기록을 확인하세요.');
  const pointer=await get('sourceIndex',recordId),source=(await get('source',pointer.value?.hospitalName||h.source.hospitalName,recordId)).value;
  if(!source)throw new Error('Handover 원본을 확인하지 못했습니다. 다시 불러오세요.');
  const pdf=source.pdf,comment=(await get('history',r.id,'pdf_'+await hash(recordId))).value;
  const matches=!!pdf&&(!p.sha256||pdf.sha256===p.sha256);
  return {success:true,request:r,source,historyId:h.id,historyRevision:h.revision,sourceLinked:true,pdfStored:matches,commentAttached:!!(matches&&!comment?.deletedAt&&comment?.attachment?.sha256===pdf.sha256&&comment?.attachment?.revision===pdf.revision),commentDeleted:!!comment?.deletedAt,documentChanged:!!(p.sha256&&pdf&&pdf.sha256!==p.sha256)};
 }
 async function handle(p:Obj,who:Actor){
  try{
   // Reuse only this call's access and readiness snapshots. Never cache them across users or requests.
   const reference=await access(who),meta=await status();
   if((p.inventory!==undefined||p.directResult!==undefined||p.inventoryOnly)&&(options.inventoryEnabled!==true||p.action!=='work_result_save'||!who.uid))
    throw new Error('재고 연동을 사용할 수 없습니다.');
   if(!meta.ready)throw new Error('업무 데이터 전환 중입니다.');
   switch(p.action){
    case 'work_memo_save':case 'work_memo_archive':case 'work_memo_counts':case 'work_memo_summary':case 'work_memo_list':return await memos(p,who);
    case 'work_review_config':return await review.config(who);
    case 'work_review_get':return await review.read(p,who);
    case 'work_review_history':return await review.history(p,who);
    case 'work_review_save':return await review.save(p,who);
    case 'work_review_receipt':return await review.receipt(p,who);
    case 'work_review_inbox':return await review.inbox(p,who);
    case 'work_review_activate':return await review.activate(who);
    case 'work_index_prepare':return await indexes.prepare();
    case 'work_bootstrap':return await bootstrap(p,who,meta,reference);
    case 'work_sync':return await sync(p,meta,reference);
    case 'work_roster':return await roster.read(p.rosterMonth);
    case 'work_roster_save':case 'work_roster_delete':return await roster.save(p,who);
    case 'work_flow_preview':return await flowPreview(p,who);
    case 'work_flow_import':return await flowImport(p,who);
    case 'work_flow_relink_preview':return await flowRelinkPreview(p,who);
    case 'work_flow_relink':return await flowRelink(p,who);
    case 'work_detail':return await detail(p,reference,who);
    case 'work_inventory_previous':return await previousInstall(p,who);
    case 'work_inspection_links':return await createInspectionLinks(kv)(p);
    case 'work_document_status':return await documentStatus(p);
    case 'work_document_retry':await reconcileDocuments();return await documentStatus(p);
    case 'work_save':case 'work_request_edit':{
     const saved=await save(p,who);
     if(!saved.success||!p.id)return saved;
     // The user edit is already committed. Matching failure must never make it look unsaved.
     try{
      const autoMatch=await processPendingMatches(),workDetail=await detail({id:saved.request.id},reference,who);
      return {...saved,request:workDetail.request,workDetail,autoMatch:{linked:autoMatch.linked,skipped:autoMatch.skipped},...(autoMatch.failed||autoMatch.pending?{autoMatchPending:true}:{})};
     }catch{return {...saved,autoMatchPending:true};}
    }
    case 'work_status':return await changeStatus(p,who);
    case 'work_claim':return await claim(p,who);
    case 'work_source_review':return await reviewSource(p,who);
    case 'work_history_add':case 'work_history_update':return await comment(p,who);
    case 'work_result_save':case 'work_field_result_link':{
     const saved=p.directResult||p.inventoryOnly?await directResult(p,who):await result(p,who);if(!saved.success)return saved;
     if(p.directResult||p.inventoryOnly){
      try{
       const workDetail=await detail({id:p.requestId},reference,who);
       return {...saved,request:workDetail.request,workDetail,history:workDetail.history.find((h:Obj)=>h.id===saved.history.id)||saved.history};
      }catch{return saved;}
     }
     try{await reconcilePdfAttachments(p.requestId);const workDetail=await detail({id:p.requestId},reference,who);return {...saved,request:workDetail.request,workDetail};}catch{return saved;}
    }
    case 'work_complete':case 'work_delete':case 'work_restore':{
     const saved=await lifecycle(p,who);if(!saved.success||p.action==='work_complete')return saved;
     try{await processPendingMatches();return {...saved,request:(await request(p.requestId,true)).value};}catch{return {...saved,autoMatchPending:true};}
    }
    case 'work_purge':return await purge(p,who);
    default:throw new Error('지원하지 않는 업무 API입니다.');
   }
  }catch(e:any){return {success:false,error:e.message||'업무 처리 실패',code:e.code,retrySameOperation:!!e.retrySameOperation,deleted:!!e.deleted,purged:!!e.purged,current:e.current};}
 }
 async function ingestSources(items:Obj[],checkedAt=new Date().toISOString(),requestId?:string){
  const activation=await notificationActivation(kv);
  for(const item of items){let s:Obj={...item,gubun:workKind(item.gubun)};if(s.pdf)s.pdf=inspectionPdf(s.pdf);if(!s.recordId||!s.hospitalName||!kind(s)||s.recordId.startsWith('legacy_'))continue;const incoming=copy(s);for(let tries=0;tries<12;tries++){s=copy(incoming);
   const index=await get('sourceIndex',s.recordId),binding=await sourceLink(s.recordId);
   const linkedHistory=binding.entry.value?await get('history',binding.entry.value.requestId,binding.entry.value.historyId):null;
   const previousName=index.value?.hospitalName||linkedHistory?.value?.source?.hospitalName||s.hospitalName;
   const previous=await get('source',previousName,s.recordId),old=previousName===s.hospitalName?previous:await get('source',s.hospitalName,s.recordId),meta=await get('meta');
   const observed=index.value?.observedAt||previous.value?.observedAt||old.value?.observedAt;
   if(observed&&(!s.observedAt||observed>s.observedAt))break;
   const policy=await get('reviewPolicy'),canonical=await get('reviewRecord',s.recordId);
   let record=canonical.value,exception:Obj|null=null;
   if(policy.value?.active||record){
    if(!record){const baseline=reviewBody(linkedHistory?.value?.source||previous.value||s);record={recordId:s.recordId,original:baseline,published:baseline,bodyVersion:await bodyHash(baseline),originalVersion:await bodyHash(baseline),reviewVersion:0,provenance:previous.value||linkedHistory?.value?'이전 연동본':'현장 최초 저장본',originalMetadata:{author:s.originalAuthor||'',createdAt:s.createdAt||'',legacyVersion:s.version||''}};}
    if(await bodyHash(s)!==record.originalVersion)exception={source:copy(s),reason:'IMMUTABLE_SOURCE_CHANGED',receivedAt:checkedAt};
    s={...s,...record.published,version:record.bodyVersion,bodyVersion:record.bodyVersion,schemaVersion:2,reviewVersion:record.reviewVersion,reviewedBy:record.reviewedBy||'',reviewedAt:record.reviewedAt||''};
   }
   const document=await get('document',s.recordId);
   if(document.value)s.pdf=document.value.pdf;
   // Source changes invalidate in-flight automatic matching as well as older source deliveries.
   let tx=kv.atomic().check(old,previous,index,meta,binding.entry,...(linkedHistory?[linkedHistory]:[])).set(old.key,bounded(s)).set(index.key,{hospitalName:String(old.key[2]),observedAt:s.observedAt||''}).set(key('sourcePending',s.recordId),{hospitalName:String(old.key[2]),recordId:s.recordId}).set(meta.key,{...(meta.value||{ready:false,seq:0}),sourceGeneration:Number(meta.value?.sourceGeneration||0)+1});
   tx=tx.check(policy,canonical,document);
   if(record&&!canonical.value)tx=tx.set(canonical.key,bounded(record)).set(key('sourceArchive',s.recordId,record.originalVersion),bounded(linkedHistory?.value?.source||previous.value||item));
   if(exception)tx=tx.set(key('sourceException',s.recordId,await bodyHash(item)),bounded(exception));
   if(previousName!==String(old.key[2]))tx=tx.delete(previous.key);
   if(s.pdf&&(old.value?.pdf?.kind!=='inspection_pdf'||s.pdf.revision!==old.value?.pdf?.revision||s.pdf.sha256!==old.value?.pdf?.sha256))tx=tx.set(key('pdfPending',s.recordId),{hospitalName:s.hospitalName,recordId:s.recordId});
   tx=matching.enqueue(tx,[previous.value,s,binding.owner?.value]);
   // Only a new, authenticated original saved after activation produces a receipt.
   // Refreshes, review publication, legacy imports and PDF updates never replay it.
   if(incoming.schemaVersion>=2&&incoming.originalAuthor&&incoming.createdAt>=activation.since&&Date.parse(incoming.createdAt)<=Date.now()+60000){
    const marker=await kv.get(notificationKey('handoverReceipt',s.recordId));tx=tx.check(marker);
    if(!marker.value){const id='handover_'+await hash(s.recordId);tx=appendNotification(tx,{schema:2,id,kind:'handover',audience:'author',author:incoming.originalAuthor,recordId:s.recordId,hospitalName:s.hospitalName,gubun:s.gubun,visitAt:s.date,createdAt:incoming.createdAt});tx=tx.set(marker.key,{id});}
   }
   if((await tx.commit()).ok)break;
   if(tries===11)throw new Error('원본 전달이 겹쳤습니다. 다시 연동하세요.');
  }}
  const r=await get('refs');if(r.value)await kv.set(key('refs'),{...r.value,sourceCheckedAt:checkedAt});
  return processPendingMatches();
 }
 async function processPendingMatches(options:Obj={}):Promise<Obj>{
  if(!(await status()).ready)return {linked:0,skipped:[],pending:true};
  if(!await indexes.ready())await indexes.prepare();
  if(!await indexes.ready())return {linked:0,skipped:[],pending:true};
  if(options.backfill)await matching.backfill();
  // Recover pre-upgrade sourcePending items before their legacy handler clears
  // them. Each new source write already queues the visit in its own transaction.
  for await(const pending of kv.list({prefix:key('sourcePending')})){
   const src=await get('source',pending.value.hospitalName,pending.value.recordId),binding=await sourceLink(pending.value.recordId);
   await matching.enqueue(kv.atomic().check(pending,src,binding.entry),[src.value,binding.owner?.value]).commit();
  }
  await reconcileSourceUpdates();
  const matched=await matching.process(reconcileVisit);
  await reconcilePdfAttachments();
  await reconcileDocuments();
  return matched;
 }
 async function reconcileVisit(name:string,date:string){
  const all=await indexes.visits(name,date);let linked=0;const skipped:Obj[]=[];
  for(const r of all){
   if(!live(r)||!['접수','방문예정','처리중','결과확인'].includes(r.status)||!r.visitAt)continue;
   const plan=autoSources(r,all,await sources(r.hospitalName));
   if(plan.ambiguous){skipped.push({requestId:r.id,reason:'ambiguous'});continue;}
   const hs=(await history(r.id)).filter(h=>h.kind==='result'&&h.source?.origin!=='cs-direct');if(hs.some(h=>!plan.matches.some(s=>s.recordId===h.source.recordId)))continue;
   for(const s of plan.matches){
    if(!s.result||hs.some(h=>h.source.recordId===s.recordId)||(await sourceLink(s.recordId)).inUse)continue;
    const current=(await request(r.id)).value;
    const p={action:'work_auto_result',requestId:r.id,recordId:s.recordId,sourceVersion:s.version,baseRevision:current.revision,operationId:'auto_'+await hash([r.id,s.recordId,s.version,current.revision])};
    const response=await result(p,{name:'Handover 자동 연결',level:0},true);if(response.success)linked++;else throw new Error('MATCH_RETRY');
   }
  }
  return {linked,skipped};
 }
 async function reconcileSourceUpdates(requestId?:string){
  for await(const pending of kv.list({prefix:key('sourcePending')})){
   const pointer=pending.value,src=await get('source',pointer.hospitalName,pointer.recordId),binding=await sourceLink(pointer.recordId),r=binding.owner?.value;
   if(requestId&&r&&r.id!==requestId)continue;
   const old=binding.entry.value?await get('history',binding.entry.value.requestId,binding.entry.value.historyId):null;
   if(src.value&&r&&live(r)&&old?.value?.kind==='result'&&old.value.source?.origin!=='flow'&&old.value.source?.version!==src.value.version){
    const op={action:'work_source_update',requestId:r.id,recordId:pointer.recordId,sourceVersion:src.value.version,baseRevision:r.revision,baseHistoryRevision:old.value.revision,operationId:'source_'+await hash([r.id,pointer.recordId,src.value.version,r.revision,old.value.revision])};
    const saved=await mutate(op,{name:'Handover 원본 갱신',level:0},async()=>{
     const current=await request(r.id),owner=await sourceLink(pointer.recordId),source=await get('source',pointer.hospitalName,pointer.recordId),entry=await get('history',r.id,old!.value.id);
     if(current.value.revision!==op.baseRevision||entry.value?.revision!==op.baseHistoryRevision||owner.entry.value?.requestId!==r.id||owner.entry.value?.historyId!==entry.value?.id||source.value?.version!==op.sourceVersion)return {response:{success:false,skipped:true}};
     const before=copy(current.value),next=copy(before),now=new Date().toISOString(),s=source.value;
     const review=await sourceReview(entry.value,s,before.status==='완료',now);
     const h={...copy(entry.value),source:copy(s),body:s.detail||'',updatedAt:now,updatedBy:'Handover 원본 갱신',revision:entry.value.revision+1,...(review?{sourceReview:review}:{})};
     next.handoverReviewCount=Math.max(0,Number(before.handoverReviewCount||0)+(review?.pending?1:0)-(entry.value.sourceReview?.pending?1:0));
     next.revision++;next.updatedAt=now;next.updatedBy=h.updatedBy;next.latest=s.result||s.detail?.slice(0,120)||'';next.gubun=workKind(s.gubun);
     return {kind:'result_source_update',compactResponse:true,before:entry.value,requestBefore:before,request:next,history:h,checks:[current,owner.entry,source,entry],response:{success:true,request:next,history:h}};
    });if(!saved.success)continue;
   }
   await kv.atomic().check(pending,src,binding.entry).delete(pending.key).commit();
  }
 }
 async function reconcilePdfAttachments(requestId?:string){
  // Only pending attachments are read. A normal sync never scans all saved PDF files.
  for await(const pending of kv.list({prefix:key('pdfPending')})){
   const pointer=pending.value,src=await get('source',pointer.hospitalName,pointer.recordId),s=src.value;
   const binding=await sourceLink(pointer.recordId),r=binding.owner?.value;
   if(!s?.pdf||!r||!live(r)||(requestId&&r.id!==requestId))continue;
   const pdf=inspectionPdf(s.pdf),id='pdf_'+await hash(pointer.recordId),old=await get('history',r.id,id);
   if(old.value?.attachment?.sha256!==pdf!.sha256||old.value?.attachment?.revision!==pdf!.revision){
    const op={action:'work_pdf_auto',requestId:r.id,recordId:pointer.recordId,baseRevision:r.revision,pdfRevision:pdf!.revision,pdfHash:pdf!.sha256,operationId:'pdf_'+await hash([r.id,pointer.recordId,pdf!.revision,pdf!.sha256,r.revision])};
    const result=await mutate(op,{name:pdf!.uploadedBy||'내역서 자동 연결',level:0},async()=>{
     const current=await request(r.id),owner=await sourceLink(pointer.recordId),source=await get('source',pointer.hospitalName,pointer.recordId),entry=await get('history',r.id,id);
     if(current.value.revision!==op.baseRevision||owner.entry.value?.requestId!==r.id||source.value?.pdf?.sha256!==op.pdfHash||source.value?.pdf?.revision!==op.pdfRevision)return {response:{success:false,skipped:true}};
     const before=copy(current.value),next=copy(before),now=new Date().toISOString();
     const h={id,requestId:r.id,kind:'comment',body:'AS/점검 내역서',sourceRecordId:pointer.recordId,attachment:pdf,author:entry.value?.author||pdf!.uploadedBy||'내역서 자동 연결',createdAt:entry.value?.createdAt||now,updatedAt:now,updatedBy:pdf!.uploadedBy||'내역서 자동 연결',revision:(entry.value?.revision||0)+1,deletedAt:'',deletedBy:''};
     next.revision++;next.updatedAt=now;next.updatedBy=h.updatedBy;next.latest='AS/점검 내역서';
     return {kind:'pdf_attachment',before:entry.value||null,requestBefore:before,request:next,history:h,checks:[current,owner.entry,source,entry],response:{success:true,request:next,history:h}};
    });if(!result.success)continue;
   }
   // A concurrent regenerated PDF replaces this receipt; do not erase its pending event.
   await kv.atomic().check(pending,src,binding.entry).delete(pending.key).commit();
  }
 }
 async function inspectionTarget(p:Obj):Promise<
   {success:true;ready:true;recordId:string;requestId:string} |
   {success:true;ready:false;code:string;message:string}
 >{
  const recordId=text(p.recordId,120,'기록 ID');
  const owner=await sourceLink(recordId);
  const linkedId=String(owner.entry.value?.requestId||'');
  if(p.requestId&&linkedId&&p.requestId!==linkedId)
   return {success:true,ready:false,code:'TARGET_CHANGED',message:'다른 접수에 연결된 Handover 기록입니다.'};
  if(!linkedId)
   return {success:true,ready:false,code:'TARGET_PENDING',message:'Handover의 접수 연결을 확인하고 있습니다.'};
  if(!inspectionOwner(owner.owner?.value))
   return {success:true,ready:false,code:'TARGET_CHANGED',message:'연결된 접수를 열 수 없습니다.'};
  const [h,comment]=await Promise.all([
   get('history',linkedId,owner.entry.value.historyId),
   hash(recordId).then(id=>get('history',linkedId,'pdf_'+id))
  ]);
  if(!inspectionResult(h.value,recordId))
   return {success:true,ready:false,code:'TARGET_PENDING',message:'접수에서 현장 처리 기록을 확인하고 있습니다.'};
  if(comment.value?.deletedAt)
   return {success:true,ready:false,code:'COMMENT_DELETED',message:'접수에서 삭제된 내역서 댓글을 확인해 주세요.'};
  return {success:true,ready:true,recordId,requestId:linkedId};
 }
 async function registerDocuments(items:Obj[],targeted=false){
  if(!Array.isArray(items)||items.length>20)throw new Error('문서 전송 수를 확인하세요.');
  for(const item of items){const recordId=text(item.recordId,120,'기록 ID'),pdf=inspectionPdf(item.pdf),context={hospitalName:text(item.context?.hospitalName,300,'병원'),date:text(item.context?.date,10,'처리일'),sn:text(item.context?.sn,300,'S/N')};if(!pdf||!recordId||!context.hospitalName||!/^\d{4}-\d{2}-\d{2}$/.test(context.date))throw new Error('문서 등록 정보를 확인하세요.');
   for(let attempt=0;attempt<12;attempt++){
    const [old,version,owner]=await Promise.all([get('document',recordId),get('documentVersion',recordId,pdf.revision),sourceLink(recordId)]);
    if(version.value&&version.value.pdf.sha256!==pdf.sha256){
     if(targeted)return {success:false,code:'VERSION_CHANGED'};
     throw new Error('같은 문서 버전의 파일이 다릅니다.');
    }
    const requestId=String(item.requestId||owner.entry.value?.requestId||'');
    const exactLink=owner.inUse&&owner.entry.value?.requestId===requestId;
    if(targeted&&(!exactLink||!inspectionOwner(owner.owner?.value)))return {success:false,code:'TARGET_CHANGED'};
    if(old.value&&old.value.pdf.revision>=pdf.revision){
     if(targeted&&(old.value.requestId!==requestId||old.value.recordId!==recordId))return {success:false,code:'TARGET_CHANGED'};
     if(targeted&&!sameInspectionFile(old.value.pdf,pdf))return {success:false,code:'VERSION_CHANGED'};
     break;
    }
    if(targeted&&version.value&&!sameInspectionFile(version.value.pdf,pdf))return {success:false,code:'VERSION_CHANGED'};
    const r=targeted?owner.owner:requestId?await request(requestId):null;
    if(!targeted&&r&&(r.value.hospitalName!==context.hospitalName||r.value.visitAt?.slice(0,10)!==context.date||context.sn&&r.value.sn&&!serialMatch(context.sn,r.value.sn)))throw new Error('문서와 접수의 병원·처리일·장비가 다릅니다.');
    if(owner.inUse&&owner.entry.value?.requestId!==requestId)throw new Error('다른 접수에 연결된 문서입니다.');
    const doc=bounded({recordId,pdf,context,requestId,registeredAt:new Date().toISOString(),...(targeted?{linkedDelivery:true}:{})});
    let tx=kv.atomic().check(old,version,owner.entry,...(r?[r]:[])).set(old.key,doc).set(version.key,doc).set(key('documentPending',recordId),{recordId});
    if((await tx.commit()).ok)break;if(attempt===11)throw new Error('문서 등록이 겹쳤습니다. 같은 파일로 재시도하세요.');
   }
  }
  await reconcileDocuments(targeted?items[0]?.recordId:undefined);return {success:true};
 }
 async function reconcileDocuments(recordId?:string){
  const pendingEntries=recordId?[await get('documentPending',recordId)]:kv.list({prefix:key('documentPending')});
  for await(const pending of pendingEntries){
   const targetRecordId=pending.value?.recordId||recordId;
   if(!targetRecordId)continue;
   const doc=await get('document',targetRecordId),d=doc.value;if(!d)continue;
   const owner=await sourceLink(d.recordId),requestId=d.requestId||owner.entry.value?.requestId;if(!requestId)continue;
   const requiresLink=!!(recordId||d.linkedDelivery);
   const r=owner.owner?.value?.id===requestId?owner.owner:await get('request',requestId);
   if(!r.value||!live(r.value)||requiresLink&&!inspectionOwner(r.value))continue;
   if(owner.inUse&&owner.entry.value?.requestId!==requestId)continue;
   if(requiresLink&&owner.entry.value?.requestId!==requestId)continue;
   const id='pdf_'+await hash(d.recordId),entry=await get('history',requestId,id);
   if(!entry.value?.deletedAt&&(entry.value?.attachment?.sha256!==d.pdf.sha256||entry.value?.attachment?.revision!==d.pdf.revision)){
    const saved=await mutate({action:'work_document_attach',recordId:d.recordId,requestId,documentRevision:d.pdf.revision,operationId:'doc_'+await hash([requestId,d.recordId,d.pdf.revision,d.pdf.sha256])},{name:d.pdf.uploadedBy||'내역서 자동 연결',level:0},async()=>{
     const [current,latest,comment,binding]=await Promise.all([
      get('request',requestId),get('document',d.recordId),get('history',requestId,id),
      requiresLink?get('link',d.recordId):sourceLink(d.recordId)
     ]);
     if(!current.value||!live(current.value)||!sameInspectionFile(latest.value?.pdf,d.pdf)||comment.value?.deletedAt)return {response:{success:false}};
     const link=requiresLink?binding:binding.entry;
     if((requiresLink?(!inspectionOwner(current.value)||link.value?.requestId!==requestId):
       (binding.inUse&&link.value?.requestId!==requestId)))return {response:{success:false}};
     const result=requiresLink?await get('history',requestId,link.value.historyId):null;
     if(result&&!inspectionResult(result.value,d.recordId))return {response:{success:false}};
     const now=new Date().toISOString(),next={...current.value,revision:current.value.revision+1,updatedAt:now,updatedBy:d.pdf.uploadedBy,latest:'AS/점검 내역서'},h={id,requestId,kind:'comment',body:'AS/점검 내역서',sourceRecordId:d.recordId,attachment:d.pdf,author:comment.value?.author||d.pdf.uploadedBy,createdAt:comment.value?.createdAt||now,updatedAt:now,revision:(comment.value?.revision||0)+1,deletedAt:'',deletedBy:''};
     return {kind:'pdf_attachment',request:next,history:h,before:comment.value,checks:[current,latest,comment,link,...(result?[result]:[])],response:{success:true,request:next,history:h}};
    });if(!saved.success)continue;
   }
   if(pending.value)await kv.atomic().check(pending,doc,owner.entry).delete(pending.key).commit();
  }
 }
 async function completeInspectionDelivery(p:Obj){
  const started=Date.now();
  const target=await inspectionTarget(p);
  const stageTimings={targetMs:Date.now()-started,registrationMs:0,confirmationMs:0};
  if(!target.ready)return {...target,complete:false,stageTimings};
  const {recordId,requestId}=target;
  const document=p.document;
  if(!document||document.recordId!==recordId||document.requestId!==requestId||document.pdf?.sha256!==p.sha256||document.pdf?.revision!==p.revision)
   throw new Error('내역서 전송 결과가 일치하지 않습니다.');
  const registration=await registerDocuments([document],true);
  const registeredAt=Date.now();
  stageTimings.registrationMs=registeredAt-started-stageTimings.targetMs;
  const pending=(code:string,message:string)=>({success:true,complete:false,code,message,stageTimings});
  const changed=()=>pending('TARGET_CHANGED','현장 기록의 접수 연결이 변경되었습니다.');
  const versionChanged=()=>pending('VERSION_CHANGED','현재 PDF의 버전 또는 Drive 파일이 변경되었습니다.');
  if(registration.code==='VERSION_CHANGED')return versionChanged();
  if(!registration.success)return changed();
  const commentId='pdf_'+await hash(recordId);
  const [link,r,saved,comment]=await Promise.all([
   get('link',recordId),get('request',requestId),get('document',recordId),get('history',requestId,commentId)
  ]);
  const h=link.value?.requestId===requestId?await get('history',requestId,link.value.historyId):null;
  stageTimings.confirmationMs=Date.now()-registeredAt;
  if(!h||!inspectionOwner(r.value))return changed();
  if(!inspectionResult(h.value,recordId))return pending('TARGET_PENDING','접수에서 현장 처리 기록을 확인하고 있습니다.');
  if(comment.value?.deletedAt)return pending('COMMENT_DELETED','접수에서 삭제된 내역서 댓글을 확인해 주세요.');
  if(saved.value&&(saved.value.requestId!==requestId||saved.value.recordId!==recordId))return changed();
  if(saved.value&&!sameInspectionFile(saved.value.pdf,document.pdf))return versionChanged();
  if(comment.value?.attachment?.revision===p.revision&&comment.value.attachment.sha256===p.sha256&&
     comment.value.attachment.fileId!==document.pdf.fileId)
   return pending('FILE_CONFLICT','접수 댓글의 Drive 파일이 현재 PDF와 다릅니다.');
  if(saved.value&&comment.value?.kind==='comment'&&comment.value.requestId===requestId&&comment.value.sourceRecordId===recordId&&sameInspectionFile(comment.value.attachment,document.pdf))
   return {success:true,complete:true,requestId,recordId,sha256:p.sha256,revision:p.revision,fileId:document.pdf.fileId,checkedAt:new Date().toISOString(),stageTimings};
  return pending('COMMENT_PENDING','접수 댓글 첨부를 확인하고 있습니다.');
 }
 async function seed(p:Obj){
  if((await status()).ready)throw new Error('활성화된 KV에는 기존 시트를 다시 가져올 수 없습니다.');
  await indexes.invalidate();
  for(const r of p.requests||[]){bounded(r);await kv.atomic().set(key('request',r.id),r).set(key('hospital',r.hospitalId,r.id),r).commit();}
  for(const h of p.history||[]){let tx=kv.atomic().set(key('history',h.requestId,h.id),bounded(h));if(h.kind==='result')tx=tx.set(key('link',h.source.recordId),{requestId:h.requestId,historyId:h.id});await tx.commit();}
  for(const op of p.operations||[]){if(op.state!=='committed')throw new Error('미완료 GAS 저널이 있습니다.');await kv.set(key('operation',op.id),bounded({actor:op.actor,fingerprint:op.fingerprint,legacy:true,response:op.response}));if(op.event?.request)await kv.set(key('audit',op.event.request.id,-1e15+Date.parse(op.createdAt),op.id),bounded({...op.event,actor:op.actor,at:op.createdAt}));}
  for(const h of p.hospitals||[])await kv.set(key('hospitalRef',h.key),bounded(h));
  if(p.references)await kv.set(key('refs'),bounded(p.references));
  await kv.set(key('meta'),{ready:false,seq:0,migrationId:p.migrationId||''});
  return {success:true};
 }
 async function manifest(){const tables:Obj={requests:await values(['request']),history:[],operations:[]};for await(const e of kv.list({prefix:key('history')}))tables.history.push(e.value);for await(const e of kv.list({prefix:key('operation')}))tables.operations.push({id:e.key.at(-1),actor:e.value.actor,fingerprint:e.value.fingerprint,response:e.value.response});const out:Obj={};for(const [name,rows]of Object.entries(tables)){const sorted=(rows as Obj[]).sort((a,b)=>String(a.id).localeCompare(String(b.id),'en'));out[name]={count:sorted.length,hash:await hash(sorted)};}return out;}
 async function refreshReferences(p:Obj){
  if(!Array.isArray(p.hospitals)||!p.hospitals.length||p.hospitalCount!==undefined&&p.hospitalCount!==p.hospitals.length)
   throw new Error('병원정보DB 전체 목록을 확인한 뒤 다시 갱신하세요.');
  const hospitals=new Map<string,Obj>();
  for(const h of p.hospitals){
   if(!h||typeof h.key!=='string'||!h.key.trim()||typeof h.name!=='string'||!h.name.trim()||!h.id||h.origin==='flow')
    throw new Error('병원정보DB에 올바르지 않은 항목이 있습니다.');
   const prior=hospitals.get(h.key);
   if(prior&&hospitalReferenceValue(prior)!==hospitalReferenceValue(h))
    throw new Error('병원정보DB에 내용이 다른 중복 항목이 있습니다.');
   hospitals.set(h.key,bounded(h));
  }
  const checkedAt=p.snapshotStartedAt||new Date().toISOString(),at=savedInstant(checkedAt);
  if(!Number.isFinite(at)||at>Date.now()+60000)throw new Error('병원 기준정보의 확인 시각을 확인하세요.');
  const nonce=crypto.randomUUID();
  let generation=await get('referenceRefresh');
  for(let attempt=0;;attempt++){
   if(savedInstant(generation.value?.checkedAt)>at)return {success:true,stale:true};
   if((await kv.atomic().check(generation).set(generation.key,{checkedAt,nonce}).commit()).ok)break;
   if(attempt===11)throw new Error('병원 기준정보 갱신이 겹쳤습니다.');
   generation=await get('referenceRefresh');
  }
  // Use the committed version stamp before diffing. A newer snapshot fences
  // off all remaining writes from this one, including removals.
  const marker=await get('referenceRefresh');
  if(marker.value?.nonce!==nonce)return {success:true,stale:true};
  const old=new Map((await values(['hospitalRef'])).map(h=>[h.key,h]));
  const writes=[...hospitals].filter(([id,h])=>{
   const previous=old.get(id);
   if(previous?.origin==='flow')throw new Error('이전 업무의 병원 식별자와 충돌합니다.');
   return !previous||hospitalReferenceValue(previous)!==hospitalReferenceValue(h);
  });
  const removals=[...old.values()].filter(h=>h.origin!=='flow'&&!hospitals.has(h.key)).map(h=>h.key);
  const changes=[...writes.map(([id,h])=>({id,h})),...removals.map(id=>({id,h:null}))];
  const applyHospitalChanges=(tx:any,batch:typeof changes)=>{
   for(const {id,h} of batch)tx=h?tx.set(key('hospitalRef',id),h):tx.delete(key('hospitalRef',id));
   return tx;
  };
  // Keep transactions within the supported mutation size in Deno KV and D1.
  const batchSize=8;
  let offset=0;
  for(;offset+batchSize<changes.length;offset+=batchSize){
   if(!(await applyHospitalChanges(kv.atomic().check(marker),changes.slice(offset,offset+batchSize)).commit()).ok)
    return {success:true,stale:true};
  }
  for(let attempt=0;attempt<12;attempt++){
   const [current,bridge]=await Promise.all([get('refs'),p.reportSync?get('bridgeStatus'):null]);
   let tx=applyHospitalChanges(kv.atomic().check(marker,current),changes.slice(offset))
    .set(current.key,bounded({...current.value,...p.references}));
   if(bridge&&!(savedInstant(bridge.value?.referenceSync?.checkedAt)>at)){
    tx=tx.check(bridge).set(bridge.key,{...bridge.value,referenceSync:{checkedAt,lastSuccessAt:new Date().toISOString(),error:''}});
   }
   if((await tx.commit()).ok)return {success:true,upserted:writes.length,removed:removals.length};
   if((await get('referenceRefresh')).versionstamp!==marker.versionstamp)return {success:true,stale:true};
  }
  throw new Error('병원 기준정보 갱신을 확정하지 못했습니다.');
 }
 async function recordReferenceFailure(p:Obj){
  const checkedAt=String(p.checkedAt||''),at=savedInstant(checkedAt),error=text(p.error,500,'기준정보 갱신 오류');
  if(!Number.isFinite(at)||at>Date.now()+60000||!error)throw new Error('병원 기준정보 갱신 상태를 확인하세요.');
  for(let attempt=0;attempt<12;attempt++){
   const old=await get('bridgeStatus'),prior=old.value?.referenceSync;
   // A success may have committed just before the sender timed out.
   const previous=savedInstant(prior?.checkedAt);
   if(previous>at||previous===at&&!prior.error)return {success:true,stale:true};
   if((await kv.atomic().check(old).set(old.key,{...old.value,referenceSync:{checkedAt,lastSuccessAt:prior?.lastSuccessAt||'',error}}).commit()).ok)
    return {success:true};
  }
  throw new Error('병원 기준정보 갱신 상태 저장이 겹쳤습니다.');
 }
 async function bridge(verb:string,p:Obj){
  if(verb==='status')return {success:true,...await status(),manifest:await manifest()};
  if(verb==='seed')return seed(p);
  if(verb==='activate'){
   const state=await get('meta');if(state.value?.ready)return {success:true,ready:true};
   const actual=await manifest();if(JSON.stringify(actual)!==JSON.stringify(p.manifest))throw new Error('이전 데이터 검증 결과가 다릅니다. 활성화를 중단했습니다.');
   if(!(await refs()))throw new Error('기준 정보 없음');
   if(!(await kv.atomic().check(state).set(key('meta'),{...state.value,ready:true,seq:0,activatedAt:new Date().toISOString()}).commit()).ok)throw new Error('전환 상태가 변경되었습니다.');return {success:true,ready:true};
  }
  if(verb==='references')return refreshReferences(p);
  if(verb==='references_status')return recordReferenceFailure(p);
  if(verb==='sync_status'){
   const checkedAt=String(p.checkedAt||'');if(!checkedAt||!Number.isFinite(Date.parse(checkedAt))||Date.parse(checkedAt)>Date.now()+60000)throw new Error('연동 확인 시각을 확인하세요.');
   for(const field of ['pendingCount','pendingEvents','failedCount'])if(!Number.isSafeInteger(p[field])||p[field]<0)throw new Error('연동 대기 건수를 확인하세요.');
   if(p.failedCount>p.pendingCount||p.pendingCount>p.pendingEvents)throw new Error('연동 대기 집계가 다릅니다.');
   const value={legacyHistoryEdits:Number(p.legacyHistoryEdits||0),reviewSchema:p.reviewSchema===2?2:1,checkedAt,pendingCount:p.pendingCount,pendingEvents:p.pendingEvents,failedCount:p.failedCount,oldestPendingAt:text(p.oldestPendingAt,40,'최초 대기 시각'),lastSuccessAt:text(p.lastSuccessAt,40,'연동 성공 시각'),error:text(p.error,500,'연동 오류'),intervalMinutes:5,batchSize:20};
   for(let i=0;i<12;i++){
    const old=await get('bridgeStatus');
    if(old.value&&Date.parse(old.value.checkedAt)>=Date.parse(checkedAt))return {success:true,stale:true};
    const next={...value,...(p.handoverStatusVersion===2?{handoverStatusVersion:2}:{}),
     ...(old.value?.referenceSync?{referenceSync:old.value.referenceSync}:{})};
    if((await kv.atomic().check(old).set(old.key,next).commit()).ok)return {success:true};
   }
   throw new Error('연동 현황 저장이 겹쳤습니다.');
  }
  if(verb==='documents')return registerDocuments(p.documents||[]);
  if(verb==='inspection_target')return inspectionTarget(p);
  if(verb==='inspection_complete')return completeInspectionDelivery(p);
  if(verb==='sources')return {success:true,...await ingestSources(p.sources||[])};
  if(verb==='pending'){for(const r of await values(['purgeCleanup'],{limit:2}))await cleanupPurge(r);const rows=await values(['outbox'],{limit:21});return {success:true,events:rows.slice(0,20).map(mirrorEvent),more:rows.length>20,seq:(await status()).seq};}
  if(verb==='ack'){
   for(const item of p.items||[]){const e=await get('outbox',Number(item.seq));if(e.value?.id===item.id){let tx=kv.atomic().check(e).delete(e.key);if(e.value.projection){const applied=await get('reviewApplied',e.value.projection.recordId);tx=tx.check(applied).set(applied.key,{version:Math.max(Number(applied.value?.version||0),e.value.projection.version),appliedAt:new Date().toISOString()});}await tx.commit();}}
   return {success:true};
  }
  throw new Error('지원하지 않는 연동 작업입니다.');
 }
 // Resolve through the committed result links, never by hospital name alone.
 async function notificationSources(requestId:string){return [...new Set((await history(requestId)).filter(h=>h.kind==='result'&&!h.deletedAt&&!['flow','cs-direct'].includes(h.source?.origin)).map(h=>h.source?.recordId).filter(Boolean))];}
 return {handle,status,bridge,manifest,ingestSources,sources,request,handoverTarget,processPendingMatches,notificationSources,hospitalReferences,checkAccess:access,prepareIndexes:indexes.prepare,queryIndexReady:indexes.ready,drainPurgeCleanup,NS};
}

