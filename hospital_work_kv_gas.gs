/** Deno KV migration and durable Sheet/Handover bridge. Same existing GAS project. */
var HW_KV_URL='https://yuyoung-production.coaptation.workers.dev';
var HW_KV_LOG='업무KV변경로그',HW_KV_CONTROL='업무연동관리',HW_KV_QUEUE='업무Handover대기';
function hwKvMode_(){return !!PropertiesService.getScriptProperties().getProperty('HOSPITAL_WORK_KV_STAGE');}
function hwKvSign_(body){
 var secret=bazTokenConf_().secret;if(!secret)throw new Error('기존 토큰 서명 설정을 확인하세요.');
 return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature('baz-work-bridge-v1\n'+JSON.stringify(body),secret,Utilities.Charset.UTF_8)).replace(/=+$/,'');
}
function hwKvCall_(verb,payload){
 var body={action:'work_bridge',verb:verb,at:Date.now(),nonce:Utilities.getUuid(),payload:payload||{}};body.signature=hwKvSign_(body);
 var response=UrlFetchApp.fetch(HW_KV_URL,{method:'post',contentType:'text/plain;charset=utf-8',payload:JSON.stringify(body),muteHttpExceptions:true});
 var out;try{out=JSON.parse(response.getContentText());}catch(e){throw new Error('Deno 연동 응답을 확인하지 못했습니다.');}
 if(!out.success)throw new Error(out.error||'Deno 연동 실패');return out;
}
/** Read-only health check, including non-ASCII payload signing. */
function checkHospitalWorkKv(){
 var out=hwKvCall_('status',{probe:'한글 · A/S · 점검 · 😀'});Logger.log(JSON.stringify(out));return out;
}
function hwKvSheet_(name,headers){
 var sh=hwSS_().getSheetByName(name)||hwSS_().insertSheet(name);
 if(!sh.getLastRow()){sh.getRange(1,1,1,headers.length).setValues([headers]);sh.setFrozenRows(1);}
 else if(JSON.stringify(sh.getRange(1,1,1,headers.length).getDisplayValues()[0])!==JSON.stringify(headers))throw new Error(name+' 헤더가 다릅니다. 기존 내용을 유지하고 중단했습니다.');return sh;
}
function hwKvPrepareSheets_(){
 hwKvSheet_(HW_KV_LOG,['eventId','seq','actor','kind','event','createdAt']);
 hwKvSheet_(HW_KV_CONTROL,['항목','값']);
 hwKvSheet_(HW_KV_QUEUE,['eventKey','recordId','version','json','state','createdAt']);
}
function hwKvControl_(key,value){var sh=hwKvSheet_(HW_KV_CONTROL,['항목','값']),n=sh.getLastRow()-1,c=n>0?sh.getRange(2,1,n,1).createTextFinder(key).matchEntireCell(true).findNext():null;sh.getRange(c?c.getRow():sh.getLastRow()+1,1,1,2).setValues([[key,safeCell_(String(value))]]);}
function hwKvRefs_(){
 var raw=getHospDBRich_({force:'1'});if(!raw.success)throw new Error(raw.error);
 if(!Array.isArray(raw.data)||!raw.data.length||raw.count!==undefined&&raw.count!==raw.data.length)
  throw new Error('병원정보DB 전체 목록을 확인할 수 없습니다.');
 var stored={};hwRows_(HW.HOSPITALS,3).forEach(function(row){stored[row[1]]=JSON.parse(row[2]);});
 var hospitals=raw.data.map(function(h){var key=hwKey_(h);return {id:stored[key]?stored[key].id:'hosp_'+hwHash_(key),key:key,name:h.name,sn:h.sn||'',region:h.region||'',sales:h.sales||'',asType:h.asType||'',ncare:h.ncare||''};});
 var master=getMaster_({force:'1'}),minimum=1;(menuGet_().menu||[]).forEach(function(m){if(m.id==='hospitalwork')minimum=Number(m.level)||1;});
 return {hospitals:hospitals,references:{engineers:master.fse||[],minimumLevel:minimum,reviewCatalog:{taxonomy:master.taxonomy||{},parts:master.parts||[]},referenceCheckedAt:new Date().toISOString()}};
}
function hwKvStableSource_(hit){
 hit.source.observedAt=new Date().toISOString();
 if(hit.source.recordId.indexOf('legacy_')!==0)return;
 var sh=hwSS_().getSheetByName(CONFIG.SHEET_NAME),hdr=findHeader_(sh),col=colBy_(hdr,REC_ID_COLS);
 if(!col)throw new Error('Handover 기록 ID 열이 없습니다.');
 var old=String(sh.getRange(hit.raw._row,col).getValue()||'').trim();
 if(old){hit.source.recordId=old;return;}
 var id=Utilities.getUuid();sh.getRange(hit.raw._row,col).setValue(id);hit.source.recordId=id;
}
function hwKvQueueSources_(hospital,date){
 var matches=hwSources_(hospital).filter(function(x){return x.source.date===_issueDateNorm_(date)&&['A/S','점검'].indexOf(x.source.gubun)>=0;});return hwKvQueueHits_(matches);
}
/** Called with ScriptLock held for an already identified, committed source. */
function hwKvQueueRecord_(source){
 return hwKvQueueHits_([{source:source}],source.recordId);
}
function hwKvQueueHits_(matches,recordId){
 var sh=hwKvSheet_(HW_KV_QUEUE,['eventKey','recordId','version','json','state','createdAt']);
 var n=sh.getLastRow()-1,events=Object.create(null),latest=Object.create(null);
 function indexRow(v,row){
  events[String(v[0])]={row:row,state:v[4]};
  var id=String(v[1]);
  if(!latest[id]||String(v[5])>=String(latest[id][5]))latest[id]=v;
 }
 if(n>0&&recordId){
  // Inspect every version for this ID so a restore can make an older version current again.
  var found=sh.getRange(2,2,n,1).createTextFinder(recordId).matchEntireCell(true).matchCase(true).findAll();
  found.map(function(cell){return cell.getRow();}).sort(function(a,b){return a-b;}).forEach(function(row){
   indexRow(sh.getRange(row,1,1,6).getValues()[0],row);
  });
 }else if(n>0){
  sh.getRange(2,1,n,6).getValues().forEach(function(v,i){indexRow(v,i+2);});
 }
 var added=0;matches.forEach(function(hit){hwKvStableSource_(hit);var s=hit.source,id=s.recordId+'_'+s.version,existing=events[id],at=new Date().toISOString();if(!existing){var row=sh.getLastRow()+1;sh.getRange(row,1,1,6).setValues([[id,s.recordId,s.version,JSON.stringify(s),'pending',at].map(safeCell_)]);events[id]={row:row,state:'pending'};latest[s.recordId]=[id,s.recordId,s.version,'','pending',at];added++;}
 else if(existing.state==='source_deleted'||latest[s.recordId]&&String(latest[s.recordId][2])!==s.version){
  // A restored source may have the same ID/version. Requeue without duplicating its event.
  sh.getRange(existing.row,4).setValue(JSON.stringify(s));var cell=sh.getRange(existing.row,5);cell.setNote((cell.getNote()||'')+'\n원본 복원으로 전송 재개 · '+at);cell.setValue('pending');sh.getRange(existing.row,6).setValue(at);existing.state='pending';latest[s.recordId]=[id,s.recordId,s.version,'','pending',at];added++;
 }});return added;
}
function hwKvQueueReverted_(sh,s){
 var n=sh.getLastRow()-1,rows=n>0?sh.getRange(2,1,n,6).getValues():[],latest=null;
 rows.forEach(function(v){if(String(v[1])===s.recordId&&(!latest||String(v[5])>String(latest[5])))latest=v;});
 return !!latest&&String(latest[2])!==s.version;
}
/** Read only matching rows, including completed records by their immutable ID. */
function hwKvRefreshSources_(target){
 if(target){
  var date=String(target.visitDate||''),name=String(target.hospitalName||'').trim(),targetPairs={},targetIds={};
  if(!name||name.length>300||date&&!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Array.isArray(target.recordIds)||target.recordIds.length>100)throw new Error('접수별 Handover 조회 조건을 확인하세요.');
  if(date)targetPairs[hwAutoPair_(name,date)]=true;
  target.recordIds.forEach(function(id){id=String(id);if(!id||id.length>150)throw new Error('Handover 기록 ID를 확인하세요.');targetIds[id]=true;});
  if(!Object.keys(targetPairs).length&&!Object.keys(targetIds).length)return [];
  var hits=hwAutoSources_(targetPairs,targetIds);
  if(Object.keys(targetIds).some(function(id){return !hits.some(function(hit){return hit.source.recordId===id;});}))throw new Error('연동된 Handover 원본 기록을 찾지 못했습니다. 원본 삭제 여부를 확인하세요.');
  return hits.map(function(hit){hwKvStableSource_(hit);return hit.source;});
 }
 var pairs={},ids={},requests={};hwRows_(HW.REQUESTS,2).forEach(function(x){var r=JSON.parse(x[1]);if(r.deletedAt||r.purgedAt)return;requests[r.id]=r;if(r.status!=='취소'&&r.status!=='완료'&&r.visitAt)pairs[hwAutoPair_(r.hospitalName,r.visitAt.slice(0,10))]=true;});
 hwRows_(HW.HISTORY,3).forEach(function(x){var h=JSON.parse(x[2]);if(requests[h.requestId]&&h.kind==='result'&&h.source&&h.source.origin!=='flow'&&h.source.recordId)ids[h.source.recordId]=true;});
 return hwAutoSources_(pairs,ids).map(function(hit){hwKvStableSource_(hit);return hit.source;});
}
/** Queue snapshots count records, not repeated save versions of the same record. */
function hwKvPendingRows_(){
 var sh=hwKvSheet_(HW_KV_QUEUE,['eventKey','recordId','version','json','state','createdAt']),n=sh.getLastRow()-1;
 return n>0?sh.getRange(2,1,n,6).getValues().map(function(v,i){return {row:i+2,eventKey:String(v[0]),id:String(v[1]),version:String(v[2]),json:String(v[3]),createdAt:String(v[5]),state:v[4]};}).filter(function(v){return v.state==='pending';}):[];
}
function hwKvPublishStatus_(error,failedIds){
 var props=PropertiesService.getScriptProperties();
 // A new queued save preserves unresolved worker errors until delivery retries.
 if(arguments.length===0){error=props.getProperty('HOSPITAL_WORK_KV_STATUS_ERROR')||'';try{failedIds=JSON.parse(props.getProperty('HOSPITAL_WORK_KV_FAILED_IDS')||'[]');}catch(e){failedIds=[];}}
 else{props.setProperty('HOSPITAL_WORK_KV_STATUS_ERROR',String(error||'').slice(0,500));props.setProperty('HOSPITAL_WORK_KV_FAILED_IDS',JSON.stringify(failedIds||[]));}
 var rows=hwKvPendingRows_(),ids={},failed=0;rows.forEach(function(r){ids[r.id]=true;});Object.keys(ids).forEach(function(id){if((failedIds||[]).indexOf(id)>=0)failed++;});
 var payload={handoverStatusVersion:2,reviewSchema:2,legacyHistoryEdits:typeof histReadAll_==='function'?Object.keys(histReadAll_()).length:0,checkedAt:new Date().toISOString(),pendingCount:Object.keys(ids).length,pendingEvents:rows.length,failedCount:failed,oldestPendingAt:rows.map(function(r){return r.createdAt;}).sort()[0]||'',lastSuccessAt:props.getProperty('HOSPITAL_WORK_KV_LAST_SUCCESS')||'',error:String(error||'').slice(0,500)};
 hwKvControl_('Handover 대기 건수',payload.pendingCount);hwKvControl_('Handover 대기 확인',payload.checkedAt);hwKvControl_('Handover 오류 건수',failed);hwKvCall_('sync_status',payload);
}
/** Find the current source by stable ID even after its hospital name is edited. */
function hwKvSourceById_(id){
 var sh=hwSS_().getSheetByName(CONFIG.SHEET_NAME),hdr=sh&&findHeader_(sh),col=hdr&&colBy_(hdr,REC_ID_COLS),n=hdr?sh.getLastRow()-hdr.row:0;
 if(!col)throw new Error('Handover 기록 ID 열이 없습니다.');
 var hits=n>0?sh.getRange(hdr.row+1,col,n,1).createTextFinder(id).matchEntireCell(true).findAll():[];
 // Search the whole populated ID column, including rows after blank gaps. Only a
 // successful zero-hit search proves absence; duplicate IDs and read failures stay pending.
 if(!hits.length){var missing=new Error('Handover 원본 기록이 없어 전송을 취소합니다.');missing.sourceMissing=true;throw missing;}
 if(hits.length!==1)throw new Error('연동 원본의 기록 ID가 중복됐습니다.');
 var row=hits[0].getRow(),values=sh.getRange(row,1,1,sh.getLastColumn()).getDisplayValues()[0],raw={_row:row};hdr.headers.forEach(function(h,c){if(h)raw[h]=values[c];});
 var hit={raw:raw,source:hwWithReplacement_(hwSource_(raw),raw,hdr,values)};if(!hit.source.date||['A/S','점검'].indexOf(hit.source.gubun)<0)throw new Error('원본 처리일 또는 A/S·점검 구분을 확인하세요.');hwKvStableSource_(hit);return hit.source;
}
function hwKvDeliverSources_(onlyRecordId){
 var groups={};hwKvPendingRows_().filter(function(r){return !onlyRecordId||r.id===onlyRecordId;}).forEach(function(r){(groups[r.id]||(groups[r.id]=[])).push(r);});
 var accepted=[],sources=[],failedIds=[],errors=[],missingIds=[],cancelledIds=[];
 Object.keys(groups).forEach(function(id){if(sources.length>=20)return;try{
  // Recheck current existence/unique ID, but deliver exactly the saved event.
  // Reading today's body here would silently acknowledge unsent older versions.
  hwKvSourceById_(id);
  groups[id].forEach(function(r){if(sources.length>=20)return;var s=JSON.parse(r.json);if(s.recordId!==r.id||String(s.version)!==r.version)throw new Error('대기 이벤트와 원본 스냅샷이 다릅니다.');sources.push(s);accepted.push(r);});
 }catch(e){if(e.sourceMissing)missingIds.push(id);else{failedIds.push(id);errors.push(String(e.message||e));}}});
 if(missingIds.length)hwLock_(function(){
  var sh=hwKvSheet_(HW_KV_QUEUE,['eventKey','recordId','version','json','state','createdAt']);
  missingIds.forEach(function(id){
   // Recheck while holding the same lock used by Handover saves/restores.
   try{hwKvSourceById_(id);return;}catch(e){if(!e.sourceMissing){failedIds.push(id);errors.push(String(e.message||e));return;}}
   var changed=false;groups[id].forEach(function(r){
    if(!hwKvQueueUnchanged_(sh,r))return;
    var cell=sh.getRange(r.row,5),note=cell.getNote();cell.setNote((note?note+'\n':'')+'원본 삭제로 전송 취소 · '+new Date().toISOString()+' · 기록 ID: '+id+'\n원본 저장 내용은 이 행의 json에 보존됩니다. 원본 복원·재저장 시 다시 전송합니다.');cell.setValue('source_deleted');changed=true;
   });if(changed)cancelledIds.push(id);
  });
 });
 if(sources.length){hwKvCall_('sources',{sources:sources});hwLock_(function(){var sh=hwKvSheet_(HW_KV_QUEUE,['eventKey','recordId','version','json','state','createdAt']);accepted.forEach(function(r){if(hwKvQueueUnchanged_(sh,r))sh.getRange(r.row,5).setValue('sent');});});}
 return {failedIds:failedIds,error:errors.length?errors.length+'건 원본 확인 필요 · '+errors[0]:'',cancelledIds:cancelledIds};
}
function hwKvQueueUnchanged_(sh,r){var v=sh.getRange(r.row,1,1,6).getValues()[0];return String(v[0])===r.eventKey&&String(v[1])===r.id&&String(v[2])===r.version&&String(v[3])===r.json&&v[4]==='pending'&&String(v[5])===r.createdAt;}
function hwKvHash_(value){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,JSON.stringify(value),Utilities.Charset.UTF_8).map(function(b){return ('0'+((b+256)%256).toString(16)).slice(-2);}).join('');}
function hwKvManifest_(data){var out={};['requests','history','operations'].forEach(function(k){var rows=data[k].map(function(x){if(k==='operations')return {id:x.id,actor:x.actor,fingerprint:x.fingerprint,response:x.response};return x;}).sort(function(a,b){return String(a.id).localeCompare(String(b.id),'en');});out[k]={count:rows.length,hash:hwKvHash_(rows)};});return out;}
function hwKvSnapshot_(){
 return {requests:hwRows_(HW.REQUESTS,2).map(function(x){return JSON.parse(x[1]);}),history:hwRows_(HW.HISTORY,3).map(function(x){return JSON.parse(x[2]);}),operations:hwRows_(HW.LOG,7).map(function(x){return {id:x[0],actor:x[1],fingerprint:x[2],state:x[3],event:JSON.parse(x[4]),response:JSON.parse(x[5]),createdAt:x[6]};})};
}
/** Run once after the compatible Deno build. Retrying finishes trigger setup safely. */
function hwKvFinishMigration_(props){
 props.setProperty('HOSPITAL_WORK_KV_STAGE','active');
 if(!ScriptApp.getProjectTriggers().some(function(t){return t.getHandlerFunction()==='syncHospitalWorkKv';}))ScriptApp.newTrigger('syncHospitalWorkKv').timeBased().everyMinutes(5).create();
 hwKvControl_('KV 전환',new Date().toISOString());hwKvControl_('검증 결과',props.getProperty('HOSPITAL_WORK_KV_MANIFEST')||'');
 syncHospitalWorkKv();return 'KV 전환 완료';
}
function migrateHospitalWorkToKv(){
 hwResetContext_();hwKvPrepareSheets_();var props=PropertiesService.getScriptProperties(),state=hwKvCall_('status',{});
 if(state.ready){
  if(!props.getProperty('HOSPITAL_WORK_KV_STAGE')||state.migrationId!==props.getProperty('HOSPITAL_WORK_KV_MIGRATION_ID'))throw new Error('기존 KV의 이전 식별자가 다릅니다. 운영 데이터를 유지하고 중단했습니다.');
  return hwKvFinishMigration_(props);
 }
 var data=hwLock_(function(){hwRecover_();props.setProperty('HOSPITAL_WORK_KV_STAGE','migrating');return hwKvSnapshot_();});
 // Snapshot-only backup; original sheets and GAS journal are never cleared.
 var stamp=Utilities.formatDate(new Date(),'Asia/Seoul','yyyyMMdd_HHmmss');
 [HW.REQUESTS,HW.HISTORY,HW.LOG,HW.HOSPITALS].forEach(function(name){var sh=hwSS_().getSheetByName(name);sh.copyTo(hwSS_()).setName(name+'_KV전환백업_'+stamp);});
 var reference=hwKvRefs_(),migrationId='migration_'+stamp,manifest=hwKvManifest_(data);
 props.setProperty('HOSPITAL_WORK_KV_MIGRATION_ID',migrationId);props.setProperty('HOSPITAL_WORK_KV_MANIFEST',JSON.stringify(manifest));
 ['requests','history','operations'].forEach(function(name){for(var i=0;i<data[name].length;i+=10){var payload={migrationId:migrationId};payload[name]=data[name].slice(i,i+10);hwKvCall_('seed',payload);}});
 for(var j=0;j<reference.hospitals.length;j+=50)hwKvCall_('seed',{migrationId:migrationId,hospitals:reference.hospitals.slice(j,j+50)});
 hwKvCall_('seed',{migrationId:migrationId,references:reference.references});
 var checked=hwKvCall_('status',{});
 if(JSON.stringify(checked.manifest)!==JSON.stringify(manifest))throw new Error('건수·내용 검증 불일치. KV 활성화를 중단했습니다.');
 hwKvCall_('activate',{manifest:manifest});hwKvFinishMigration_(props);
 return 'KV 전환 완료 · 접수 '+manifest.requests.count+'건 · 이력 '+manifest.history.count+'건';
}
function hwKvPurge_(r){
 var history=hwSheet_(HW.HISTORY),n=history.getLastRow()-1;
 if(n>0)history.getRange(2,2,n,1).createTextFinder(r.id).matchEntireCell(true).findAll().sort(function(a,b){return b.getRow()-a.getRow();}).forEach(function(c){history.deleteRow(c.getRow());});
 hwPut_(HW.REQUESTS,r.id,[r.id,JSON.stringify(r)]);
 // Keep journal identifiers for idempotency, but discard the old request payloads.
 var journal=hwKvSheet_(HW_KV_LOG,['eventId','seq','actor','kind','event','createdAt']),jn=journal.getLastRow()-1;
 if(jn>0)journal.getRange(2,5,jn,1).createTextFinder(JSON.stringify(r.id)).matchEntireCell(false).findAll().forEach(function(c){var e=JSON.parse(c.getValue());if(e.request&&e.request.id===r.id)c.setValue(JSON.stringify({id:e.id,seq:e.seq,actor:e.actor,at:e.at,kind:'purge',request:r}));});
 var legacy=hwSheet_(HW.LOG),ln=legacy.getLastRow()-1;
 if(ln>0)legacy.getRange(2,5,ln,1).createTextFinder(JSON.stringify(r.id)).matchEntireCell(false).findAll().forEach(function(c){var e=JSON.parse(c.getValue());if(e.request&&e.request.id===r.id)legacy.getRange(c.getRow(),5,1,2).setValues([[JSON.stringify({kind:'purge',request:r}),JSON.stringify({success:false,purged:true,deleted:true,error:'영구 삭제된 접수입니다.'})]]);});
}
function hwKvApply_(events){
 return hwLock_(function(){
  var sh=hwKvSheet_(HW_KV_LOG,['eventId','seq','actor','kind','event','createdAt']),ack=[];
  events.sort(function(a,b){return a.seq-b.seq;}).forEach(function(ev){
   var n=sh.getLastRow()-1,done=n>0?sh.getRange(2,1,n,1).createTextFinder(ev.id).matchEntireCell(true).findNext():null;
   if(!done){
    if(ev.projection)hwReviewApply_(ev.projection);
    if(!ev.request){SpreadsheetApp.flush();sh.getRange(sh.getLastRow()+1,1,1,6).setValues([[ev.id,ev.seq,ev.actor,ev.kind,JSON.stringify(ev),ev.at].map(safeCell_)]);ack.push({id:ev.id,seq:ev.seq});return;}
    var original=hwRequest_(ev.request.id),stored=ev;
    if(ev.request.purgedAt||original&&original.purgedAt){var marker=original&&original.purgedAt&&(!ev.request.purgedAt||Number(original.revision)>Number(ev.request.revision))?original:ev.request;hwKvPurge_(marker);stored={id:ev.id,seq:ev.seq,actor:ev.actor,at:ev.at,kind:'purge',request:marker};}
    else{
     if(ev.hospital)hwPut_(HW.HOSPITALS,ev.hospital.id,[ev.hospital.id,ev.hospital.key,JSON.stringify(ev.hospital)]);
     if(ev.history){var old=hwHistory_(ev.history.id);if(!old||Number(old.revision)<=Number(ev.history.revision))hwPut_(HW.HISTORY,ev.history.id,[ev.history.id,ev.history.requestId,JSON.stringify(ev.history)]);}
     if(!original||Number(original.revision)<=Number(ev.request.revision))hwPut_(HW.REQUESTS,ev.request.id,[ev.request.id,JSON.stringify(ev.request)]);
    }
    SpreadsheetApp.flush();sh.getRange(sh.getLastRow()+1,1,1,6).setValues([[ev.id,ev.seq,ev.actor,stored.kind,JSON.stringify(stored),ev.at].map(safeCell_)]);SpreadsheetApp.flush();
   }
   ack.push({id:ev.id,seq:ev.seq});
  });return ack;
 });
}
/** One background worker. Empty runs do not read/transfer the full Handover history. */
function syncHospitalWorkKv(){
 hwResetContext_();var props=PropertiesService.getScriptProperties();if(props.getProperty('HOSPITAL_WORK_KV_STAGE')!=='active')return 'KV 미활성';
 var started=Date.now(),delivery,pending;
 try{
  hwKvPrepareSheets_();
  // The deployed trigger gives the independent PDF outbox its own retry.
  try{hwKvDeliverDocuments_();}catch(documentError){Logger.log('PDF 문서 전달 대기: '+String(documentError.message||documentError));}
  pending=hwKvCall_('pending',{});var batches=0;
  while(pending.events.length&&batches<5&&Date.now()-started<120000){hwKvCall_('ack',{items:hwKvApply_(pending.events)});batches++;if(!pending.more)break;pending=hwKvCall_('pending',{});}
  hwKvRecoverFields_();
  // Recover missing save-hook events by rechecking only visit-date pairs in current work.
  hwLock_(function(){hwKvQueueHits_(hwKvRefreshSources_().map(function(s){return {source:s};}));});
  delivery=hwKvDeliverSources_();
 }catch(e){hwKvControl_('오류',String(e.message||e));try{hwKvPublishStatus_(String(e.message||e),[]);}catch(statusError){Logger.log('업무 대기 현황 전달 실패: '+String(statusError.message||statusError));}throw e;}
 var succeededAt=new Date().toISOString();
 if(!delivery.error){props.setProperty('HOSPITAL_WORK_KV_LAST_SUCCESS',succeededAt);hwKvControl_('마지막 성공',succeededAt);}
 hwKvControl_('소요 ms',Date.now()-started);
 hwKvControl_('반영 대기',pending.more?'추가 반영 대기 있음':'이번 배치 반영 완료');
 hwKvControl_('오류',delivery.error);
 try{hwKvPublishStatus_(delivery.error,delivery.failedIds);}
 catch(statusError){Logger.log('업무 대기 현황 전달 실패: '+String(statusError.message||statusError));throw statusError;}
 // Publish the durable Handover receipt before independent reference work.
 return hwKvRefreshReferences_(props)?'업무 연동 완료':'Handover 전송 처리 · 병원 기준정보 재시도 예정';
}
function hwKvRefreshReferences_(props){
 var started=Date.now(),snapshotStartedAt=new Date(started).toISOString();
 try{
  var refs=hwKvRefs_();
  var ordered=refs.hospitals.slice().sort(function(a,b){return a.key<b.key?-1:a.key>b.key?1:0;});
  var refsHash=hwKvHash_({hospitals:ordered,engineers:refs.references.engineers,minimumLevel:refs.references.minimumLevel,reviewCatalog:refs.references.reviewCatalog});
  if(refsHash===props.getProperty('HOSPITAL_WORK_KV_REFS_HASH')&&!props.getProperty('HOSPITAL_WORK_KV_REFS_ERROR'))return true;
  var result=hwKvCall_('references',Object.assign(refs,{reportSync:true,snapshotStartedAt:snapshotStartedAt,hospitalCount:refs.hospitals.length}));
  if(result.stale)return false;
  props.setProperty('HOSPITAL_WORK_KV_REFS_HASH',refsHash);
  props.setProperty('HOSPITAL_WORK_KV_REFS_ERROR','');
  hwKvControl_('병원 기준정보 오류','');
  hwKvControl_('병원 기준정보 소요 ms',Date.now()-started);
  Logger.log('병원 기준정보 저장 '+(result.upserted||0)+'건 · 제거 '+(result.removed||0)+'건');
  return true;
 }catch(e){
  var error=String(e.message||e).slice(0,500);
  props.setProperty('HOSPITAL_WORK_KV_REFS_ERROR',error);
  hwKvControl_('병원 기준정보 오류',error);
  Logger.log('병원 기준정보 갱신 재시도: '+error);
  try{hwKvCall_('references_status',{checkedAt:snapshotStartedAt,error:error});}
  catch(statusError){Logger.log('병원 기준정보 상태 전달 지연: '+String(statusError.message||statusError));}
  return false;
 }
}

