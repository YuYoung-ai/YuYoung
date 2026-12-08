import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createInspectionOwnerRoutes} from '../deno-auth/inspection-owner-worker.mjs';

import fs from 'node:fs';
import vm from 'node:vm';
import {createHmac} from 'node:crypto';
const fixture=fs.readFileSync(new URL('./work-kv.mjs',import.meta.url),'utf8');
const Kv=vm.runInNewContext(fixture.slice(fixture.indexOf('class Kv{'),fixture.indexOf('\nconst kv='))+'\nKv;', {structuredClone});
const kv=new Kv(),calls=[];
const actor={ok:true,uid:'g:'+'a'.repeat(43),name:'테스트',level:2};
const secret='fixture-only';
const gas=fs.readFileSync(new URL('../handover_gas.gs',import.meta.url),'utf8');
const checkGrant=vm.runInNewContext('(function(payload,e,actName){'+gas.slice(gas.indexOf("var publicationActor = ''"),gas.indexOf('if(denied) return json_(denied);'))+'return publicationActor;})',{
 Date,Number,bazTokenConf_:()=>({secret}),json_:x=>x,requireWrite_:()=>({success:false}),Utilities:{Charset:{UTF_8:'utf8'},
 computeHmacSha256Signature:(message,key)=>createHmac('sha256',key).update(message).digest(),base64EncodeWebSafe:x=>x.toString('base64url')}});
const digest=x=>createHash('sha256').update(x).digest('hex');
const request={id:'test_request',hospitalName:'합성 병원',visitAt:'2026-12-08',sn:'FIRST'};
const bytes=Buffer.from('%PDF-fixture'),token='synthetic-login',folder='folder_fixture',file='file_fixture';
let loseReply=true,recordId,existing=null,waitForSheet,pdfAttached,rowOnly=false,independent=false,failSheet=false;
const timestamps={};
const route=createInspectionOwnerRoutes({
  verify:async t=>({...actor,ok:t===token}),getKv:async()=>kv,
  accounts:async()=>[actor],
  appendNotification:(tx,notice)=>tx.set(['test-inbox',notice.id],notice),
  signPublication:async(payload,who)=>{
    const at=Date.now(),message='handover-publication-v1\n'+JSON.stringify([at,who.name,who.uid,payload]);
    return {at,actor:who.name,uid:who.uid,signature:createHmac('sha256',secret).update(message).digest('base64url')};
  },
  env:k=>({INSPECTION_OWNER_OAUTH:'{"client_id":"fixture","client_secret":"fixture","refresh_token":"fixture"}',
    INSPECTION_PDF_FOLDER_ID:folder,INSPECTION_PUBLICATION_ENABLED:'true',INSPECTION_SHEET_ROW_ONLY:String(rowOnly),
    INSPECTION_SEPARATE_RESULTS:String(independent)})[k],
  getStore:async()=>({
    checkAccess:async()=>{},request:async()=>{const entry=await kv.get(['fixture-request',request.id]);return entry.value?entry:{value:request};},
    handle:async()=>({success:true,request,records:existing?[existing]:[]}),
    async linkSheetInspection(p,actor,read){assert.equal((await read()).recordId,recordId);calls.push('link');return {success:true};},
    async saveInspectionResult(job,source){assert.equal(source.origin,'inspection');assert.notEqual(job.recordId,job.sheetRecordId);calls.push('local');return {success:true};},
    async bridge(verb,p){calls.push('comment');assert.equal(verb,'inspection_complete');pdfAttached?.();return {complete:true,
      requestId:request.id,recordId:p.recordId,fileId:p.document.pdf.fileId,sha256:p.sha256};}
  }),
  async network(url,init){
    if(url.includes('/token'))return Response.json({access_token:'unit',expires_in:3600});
    if(url.includes('/generateIds')){calls.push('reserve');return Response.json({ids:[file]});}
    if(url.includes('/upload/drive/')){calls.push('pdf');return Response.json({id:file,parents:[folder],mimeType:'application/pdf',size:bytes.length,sha256Checksum:digest(bytes)});}
    if(url.startsWith('https://script.google.com/macros/s/')){
      calls.push('gas');const p=JSON.parse(init.body);
      if(p.publicationGrant){
        const e={parameter:{inspectionBatch:'1'}};
        assert.equal(checkGrant({...p,sn:'changed'},e,'').success,false);
        assert.equal(checkGrant({...p},e,'photo_add').success,false);
        assert.equal(checkGrant({...p,publicationGrant:{...p.publicationGrant,at:0}},e,'').success,false);
        assert.equal(checkGrant({...p},e,''),actor.name);
      }else assert.equal(p.token,token);assert.equal(p.hosp,request.hospitalName);assert.equal(p.sn,'SECOND');
      assert.ok(!('url' in p)&&!('base64' in p)&&!('action' in p));assert.equal(init.redirect,'manual');
      if(recordId)assert.equal(p.reqId,recordId);recordId=p.reqId;
      if(rowOnly){
        assert.equal(p.sheetMode,'row-only');
        assert.ok(Number.isSafeInteger(p.publicationStartedAt)&&!('photos' in p)&&!('snPhoto' in p));
      }
      return new Response(null,{status:302,headers:{Location:'https://script.googleusercontent.com/macros/echo?test=1'}});
    }
    assert.equal(url,'https://script.googleusercontent.com/macros/echo?test=1');assert.equal(init.method,'GET');assert.equal(init.body,undefined);
    if(loseReply){loseReply=false;throw Error('lost reply');}
    if(failSheet)return Response.json({success:false,code:'LOCK_BUSY'});
    if(waitForSheet)await waitForSheet;
    return Response.json({success:true,recordId,row:3,recordedAt:timestamps.sheet,rowOnly,inv:{pending:true,msg:'재고 반영대기'}});
  }
});
const payload={token,requestId:request.id,filename:'fixture.pdf',base64:bytes.toString('base64'),deviceSlot:1,
  operationId:'cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND'])),
  sheetFields:{date:request.visitAt,hospitalName:request.hospitalName,sn:'SECOND',gubun:'점검',detail:'합성',part:'fixture'}};
