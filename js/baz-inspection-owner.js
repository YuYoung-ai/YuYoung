(function(root){
 'use strict';
 const endpoint='https://yuyoung-production.coaptation.workers.dev';
 const readBase64=blob=>new Promise((resolve,reject)=>{
   const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);
   reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);
 });
 let outbox;
 function store(){return outbox||=root.BazInspectionOutbox.create(root.indexedDB);}
 function findJob(owner,requestId,taskId){return store().find(owner,{requestId,taskId:'owner:'+taskId});}
 async function publish({owner,requestId,taskId,deviceSlot,fields,capture,check}){
   const context={requestId,taskId:'owner:'+taskId},key=JSON.stringify([owner,context.taskId,requestId]);
   let job=await findJob(owner,requestId,taskId);
   if(!job){
     const file=await capture();
     if(!(file?.blob instanceof Blob)||!file.blob.size)throw Error('PDF 파일 생성을 확인하세요.');
     const identity=JSON.stringify([requestId,fields.date,fields.sn.normalize('NFKC').toUpperCase()]);
     const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
     const op='cfi_'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
     job={key,context,owner,operationId:op,fields,blob:file.blob,filename:file.filename,updatedAt:Date.now()};
     check();await store().put(job);
   }
   if(JSON.stringify(job.fields)!==JSON.stringify(fields))throw Error('발행을 시작할 때 보관한 현장 입력으로 이어서 전송하세요.');
   if(job.completed)return job.completed;
   const base64=await readBase64(job.blob);
   check();
   const token=root.BazAuth.token();
   const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},cache:'no-store',
     body:JSON.stringify({action:'work_inspection_publish',token,requestId,deviceSlot,operationId:job.operationId,
       sheetFields:job.fields,filename:job.filename,base64}),signal:AbortSignal.timeout(120000)});
   const result=await res.json();check();
   if(root.BazAuth.token()!==token||!res.ok||!result.success||result.state!=='complete'||result.requestId!==requestId||
      !result.recordId||!result.pdf?.fileId)throw Error(result.error||'보관한 PDF로 같은 발행을 다시 확인하세요.');
   result.pdf={...result.pdf,uploadId:job.operationId,access:'request'};
   await store().put({...job,blob:undefined,completed:result,updatedAt:Date.now()});return result;
 }
 root.BazInspectionOwner={publish,findJob};
})(window);
