import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import flow from '../js/baz-work-flow.js';
import {createWorkStore} from '../deno-auth/work-store.ts';
const fixture=fs.readFileSync(new URL('./work-kv.mjs',import.meta.url),'utf8');
const Kv=vm.runInNewContext('('+fixture.slice(fixture.indexOf('class Kv{'),fixture.indexOf('const kv=new Kv()')).trim()+')',{Map,structuredClone,JSON,String,Number,Infinity});
const kv=new Kv(),s=createWorkStore(kv),who={name:'CS',level:3},hospital={id:'h1',key:'h1',name:'검증 병원',sn:'SN1',sales:'영업'};
const form={hospitalKey:'h1',symptom:'접수 증상',cs:'CS',engineer:'FSE',sales:'영업',registeredAt:'2026-10-15T09:00',visitAt:'2026-10-15T12:00',deadline:'',status:'방문예정'};
const write=(action,p)=>s.handle({action,operationId:crypto.randomUUID(),...p},who);
await s.bridge('seed',{hospitals:[hospital],references:{engineers:['FSE'],minimumLevel:1}});await s.bridge('activate',{manifest:await s.manifest()});
const r1=(await write('work_save',{form})).request,r2=(await write('work_save',{form,acknowledgeDuplicates:true})).request;
const source={recordId:'report_01',hospitalName:hospital.name,date:'2026-10-15',sn:'SN1',engineer:'FSE',gubun:'A/S',detail:'현장 처리 내용',result:'수리',version:'v1',observedAt:new Date().toISOString()};
await s.ingestSources([source]);
assert.equal((await s.handle({action:'work_document_status',requestId:r1.id},who)).records.length,0,'ambiguous same-day visits are not guessed');
const operation={action:'work_field_result_link',requestId:r1.id,recordId:source.recordId,sourceVersion:'v1',baseRevision:r1.revision,baseHistoryRevision:0,operationId:crypto.randomUUID()};
const linked=await s.handle(operation,who);assert.ok(linked.success,linked.error);assert.equal(linked.request.visitAt,form.visitAt);assert.equal(linked.request.symptom,form.symptom);assert.equal(linked.request.status,'결과확인');
const replay=await s.handle(operation,who);assert.equal(replay.event.id,linked.event.id);assert.equal(replay.history.id,linked.history.id);assert.equal(replay.request.revision,linked.request.revision,'ambiguous response retry cannot create another mutation');
let status=await s.handle({action:'work_document_status',requestId:r1.id,recordId:source.recordId},who);assert.ok(status.sourceLinked);assert.equal(status.commentAttached,false);
assert.equal((await s.handle({action:'work_document_status',requestId:r2.id,recordId:source.recordId},who)).success,false);
assert.equal((await write('work_field_result_link',{...operation,requestId:r2.id,operationId:crypto.randomUUID()})).success,false,'one source cannot be stolen by another request');
const pdf={fileId:'fixture_file',url:'https://drive.google.com/file/d/fixture_file/view',filename:'AS_검증_2026-10-15.pdf',bytes:100,sha256:'a'.repeat(64),revision:1,uploadedAt:new Date().toISOString(),uploadedBy:'CS',uploadId:'upload_01'};
await s.ingestSources([{...source,pdf,version:'v2',observedAt:new Date().toISOString()}]);
status=await s.handle({action:'work_document_status',requestId:r1.id,recordId:source.recordId,sha256:pdf.sha256},who);assert.ok(status.pdfStored);assert.ok(status.commentAttached);
const wrongFile=await s.handle({action:'work_document_status',requestId:r1.id,recordId:source.recordId,sha256:'b'.repeat(64)},who);assert.equal(wrongFile.documentChanged,true);assert.equal(wrongFile.commentAttached,false);
for(const next of ['완료','보류','취소']){
 let d=await s.handle({action:'work_detail',id:r1.id},who);await write('work_status',{requestId:r1.id,baseRevision:d.request.revision,status:next});d=await s.handle({action:'work_detail',id:r1.id},who);
 const old=d.history.find(h=>h.kind==='result');const saved=await write('work_field_result_link',{requestId:r1.id,recordId:source.recordId,sourceVersion:old.source.version,baseRevision:d.request.revision,baseHistoryRevision:old.revision,memo:'접수 연결에서 덮어쓰면 안됨'});assert.ok(saved.success,saved.error);assert.equal(saved.request.status,next);assert.equal(saved.request.completedAt,d.request.completedAt);assert.equal(saved.history.memo,old.memo);
}
assert.equal((await s.handle({action:'work_document_status',requestId:r1.id}, {name:'',level:0})).success,false);
let latest=await s.handle({action:'work_detail',id:r1.id},who);await write('work_delete',{requestId:r1.id,baseRevision:latest.request.revision});assert.equal((await s.handle({action:'work_document_status',requestId:r1.id,recordId:source.recordId},who)).deleted,true);
assert.equal(flow.route('?request=<bad>'),null);assert.throws(()=>flow.url('https://evil.test/',r1.id));assert.equal(flow.url('inspection.html',r1.id,source.recordId).includes('hospital='),false);
assert.equal(flow.reportForm({...r1,sn:'BW4015,BV5015'}).sn,'','multiple device serials require explicit selection');assert.equal(flow.reportForm(r1).detail,'','receipt symptom is not an automatically completed treatment');
const mapped=flow.inspectionData({...source,detail:'가'.repeat(1200),remark:'권고 사항',cost:'1,650,000'},r1);assert.equal(mapped.basic.actionDetail.length,1200);assert.equal(mapped.basic.receiveDate,form.registeredAt.slice(0,10));assert.equal(mapped.basic.inspectDate,source.date);assert.equal(mapped.basic.receiver,form.sales);assert.equal(mapped.handover.requestId,r1.id);
assert.equal(flow.documentSteps({pdf:'done',drive:'done',comment:'error'})[3].state,'error');
const html=fs.readFileSync(new URL('../inspection.html',import.meta.url),'utf8');
const persist=html.slice(html.indexOf('async function saveTask('),html.indexOf('function getTask('));let writes=0;
const storage={window:{inspectionStorageReady:Promise.resolve()},checkStorageAccount(){},_currentTaskId:'old',
  draftRepository:{async save(){writes++;const e=new Error('quota');e.name='QuotaExceededError';throw e;}},showToast(){},console};
