(function(root){
 'use strict';
 const endpoint='https://yuyoung-production.coaptation.workers.dev';
 const readBase64=blob=>new Promise((resolve,reject)=>{
   const reader=new FileReader();
   const timer=setTimeout(()=>{
     finish(Error('보관된 PDF를 읽는 데 시간이 오래 걸립니다. 같은 발행을 다시 눌러 주세요.'));
     if(reader.readyState===FileReader.LOADING)reader.abort();
   },15000);
   function finish(error,value){
     clearTimeout(timer);
     reader.onload=reader.onerror=reader.onabort=null;
     if(error)reject(error);else resolve(value);
   }
   reader.onload=()=>{
     const data=String(reader.result||'').split(',')[1];
     if(!data)finish(Error('보관된 PDF 내용을 읽지 못했습니다.'));else finish(null,data);
   };
   reader.onerror=reader.onabort=()=>finish(Error('보관된 PDF 읽기가 중단됐습니다. 같은 발행을 다시 눌러 주세요.'));
   try{reader.readAsDataURL(blob);}catch(e){finish(e);}
 });
 let outbox;
 function store(){return outbox||=root.BazInspectionOutbox.create(root.indexedDB);}
 function findJob(owner,requestId,taskId){return store().find(owner,{requestId,taskId:'owner:'+taskId});}
 async function publish({owner,requestId,taskId,deviceSlot,fields,existingRecordId,capture,check,progress,stages,onSheetReceipt}){
   const token=root.BazAuth.token();
   function current(){
     check();
     if(!token||token!==root.BazAuth.token())throw Error('로그인 계정이 변경되었습니다.');
   }
   current();
   const context={requestId,taskId:'owner:'+taskId},key=JSON.stringify([owner,context.taskId,requestId]);
   let job=await findJob(owner,requestId,taskId);
   current();
   let recordId=existingRecordId||job?.existingRecordId;
   function validateReceipt(result){
     if(result.requestId!==requestId||!result.recordId||(recordId&&recordId!==result.recordId)||
        (result.state==='complete'&&!result.pdf?.fileId))throw Error('서버 발행 결과가 일치하지 않습니다.');
     recordId=result.recordId;
   }
   if(job&&JSON.stringify(job.fields)!==JSON.stringify(fields))throw Error('발행을 시작할 때 보관한 현장 입력으로 이어서 전송하세요.');
   if(job?.completed){
     const saved=job.completed;
     validateReceipt(saved);
     stages?.({rendered:true,drive:true,comment:true,recordId:saved.recordId,
       sheet:!saved.separateSheet||saved.sheetDone,sheetInBackground:saved.separateSheet&&!saved.sheetDone});
     return {finish:async()=>{current();return saved;}};
   }
   const identityKey=JSON.stringify([requestId,fields.date,fields.sn.normalize('NFKC').toUpperCase()]);
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identityKey));
   const operationId=job?.operationId||'cfi_'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
   const identity={requestId,operationId};
   const metadata={deviceSlot,existingRecordId,sheetFields:fields};
   let receiptReported=false;
   const update=result=>{
     if(!result.success)return;
     // Separate-sheet jobs may finish after redirect. The catalog worker
     // still requires the true Sheet receipt and never sends a PDF or Sheet.
     if(onSheetReceipt&&!receiptReported&&result.recordId&&
       (result.sheetDone||result.separateSheet||result.state==='complete'&&!result.parallel)){
       receiptReported=true;
       try{onSheetReceipt(operationId,result.recordId);}catch{}
     }
     stages?.({
       ...(result.driveSavedAt||result.state==='drive_saved'||result.state==='complete'?{drive:true}:{}),
       ...(result.state==='complete'?{comment:true,recordId:result.recordId,commentAttachedAt:result.commentAttachedAt}:{}),
       ...(result.sheetDone||result.state==='complete'&&!result.parallel?{sheet:true,sheetRecordedAt:result.sheetRecordedAt}:{}),
     });
   };
   let sheetTask,lastSheetWake=0;
   function wakeSheet(){
     if(sheetTask||Date.now()-lastSheetWake<8000)return;
     lastSheetWake=Date.now();
     sheetTask=send('work_inspection_sheet').finally(()=>{sheetTask=null;});
     void sheetTask.then(update,()=>{});
   }
   const preparation=(async()=>{
     const begin=await send('work_inspection_begin',metadata);
     checkError(begin);
     update(begin);
     if(begin.success&&begin.parallel&&!begin.separateSheet&&!begin.sheetDone)wakeSheet();
     if(begin.separateSheet&&!begin.sheetDone)stages?.({sheetInBackground:true});
     return begin;
   })();
   // Begin sheet work while the browser draws the PDF. Surface any begin
   // error after rendering and keep the original frozen draft for recovery.
   void preparation.catch(()=>{});
   if(!job){
     const file=await capture();
     if(!(file?.blob instanceof Blob)||!file.blob.size)throw Error('PDF 파일 생성을 확인하세요.');
     job={key,context,owner,operationId,fields,existingRecordId,blob:file.blob,filename:file.filename,updatedAt:Date.now()};
     progress?.('PDF 생성 완료 · 기기에 보관하는 중…');
     current();await store().put(job);
   }
   current();
   stages?.({rendered:true});
   progress?.('PDF 생성 완료 · 전송할 파일을 읽는 중…');
   async function request(action,fields={}){
     current();
     const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),120000);
     try{
       const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},cache:'no-store',
         body:JSON.stringify({...fields,...identity,action,token}),signal:ctl.signal});
       return {status:res.status,...await res.json()};
     }finally{clearTimeout(timer);}
   }
   function checkError(result){
     if([400,401,403,409].includes(result.status)||['PUBLICATION_CHANGED','EXISTING_RECORD','ACCOUNT_INACTIVE','COMMENT_DELETED','INVALID_PUBLICATION','OWNER_SETUP_REQUIRED','PUBLICATION_TARGET'].includes(result.lastError||result.code))
       throw Error(result.error||'접수 상태 및 로그인 권한을 확인하세요.');
   }
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
   async function send(action,data){
     let response;
     try{response=await request(action,data);}
     catch(e){current();return {status:503};}
     // Do not surface successful stages or checkpoint a reply from a different
     // session, request or record. A mismatch is not a transient network fault.
     current();
     if(response.success)validateReceipt(response);
     return response;
   }
   let result,base64,delay=1200;
   const begin=await preparation;
   const deadline=Date.now()+300000;
   let lookup=!!job.blob && !!job.recovery;
   // After an ambiguous upload response, ask for the receipt before resending bytes.
   for(;;){
     if(Date.now()>deadline)throw Error('서버의 발행 상태를 확인할 수 없습니다. 보관된 초안은 유지됩니다.');
     if(lookup){
       result=await send('work_inspection_progress');
       update(result);
       if(result.success && (result.accepted||result.state==='complete'))break;
       checkError(result);
     }
     if(!lookup || result.code==='NOT_FOUND' || result.success){
       base64??=await readBase64(job.blob);
       if(!job.recovery){job.recovery=true;await store().put(job);}
       progress?.('Drive 저장과 접수 댓글 첨부를 진행하고 있습니다.');
       result=await send('work_inspection_accept',{...metadata,filename:job.filename,base64});
       update(result);
       if(result.success && (result.accepted||result.state==='complete'))break;
       checkError(result);
     }
     lookup=true;
     progress?.('전송 결과를 자동으로 확인하고 있습니다.');
     await sleep(delay);delay=Math.min(delay*1.6,8000);
   }
   base64=null;
   return {finish:async()=>{
     delay=1000;
     while(result.state!=='complete'||result.parallel&&!result.separateSheet&&!result.sheetDone){
       if(result.state==='complete'&&result.sheetTerminal)
         throw Error('PDF 댓글을 첨부했습니다. 시트 기록은 저장 상태를 확인해 주세요.');
       if(Date.now()>deadline)throw Error('서버에서 발행을 확인 중입니다. 진행 상태는 같은 발행에 보관됩니다.');
       await sleep(delay);
       result=await send('work_inspection_progress');
       update(result);
       checkError(result);
       if(result.success&&result.parallel&&!result.separateSheet&&!result.sheetDone)wakeSheet();
       if(result.success&&result.accepted&&result.state!=='complete'&&!begin.parallel)
         void send('work_inspection_advance').then(update,()=>{});
       delay=Math.min(delay*1.5,5000);
     }
     current();
     if(!result.success||result.requestId!==requestId||!result.recordId||!result.pdf?.fileId)throw Error('서버 발행 결과가 일치하지 않습니다.');
     result.pdf={...result.pdf,uploadId:job.operationId,access:'request',commentAttached:true};
     try{await store().put({...job,blob:undefined,completed:result,updatedAt:Date.now()});}catch{}
     current();
     return result;
   }};
 }
 async function saveSigned(owner,requestId,taskId,qrId,blob,filename){
   const context={requestId,taskId:'signed:'+taskId+':'+qrId};
   await store().put({owner,context,key:JSON.stringify([owner,context.taskId,requestId]),blob,filename,updatedAt:Date.now()});
 }
 function signedFile(owner,requestId,taskId,qrId){return store().find(owner,{requestId,taskId:'signed:'+taskId+':'+qrId});}
 root.BazInspectionOwner={publish,findJob,saveSigned,signedFile};
})(window);
