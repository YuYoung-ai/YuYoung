import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Kv} from './notification-test-kv.mjs';
import {initialCatalog} from '../cloudflare/cs-inventory/src/catalog.mjs';
import {matchInspectionPart,inspectionChoices,inspectionOwner,stockPart} from '../cloudflare/cs-inventory/src/inspection-parts.mjs';
import {stageInventory,flushInventory,inventoryInfo,queueStatus,attachInventoryDetails,syncCorrection} from '../deno-auth/inventory-outbox.mjs';

const me={id:'staff',engineer:'담당 예시',name:'fixture',role:'staff'};
const other={id:'other',name:'다른 담당자',role:'staff'};
const handpiece="Handpiece Ass'y",variantId='v-HP-REPAIR-1.2.2';
const view={...initialCatalog(),people:[me],me,
  balances:[{locationId:me.id,variantId,qty:1},{locationId:other.id,variantId,qty:1},
    {locationId:me.id,variantId:'v-FS-NEW',qty:2}],
  serials:[{locationId:me.id,variantId,status:'AVAILABLE',sn:'IN-01'},
    {locationId:other.id,variantId,status:'AVAILABLE',sn:'IN-02'},
    {locationId:me.id,variantId,status:'IN_TRANSIT',sn:'IN-03'}]};

test('교환품만 사용하고 HP에만 보유 중인 S/N과 버전을 매칭한다',()=>{
  const pick=fields=>matchInspectionPart(view,me.id,{part:handpiece,hpIn:'in-01',...fields});
  assert.deepEqual(inspectionChoices(view,me.id).serials.map(x=>x.sn),['IN-01']);
  assert.deepEqual(pick({hpOut:'old-01',wVer:'1.0'}).lines,[{
    id:'exchange',variantId,qty:1,sn:'IN-01',inVersion:'1.2.2',outSn:'OLD-01',outVersion:'1.0'
  }]);
  for(const patch of [{hpIn:''},{hpIn:'IN-02'},{hpIn:'IN-03'},{hpIn:'미등록'},
    {uVer:'1.0'},{hpOut:'in-01'},{hpOut:'x y'},{wVer:'1.0'},{part:'미등록 품목'}]){
    const result=pick(patch);
    assert.ok(result.reviewReason);
    assert.deepEqual(result.lines,[]);
  }
  for(const [part,variant] of [["Foot-SW Ass'y",'v-FS-NEW'],["Foot-SW Ass'y (Repair)",'v-FS-REPAIR'],
    ['Foot-SW Connector(장비)','v-FS-CONN-NEW'],['Cradle (거치대)','v-CRADLE-NEW'],['Piston (V 1.1)','v-PISTON-NEW-1.1']]){
    assert.deepEqual(pick({part,hpOut:'unused',uVer:'0.0'}).lines,[{id:'exchange',qty:1,variantId:variant}]);
  }
  for(const name of ['없음','재체결','내부 세척','대체장비입고','  '])assert.equal(stockPart(name),false);
  assert.equal(inspectionOwner([me,other],me.engineer).id,me.id);
  assert.equal(inspectionOwner([me,{...other,name:me.engineer}],me.engineer),null);
});