const send=p=>route('work_inspection_publish',p);
assert.equal((await send({...payload,deviceSlot:0})).status,503);assert.deepEqual(calls,[]);
assert.equal((await send(payload)).status,503);assert.deepEqual(calls,['reserve','pdf','gas']);
let result=await (await send(payload)).json();assert.equal(result.state,'complete');assert.equal(result.notice,'재고 반영대기');
assert.deepEqual(calls,['reserve','pdf','gas','gas','link','comment']);
existing={date:request.visitAt,sn:'SECOND',recordId};
assert.equal((await send(payload)).status,200);assert.equal(calls.length,6);
existing.recordId='different_record';
assert.equal((await (await send(payload)).json()).code,'EXISTING_RECORD');assert.equal(calls.length,6);
assert.ok(!JSON.stringify([...kv.data]).includes(token));
console.log('PASS: PDF first, one immutable sheet record across lost ACK, no GAS lookup or second upload, attached comment and inventory notice');

existing=null;
calls.length=0;
recordId=null;
request.id='second_request';
payload.requestId=request.id;
payload.operationId='cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND']));
const accepted=await route('work_inspection_accept',payload);
assert.equal(accepted.headers.get('X-Inspection-Accepted'),'1');
assert.equal((await accepted.json()).state,'drive_saved');
assert.deepEqual(calls,['reserve','pdf']);
assert.ok(!JSON.stringify([...kv.data]).includes(token));
await route.drain();
await route.drain();
const stored=(await kv.get(['inspection-publication-v1',request.id,payload.operationId])).value;
assert.equal(stored.state,'complete');
assert.equal(stored.submission,undefined);
assert.deepEqual(calls,['reserve','pdf','gas','link','comment']);
console.log('PASS: browser closed after acceptance, signed sheet write validated by GAS code, one PDF and one comment');

