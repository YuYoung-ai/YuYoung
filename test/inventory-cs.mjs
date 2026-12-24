// Run locally with Node's type stripping. No network, persistent data, API or credentials.
import assert from 'node:assert/strict';
import {createWorkStore} from '../deno-auth/work-store.ts';
import {flushInventory,inventoryInfo,stageInventory,queueStatus,queueCommand,syncCorrection,recordInventoryHealth,inventoryHealth} from '../deno-auth/inventory-outbox.mjs';
import {localDB} from '../cloudflare/cs-inventory/test/store.mjs';
import {execute} from '../cloudflare/cs-inventory/src/service.mjs';
import {inventoryJobs} from '../deno-auth/inventory-gateway.mjs';

class Memory {
  serial=0;
  rows=new Map();
  async get(key) {
    return structuredClone(this.rows.get(JSON.stringify(key))||{key,value:null,versionstamp:null});
  }
  set(key,value) {
    this.rows.set(JSON.stringify(key),{key,value:structuredClone(value),versionstamp:String(++this.serial)});
  }
  delete(key) {this.rows.delete(JSON.stringify(key));}
  atomic() {
    const db=this,checks=[],writes=[];
    return {
      then(){throw new Error('uncommitted transaction');},
      check(...items){checks.push(...items);return this;},
      set(key,value){writes.push(()=>db.set(key,value));return this;},
      delete(key){writes.push(()=>db.delete(key));return this;},
      async commit(){
        if (checks.some(c=>(db.rows.get(JSON.stringify(c.key))?.versionstamp||null)!==c.versionstamp))
          return {ok:false};
        for(const change of writes)change();
        return {ok:true};
      }
    };
  }
  async *list({prefix},{limit=Infinity,reverse=false}={}) {
    const rows=[...this.rows.values()].filter(row=>prefix.every((part,i)=>row.key[i]===part));
    rows.sort((a,b)=>{
      for(let i=prefix.length;i<Math.min(a.key.length,b.key.length);i++){
        if(a.key[i]!==b.key[i])return a.key[i]<b.key[i]?-1:1;
      }
      return a.key.length-b.key.length;
    });
    if(reverse)rows.reverse();
    yield* structuredClone(rows.slice(0,limit));
  }
}

const who={name:'fixture',uid:'user-1',engineer:'test technician',level:1};
const db=new Memory(), options={inventoryEnabled:true,inventorySince:'2026-01-01T00:00:00Z'};
const store=createWorkStore(db,options),legacy=createWorkStore(db);
const id=()=>crypto.randomUUID();
await store.bridge('seed',{hospitals:[{id:'h',name:'fixture',key:'h',sn:'unit'}],references:{engineers:[who.engineer],minimumLevel:1}});
await store.bridge('activate',{manifest:await store.manifest()});
const created=await store.handle({action:'work_save',operationId:id(),form:{hospitalKey:'h',symptom:'fixture',cs:'test',engineer:who.engineer,registeredAt:'2026-01-01T09:00',status:'접수'}},who);
assert.equal(created.success,true,created.error);
const requestId=created.request.id;
const lines=[{id:id(),variantId:'v',qty:2},{id:id(),variantId:'snv',qty:1,sn:'TEST-IN',inVersion:'1',outSn:'TEST-OUT',outVersion:'2'}];
const inventory={baseRevision:0,ownerId:who.uid,lines};
const command={action:'work_result_save',requestId,baseRevision:created.request.revision,operationId:id(),inventory,
  directResult:{date:'2026-01-02',engineer:who.engineer,detail:'test note',result:'done'}};
assert.equal((await legacy.handle(command,who)).success,false);
assert.equal((await store.handle({...command,inventory:{...inventory,ownerId:'user-2'}},who)).success,false);
assert.equal((await store.handle({...command,inventory:{...inventory,lines:[...lines,lines[1]]}},who)).success,false);
assert.equal((await flushInventory(db,()=>assert.fail())).delivered,0);
const result=await store.handle(command,who);
assert.equal(result.success,true,result.error);
assert.equal(result.mirrorPending,false);
const recordId=result.history.source.recordId;
assert.equal((await store.handle(command,who)).history.source.recordId,recordId);
assert.equal((await inventoryInfo(db,recordId)).revision,1);
const other={...who,uid:'different'};
const restricted=await store.handle({action:'work_detail',id:requestId},other);
assert.deepEqual(restricted.history[0].inventory,{restricted:true});
assert.equal((await store.handle({action:'work_document_status',requestId},who)).records.length,0);
assert.equal((await store.bridge('pending',{})).events.some(e=>e.id===command.operationId),false);
const retryAt=5000;
const failed=await flushInventory(db,async()=>{throw new Error('offline');},0);
assert.equal(failed.retry,1);
const edit={...command,operationId:id(),baseRevision:result.request.revision,recordId,baseHistoryRevision:result.history.revision,
  inventory:{...inventory,baseRevision:1,lines:[{...lines[0],qty:1},lines[1]]}};