async function fixture({part=handpiece,engineer=me.engineer,actorId=me.id}={}){
  const kv=new Kv(),requestId='request-1',recordId='record-1',operationId='publication-1';
  const opts={inventoryEnabled:true,inventorySince:'2026-01-01T00:00:00.000Z'};
  const source={part,date:'2026-12-20',sn:'UNIT-A',engineer,recordId,origin:'inspection',createdAt:'2026-12-20T01:00:00.000Z'};
  const request={id:requestId,hospitalName:'합성 테스트',status:'결과확인'};
  const history={id:'history',requestId,kind:'result',source};
  const event={id:'op-1',kind:'result_save',request,history};
  const binding={historyId:history.id,requestId};
  const who={uid:me.id,inspectionPublication:{actorId,requestId,recordId,operationId,hpIn:'IN-01'}};
  const job={operationId,requestId,recordId,actorId,parallel:true,sourceLinked:true,
    pdf:{fileId:'file'},state:'complete',commentAttachedAt:'2026-12-20T01:00:00.000Z'};
  const work=(...p)=>['hospitalwork-v2',...p];
  const sheetKey=['inspection-publication-sheet',requestId,operationId];
  const jobKey=['inspection-publication-v1',requestId,operationId];
  const historyKey=work('history',requestId,history.id);
  const reqKey=work('request',requestId);
  const receipt={receipt:{recordedAt:'2026-12-20T01:10:00.000Z'}};
  const tx=kv.atomic().set(work('link',recordId),binding).set(historyKey,history).set(reqKey,request)
    .set(jobKey,job).set(sheetKey,receipt);
  await stageInventory(kv,tx,opts,event,who);
  assert.equal((await tx.commit()).ok,true);
  const payloads=[];
  const ctx={accounts:[me,other],form:async()=>view};
  const dispatch=(offset=0,send=async p=>payloads.push(p))=>flushInventory(kv,send,kv.clock+offset,ctx);
  return {kv,recordId,opts,who,jobKey,sheetKey,job,receipt,ctx,payloads,dispatch,event,historyKey,reqKey};
}

test('미완료·실패한 단계에서는 재고를 조회하거나 사용하지 않고 완료 후에만 전달한다',async()=>{
  const f=await fixture();
  const {kv,jobKey,job,sheetKey,receipt}=f;
  let reads=0;
  f.ctx.form=async()=>{reads++;return view;};
  await kv.set(jobKey,{...job,state:'drive_saved'});
  await f.dispatch();
  assert.equal((await queueStatus(kv)).entries[0].code,'pdf');
  await kv.set(jobKey,job);
  await kv.set(sheetKey,{terminal:true});
  await f.dispatch(61000);
  assert.equal((await queueStatus(kv)).entries[0].code,'sheet-error');
  assert.equal(reads,0);
  assert.equal(f.payloads.length,0);
  assert.ok((await inventoryInfo(kv,f.recordId)).awaitingPublication);
  await assert.rejects(stageInventory(kv,kv.atomic(),f.opts,f.event,f.who,{}),/시트 기록/);
  await kv.set(sheetKey,receipt);
  await f.dispatch(362000);
  assert.equal(f.payloads.length,1);
  assert.equal(f.payloads[0].lines[0].sn,'IN-01');
  assert.equal(f.payloads[0].reviewReason,'');
  assert.equal((await inventoryInfo(kv,f.recordId)).queued,false);
});

test('계정 중복·권한 부족·접수 취소·이력 변경은 차감하지 않고 확인 요청만 보낸다',async()=>{
  for(const type of ['duplicate','other','cancelled','edited','wrong_actor','relinked']){
    const f=await fixture({engineer:type==='other'?other.name:me.engineer,actorId:type==='wrong_actor'?other.id:me.id});
    if(type==='duplicate')f.ctx.accounts.push({id:'duplicate',name:me.engineer});
    if(type==='cancelled')await f.kv.set(f.reqKey,{...f.event.request,status:'취소'});
    if(type==='edited')await f.kv.set(f.historyKey,{...f.event.history,detailEdit:{part:'다른 부품'}});
    if(type==='relinked')await f.kv.set(['hospitalwork-v2','link',f.recordId],{requestId:'other',historyId:'history'});
    await f.dispatch();
    assert.equal(f.payloads.length,1,type);
    assert.ok(f.payloads[0].reviewReason,type);
    assert.deepEqual(f.payloads[0].lines,[],type);
  }
});

test('대리 작성 시 교환품만 방문자에게 반영하고 작성자 보유 HP는 방문자에게 차감하지 않는다',async()=>{
  const admin={...me,role:'admin'};
  const people=[admin,other];
  async function posted(part){
    const f=await fixture({part,engineer:other.name});
    f.ctx.accounts=people;
    f.ctx.form=async()=>({...view,me:admin,people,
      balances:[...view.balances,{locationId:other.id,variantId:'v-FS-NEW',qty:8}]});
    await f.dispatch();
    const [payload]=f.payloads;
    assert.equal(payload.actorId,admin.id);
    assert.equal(payload.ownerId,other.id);
    assert.equal(payload.engineer,other.name);
    return payload;
  }
  // The form includes IN-01, owned by the writer, in both publications.
  const foot=await posted("Foot-SW Ass'y");
  assert.equal(foot.reviewReason,'');
  assert.deepEqual(foot.lines,[{id:'exchange',qty:1,variantId:'v-FS-NEW'}]);
  const hp=await posted(handpiece);
  assert.match(hp.reviewReason,/보유한 HP 교체품/);
  assert.deepEqual(hp.lines,[]);
});