calls.length=0;
recordId=null;
request.id='parallel_request';
payload.requestId=request.id;
payload.operationId='cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND']));
let releaseSheet,attached;
waitForSheet=new Promise(resolve=>{releaseSheet=resolve;});
const commentDone=new Promise(resolve=>{attached=resolve;});
pdfAttached=attached;
const begun=await (await route('work_inspection_begin',payload)).json();
assert.equal(begun.parallel,true);
recordId=begun.recordId;
const sheet=route('work_inspection_sheet',payload);
while(!calls.includes('gas'))await new Promise(resolve=>setImmediate(resolve));
const pdfResponse=route('work_inspection_accept',payload);
await commentDone;
const sent=await (await pdfResponse).json();
assert.equal(sent.state,'complete');
assert.equal(sent.sheetDone,false);
assert.deepEqual(calls,['gas','reserve','pdf','link','comment']);
timestamps.sheet=new Date().toISOString();
releaseSheet();
const finished=await (await sheet).json();
assert.equal(finished.sheetDone,true);
assert.equal(finished.sheetRecordedAt,timestamps.sheet);
assert.equal(finished.recordId,begun.recordId);
assert.equal((await route('work_inspection_begin',{...payload,sheetFields:{...payload.sheetFields,detail:'changed'}})).status,409);
console.log('PASS: signed sheet starts before PDF upload; PDF comment finishes with sheet reply blocked; immutable ID and timing');

rowOnly=true;
waitForSheet=null;
recordId=null;
loseReply=true;
calls.length=0;
request.id='row_only_request';
payload.requestId=request.id;
payload.operationId='cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND']));
const reserved=await (await route('work_inspection_begin',payload)).json();
const firstSheet=await (await route('work_inspection_sheet',payload)).json();
assert.equal(firstSheet.sheetDone,false);
const confirmedSheet=await (await route('work_inspection_sheet',payload)).json();
assert.equal(confirmedSheet.sheetDone,true);
assert.equal(confirmedSheet.recordId,reserved.recordId);
assert.deepEqual(calls,['gas','gas']);
console.log('PASS: row-only publication retries its immutable write receipt and never reads Sheets or sends a PDF');

independent=true;
recordId=null;
calls.length=0;
request.id='independent_record_request';
await kv.set(['fixture-request',request.id],{...request,revision:1});
payload.requestId=request.id;
payload.operationId='cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND']));
const started=await route('work_inspection_begin',payload);
assert.equal(started.headers.get('X-Inspection-Accepted'),'1');
const cfRecord=await started.json();
assert.equal(cfRecord.separateSheet,true);
const job=(await kv.get(['inspection-publication-v1',request.id,payload.operationId])).value;
assert.notEqual(job.sheetRecordId,cfRecord.recordId);
assert.equal((await kv.get(['inspection-sheet-only',job.sheetRecordId])).value,true);
const completed=await (await route('work_inspection_accept',payload)).json();
assert.equal(completed.state,'complete');
assert.equal(completed.sheetDone,false);
assert.deepEqual(calls,['reserve','pdf','local','comment']);
assert.equal(await route.drain(),true);
assert.equal(recordId,job.sheetRecordId);
assert.equal(await route.drain(),undefined);
const notification=(await kv.get(['test-inbox','sheet_saved_'+job.sheetRecordId])).value;
assert.equal(notification.kind,'sheet_saved');
assert.equal(notification.audience,'all');
assert.equal(notification.recipientUid,undefined);
assert.equal(notification.requestId,request.id);
assert.deepEqual(calls,['reserve','pdf','local','comment','gas']);
console.log('PASS: distinct CS and Sheet records, PDF publication completes first, background Sheets work creates one broadcast notice');

failSheet=true;
recordId=null;
request.id='transient_retry_request';
await kv.set(['fixture-request',request.id],{...request,revision:1});
payload.requestId=request.id;
payload.operationId='cfi_'+digest(JSON.stringify([request.id,request.visitAt,'SECOND']));
await route('work_inspection_begin',payload);
for(let attempt=0;attempt<12;attempt++)await route('work_inspection_sheet',payload);
const retry=(await kv.get(['inspection-publication-sheet',request.id,payload.operationId])).value;
assert.equal(retry.attempts,12);
assert.equal(retry.terminal,undefined);
assert.equal(retry.fields.sn,'SECOND');
assert.ok(retry.dueKey[1]>Date.now());
assert.equal((await kv.get(['inspection-publication-sheet-writer'])).value,null);
console.log('PASS: contention leaves its input and retry schedule intact beyond ten retries');
