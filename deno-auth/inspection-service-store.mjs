const fields={
  gubun:20,cat:200,type:300,engineer:80,part:1000,cost:100,detail:8000,result:2000,remark:4000,
  nozzleReuse:10,nsFill:80,nsAmt:80,jet:300,
};

export function createInspectionServiceStore({get,request,mutate,bodyHash,workKind,historicalLinkDate}){
  async function saveInspectionResult(job,source,who){
    const p={action:'work_inspection_local_result',operationId:'cfresult_'+job.recordId,requestId:job.requestId,recordId:job.recordId};
    return mutate(p,who,async()=>{
      const entry=await request(job.requestId),r=entry.value,binding=await get('link',job.recordId);
      if(r.deletedAt||r.status==='취소'||historicalLinkDate(r.visitAt)||source.hospitalName!==r.hospitalName||
         source.date!==r.visitAt?.slice(0,10))throw Error('접수의 병원·처리일·상태를 확인하세요.');
      if(binding.value){
        if(binding.value.requestId!==r.id)throw Error('다른 접수에 연결된 내역입니다.');
        return {noChange:true,response:{success:true,request:r,recordId:job.recordId}};
      }
      const at=new Date().toISOString();
      const h={id:crypto.randomUUID(),requestId:r.id,kind:'result',source,body:source.detail||'',memo:'',
        author:job.actorName,createdAt:at,updatedAt:at,updatedBy:job.actorName,revision:1};
      const next={...r,revision:r.revision+1,updatedAt:at,updatedBy:job.actorName,gubun:workKind(source.gubun),
        latest:source.result||source.detail?.slice(0,120)||'',status:['완료','보류'].includes(r.status)?r.status:'결과확인'};
      return {kind:'result_save',compactResponse:true,before:null,requestBefore:r,request:next,history:h,
        link:job.recordId,checks:[entry,binding],response:{success:true,request:next,history:h}};
    });
  }

  async function editInspectionResult(p,who){
    const patch=p.fields;
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||!Object.keys(patch).length||
       Object.entries(patch).some(([key,value])=>!Object.hasOwn(fields,key)||typeof value!=='string'||value.length>fields[key]))
      return {success:false,error:'수정할 처리 결과와 입력 길이를 확인하세요.'};
    return mutate(p,who,async()=>{
      const entry=await request(p.requestId),r=entry.value;
      const history=await get('history',r.id,String(p.historyId||''));
      const old=history.value;
      if(r.deletedAt||r.status==='취소'||old?.kind!=='result'||old.deletedAt||
        !(old.source?.origin==='inspection'||old.source?.publicationAuthority===true))
        return {response:{success:false,error:'이 접수에서 수정할 처리 결과를 선택하세요.'}};
      if(String(r.revision)!==String(p.baseRevision)||String(old.revision)!==String(p.baseHistoryRevision))
        return {response:{success:false,conflict:true,error:'처리 결과가 변경되었습니다. 최신 내용을 불러온 뒤 다시 수정하세요.'}};
      const values=Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,value.replace(/\r\n?/g,'\n').trim()]));
      const source={...old.source,...values,origin:'inspection'};
      source.gubun=workKind(source.gubun);
      if(!['A/S','점검'].includes(source.gubun)||!source.detail)
        return {response:{success:false,error:'처리 구분과 처리 내용을 입력하세요.'}};
      source.version=await bodyHash(source);
      source.bodyVersion=source.version;
      const at=new Date().toISOString();
      const h={...old,source,body:source.detail,revision:old.revision+1,updatedAt:at,updatedBy:who.name};
      const next={...r,revision:r.revision+1,updatedAt:at,updatedBy:who.name,gubun:source.gubun,
        latest:source.result||source.detail.slice(0,120)};
      if(h.sourceReview?.pending)next.handoverReviewCount=Math.max(0,(r.handoverReviewCount||0)-1);
      delete h.sourceReview;
      return {kind:'inspection_result_edit',before:old,requestBefore:r,request:next,history:h,checks:[entry,history],
        response:{success:true,request:next,history:h}};
    });
  }
  return {saveInspectionResult,editInspectionResult};
}