test('요청 도중 처리내역이 변경돼도 이전 명세는 전달되지 않는다',async()=>{
  const f=await fixture();
  f.ctx.form=async()=>{
    await f.kv.set(f.historyKey,{...f.event.history,detailEdit:{engineer:'다른 담당자'}});
    return view;
  };
  await f.dispatch();
  assert.equal(f.payloads.length,0);
  await f.dispatch();
  assert.ok(f.payloads[0].reviewReason);
  assert.equal(f.payloads[0].lines.length,0);
});

test('불일치 S/N은 권한이 있는 정정 화면에서만 확인하고 처리 후 해제한다',async()=>{
  const f=await fixture();
  f.ctx.form=async()=>({...view,serials:[]});
  await f.dispatch();
  const payload=f.payloads[0];
  assert.ok(payload.reviewReason);
  assert.deepEqual(payload.lines,[]);
  assert.equal('reviewHp' in payload,false);
  const history=structuredClone(f.event.history);
  await attachInventoryDetails(f.kv,[history],{uid:other.id,level:1});
  assert.deepEqual(history.inventory,{restricted:true});
  await attachInventoryDetails(f.kv,[history],{uid:me.id,level:1});
  assert.equal(history.inventory.reviewHp.hpIn,'IN-01');
  await attachInventoryDetails(f.kv,[history],{uid:other.id,level:3});
  assert.equal(history.inventory.reviewHp.hpIn,'IN-01');
  assert.ok(await syncCorrection(f.kv,{recordId:f.recordId,requestId:payload.requestId,ownerId:me.id,
    revision:1,sequence:2,lines:[],correctionId:'correction'}));
  assert.equal((await inventoryInfo(f.kv,f.recordId)).reviewHp,undefined);
});

test('관리자 정지 중 보관, 조회 오류 재시도, 전송 응답 유실 후 동일 명세 재전송',async()=>{
  const f=await fixture();
  const control=['cs-inventory-v1','control'];
  await f.kv.set(control,{writesPaused:true});
  await f.dispatch();
  assert.equal((await queueStatus(f.kv)).entries[0].code,'paused');
  await f.kv.set(control,{});
  let count=0;
  f.ctx.form=async()=>{if(++count===1)throw Error('offline');return view;};
  await f.dispatch(61000);
  assert.equal((await queueStatus(f.kv)).failed,1);
  let initial;
  await f.dispatch(67000,async p=>{initial=p;throw Error('ACK lost');});
  assert.ok(initial?.lines[0]?.sn);
  f.ctx.form=async()=>assert.fail('Do not re-resolve an already submitted SN');
  await f.dispatch(73000);
  assert.deepEqual(f.payloads,[initial]);
  assert.equal(count,2);
  assert.ok(!('inspection' in initial)&&!('awaitingPublication' in initial));
  assert.equal((await queueStatus(f.kv)).entries.length,0);
});

test('교환품 없음은 대기열을 만들지 않고 기존 시트 연결 경로도 성공 영수증을 확인한다',async()=>{
  const noStock=await fixture({part:'내부 세척'});
  assert.equal(await inventoryInfo(noStock.kv,noStock.recordId),null);
  assert.equal((await queueStatus(noStock.kv)).entries.length,0);
  const f=await fixture({part:'Cradle (거치대)'});
  await f.kv.set(f.jobKey,{...f.job,parallel:false,sheet:{sourceVersion:'confirmed'}});
  await f.kv.delete(f.sheetKey);
  await f.dispatch();
  assert.deepEqual(f.payloads[0].lines,[{id:'exchange',qty:1,variantId:'v-CRADLE-NEW'}]);
});