assert.equal((await store.handle({...edit,inventory},who)).success,false);
const correction=await store.handle(edit,who);
assert.equal(correction.success,true,correction.error);
const sent=[];
const send=async event=>{sent.push(event);};
await flushInventory(db,send,retryAt-1);
assert.equal(sent.length,0);
await flushInventory(db,send,retryAt);
await flushInventory(db,send,retryAt);
assert.deepEqual(sent.map(e=>e.revision),[1,2]);
assert.equal(JSON.stringify(sent).includes('test note'),false);
assert.equal((await inventoryInfo(db,recordId)).queued,false);
const memo=await store.handle({...edit,operationId:id(),memo:'edit',baseRevision:correction.request.revision,
  baseHistoryRevision:correction.history.revision,inventory:{...edit.inventory,baseRevision:2}},who);
assert.equal(memo.success,true,memo.error);
assert.equal((await flushInventory(db,send)).delivered,0);
const removal=await store.handle({action:'work_delete',requestId,baseRevision:memo.request.revision,operationId:id()},who);
assert.equal(removal.success,true,removal.error);
await flushInventory(db,send);
assert.equal(sent.at(-1).revision,3);
assert.ok(sent.at(-1).reviewReason);
assert.deepEqual(sent.at(-1).lines,[]);

// Historical syncs cannot create usage or review work. New legacy records
// without a structured manifest are delivered for review, never auto-issued.
for(const [year,expected] of [[2025,0],[2026,1]]){
  const source={recordId:'legacy-'+year,part:'fixture',engineer:who.engineer,createdAt:year+'-03-02T11:11:11Z'};
  const tx=db.atomic();
  await stageInventory(db,tx,options,{id:id(),kind:'result_auto',request:{id:'test'},history:{kind:'result',source}}, {},undefined);
  assert.ok((await tx.commit()).ok);
  assert.equal((await flushInventory(db,send)).delivered,expected);
  if(expected)assert.ok(sent.at(-1).reviewReason);
}
const reopened=await store.handle({action:'work_restore',requestId,baseRevision:removal.request.revision,operationId:id()},who);
assert.ok(reopened.success,reopened.error);
assert.equal((await flushInventory(db,send)).delivered,0);
const offline=await store.handle({...command,operationId:id(),baseRevision:reopened.request.revision,
  inventory:undefined,directResult:{...command.directResult,inventoryDeferred:true}},who);
assert.ok(offline.success,offline.error);
await flushInventory(db,send);
assert.deepEqual(sent.at(-1).lines,[]);
assert.equal(sent.at(-1).ownerId,who.uid);
assert.match(sent.at(-1).reviewReason,/장애/);
console.log('CS inventory: disabled path, permissions, atomic save, retries, edits, deletion, cutover and offline review passed');