const persistFn=vm.runInNewContext(persist+'\nsaveTask;',storage);
const intact=[{data:{photos:[{data:'retained-photo'}]}}];assert.equal(await persistFn(intact[0]),false);assert.equal(writes,1);assert.equal(intact[0].data.photos.length,1,'quota failure cannot remove photos to claim successful preservation');
const newTaskCode=html.slice(html.indexOf('let _taskSwitching='),html.indexOf('// 작업 불러오기',html.indexOf('function newTask(')));
let draft={basic:{hospital:'보존 병원'},photos:[{data:'photo'}]},currentId='old',redirected=false;
const makeTask=vm.runInNewContext(newTaskCode+'\nnewTask;',{...storage,document:{querySelector:()=>({})},inspectionPhase:'ready',
  _photoBusy:false,_pdfBusy:false,_pdfStarting:false,_currentTaskId:currentId,saveCurrentTask:()=>true,collectFormData:()=>structuredClone(draft),clearForm:()=>draft={},applyFormData:d=>draft=d,saveTask:persistFn,loadTasks:()=>[],genTaskId:()=> 'new',setCurrentTaskId:id=>currentId=id,showToast(){},exitSignMode(){},Date,history:{replaceState:()=>redirected=true},location:{pathname:'/inspection.html'}});
assert.equal(await makeTask(),false);assert.equal(writes,2);assert.equal(currentId,'old');assert.equal(redirected,false);assert.equal(draft.photos[0].data,'photo','creating a task cannot clear the current document if storage is full');
console.log('work-document-flow: exact source ownership, same-day ambiguity, idempotent linking, current file/comment verification, status/memo/completion preservation, ACL/trash, routes, multiple devices, full-text mapping and quota preservation passed.');