// Independent document outbox. Only metadata crosses the Deno bridge.
var HW_KV_DOCUMENTS='업무문서대기',HW_REVIEW='업무Handover검수',HW_REVIEW_HISTORY='업무Handover검수이력';
function hwKvQueueDocument_(hit,pdf,p){
 var sh=hwKvSheet_(HW_KV_DOCUMENTS,['eventKey','json','state']),id=hit.source.recordId+'_'+pdf.revision,n=sh.getLastRow()-1,done=n>0?sh.getRange(2,1,n,1).createTextFinder(id).matchEntireCell(true).findNext():null;
 if(!done)sh.getRange(sh.getLastRow()+1,1,1,3).setValues([[id,JSON.stringify({recordId:hit.source.recordId,pdf:pdf,requestId:String(p&&p.requestId||''),context:{hospitalName:hit.source.hospitalName,date:hit.source.date,sn:hit.source.sn||''}}),'pending']]);
}
function hwKvDeliverDocuments_(){
 var sh=hwKvSheet_(HW_KV_DOCUMENTS,['eventKey','json','state']),n=sh.getLastRow()-1,rows=n>0?sh.getRange(2,1,n,3).getValues():[],batch=[];
 rows.forEach(function(v,i){if(v[2]==='pending'&&batch.length<20){try{var d=JSON.parse(v[1]);hwKvSourceById_(d.recordId);batch.push({row:i+2,key:String(v[0]),json:String(v[1]),document:d});}catch(e){if(e.sourceMissing)hwLock_(function(){var now=sh.getRange(i+2,1,1,3).getValues()[0];if(String(now[0])===String(v[0])&&String(now[1])===String(v[1])&&now[2]==='pending')sh.getRange(i+2,3).setValue('source_deleted');});else Logger.log('문서 전달 재시도 '+String(v[0])+': '+String(e));}}});
 if(!batch.length)return {sent:0,pending:0};
 var started=Date.now(),sent=[],failures=[];
 try{hwKvCall_('documents',{documents:batch.map(function(x){return x.document;})});sent=batch;}
 catch(batchError){
  // One rejected document must not hold back the other hospitals. Replaying
  // metadata after a lost ACK is safe: the bridge deduplicates record/version/hash.
  if(batch.length===1)throw batchError;
  for(var i=0;i<batch.length&&Date.now()-started<90000;i++){
   var item=batch[i];
   try{hwKvCall_('documents',{documents:[item.document]});sent.push(item);}
   catch(itemError){failures.push(item.document.recordId+': '+String(itemError.message||itemError));}
  }
 }
 // Only acknowledge accepted metadata. A regenerated/replaced row stays pending.
 if(sent.length)hwLock_(function(){sent.forEach(function(x){var v=sh.getRange(x.row,1,1,3).getValues()[0];if(String(v[0])===x.key&&String(v[1])===x.json&&v[2]==='pending')sh.getRange(x.row,3).setValue('sent');});});
 if(sent.length!==batch.length)throw new Error('문서 '+sent.length+'건 전달 완료 · '+(batch.length-sent.length)+'건 재확인 필요. '+failures.join(' / ').slice(0,400));
 return {sent:sent.length,pending:0};
}
// Editor/trigger recovery only: existing saved-file metadata, no PDF upload.
function retryInspectionPdfDocumentDelivery(){hwResetContext_();return hwKvDeliverDocuments_();}
function hwReviewApply_(projection){
 if(typeof histReadAll_==='function'&&histReadAll_()[projection.source.hospitalName])throw new Error('기존 병원 이력 편집본의 명시적 전환이 필요합니다. 원본은 보존됩니다.');
 if(!projection.recordId||!Number.isSafeInteger(projection.version)||projection.version<1)throw new Error('검수 반영 버전이 잘못되었습니다.');
 var sh=hwKvSheet_(HW_REVIEW,['recordId','version','json']),history=hwKvSheet_(HW_REVIEW_HISTORY,['eventKey','json']),n=sh.getLastRow()-1,hit=n>0?sh.getRange(2,1,n,1).createTextFinder(projection.recordId).matchEntireCell(true).findNext():null;
 if(hit&&Number(sh.getRange(hit.getRow(),2).getValue())>=projection.version)return;
 var id=projection.recordId+'_'+projection.version,m=history.getLastRow()-1,logged=m>0?history.getRange(2,1,m,1).createTextFinder(id).matchEntireCell(true).findNext():null;
 if(!logged)history.getRange(history.getLastRow()+1,1,1,2).setValues([[id,JSON.stringify(projection)]]);
 sh.getRange(hit?hit.getRow():sh.getLastRow()+1,1,1,3).setValues([[projection.recordId,projection.version,JSON.stringify(projection)]]);SpreadsheetApp.flush();bazDropHandoverCaches_(projection.source.hospitalName);
}
function hwReviewRows_(rows){
 var sh=ss_().getSheetByName(HW_REVIEW);if(!sh||sh.getLastRow()<2)return rows;
 var versions={},map={hospitalName:['병원명'],date:['처리일'],sn:['장비SN','장비 SN','장비 S/N','S/N(장비)','SN'],engineer:['CS 담당자'],gubun:['점검/AS','점검/A/S','구분'],cat:['대분류'],type:['유형'],part:['교체품'],cost:['교체비용'],detail:['내용'],result:HANDOVER_FIELD_COLS.result,remark:HANDOVER_FIELD_COLS.remark,nozzleReuse:['노즐 재사용'],nsFill:['NS 충진 여부'],nsAmt:['NS 충진량'],jet:['젯 분사 판단']};
 sh.getRange(2,1,sh.getLastRow()-1,3).getValues().forEach(function(v){versions[String(v[0])]=JSON.parse(v[2]);});
 return rows.map(function(raw){var id=String(pickH_(raw,REC_ID_COLS)||''),p=versions[id];if(!p)return raw;var out=Object.assign({},raw);Object.keys(map).forEach(function(field){var names=map[field]||[];if(!names.length)return;var name=names.filter(function(k){return Object.prototype.hasOwnProperty.call(out,k);})[0]||names[0];out[name]=p.source[field]||'';});out._reviewVersion=p.version;return out;});
}