// Exercise the actual KV -> queue -> D1 consumer with no remote or sheet modules.
const inventoryDB=localDB();
try {
  const accounts=[{id:who.uid,name:who.name,engineer:who.engineer},{id:'lead',admin:true,name:'fixture admin'}];
  const run=(action,payload={},actorId='lead')=>execute(inventoryDB,{accounts,action,payload:{opId:id(),...payload},actorId});
  const cable={id:id(),variantId:'v-PWR-CBL-NEW',qty:1}, board={id:id(),variantId:'v-MAIN-NEW',qty:1};
  const handpiece={id:id(),variantId:'v-HP-REPAIR-1.2.2',qty:1,sn:'TEST-HP-IN'};
  const swap={...handpiece,outSn:'TEST-HP-OUT',outVersion:'1.2.1'};
  await run('receive',{lines:[cable,handpiece],type:'OPENING'});
  const given=await run('transfer',{from:'office',to:who.uid,lines:[cable,handpiece]});
  await run('accept',{id:given.transfers[0].id},who.uid);
  const job={...command,operationId:id(),baseRevision:offline.request.revision,
    inventory:{ownerId:who.uid,baseRevision:0,lines:[cable,board,swap],hospitalName:'untrusted name'}};
  const saved=await store.handle(job,who);
  assert.equal(saved.success,true,saved.error);
  assert.equal(saved.mirrorPending,false);
  const notices=[];
  const deliver=()=>inventoryJobs(db,async (action,payload)=>({
    body:{success:true,data:await execute(inventoryDB,{accounts,action,payload,internal:true})}
  }),async e=>{notices.push(e);return true;});
  await deliver();
  const view=await run('snapshot');
  const partial=view.events.find(e=>e.recordId===saved.history.source.recordId);
  assert.deepEqual(partial.lines.map(l=>l.state),['APPLIED','PENDING','APPLIED']);
  assert.ok(notices.some(n=>n.recipientUid===who.uid && n.summary.includes('2건 반영')));
  assert.equal(view.returns.length,1);
  const pickedUp=view.returns[0];
  assert.equal(pickedUp.hospitalName,created.request.hospitalName);
  assert.equal(pickedUp.requestId,requestId);
  await run('returnStep',{id:pickedUp.id,status:'RECEIVED'});
  const repair=await run('returnStep',{id:pickedUp.id,status:'REPAIRING'});
  assert.equal(repair.returns[0].hospitalName,pickedUp.hospitalName);
  const deliveredCount=notices.length;
  assert.equal((await deliver()).delivered,0);
  assert.equal(notices.length,deliveredCount);
  const corrected=await store.handle({...job,operationId:id(),baseRevision:saved.request.revision,
    recordId:partial.recordId,baseHistoryRevision:saved.history.revision,
    inventory:{ownerId:who.uid,baseRevision:1,lines:[cable,swap]}},who);
  assert.ok(corrected.success,corrected.error);
  await deliver();
  const posted=await run('snapshot');
  assert.equal(posted.events.find(e=>e.recordId===partial.recordId).status,'APPLIED');
  assert.equal(posted.movements.filter(m=>m.type==='USE').length,2);
  assert.equal(posted.movements.filter(m=>m.type==='REVERSAL').length,0);
  assert.deepEqual(posted.returns.map(r=>[r.hospitalName,r.status]),[[created.request.hospitalName,'REPAIRING']]);
  const resolution=await run('resolveEvent',{id:partial.id,expectedRevision:posted.revision,reason:'fixture',lines:[swap]});
  assert.equal(resolution.sync.lines.length,1);
  await deliver();
  const fixed=await inventoryInfo(db,partial.recordId);
  assert.equal(fixed.lines.length,1);
  assert.equal(fixed.correctionId,resolution.sync.correctionId);
  assert.equal((await run('snapshot')).events.find(e=>e.id===partial.id).syncPending,false);
  assert.equal(await syncCorrection(db,{...resolution.sync,sequence:1,lines:[cable]}),true);
  assert.deepEqual((await inventoryInfo(db,partial.recordId)).lines,fixed.lines);
  const note={...job,operationId:id(),baseRevision:corrected.request.revision,recordId:partial.recordId,
    baseHistoryRevision:corrected.history.revision,memo:'fixture note',inventory:{ownerId:who.uid,baseRevision:fixed.revision,lines:[cable,swap]}};
  assert.equal((await store.handle(note,who)).success,false);
  const edited=await store.handle({...note,operationId:id(),inventory:{...note.inventory,lines:fixed.lines,correctionId:fixed.correctionId}},who);
  assert.equal(edited.success,true,edited.error);
  assert.equal((await inventoryInfo(db,partial.recordId)).revision,fixed.revision);
  assert.equal((await deliver()).delivered,0);
  console.log('PASS: correction sync, out-of-order receipt, stale CS form and note-only edit');
  console.log('PASS: CS partial delivery, authoritative return hospital, repair and correction without a second debit');
} finally {inventoryDB.close();}

