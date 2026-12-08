import assert from 'node:assert/strict';
import {createInspectionServiceStore} from '../deno-auth/inspection-service-store.mjs';

const requestId='request_fixture',recordId='record_fixture',who={uid:'staff',name:'테스트'};
const requestEntry={value:{id:requestId,revision:1,hospitalName:'병원',visitAt:'2026-12-08T12:00',status:'방문예정'}};
const binding={value:null},history={value:null};
const writes=[];
const api=createInspectionServiceStore({
  get:async(kind)=>{assert.ok(['history','link'].includes(kind));return kind==='history'?history:binding;},
  request:async id=>{assert.equal(id,requestId);return requestEntry;},
  mutate:async(_,actor,callback)=>{
    assert.equal(actor,who);
    const mutation=await callback();
    if(mutation.history){
      writes.push(mutation);
      requestEntry.value=mutation.request;
      history.value=mutation.history;
      if(mutation.link)binding.value={requestId,historyId:mutation.history.id};
    }
    return mutation.response;
  },
  workKind:kind=>kind,historicalLinkDate:()=>false,
});
const job={recordId,requestId,actorName:who.name};
const source={recordId,hospitalName:'병원',date:'2026-12-08',sn:'TEST',detail:'검사',gubun:'점검',origin:'inspection',version:'published'};
const result=await api.saveInspectionResult(job,source,who);
assert.equal(result.request.status,'결과확인');
assert.equal(writes.length,1);
assert.equal((await api.saveInspectionResult(job,source,who)).success,true);
assert.equal(writes.length,1);
const change={requestId,historyId:result.history.id,baseRevision:2,baseHistoryRevision:1,fields:{gubun:'A/S',detail:'처리 결과 수정',result:'완료'}};
assert.equal((await api.editInspectionResult({...change,baseHistoryRevision:0},who)).conflict,true);
assert.equal((await api.editInspectionResult({...change,fields:{recordId:'other'}},who)).success,false);
const saved=await api.editInspectionResult(change,who);
assert.equal(saved.success,true);
assert.deepEqual(saved.history.source,source);
assert.equal(saved.history.body,source.detail);
assert.deepEqual(saved.history.detailEdit,change.fields);
assert.deepEqual(saved.request,{...result.request,revision:3});
assert.equal((await api.editInspectionResult(change,who)).conflict,true);
assert.equal(writes.at(-1).kind,'inspection_result_edit');
assert.equal(writes.length,2);
const second=await api.editInspectionResult({...change,baseRevision:3,baseHistoryRevision:2,fields:{remark:'다시 저장'}},who);
assert.deepEqual(second.history.detailEdit,{...change.fields,remark:'다시 저장'});
assert.deepEqual(second.history.source,source);
console.log('PASS: service-detail edits accumulate without changing the request summary or published source');
