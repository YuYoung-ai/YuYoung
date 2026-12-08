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
 async function publish({owner,requestId,taskId,deviceSlot,fields,existingRecordId,capture,check,progress}){
   const context={requestId,taskId:'owner:'+taskId},key=JSON.stringify([owner,context.taskId,requestId]);
   let job=await findJob(owner,requestId,taskId);
   if(!job){
     const file=await capture();
     if(!(file?.blob instanceof Blob)||!file.blob.size)throw Error('PDF 파일 생성을 확인하세요.');
     const identity=JSON.stringify([requestId,fields.date,fields.sn.normalize('NFKC').toUpperCase()]);
     const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
     const op='cfi_'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
     job={key,context,owner,operationId:op,fields,existingRecordId,blob:file.blob,filename:file.filename,updatedAt:Date.now()};
     progress?.('PDF 생성 완료 · 기기에 보관하는 중…');
     check();await store().put(job);
   }
   if(JSON.stringify(job.fields)!==JSON.stringify(fields))throw Error('발행을 시작할 때 보관한 현장 입력으로 이어서 전송하세요.');
   if(job.completed)return {finish:async()=>job.completed};
   progress?.('PDF 생성 완료 · 전송할 파일을 읽는 중…');
   const token=root.BazAuth.token();
   const identity={requestId,operationId:job.operationId};
   async function request(action,fields={}){
     check();
     if(token!==root.BazAuth.token())throw Error('로그인 계정이 변경되었습니다.');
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
     try{return await request(action,data);}
     catch(e){check();if(token!==root.BazAuth.token())throw e;return {status:503};}
   }
   let result,base64,delay=1200;
   let lookup=!!job.blob && !!job.recovery;
   // After an ambiguous upload response, ask for the receipt before resending bytes.
   for(;;){
     if(lookup){
       result=await send('work_inspection_progress');
       if(result.success && (result.accepted||result.state==='complete'))break;
       checkError(result);
     }
     if(!lookup || result.code==='NOT_FOUND' || result.success){
       base64??=await readBase64(job.blob);
       if(!job.recovery){job.recovery=true;await store().put(job);}
       result=await send('work_inspection_accept',{deviceSlot,existingRecordId,sheetFields:job.fields,filename:job.filename,base64});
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
     while(result.state!=='complete'){
       await sleep(delay);
       result=await send('work_inspection_progress');
       checkError(result);
       delay=Math.min(delay*1.5,5000);
     }
     check();
     if(!result.success||result.requestId!==requestId||!result.recordId||!result.pdf?.fileId)throw Error('서버 발행 결과가 일치하지 않습니다.');
     result.pdf={...result.pdf,uploadId:job.operationId,access:'request',commentAttached:true};
     try{await store().put({...job,blob:undefined,completed:result,updatedAt:Date.now()});}catch{}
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