{
  const queue=new Memory(), recordId=id(), operation=id();
  const history={kind:'result',source:{origin:'cs-direct',recordId,date:'2025-12-31',createdAt:'2026-01-03T03:00:00Z',engineer:who.engineer}};
  const stage=async(baseRevision,eventId)=>{
    const tx=queue.atomic();
    await stageInventory(queue,tx,options,{history,id:eventId,request:{id:'request'}},who,
      {ownerId:who.uid,baseRevision,lines:[{id:'test',variantId:'v-PWR-CBL-NEW',qty:baseRevision+1}]});
    assert.ok((await tx.commit()).ok);
  };
  const control=(version,writesPaused,deliveryPaused)=>queueCommand(queue,'admin','queue.control',
    {opId:id(),reason:'fixture',version,writesPaused,deliveryPaused});
  await stage(0,operation);
  assert.match((await inventoryInfo(queue,recordId)).reviewReason,/전환 이전/);
  await stage(1,id());
  const stopped=await control(0,true,true);
  assert.equal(stopped.blocked,1);
  await assert.rejects(stage(2,id()),/일시 중지/);
  await assert.rejects(control(0,false,false),/다시 조회/);
  const seen=[];
  const send=async payload=>{seen.push(payload);};
  await flushInventory(queue,send);
  assert.equal(seen.length,0);
  await control(1,true,false);
  await flushInventory(queue,async()=>{throw Object.assign(new Error('fixture'),{status:400});});
  const failed=await queueStatus(queue);
  assert.equal(failed.failed,1);
  assert.equal(failed.entries[0].hold,true);
  await flushInventory(queue,send);
  assert.equal(seen.length,0);
  const retry={opId:id(),target:operation,recordId,revision:1,due:Number.MAX_SAFE_INTEGER,reason:'fixture'};
  await queueCommand(queue,'admin','queue.retry',retry);
  await queueCommand(queue,'admin','queue.retry',retry);
  await flushInventory(queue,send);
  await flushInventory(queue,send);
  assert.deepEqual(seen.map(p=>p.revision),[1,2]);
  assert.equal(seen[0].opId,operation);
  assert.equal(seen[0].businessDate,'2025-12-31');
  assert.equal(seen[0].lines.length,1);
  assert.equal((await queueStatus(queue)).entries.length,0);
  await control(2,false,false);
  await stage(2,id());
  assert.equal((await queueStatus(queue)).waiting,1);
  console.log('PASS: pre-cutover review, independent pause, held error, ordered replay with original ID');
}

{
  const kv=new Memory(),stock=localDB();
  try {
    const accounts=[{id:who.uid,name:who.name,engineer:who.engineer},{id:'admin',name:'fixture',admin:true}];
    const run=(action,payload={},actorId='admin',internal=false)=>execute(stock,{accounts,actorId,internal,action,payload});
    const svc=createWorkStore(kv,{...options,installedUnits:candidates=>run('cs.installed',{candidates},who.uid,true)});
    const hospital={id:'place',key:'place',name:'fixture',sn:'UNIT-A, UNIT-B'};
    const visit={id:'visit',hospitalId:hospital.id,hospitalKey:hospital.key,hospitalName:hospital.name,
      sn:hospital.sn,status:'처리중',revision:1,engineer:who.engineer};
    const past={...visit,id:'past',status:'완료'};
    const history=(requestId,recordId,day,sn,hpIn,uVer,extra={})=>({
      requestId,kind:'result',source:{recordId,date:'2026-01-'+day,createdAt:'2026-01-'+day+'T00:00:00Z',
        sn,hpIn,uVer,hpOut:'NEVER-USE',wVer:'NEVER-USE',part:"Handpiece Ass'y",...extra}
    });
    const rows=[
      history('past','old','02','UNIT-A','HP-OLD','1.0'),
      history('past','new','03','unit-a','HP-A','1.2.1'),
      history('past','other','04','UNIT-B','HP-B','1.1'),
      history('past','both','05','UNIT-A / UNIT-B','WRONG','1.0'),
      history('past','future','20','UNIT-A','FUTURE','1.0'),
      history('foreign','foreign','05','UNIT-A','FOREIGN','1.2'),
      history('cancel','cancel','05','UNIT-A','CANCEL','1.2'),
      {...history('past','deleted','05','UNIT-A','DELETED','1.1'),deletedAt:'2026-01-06'}
    ].map(h=>({...h,id:id()}));
    await svc.bridge('seed',{hospitals:[hospital],references:{engineers:[who.engineer],minimumLevel:1},
      requests:[visit,past,{...past,id:'foreign',hospitalId:'another'},{...past,id:'cancel',status:'취소'}],history:rows});
    await svc.bridge('activate',{manifest:await svc.manifest()});
    const query={action:'work_inventory_previous',requestId:visit.id,baseRevision:1,date:'2026-01-06',deviceSn:'UNIT-A'};
    const lookup=async (fields={})=>{
      const reply=await svc.handle({...query,...fields},who);
      assert.equal(reply.success,true,reply.error);return reply.installations;
    };
    assert.equal((await createWorkStore(kv).handle(query,who)).success,false);
    assert.equal((await svc.handle(query,{...who,uid:''})).success,false);
    assert.equal((await svc.handle({...query,deviceSn:'UNIT-C'},who)).success,false);
    await assert.rejects(run('cs.installed',{candidates:[]}),/호출 경로/);
    assert.deepEqual(await lookup({deviceSn:''}),[]);
    assert.deepEqual(await lookup({date:'2026-01-01'}),[]);
    assert.equal((await lookup({date:'2026-01-02'}))[0].sn,'HP-OLD');
    assert.deepEqual(await lookup(),[{itemId:'item-HP',sn:'HP-A',version:'1.2.1',date:'2026-01-03'}]);
    assert.equal((await lookup({deviceSn:'UNIT-B'}))[0].sn,'HP-B');
    const realNow=Date.now;
    try{
      Date.now=()=>Date.parse('2026-01-02T15:30:00Z');
      const future=await svc.handle({...query,date:'2026-01-25'},who);
      assert.equal(future.success,true,future.error);
      assert.equal(future.asOfDate,'2026-01-03');
      assert.deepEqual(future.installations,[{itemId:'item-HP',sn:'HP-A',version:'1.2.1',date:'2026-01-03'}]);
      assert.equal((await svc.handle({...query,date:'2026-01-25',baseRevision:0},who)).success,false);
      assert.equal((await svc.handle({...query,date:'2026-02-30'},who)).success,false);
    }finally{
      Date.now=realNow;
    }
    const parts=['A','B'].map(letter=>({id:id(),qty:1,variantId:'v-HP-REPAIR-1.2.2',sn:'NEW-'+letter}));
    await run('receive',{opId:id(),type:'OPENING',lines:parts});
    const moved=await run('transfer',{opId:id(),from:'office',to:who.uid,lines:parts});
    await run('accept',{opId:id(),id:moved.transfers[0].id},who.uid);
    const save=async(index,previous)=>{
      const reply=await svc.handle({...command,requestId:visit.id,baseRevision:query.baseRevision,operationId:id(),
        directResult:{...command.directResult,date:query.date,deviceSn:'UNIT-A'},
        inventory:{...inventory,lines:[{...parts[index],outSn:previous.sn,outVersion:previous.version}]}},who);
      assert.ok(reply.success,reply.error);
      assert.equal(reply.history.source.sn,'UNIT-A');
      query.baseRevision=reply.request.revision;
      assert.deepEqual(await lookup(),[]); // queued replacements invalidate stale suggestions
      await flushInventory(kv,payload=>run('cs.event',payload,'',true));
      return (await lookup())[0];
    };
    const first=await save(0,(await lookup())[0]);
    assert.deepEqual(first,{itemId:'item-HP',sn:'NEW-A',version:'1.2.2',date:query.date});
    assert.equal((await save(1,first)).sn,'NEW-B');
    assert.equal((await lookup({deviceSn:'UNIT-B'}))[0].sn,'HP-B');
    const view=await run('snapshot');
    assert.equal(view.returns.length,2);
    assert.equal(view.returns.find(r=>r.sn==='HP-A').outVersion,'1.2.1');
    assert.equal(view.returns.find(r=>r.sn==='NEW-A').outVersion,'1.2.2');
    assert.deepEqual(await lookup({date:'2026-01-03'}),[]); // already removed
    console.log('PASS: gated hospital/device history, latest IN, subsequent swaps, versions and returns');
  }finally{stock.close();}
}

