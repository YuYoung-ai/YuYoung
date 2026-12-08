import {createWorkInspectionPublisher} from './work-inspection-publication.mjs';
import {inspectionSourceFields,inspectionSheetFields} from './inspection-publication-google.mjs';
import {createInspectionSourceReader} from './inspection-source-sheets.mjs';

const id=/^[A-Za-z0-9_-]{8,90}$/;
const providerFailure=code=>Object.assign(new Error(code),{code});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const gasWriteUrl='https://script.google.com/macros/s/AKfycbwhf3fnxQPSM4cDLVEls0gtGgVGIpNOP83gMiBn-7JZmWciIsAlxyf4cYmPRiA2Ct0/exec?inspectionBatch=1';
function sheetPayload(recordId,fields,rowOnly=false,createdAt){
  const ordered=Object.fromEntries(inspectionSheetFields.filter(k=>Object.hasOwn(fields,k)).map(k=>[k,fields[k]]));
  const {hospitalName:hosp,engineer:fse,...rest}=ordered;
  if(rowOnly)return {...rest,hosp,fse,reqId:recordId,sheetMode:'row-only',publicationStartedAt:Date.parse(createdAt)};
  return {...rest,hosp,fse,nozzle:fields.nozzleReuse,snPhoto:'',photos:[],photoRequired:false,reqId:recordId};
}
const sourceVersion=async source=>(await hash(new TextEncoder().encode(JSON.stringify({
  ...Object.fromEntries(inspectionSourceFields.map(name=>[name,source[name]||''])),schemaVersion:2,
})))).slice(0,24);
export async function writeInspectionHandover(network,token,{recordId,rowOnly,createdAt},fields,delegate){
  const payload=sheetPayload(recordId,fields,rowOnly,createdAt);
  const body=JSON.stringify(token?{...payload,token}:{...payload,publicationGrant:await delegate(payload)});
  const signal=AbortSignal.timeout(rowOnly?25000:90000);
  let r=await network(gasWriteUrl,{method:'POST',redirect:'manual',signal,headers:{'Content-Type':'text/plain;charset=utf-8'},body});
  if([301,302,303].includes(r.status)){
    const redirect=new URL(r.headers.get('Location')||'',gasWriteUrl);
    if(redirect.origin!=='https://script.googleusercontent.com'||redirect.pathname!=='/macros/echo'||redirect.username||redirect.password)throw Error('Invalid sheet redirect');
    r=await network(redirect.href,{method:'GET',redirect:'manual',signal});
  }
  const data=r.ok?await r.json():null;
  if(rowOnly&&['SHEET_WRITE_CONFLICT','SHEET_COLUMNS_CHANGED','INVALID_PUBLICATION','LOCK_BUSY'].includes(data?.code))
    throw providerFailure(data.code);
  if(!data?.success||data.recordId!==recordId||!Number.isSafeInteger(data.row)||data.row<3)
    throw Object.assign(Error('시트 기록 응답을 확인하세요.'),{code:'SHEET_WRITE_PENDING'});
  if(rowOnly&&data.rowOnly!==true)throw providerFailure('SHEET_MODE_UNAVAILABLE');
  const notice=[...(Array.isArray(data.warnings)?data.warnings:[]),data.inv?.pending||data.inv?.review?data.inv.msg:''].filter(Boolean).join(' · ').slice(0,600);
  return {recordId,sourceVersion:await sourceVersion(fields),notice,recordedAt:data.recordedAt};
}
export function createInspectionOwnerRoutes({env,verify,getKv,getStore,network,accounts,signPublication,readPublicationSheet,appendNotification}){
  let access,pending;
  const setting=name=>env('INSPECTION_'+name)||'';
  async function token(){
    if(access&&access.until>Date.now())return access.token;
    pending??=(async()=>{
      let config;
      try{config=JSON.parse(setting('OWNER_OAUTH')||'{}');}catch{throw providerFailure('OWNER_CONFIG_FORMAT');}
      if(!config.refresh_token||!config.client_id||!config.client_secret)throw providerFailure('OWNER_NOT_CONFIGURED');
      const res=await network('https://oauth2.googleapis.com/token',{method:'POST',redirect:'manual',
        signal:AbortSignal.timeout(10000),body:new URLSearchParams({grant_type:'refresh_token',client_id:config.client_id,
          client_secret:config.client_secret,refresh_token:config.refresh_token})}).catch(()=>{throw providerFailure('OWNER_TOKEN_NETWORK');});
      if(!res.ok)throw providerFailure('OWNER_AUTH_REQUIRED_'+res.status);
      const data=await res.json();
      if(typeof data.access_token!=='string'||!data.access_token)throw providerFailure('OWNER_AUTH_REQUIRED');
      access={token:data.access_token,until:Date.now()+Math.max(0,Number(data.expires_in)-60)*1000};
      return access.token;
    })().finally(()=>{pending=null;});
    return pending;
  }
  const request=async(url,init)=>{
    const u=new URL(url);
    if(!['https://sheets.googleapis.com','https://www.googleapis.com'].includes(u.origin)||u.username||u.password)throw Error('Invalid Google destination');
    const current=await token();
    const headers=new Headers(init.headers);headers.set('Authorization','Bearer '+current);
    const r=await network(u.href,{...init,redirect:'manual',headers}).catch(()=>{throw providerFailure('GOOGLE_REQUEST_NETWORK');});
    if(r.status===401&&access?.token===current)access=null;
    return r;
  };
  const spreadsheetId=env('DASHBOARD_HANDOVER_SPREADSHEET_ID');
  const readSheet=readPublicationSheet||(spreadsheetId&&createInspectionSourceReader({spreadsheetId,async readValues(url,{signal}={}){
    const r=await request(url,{method:'GET',signal:signal||AbortSignal.timeout(12000)});
    if(!r.ok)throw providerFailure('SHEET_READ_'+r.status);
    return (await r.json()).values||[];
  }}));
  function publisher(kv,store,userToken,actor){
    return createWorkInspectionPublisher(kv,{
      bridge:store.bridge,
      async sheetNotice(tx,job,fields,ok){
        const current=await store.request(job.requestId).catch(()=>null);
        if(!current?.value||current.value.deletedAt||current.value.purgedAt||!appendNotification)return {tx,notify:false};
        const r=current.value;
        return {tx:appendNotification(tx.check(current),{
          schema:2,id:(ok?'sheet_saved_':'sheet_failed_')+job.sheetRecordId,kind:ok?'sheet_saved':'sheet_failed',
          ...(ok?{audience:'all'}:{audience:'uid',recipientUid:job.actorId}),
          requestId:r.id,revision:r.revision,hospitalName:fields.hospitalName,visitAt:fields.date,gubun:fields.gubun,
          createdAt:new Date().toISOString(),
        }),notify:true};
      },
      async validateInspectionPublication(requestId,source,actor,slot,op,existingRecordId){
        await store.checkAccess(actor);
        if(![0,1,2].includes(slot))throw providerFailure('INVALID_PUBLICATION');
        const sn=source.sn.normalize('NFKC').toUpperCase();
        const expected='cfi_'+await hash(new TextEncoder().encode(JSON.stringify([requestId,source.date,sn])));
        if(expected!==op)throw providerFailure('INVALID_PUBLICATION');
        const [status,job]=await Promise.all([store.handle({action:'work_document_status',requestId},actor),kv.get(['inspection-publication-v1',requestId,op])]);
        const r=status.request;
        if(!status.success||r?.id!==requestId)throw Error('접수를 확인하세요.');
        if(status.records?.some(x=>x.date===source.date&&String(x.sn).normalize('NFKC').toUpperCase()===sn&&x.recordId!==(job.value?.recordId||existingRecordId)))
          throw Object.assign(Error(),{code:'EXISTING_RECORD'});
        if(r.hospitalName!==source.hospitalName||r.visitAt?.slice(0,10)!==source.date||r.status==='취소'||
          (slot===0&&r.sn&&!String(r.sn).normalize('NFKC').toUpperCase().split(/[,;\s/|、，]+/).includes(sn)))throw providerFailure('PUBLICATION_TARGET');
        if(existingRecordId){
          if(job.value?.recordId===existingRecordId&&job.value.sheet)return job.value.sheet;
          if(!id.test(existingRecordId)||!status.records?.some(x=>x.recordId===existingRecordId))throw providerFailure('PUBLICATION_TARGET');
          const existing=await store.handle({action:'work_document_status',requestId,recordId:existingRecordId},actor);
          const original=existing.source;
          if(!existing.success||!existing.sourceLinked||existing.pdfStored||existing.commentDeleted||existing.request?.id!==requestId||
             original?.recordId!==existingRecordId||!original.version||inspectionSourceFields.some(k=>String(original[k]??'').trim()!==source[k]))
            throw providerFailure('PUBLICATION_TARGET');
          return {sourceVersion:original.version,source:original,recordedAt:original.createdAt};
        }
      },
      async linkInspectionPublication(job,source,actor){
        const version=job.sheet?.sourceVersion||await sourceVersion(source);
        const local={...source,recordId:job.recordId,version,bodyVersion:version,createdAt:job.createdAt,originalAuthor:job.actorName,publicationAuthority:true};
        if(job.sheetRecordId)return store.saveInspectionResult(job,{...local,origin:'inspection'},actor);
        return store.linkSheetInspection({requestId:job.requestId,recordId:job.recordId,operationId:'cfbind_'+job.recordId,
          date:source.date,sn:source.sn,sheetVersion:version},actor,async()=>job.sheet?.source||local);
      },
    },{folderId:setting('PDF_FOLDER_ID'),driveRequest:request,
      ensureSheetRecord:(job,fields)=>writeInspectionHandover(network,userToken,job,fields,payload=>signPublication(payload,actor)),
      async recoverSheetRecord(job,fields){
        if(!readSheet)return null;
        try{
          const fingerprint=(await hash(new TextEncoder().encode(JSON.stringify(sheetPayload(job.recordId,fields))))).slice(0,24);
          const receipt=await readSheet({recordId:job.recordId,hospital:fields.hospitalName,date:fields.date,sn:fields.sn},{publicationFingerprint:fingerprint});
          if(receipt?.recordId!==job.recordId||!receipt.version||!receipt.source?.createdAt)return null;
          return {recordId:job.recordId,sourceVersion:receipt.version,source:receipt.source,recordedAt:receipt.source.createdAt};
        }catch(error){
          console.warn('inspection-owner-operation',{action:'sheetReceiptRecovery',code:error.code||'SHEET_RECOVERY_PENDING',stage:error.sourceStage});
          return null;
        }
      }},{gasWrite:true,rowOnly:setting('SHEET_ROW_ONLY')==='true',independent:setting('SEPARATE_RESULTS')==='true'});
  }
  const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
  async function progress(kv,job) {
    const work=job.parallel&&!job.sheet?(await kv.get(['inspection-publication-sheet',job.requestId,job.operationId])).value:null;
    const receipt=job.sheet||work?.receipt;
    return {success:true,state:job.state,accepted:!!job.queueKey,parallel:!!job.parallel,requestId:job.requestId,recordId:job.recordId,
      separateSheet:!!job.sheetRecordId,
      sheetDone:!!receipt,sheetRecordedAt:receipt?.recordedAt,driveSavedAt:job.driveSavedAt,commentAttachedAt:job.commentAttachedAt,
      sheetError:work?.lastError,sheetTerminal:!!work?.terminal,notice:receipt?.notice,lastError:job.lastError,...(job.state==='complete'?{pdf:job.pdf}:{})};
  }
  async function handle(action,p){
    const who=await verify(String(p.token||''));
    if(!who?.ok||!who.uid)return reply({success:false,error:'로그인이 필요합니다.'},401);
    const kv=await getKv(),store=await getStore(kv);
    try{await store.checkAccess(who);}catch{return reply({success:false,error:'접수 열람 권한이 필요합니다.'},403);}
    const configured=Boolean(setting('OWNER_OAUTH')&&setting('PDF_FOLDER_ID')&&setting('PUBLICATION_ENABLED')==='true');
    if(action==='work_inspection_publication_config')return reply({success:true,enabled:configured});
    try{
      if(!id.test(p.requestId||''))return reply({success:false,error:'접수 ID를 확인하세요.'},400);
      if(action==='work_inspection_result_edit')return reply(await store.editInspectionResult(p,who));
      if(action==='work_inspection_private_pdf'){
        if(!id.test(p.recordId||''))return reply({success:false},400);
        const s=await store.handle({action:'work_document_status',requestId:p.requestId,recordId:p.recordId},who);
        const pdf=s.source?.pdf;
        if(!s.success||!s.sourceLinked||!s.commentAttached||s.commentDeleted||s.request?.id!==p.requestId||
            !id.test(pdf?.fileId||'')||!Number.isSafeInteger(pdf.bytes)||pdf.bytes<1||pdf.bytes>7*1024*1024)return reply({success:false},404);
        const file=await request('https://www.googleapis.com/drive/v3/files/'+pdf.fileId+'?alt=media',{method:'GET',signal:AbortSignal.timeout(30000)});
        if(!file.ok)throw providerFailure('DRIVE_READ_'+file.status);
        if(Number(file.headers.get('content-length')||0)>7*1024*1024)throw providerFailure('DRIVE_FILE_SIZE');
        const bytes=await file.arrayBuffer();
        if(bytes.byteLength!==pdf.bytes)throw providerFailure('DRIVE_FILE_SIZE');
        if(await hash(bytes)!==pdf.sha256)throw providerFailure('DRIVE_FILE_CHANGED');
        return new Response(bytes,{headers:{'Content-Type':'application/pdf','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
      }
      if(!configured)return reply({success:false,code:'OWNER_SETUP_REQUIRED',error:'소유자 계정의 발행 연결을 확인하세요.'},503);
      if(action==='work_inspection_begin'){
        await publisher(kv,store,null,who).prepare(p,who);
        const {value}=await kv.get(['inspection-publication-v1',p.requestId,p.operationId]);
        const response=reply(await progress(kv,value));
        if(value.sheetRecordId)response.headers.set('X-Inspection-Accepted','1');
        return response;
      }
      if(['work_inspection_progress','work_inspection_advance','work_inspection_sheet'].includes(action)){
        if(!/^cfi_[a-f0-9]{64}$/.test(p.operationId))return reply({success:false},400);
        const job=(await kv.get(['inspection-publication-v1',p.requestId,p.operationId])).value;
        if(!job)return reply({success:false,code:'NOT_FOUND'},404);
        const target=await store.request(p.requestId);
        if(!target?.value||target.value.deletedAt||target.value.status==='취소')return reply({success:false},409);
        let notify=false;
        if(action==='work_inspection_sheet'&&job.actorId===who.uid){
          notify=await publisher(kv,store,null,who).runParallelSheet(job);
        }else if(action==='work_inspection_advance' && job.actorId===who.uid && job.submission && job.state!=='complete'){
          await publisher(kv,store,null,who).resume(job,who);
        }
        const response=reply(await progress(kv,(await kv.get(['inspection-publication-v1',p.requestId,p.operationId])).value));
        if(notify)response.headers.set('X-YuYoung-Notify','1');
        return response;
      }
      if(!p.operationId?.startsWith('cfi_')||typeof p.base64!=='string'||p.base64.length>Math.ceil(7*1024*1024/3)*4)return reply({success:false},400);
      const pdfBytes=Uint8Array.from(atob(p.base64),c=>c.charCodeAt(0));
      const result=await publisher(kv,store,p.token,who).publish({...p,pdfBytes,acceptOnly:action==='work_inspection_accept'},who);
      const response=reply({...result,...await progress(kv,(await kv.get(['inspection-publication-v1',p.requestId,p.operationId])).value)});
      if(result.accepted)response.headers.set('X-Inspection-Accepted','1');
      return response;
    }catch(e){
      console.warn('inspection-owner-operation',{action,code:e.code||'PROVIDER_PENDING'});
      const messages={SHEET_WRITE_PENDING:'PDF는 보관했습니다. 같은 발행에서 시트 기록을 다시 확인해 주세요.',
        PUBLICATION_BUSY:'같은 발행을 확인 중입니다. 잠시 뒤 이어서 진행해 주세요.',
        EXISTING_RECORD:'같은 장비의 현장 기록이 있습니다. 기존 접수에서 첨부를 확인해 주세요.',
        COMMENT_PENDING:'시트 기록과 PDF를 저장했습니다. 같은 발행에서 댓글 첨부를 다시 확인해 주세요.',
        PUBLICATION_CHANGED:'발행을 시작할 때 보관한 입력과 PDF로 다시 시도해 주세요.'};
      return reply({success:false,code:e.code||'PROVIDER_PENDING',error:messages[e.code]||'발행이 끝나지 않았습니다. 보관된 내용으로 다시 시도해 주세요.'},e.code==='PUBLICATION_CHANGED'?409:503);
    }
  }
  handle.drain=async()=>{
    const kv=await getKv(),due=[],sheets=[];
    for await(const e of kv.list({start:['inspection-publication-sheet-due',0],end:['inspection-publication-sheet-due',Date.now()+1]},{limit:5}))sheets.push(e);
    for await(const e of kv.list({start:['inspection-publication-due',0],end:['inspection-publication-due',Date.now()+1]},{limit:3}))due.push(e);
    if(!due.length&&!sheets.length)return;
    const [store,staff]=await Promise.all([getStore(kv),accounts(kv)]);
    async function writeSheets(){
      const deadline=Date.now()+12000;
      let notify=false;
      for(const item of sheets){
        if(Date.now()>deadline)break;
        const [,,requestId,op]=item.key;
        const job=(await kv.get(['inspection-publication-v1',requestId,op])).value;
        const actor=job&&staff.find(a=>a.uid===job.actorId);
        let target;
        if(actor){
          try{target=await store.request(requestId,true);}
          catch(error){if(!error.deleted)continue;}
        }
        if(!actor||!target?.value||target.value.deletedAt||target.value.status==='취소'){
          const state=await kv.get(['inspection-publication-sheet',requestId,op]);
          if(!state.value){await kv.atomic().check(item,state).delete(item.key).commit();continue;}
          if(state.value.leaseUntil>Date.now()||state.value.dueKey?.[1]!==item.key[1])continue;
          const {dueKey,lease,leaseUntil,...rest}=state.value;
          await kv.atomic().check(item,state).delete(item.key).set(state.key,{...rest,terminal:true,
            lastError:actor?'PUBLICATION_TARGET':'ACCOUNT_INACTIVE'}).commit();
          continue;
        }
        notify=await publisher(kv,store,null,actor).runParallelSheet(job)||notify;
      }
      return notify;
    }
    const processed=await Promise.allSettled([writeSheets(),...due.map(async item=>{
      const [, ,requestId,op]=item.key;
      const current=await kv.get(['inspection-publication-v1',requestId,op]),job=current.value;
      if (!job || job.state==='complete') {await kv.atomic().check(item,current).delete(item.key).commit();return;}
      if (job.leaseUntil>Date.now())return;
      const queueKey=['inspection-publication-due',Date.now()+Math.min(300000,15000*2**Math.min(job.failures||0,5)),requestId,op];
      if(!(await kv.atomic().check(current,item).delete(item.key).set(queueKey,true).set(current.key,{...job,queueKey}).commit()).ok)return;
      try{
        const actor=staff.find(a=>a.uid===job.actorId);
        if(!actor)throw providerFailure('ACCOUNT_INACTIVE');
        await publisher(kv,store,null,actor).resume(job,actor);
      }catch(error){
        const latest=await kv.get(current.key);
        if(latest.value?.state!=='complete'&&!latest.value?.lease)
          await kv.atomic().check(latest).set(current.key,{...latest.value,failures:(job.failures||0)+1,lastError:error.code||'PROVIDER_PENDING'}).commit();
      }
    })]);
    return processed.some(item=>item.status==='fulfilled'&&item.value===true);
  };
  return handle;
}