// Preparing journal + committed row metadata recover an interrupted field hook,
// including records that have no service request yet. Never reconstruct content
// by guessing an old original: use the captured committed snapshot only.
var HW_FIELD_JOURNAL='업무원본저장저널';
function hwKvPrepareField_(id,row){var sh=hwKvSheet_(HW_FIELD_JOURNAL,['recordId','row','state']),n=sh.getLastRow()-1,hit=n>0?sh.getRange(2,1,n,1).createTextFinder(id).matchEntireCell(true).findNext():null;if(!hit)sh.getRange(sh.getLastRow()+1,1,1,3).setValues([[id,row,'preparing']]);}
function hwKvRecoverFields_(){
 var journal=hwKvSheet_(HW_FIELD_JOURNAL,['recordId','row','state']),n=journal.getLastRow()-1,rows=n>0?journal.getRange(2,1,n,3).getValues():[],processed=0;
 rows.forEach(function(v,i){if(v[2]!=='preparing'||processed>=20)return;processed++;
  hwLock_(function(){var sh=hwSS_().getSheetByName(CONFIG.SHEET_NAME),hdr=findHeader_(sh),idCol=colBy_(hdr,REC_ID_COLS),metaCol=colBy_(hdr,['원본 저장 정보']);if(!idCol||!metaCol)throw new Error('원본 저장 메타데이터 열을 확인하세요.');var found=sh.getLastRow()>hdr.row?sh.getRange(hdr.row+1,idCol,sh.getLastRow()-hdr.row,1).createTextFinder(String(v[0])).matchEntireCell(true).findAll():[];if(!found.length){journal.getRange(i+2,3).setValue('aborted');return;}if(found.length!==1)throw new Error('기록 ID가 중복되었습니다.');var meta=JSON.parse(sh.getRange(found[0].getRow(),metaCol).getValue()||'null');if(!meta||!meta.committed||!meta.snapshot)return;hwKvQueueRecord_(meta.snapshot);journal.getRange(i+2,3).setValue('queued');});
 });
}
