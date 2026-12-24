import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Kv} from './notification-test-kv.mjs';
import {initialCatalog} from '../cloudflare/cs-inventory/src/catalog.mjs';
import {execute} from '../cloudflare/cs-inventory/src/service.mjs';
import {localDB} from '../cloudflare/cs-inventory/test/store.mjs';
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

async function fixture({part=handpiece,engineer=me.engineer,actorId=me.id,assignedEngineer=me.engineer,hp={}}={}){
  const kv=new Kv(),requestId='request-1',recordId='record-1',operationId='publication-1';
  const opts={inventoryEnabled:true,inventorySince:'2026-01-01T00:00:00.000Z'};
  const source={part,date:'2026-12-20',sn:'UNIT-A',engineer,recordId,origin:'inspection',createdAt:'2026-12-20T01:00:00.000Z'};
  const request={id:requestId,hospitalName:'합성 테스트',status:'결과확인',engineer:assignedEngineer};
  const history={id:'history',requestId,kind:'result',source};
  const event={id:'operation-1',kind:'result_save',request,history};
  const binding={historyId:history.id,requestId};
  const who={uid:me.id,inspectionPublication:{actorId,requestId,recordId,operationId,hpIn:'IN-01',...hp}};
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

async function stockFixture(t,role){
  const db=localDB();
  t.after(()=>db.close());
  const admin={id:'admin',name:'관리자',admin:true};
  const accounts=[admin,me,other];
  const call=(actorId,action,payload={},internal=false)=>execute(db,{actorId,accounts,action,payload,internal});
  const form=uid=>call(uid,'cs.form');
  const setup=async(action,payload)=>call(admin.id,action,{opId:crypto.randomUUID(),expectedRevision:(await form(admin.id)).revision,...payload});
  if(role==='lead')await setup('role.save',{id:me.id,role});
  return {call,form,setup,accounts,admin};
}

for(const role of ['staff','lead'])test(role+' 대리 발행 · 접수 엔지니어 보유 HP만 1회 차감하고 회수 내역을 연결한다',async t=>{
  const {call,form,setup,accounts,admin}=await stockFixture(t,role);
  for(const [locationId,sn] of [[me.id,'IN-01'],[other.id,'IN-02']]){
    await setup('opening.batch',{locationId,reference:'fixture-'+sn,reason:'test',lines:[{variantId,sn,qty:1}]});
  }
  const mine=await form(me.id);
  assert.equal(mine.me.role,role);
  assert.deepEqual(mine.serials.map(s=>s.sn),['IN-01']);
  const f=await fixture({engineer:other.name,assignedEngineer:other.name,hp:{hpIn:'in-02',hpOut:'OLD-02',wVer:'1.0'}});
  f.ctx.accounts=accounts;
  f.ctx.form=form;
  const send=payload=>call('','cs.event',payload,true);
  let delivered;
  await f.dispatch(0,async p=>{
    await send(p);
    delivered=p;
    throw new Error('lost acknowledgement');
  });
  assert.ok(delivered);
  assert.equal(delivered.actorId,me.id);
  assert.equal(delivered.ownerId,other.id);
  assert.equal(delivered.assignedHpOwnerId,other.id);
  assert.equal(delivered.lines[0].sn,'IN-02');
  assert.equal(delivered.lines[0].inVersion,'1.2.2');
  assert.equal(delivered.reviewReason,'');
  await assert.rejects(call(me.id,'cs.event',delivered),/호출 경로/);
  assert.equal((await f.dispatch(6000,send)).delivered,1);
  const current=await call(admin.id,'snapshot');
  assert.equal(current.events[0].status,'APPLIED');
  assert.equal(current.events[0].actorId,me.id);
  assert.equal(current.movements.filter(m=>m.type==='USE'&&m.locationId===other.id).length,1);
  assert.equal(current.returns.length,1);
  assert.equal(current.returns[0].ownerId,other.id);
  assert.equal(current.returns[0].sn,'OLD-02');
  assert.equal((await form(other.id)).serials.length,0);
  assert.deepEqual((await form(me.id)).serials.map(s=>s.sn),['IN-01']);
  assert.equal((await inventoryInfo(f.kv,f.recordId)).assignedHpOwnerId,undefined);
});

for(const role of ['staff','lead'])test(role+' 대리 발행 · 선택한 일반 교환품만 방문자 재고에서 1회 차감하고 부족 시 보류한다',async t=>{
  const {call,form,setup,accounts,admin}=await stockFixture(t,role);
  const foot='v-FS-NEW',repair='v-FS-REPAIR';
  for(const [locationId,qty] of [[me.id,3],[other.id,1],['office',5]]){
    await setup('opening.batch',{locationId,reference:'parts-'+locationId,reason:'test',
      lines:[{id:'new',variantId:foot,qty},{id:'repair',variantId:repair,qty:2}]});
  }
  const part="Foot-SW Ass'y";
  const f=await fixture({part,engineer:other.name,assignedEngineer:other.name,hp:{hpIn:'IGNORED',hpOut:'IGNORED-OUT'}});
  const readers=[];
  f.ctx.accounts=accounts;
  f.ctx.form=uid=>{readers.push(uid);return form(uid);};
  await f.dispatch();
  assert.deepEqual(readers,[me.id]);
  const [p]=f.payloads;
  assert.deepEqual(p.assignedPart,{ownerId:other.id,name:part});
  assert.deepEqual(p.lines,[{id:'exchange',variantId:foot,qty:1}]);
  assert.equal(p.assignedHpOwnerId,undefined);
  assert.equal((await inventoryInfo(f.kv,f.recordId)).assignedPart,undefined);
  await assert.rejects(call(me.id,'cs.event',p),/호출 경로/);
  await assert.rejects(call(me.id,'use',p),/본인/);
  const send=payload=>call('','cs.event',payload,true);
  await send(p);
  await send(p);
  await send({...p,recordId:'second-visit',opId:crypto.randomUUID()});
  const s=await call(admin.id,'snapshot');
  const balance=(locationId,variantId)=>s.balances.find(b=>b.locationId===locationId&&b.variantId===variantId)?.qty;
  const applied=s.events.find(e=>e.recordId===p.recordId);
  assert.equal(applied.status,'APPLIED');
  assert.equal(applied.ownerId,other.id);
  assert.equal(applied.actorId,me.id);
  const shortage=s.events.find(e=>e.recordId==='second-visit');
  assert.equal(shortage.status,'PENDING');
  assert.match(shortage.error,/재고가 부족/);
  assert.equal(balance(other.id,foot),0);
  assert.equal(balance(other.id,repair),2);
  assert.equal(balance(me.id,foot),3);
  assert.equal(balance('office',foot),5);
  assert.equal(s.movements.filter(m=>m.type==='USE').length,1);
  assert.equal(s.returns.length,0);
});

test('일반 교환품은 배정 불일치·접수 취소·불분명한 품목·발행 미완료 시 대리 차감하지 않는다',async()=>{
  for(const type of ['unassigned','reassign','cancel','unknown','ambiguous','noReceipt','duplicate']){
    const f=await fixture({engineer:other.name,assignedEngineer:type==='unassigned'?'':other.name,
      part:type==='unknown'?'미등록 부품':type==='ambiguous'?'Piston':"Foot-SW Ass'y"});
    if(type==='reassign')await f.kv.set(f.reqKey,{...f.event.request,engineer:me.engineer});
    if(type==='cancel')await f.kv.set(f.reqKey,{...f.event.request,status:'취소'});
    if(type==='noReceipt')await f.kv.delete(f.sheetKey);
    if(type==='duplicate')f.ctx.accounts.push({...other,id:'duplicate'});
    await f.dispatch();
    if(type==='noReceipt'){assert.deepEqual(f.payloads,[]);continue;}
    assert.ok(f.payloads[0].reviewReason,type);
    assert.deepEqual(f.payloads[0].lines,[],type);
    assert.equal(f.payloads[0].assignedPart,undefined,type);
  }
});

test('HP 대리 차감은 현재 접수 배정·보유 S/N·버전이 일치해야 한다',async()=>{
  for(const type of ['unassigned','reassign','writerSn','version','empty','same','third','noReceipt']){
    const f=await fixture({engineer:other.name,assignedEngineer:type==='unassigned'?'':other.name,
      hp:{hpIn:type==='writerSn'?'IN-01':type==='empty'?'':type==='third'?'IN-99':'IN-02',
        hpOut:type==='same'?'IN-02':'',uVer:type==='version'?'1.0':''}});
    const ids=[];
    f.ctx.form=async uid=>{
      ids.push(uid);
      return uid===me.id?view:{...view,me:other,people:[other]};
    };
    if(type==='reassign')await f.kv.set(f.reqKey,{...f.event.request,engineer:me.engineer});
    if(type==='noReceipt')await f.kv.delete(f.sheetKey);
    await f.dispatch();
    if(type==='noReceipt'){assert.deepEqual(ids,[]);assert.deepEqual(f.payloads,[]);continue;}
    if(['unassigned','reassign','empty'].includes(type))assert.deepEqual(ids,[me.id]);
    const [p]=f.payloads;
    assert.ok(p.reviewReason,type);
    assert.deepEqual(p.lines,[],type);
    assert.equal(p.assignedHpOwnerId,undefined,type);
  }
});

test('재고 서버는 배정 확인이 없거나 승인된 교환품과 다른 대리 차감을 거부한다',async t=>{
  const db=localDB();
  t.after(()=>db.close());
  const admin={id:'admin',name:'관리자',admin:true};
  const accounts=[me,other,admin];
  const snapshot=()=>execute(db,{accounts,actorId:admin.id,action:'snapshot'});
  const hp={id:'exchange',variantId,qty:1,sn:'IN-02'};
  const foot={id:'exchange',variantId:'v-FS-NEW',qty:1};
  await execute(db,{accounts,actorId:admin.id,action:'opening.batch',payload:{
    expectedRevision:(await snapshot()).revision,opId:crypto.randomUUID(),reason:'test',reference:'fixture',
    locationId:other.id,lines:[hp,{...foot,id:'foot'}]}});
  for(const change of [{assignedHpOwnerId:undefined},{assignedHpOwnerId:me.id},{lines:[foot]},
    {lines:[hp,foot]},{lines:[{...hp,id:'manual'}]},{lines:[{...hp,sn:'MISSING'}]},{revision:2}]){
    const payload={recordId:crypto.randomUUID(),opId:crypto.randomUUID(),requestId:'request-1',revision:1,
      businessDate:'2026-12-20',engineer:other.name,ownerId:other.id,actorId:me.id,
      assignedHpOwnerId:other.id,lines:[hp],...change};
    await execute(db,{accounts,action:'cs.event',internal:true,payload});
  }
  const assignedPart={ownerId:other.id,name:"Foot-SW Ass'y"};
  const invalid=[{assignedPart:{...assignedPart,ownerId:me.id}},{assignedPart:{...assignedPart,name:"Foot-SW Ass'y (Repair)"}},
    {lines:[hp]},{lines:[foot,hp]},{lines:[{...foot,qty:2}]},{lines:[{...foot,id:'manual'}]},
    {revision:2},{assignedHpOwnerId:other.id},{lines:[{...foot,sn:'IN-02'}]},{assignedPart:undefined}];
  for(const change of invalid){
    const payload={recordId:crypto.randomUUID(),opId:crypto.randomUUID(),requestId:'request-1',revision:1,
      businessDate:'2026-12-20',engineer:other.name,ownerId:other.id,actorId:me.id,
      assignedPart,lines:[foot],...change};
    await execute(db,{accounts,action:'cs.event',internal:true,payload});
  }
  const s=await snapshot();
  assert.equal(s.events.length,7+invalid.length);
  assert.ok(s.events.every(e=>e.status==='REVIEW'));
  assert.equal(s.movements.filter(m=>m.type==='USE').length,0);
  assert.equal(s.serials[0].status,'AVAILABLE');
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
