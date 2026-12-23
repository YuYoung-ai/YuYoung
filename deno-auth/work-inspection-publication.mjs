import { createInspectionPublication } from './inspection-publication.mjs';
import { createInspectionDriveWriter, createInspectionGoogleWriters, inspectionSha256, inspectionSheetFields, inspectionSourceFields } from './inspection-publication-google.mjs';

const idPattern=/^[A-Za-z0-9_-]{8,90}$/;
const encoder=new TextEncoder();
const fieldLimits={date:10,hospitalName:300,engineer:80,sn:300,gubun:10,cat:200,type:300,part:1000,cost:100,
  detail:8000,result:2000,remark:4000,nozzleReuse:10,nsFill:80,nsAmt:80,jet:300,hpIn:300,hpOut:300,uVer:100,
  wVer:100,eqKind:100,verUI:100,verHP:100,nozzleDate:30,code:100};
const fail=(code,message)=>Object.assign(new Error(message),{code});

// Keep the verified publication identity and the HP fields on the in-process
// call only. They are not part of the legacy sheet source hash or PDF payload.
function inspectionActor(job,input){
  const {hpIn,hpOut,uVer,wVer}=input.sheetFields;
  return {...input.actor,name:job.actorName,inspectionPublication:{
    operationId:job.operationId,requestId:job.requestId,recordId:job.recordId,
    actorId:job.actorId,hpIn,hpOut,uVer,wVer
  }};
}

// Authentication and request parsing belong to the Worker. This is the entry
// point for its verified actor and binary PDF, not a signed GAS bridge verb.
export function createWorkInspectionPublisher(kv,store,google,options){
  const writers=google.ensureSheetRecord?{...createInspectionDriveWriter(google),ensureSheetRecord:google.ensureSheetRecord,
    recoverSheetRecord:google.recoverSheetRecord}:createInspectionGoogleWriters(google);
  const publisher=createInspectionPublication(kv,{
    ...writers,
    background:options?.gasWrite===true,
    sheetNotice:store.sheetNotice,
    async linkSource(job,input){
      const linked=await store.linkInspectionPublication(job,input.source,inspectionActor(job,input));
      if(!linked?.success)throw fail(linked?.code||'PUBLICATION_TARGET',linked?.error||'기존 접수의 현장 기록 연결을 확인해 주세요.');
    },
    async ensureCommentAttachment(job,input){
      const source=input.source;
      const pdf={...job.pdf,revision:1,uploadedAt:job.createdAt,uploadedBy:job.actorName,uploadId:job.operationId};
      const document={recordId:job.recordId,requestId:job.requestId,pdf,
        context:{hospitalName:source.hospitalName,date:source.date,sn:source.sn}};
      const complete=await store.bridge('inspection_complete',{recordId:job.recordId,requestId:job.requestId,
        revision:pdf.revision,sha256:pdf.sha256,document});
      if(!complete.complete)throw fail(complete.code||'COMMENT_PENDING',complete.message||'접수 댓글 첨부를 다시 확인해 주세요.');
      return complete;
    },
  },options);
  async function validatedInput({requestId,operationId,sheetFields,deviceSlot,existingRecordId},actor){
    if(!actor?.uid||typeof actor.name!=='string'||!actor.name.trim()||actor.name.length>80){
      throw fail('PUBLICATION_AUTH','로그인 계정을 확인하세요.');
    }
    if(!idPattern.test(requestId||'')||!idPattern.test(operationId||'')||!sheetFields||Array.isArray(sheetFields)||
        typeof sheetFields!=='object'||Object.keys(sheetFields).some(name=>!inspectionSheetFields.includes(name))){
      throw fail('INVALID_PUBLICATION','이 발행 경로에서 지원하는 현장 기록 입력을 확인하세요.');
    }
    const fields=Object.fromEntries(inspectionSheetFields.map(name=>{
      const value=sheetFields[name]??'';
      if(typeof value!=='string'||value.length>fieldLimits[name])throw fail('INVALID_PUBLICATION','현장 기록 입력 항목을 확인하세요.');
      return [name,value.replace(/\r\n?/g,'\n').trim()];
    }));
    if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)||!fields.hospitalName||!fields.sn||!fields.detail||
        !['A/S','점검'].includes(fields.gubun))throw fail('INVALID_PUBLICATION','처리일·병원·장비·내용을 확인하세요.');
    writers.validateSheetColumns?.(fields);
    const source={...Object.fromEntries(inspectionSourceFields.map(name=>[name,fields[name]])),schemaVersion:2};
    const [existingSheet,sheetInputHash]=await Promise.all([
      store.validateInspectionPublication(requestId,source,actor,deviceSlot,operationId,existingRecordId),
      inspectionSha256(encoder.encode(JSON.stringify(fields))),
    ]);
    return {requestId,operationId,actorId:actor.uid,actorName:actor.name,actor,deviceSlot,source,sheetFields:fields,existingSheet,sheetInputHash};
  }
  async function publish(payload,actor){
    const {filename,pdfBytes,acceptOnly=false}=payload;
    const safeName=typeof filename==='string'?filename.trim():'';
    if(!(pdfBytes instanceof Uint8Array)||pdfBytes.length<5||pdfBytes.length>7*1024*1024||
        new TextDecoder().decode(pdfBytes.slice(0,5))!=='%PDF-'||safeName.length>240||
        /[\u0000-\u001f/\\]/.test(safeName)||!/\.pdf$/i.test(safeName))throw fail('INVALID_PUBLICATION','PDF 파일을 확인하세요.');
    const input=await validatedInput(payload,actor);
    const [inputHash,pdfHash]=await Promise.all([
      inspectionSha256(encoder.encode(JSON.stringify({fields:input.sheetFields,filename:safeName}))),inspectionSha256(pdfBytes),
    ]);
    return publisher.run({...input,filename:safeName,pdfBytes,inputHash,pdfHash,acceptOnly});
  }
  async function resume(job,actor){
    if (!job.pdf || !job.submission || job.actorId!==actor.uid) throw fail('INVALID_PUBLICATION','발행 작업을 확인하세요.');
    const fields=job.submission.fields,slot=job.submission.slot;
    const source={...Object.fromEntries(inspectionSourceFields.map(name=>[name,fields[name]||''])),schemaVersion:2};
    await store.validateInspectionPublication(job.requestId,source,actor,slot,job.operationId);
    return publisher.run({requestId:job.requestId,operationId:job.operationId,actorId:job.actorId,actorName:job.actorName,
      actor,source,sheetFields:fields,inputHash:job.inputHash,pdfHash:job.pdfHash,sheetInputHash:job.sheetInputHash,deviceSlot:slot});
  }
  return {publish,resume,prepare:async (payload,actor)=>publisher.prepare(await validatedInput(payload,actor)),
    runParallelSheet:publisher.runParallelSheet,cleanupSheetMarkers:publisher.cleanupSheetMarkers};
}