{
  const counters=new Memory(),now=Date.parse('2026-01-08T00:01:00+09:00');
  await recordInventoryHealth(counters,'save',300,300,now-7*86400000);
  await recordInventoryHealth(counters,'save',99,0,now-6*86400000);
  assert.equal((await inventoryHealth(counters,now)).metrics.save.state,'insufficient');
  await recordInventoryHealth(counters,'save',1,1,now);
  assert.deepEqual((await inventoryHealth(counters,now)).metrics.save,{total:100,failed:1,rate:1,state:'within'});
  await recordInventoryHealth(counters,'save',1,1,now);
  await recordInventoryHealth(counters,'previous',1,0,now);
  const report=await inventoryHealth(counters,now);
  assert.equal(report.metrics.save.state,'over');
  assert.equal(report.metrics.previous.total,1);
  assert.equal(report.metrics.form.rate,null);
  assert.equal(report.start,'2026-01-02');
  const only=await queueCommand(counters,who.uid,'queue.health');
  assert.deepEqual(Object.keys(only).sort(),['end','metrics','start','target']);
  assert.equal(JSON.stringify(only).includes(who.uid),false);
  const burst=new Memory();
  for(let i=0;i<25;i++)await Promise.all(Array.from({length:12},(_,j)=>
    recordInventoryHealth(burst,'save',1,i<3&&j===11?1:0,now)));
  assert.deepEqual((await inventoryHealth(burst,now)).metrics.save,{total:300,failed:3,rate:1,state:'within'});
  burst.set(['cs-inventory-v1','health','2026-01-08','incomplete','save'],true);
  assert.equal((await inventoryHealth(burst,now)).metrics.save.state,'incomplete');
  console.log('PASS: isolated KST health counters, 1% threshold, missing samples and aggregate-only reads');
}
