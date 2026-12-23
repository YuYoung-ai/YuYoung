import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localDB} from './store.mjs';
import {execute} from '../src/service.mjs';
import {initialCatalog} from '../src/catalog.mjs';
import {sheetGroup,sheetStatus,readOpeningFile} from '../src/sheet-opening.mjs';
import {model,variantTotals} from '../../../js/cs-inventory-model.mjs';
import {inventoryOptions} from '../../../deno-auth/inventory-gateway.mjs';

const admin={id:'fixture-admin',admin:true,name:'admin'}, staff={id:'fixture-field',name:'field'};
const replacement={id:'fixture-second',name:'second'};
const id=()=>crypto.randomUUID(), now='2026-03-10T04:00:00Z';
const variantId='v-PWR-CBL-NEW', line=qty=>({variantId,qty});
const hp=sn=>({variantId:'v-HP-REPAIR-1.2.2',qty:1,sn});
function fixture(t){
  const db=localDB(), accounts=[admin,replacement,staff];
  t.after(()=>db.close());
  const run=(action,payload={},actorId=admin.id,at=now)=>execute(db,{accounts,actorId,action,payload:{opId:id(),...payload}},at);
  const internal=(action,payload={},at=now)=>execute(db,{accounts,action,payload,internal:true},at);
  async function manage(action,fields){
    const {revision}=await run('snapshot');
    return run(action,{expectedRevision:revision,reason:'fixture',...fields});
  }
  const opening=(...lines)=>manage('opening.batch',{reference:id(),locationId:staff.id,lines});
  return {db,accounts,run,internal,manage,opening};
}

function syntheticSheet(){
  const groups=[...new Set(initialCatalog().variants.map(sheetGroup))];
  const rows=groups.map(sku=>({sku,office:null,held:null,received:0,issued:0,used:0,repair:null}));
  const set=(sku,vals)=>Object.assign(rows.find(r=>r.sku===sku),vals);
  set('PWR-CBL-NEW',{office:2,held:3,received:9,issued:7,used:4});
  set('HP-REPAIR',{office:0,held:1,received:4,issued:4,used:3,repair:2});
  set('FS-NEW',{office:0,held:0});
  set('FS-REPAIR',{office:1,held:4,received:4,issued:4,used:1});
  return {format:'cs-stock-sheet-v1',asOf:new Date(now).toISOString(),repairDate:'2026-01-03',rows};
}

function ownerFixture(){
  const source=syntheticSheet();
  const cable={owner:staff.name,sku:'PWR-CBL-NEW',version:'',sn:'',row:10};
  const serial={owner:'engineer-x',sku:'HP-REPAIR-1.2.2',version:'1.2.2',sn:'UNIT-SYNTH-01',row:12};
  return {format:'cs-stock-owners-v1',source,units:[cable,{...cable,row:11},serial]};
}
test('matching staff receive only resolved holdings; delayed account binding can resume without reposting',async t=>{
  const {run,manage,accounts}=fixture(t);
  const file=ownerFixture();
  accounts.push({id:'similar',name:'engineer-xx'});
  const plan=async()=>readOpeningFile(file,await run('snapshot')).entries;
  const post=async()=>manage('opening.owners',{source:file.source,units:file.units,confirmed:(await plan()).map(e=>e.ownerId)});
  assert.equal((await plan())[2].reason,'계정 미연결');
  const first=await post();
  assert.equal(first.balances[0].qty,2);
  assert.equal(first.balances[0].locationId,staff.id);
  assert.equal(first.serials.length,0);
  assert.equal(first.batches.length,2);
  assert.equal((await plan())[0].reason,'등록 완료');
  await assert.rejects(post(),/배정할/);
  accounts[1]={...replacement,engineer:'engineer-x'};
  const second=await post();
  assert.equal(second.batches.length,3);
  assert.equal(second.movements.length,3);
  assert.equal(second.serials[0].sn,file.units[2].sn);
  assert.equal(second.serials[0].locationId,replacement.id);
  assert.equal(second.serials[0].variantId,'v-HP-REPAIR-1.2.2');
  assert.equal((await run('integrity')).errors,0);
  await assert.rejects(post(),/배정할/);
  file.source.asOf='2026-01-10T01:01:01.000Z';
  await assert.rejects(post(),/파일이 다릅니다/);
});
test('ambiguous accounts remain on hold and any changed binding cancels the entire stale preview',async t=>{
  const {run,accounts,manage}=fixture(t),file=ownerFixture();
  const {source,units}=file;
  const confirmed=readOpeningFile(file,await run('snapshot')).entries.map(e=>e.ownerId);
  const input={source,units,confirmed};
  await assert.rejects(run('opening.owners',{...input,expectedRevision:0,reason:'test'},staff.id),/권한/);
  await assert.rejects(manage('opening.owners',{...input,expectedRevision:99}),/새로고침/);
  accounts.push({id:'ambiguous',name:'field'});
  await assert.rejects(manage('opening.owners',input),/다시 확인/);
  assert.equal((await run('snapshot')).batches.length,0);
  accounts[1]={...replacement,engineer:'engineer-x'};
  const plan=readOpeningFile(file,await run('snapshot')).entries;
  assert.equal(plan[0].reason,'동명이인');
  const partial=await manage('opening.owners',{source,units,confirmed:plan.map(r=>r.ownerId)});
  assert.equal(partial.movements.length,1);
  assert.equal(partial.balances[0].locationId,replacement.id);
  assert.equal(partial.balances[0].qty,1);
});
test('reject mixed versions, duplicate serials, row replay, extra fields, and changed recipient ids',async t=>{
  const {run,manage,accounts}=fixture(t);
  accounts[1]={...replacement,engineer:'engineer-x'};
  for(const edit of [a=>a[2].version='1.1',a=>a[2].sn='',a=>a.push({...a[2],row:19}),
      a=>a[0].sn='NONE',a=>a[0].row=a[1].row,a=>a[1].note='extra',a=>a[1].owner='']){
    const {units,source}=ownerFixture(); edit(units);
    await assert.rejects(manage('opening.owners',{source,units,confirmed:[]}),/확인|허용|행/);
  }
  const {units,source}=ownerFixture();
  await assert.rejects(manage('opening.owners',{source,units,confirmed:[staff.id,staff.id,staff.id]}),/다시 확인/);
  assert.equal((await run('snapshot')).revision,0);
  const confirmed=[staff.id,staff.id,replacement.id];
  const p={units,source,confirmed,reason:'test',expectedRevision:0,opId:id()};
  await run('opening.owners',p);
  assert.equal((await run('opening.owners',p)).movements.length,3);
  const ordinary=await run('snapshot',{},staff.id);
  assert.equal(ordinary.batches,undefined);
  assert.equal(ordinary.serials.length,0);
});
test('manually booked quantities prevent ambiguous auto allocation in that group only',async t=>{
  const {run,accounts,opening,manage}=fixture(t),file=ownerFixture();
  accounts[1]={...replacement,engineer:'engineer-x'};
  await manage('opening.sheet',{source:file.source});
  await opening(line(2));
  const plan=readOpeningFile(file,await run('snapshot')).entries;
  assert.deepEqual(plan.map(e=>e.reason),['기등록 수량 대조','기등록 수량 대조','']);
  const result=await manage('opening.owners',{source:file.source,units:file.units,confirmed:plan.map(e=>e.ownerId)});
  assert.equal(result.movements.length,2);
  assert.equal(result.movements.reduce((n,m)=>n+m.delta,0),3);
  assert.equal(result.balances.find(b=>b.variantId===variantId).qty,2);
  assert.equal(result.serials.length,1);
});

test('quantity rows stay separate by SKU, condition and version across locations',()=>{
  const lines=[
    {variantId:'v-HP-NEW-1.1',locationId:'one',qty:1},
    {variantId:'v-HP-NEW-1.1',locationId:'one',qty:1},
    {variantId:'v-HP-NEW-1.1',locationId:'two',qty:1},
    {variantId:'v-HP-REPAIR-1.1',locationId:'two',qty:1},
    {variantId:'v-HP-NEW-1.2',locationId:'two',qty:1},
    {variantId:'v-FS-NEW',locationId:'one',qty:9}
  ];
  const rows=variantTotals(lines);
  assert.deepEqual(rows.map(r=>r.total),[3,1,1,9]);
  assert.deepEqual([...rows[0].locations],[['one',2],['two',1]]);
  assert.equal(rows[3].locations.get('one'),9);
  assert.deepEqual(variantTotals([]),[]);
});

function stockedFile(){
  const file=ownerFixture();
  const s=file.source;
  s.format='cs-stock-sheet-v2';
  s.rows=s.rows.filter(r=>['PWR-CBL-NEW','HP-REPAIR'].includes(r.sku));
  Object.assign(s.rows.find(r=>r.sku==='PWR-CBL-NEW'),{received:5,issued:5,used:3,held:2,office:0});
  s.skus=[...new Set(file.units.map(u=>u.sku))];
  return file;
}
test('stocked-only opening omits idle SKUs, supports later activation and keeps exhausted stock alerts',async t=>{
  const {run,manage,accounts}=fixture(t);
  accounts[1]={...replacement,engineer:'engineer-x'};
  const file=stockedFile(),{source,units}=file;
  const confirmed=readOpeningFile(file,await run('snapshot')).entries.map(e=>e.ownerId);
  const view=await manage('opening.owners',{source,units,confirmed});
  assert.equal(view.variants.length,2);
  assert.equal(view.items.length,2);
  assert.equal(view.deferredVariants.length,initialCatalog().variants.length-2);
  assert.equal(view.batches[0].source.rows.length,2);
  const staffView=await run('cs.form',{},staff.id);
  assert.equal(staffView.variants.length,2);
  assert.equal(staffView.deferredVariants,undefined);
  const v='v-FS-REPAIR', receipt={type:'RECEIPT',lines:[{variantId:v,qty:1}]};
  await assert.rejects(run('receive',receipt),/중지/);
  await assert.rejects(run('variant.save',{id:v,active:true,expectedRevision:view.revision},staff.id),/권한/);
  await manage('variant.save',{id:v,active:true});
  const restocked=await run('receive',receipt);
  assert.equal(restocked.variants.length,3);
  assert.equal(restocked.balances.find(b=>b.variantId===v).qty,1);
  assert.equal(restocked.deferredVariants.some(r=>r.id===v),false);
  await manage('policy.save',{variantId,locationId:staff.id,safety:0,target:2});
  const last=await run('use',{ownerId:staff.id,recordId:id(),hospitalName:'fixture',lines:[{...line(2),id:'synthetic'}]});
  assert.equal(last.balances.find(b=>b.variantId===variantId).qty,0);
  assert.equal(last.variants.some(v=>v.id===variantId&&v.active),true);
  assert.ok(last.alerts.some(a=>a.type==='EMPTY'&&a.status==='OPEN'));
  assert.equal((await run('integrity')).errors,0);
});
test('stocked-only opening rejects blank, zero, unknown or duplicate selections atomically',async t=>{
  const {run,manage}=fixture(t);
  for(const change of [s=>s.skus.push('unknown'),s=>s.skus.push(s.skus[0]),s=>s.rows.pop(),
      s=>s.rows[0].held=null,s=>Object.assign(s.rows[0],{office:0,held:0,received:0,issued:0,used:0})]){
    const {source}=stockedFile();change(source);
    await assert.rejects(manage('opening.sheet',{source}),/확인|수량/);
  }
  assert.equal((await run('snapshot')).revision,0);
});

test('only managers can register a complete sheet baseline on an empty ledger, with no unverified credits',async t=>{
  const {run,manage}=fixture(t);
  const source=syntheticSheet(), opId=id();
  const payload={source,reason:'test',expectedRevision:0,opId};
  await assert.rejects(run('opening.sheet',payload,staff.id),/권한/);
  await assert.rejects(run('opening.sheet',{...payload,expectedRevision:8}),/새로고침/);
  const first=await run('opening.sheet',payload);
  assert.equal(first.batches.length,1);
  assert.deepEqual(first.batches[0].source,source);
  assert.equal(first.balances.length+first.movements.length+first.returns.length,0);
  assert.equal((await run('opening.sheet',payload)).revision,first.revision);
  assert.equal((await run('snapshot',{},staff.id)).batches,undefined);
  await assert.rejects(manage('opening.sheet',{source}),/이미/);
  await assert.rejects(run('receive',{type:'OPENING',lines:[line(1)]}),/이관·인계/);
  await run('receive',{type:'RECEIPT',lines:[line(1)]});
  const status=sheetStatus(source,(await run('snapshot')).batches);
  assert.equal(status.get('FS-NEW').ready,true);
  assert.equal(status.get('FS-CBL-NEW').ready,false);
  assert.equal(status.get('FS-REPAIR').ready,false);
});

test('sheet opening caps cumulative location amounts and HP versions atomically, never credits repairs',async t=>{
  const {run,manage,opening}=fixture(t),source=syntheticSheet();
  await manage('opening.sheet',{source});
  const office=(...lines)=>manage('opening.batch',{reference:id(),locationId:'office',lines});
  await assert.rejects(office(line(2),line(1)),/초과/);
  await assert.rejects(opening(line(1),{variantId:'v-FS-REPAIR',qty:1}),/집계/);
  await assert.rejects(opening({variantId:'v-FS-CBL-NEW',qty:1}),/집계/);
  await assert.rejects(opening({variantId:'v-FS-NEW',qty:1}),/초과/);
  await assert.rejects(opening(hp('')),/SN 관리/);
  await opening(hp('SYNTHETIC-1'),line(2));
  await assert.rejects(opening({...hp('SYNTHETIC-2'),variantId:'v-HP-REPAIR-1.1'}),/초과/);
  await office(line(2));
  await opening(line(1));
  await assert.rejects(opening(line(1)),/초과/);
  await assert.rejects(office(line(1)),/초과/);
  const view=await run('snapshot'), status=sheetStatus(source,view.batches);
  assert.equal(status.get('PWR-CBL-NEW').bookedOffice,2);
  assert.equal(status.get('PWR-CBL-NEW').bookedHeld,3);
  assert.equal(status.get('HP-REPAIR').bookedHeld,1);
  assert.equal(view.balances.reduce((n,b)=>n+b.qty,0),6);
  assert.equal(view.returns.length,0);
  assert.equal((await run('integrity')).errors,0);
});

test('sheet rejects additional fields, incomplete, duplicate, bad quantity, and late imports',async t=>{
  const {manage,opening}=fixture(t);
  for(const mutate of [s=>s.rows.pop(),s=>s.rows[0]=s.rows[1],s=>s.rows[0].sn='synthetic',
      s=>s.actor='synthetic',s=>s.rows[1].issued=-2,s=>s.rows[2].used=3.5,s=>s.asOf='invalid']){
    const source=syntheticSheet();mutate(source);
    await assert.rejects(manage('opening.sheet',{source}),/확인/);
  }
  await opening(line(1));
  await assert.rejects(manage('opening.sheet',{source:syntheticSheet()}),/재고 이력/);
});

test('missing reply, reload, private receipt lookup, identical second delivery and storage failure',async t=>{
  const {run}=fixture(t);
  const storage=new Map();
  const store={get length(){return storage.size;},key:i=>[...storage.keys()][i],getItem:k=>storage.get(k)||null,
    setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const calls=[];
  let drop=true;
  const globals={localStorage:store,BAZ_INVENTORY_ENABLED:true,BazAuth:{name:()=>admin.name,token:()=>true},
    BazWorkAPI:{id,post:async(route,{inventoryAction:act,payload})=>{
      calls.push(act);
      const data=await run(act,payload);
      if(act==='receive' && drop){drop=false;throw new Error('lost');}
      return {success:true,httpStatus:200,data};
    }}};
  for(const [k,v] of Object.entries(globals)){
    const prev=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,k,prev);else delete globalThis[k];});
  }
  const receipt={type:'RECEIPT',lines:[line(5)],reason:'fixture-sensitive-field'};
  const first=await import('../../../js/baz-inventory-api.mjs?instance=first');
  await assert.rejects(first.inventoryRequest('receive',receipt),/lost/);
  assert.equal(storage.size,1);
  assert.doesNotMatch(JSON.stringify([...storage]),/sensitive|PWR|fixture-admin/);
  const again=await import('../../../js/baz-inventory-api.mjs?instance=second');
  const pending=(await again.inventoryRequest('snapshot')).pendingWrites[0];
  assert.equal((await run('receipt',{opId:pending.opId},staff.id)).receipt,null);
  const recovered=await again.inventoryRequest('receive',receipt);
  assert.equal(recovered.recovered,true);
  assert.equal(model(recovered).qty(variantId),5);
  assert.equal(calls.filter(a=>a==='receive').length,1);
  assert.equal(storage.size,0);
  assert.equal(model(await again.inventoryRequest('receive',receipt)).qty(variantId),10);
  store.setItem=()=>{throw new DOMException('storage');};
  await assert.rejects(again.inventoryRequest('receive',receipt),/브라우저/);
  assert.equal(model(await run('snapshot')).qty(variantId),10);
});

test('opening and return imports are atomic, authorization checked, held stock and serials handed over once',async t=>{
  const {run,accounts,manage,opening}=fixture(t);
  const batch={locationId:staff.id,reference:'FIRST',lines:[line(4),hp('UNIT-1')]};
  await assert.rejects(run('opening.batch',{...batch,expectedRevision:0,reason:'test'},staff.id),/권한/);
  await manage('opening.batch',batch);
  await assert.rejects(manage('opening.batch',batch),/이관 번호/);
  await assert.rejects(opening(line(50),hp('UNIT-1')),/등록된/);
  const entry={ownerId:staff.id,hospitalName:'가상 회수처',status:'REPAIRING',due:'2026-03-20',reference:'R-01',lines:[hp('UNIT-2')]};
  await manage('return.import',entry);
  await assert.rejects(manage('return.import',{...entry,reference:'R-02'}),/탈거 SN/);
  await run('receive',{type:'RECEIPT',lines:[line(1)]});
  accounts.pop();
  const held=await run('snapshot');
  assert.equal(model(held).qty(variantId,'total'),1);
  assert.equal(model(held).qty(variantId,'held'),4);
  assert.equal(model(held).qty(hp().variantId,'total'),0);
  const hand={from:staff.id,to:replacement.id};
  const after=await manage('handover',hand);
  assert.equal(model(after).qty(variantId,'total'),5);
  assert.equal(after.returns[0].ownerId,replacement.id);
  assert.equal(after.returns[0].hospitalName,entry.hospitalName);
  assert.equal(after.serials.find(r=>r.sn==='UNIT-1').locationId,replacement.id);
  assert.equal(after.serials.find(r=>r.sn==='UNIT-2').status,'REPAIRING');
  await assert.rejects(manage('handover',hand),/없습니다/);
  await run('returnStep',{id:after.returns[0].id,status:'AVAILABLE'});
  assert.equal((await run('integrity')).errors,0);
});

test('handover requires settlement of transfers and counts before a disabled account can be closed',async t=>{
  const {run,opening,manage,accounts}=fixture(t);
  await opening(line(5));
  const sent=await run('transfer',{from:staff.id,to:'office',lines:[line(1)]});
  const request={from:staff.id,to:'office'};
  await assert.rejects(manage('handover',request),/이동 중/);
  await run('cancelTransfer',{id:sent.transfers[0].id});
  const counted=await manage('stocktake.create',{locationId:staff.id,lines:[line(5)]});
  accounts.pop();
  await assert.rejects(manage('handover',request),/실사/);
  await run('stocktake.reject',{id:counted.stocktakes[0].id,reason:'test'});
  assert.equal(model(await manage('handover',request)).qty(variantId),5);
});

test('personal ledger and server totals remain scoped after over 1,000 unrelated postings',async t=>{
  const {run,opening}=fixture(t);
  await opening(line(5));
  await run('use',{ownerId:staff.id,recordId:id(),lines:[line(2)]},staff.id);
  for(let k=0;k<17;k++)await run('receive',{type:'RECEIPT',lines:Array.from({length:60},()=>line(1))});
  const personal=await run('snapshot',{},staff.id);
  assert.equal(personal.movements.length,2);
  const page=await run('ledger',{locationId:'office'},staff.id);
  assert.ok(page.movements.every(r=>r.locationId===staff.id));
  assert.equal(page.movements.length,2);
  assert.equal((await run('usage',{},staff.id)).usage[0].delta,-2);
  assert.equal((await run('usage',{locationId:staff.id},replacement.id)).usage.length,0);
  assert.equal((await run('usage')).usage[0].delta,-2);
  assert.equal((await run('integrity')).errors,0);
});

test('delayed CS entries use business date for usage, reversal, and Korean return deadline',async t=>{
  const {run,opening,internal,manage}=fixture(t);
  await opening(hp('UNIT-A'),line(3));
  const payload={opId:id(),recordId:id(),requestId:id(),ownerId:staff.id,actorId:staff.id,revision:1,
    businessDate:'2026-02-28',lines:[{id:'hp',...hp('UNIT-A'),outSn:'UNIT-B'},{id:'power',...line(2)}]};
  await internal('cs.event',payload);
  const view=await run('snapshot');
  assert.equal(view.returns[0].dueAt,'2026-03-07T14:59:59.999Z');
  assert.equal(view.movements.at(-1).at,now);
  await manage('resolveEvent',{id:view.events[0].id,lines:[payload.lines[0],{...payload.lines[1],qty:1}]});
  const report=await run('usage');
  assert.ok(report.usage.every(r=>r.businessDate==='2026-02-28'));
  assert.equal(report.usage.filter(x=>x.variantId===variantId).reduce((n,r)=>n-r.delta,0),1);
  assert.equal((await run('snapshot')).audit.at(-1).changes[0].before.lines[1].qty,2);
  const {corrections}=await internal('tick');
  await internal('ack',{ids:[],corrected:['old-correction']});
  assert.equal((await internal('tick')).corrections.length,1);
  await internal('ack',{ids:[],corrected:[corrections[0].correctionId]});
  assert.equal((await internal('tick')).corrections.length,0);
});

test('overdue messages use the same Korean date at 00:00, 07:00 and 08:59',async t=>{
  const {internal,manage,db}=fixture(t);
  for(const [i,time] of ['15:00','22:00','23:59'].entries()){
    await manage('return.import',{reference:'T'+i,hospitalName:'예시',ownerId:staff.id,status:'RETURN_PENDING',
      due:'2026-04-21',lines:[hp('OLD-'+i)]});
    db.sqlite.prepare("UPDATE inventory_returns SET body=json_set(body,'$.dueAt',?) WHERE seq=?").run('2026-04-20T'+time+':00Z',i+1);
  }
  const out=await internal('tick',{},'2026-04-21T03:00:00Z');
  assert.ok(out.notifications.length>=3);
  assert.ok(out.notifications.every(n=>n.message.includes('2026-04-21')));
});

test('a pre-cutover CS case stays in review even with stock, explicit exclusion never debits inventory',async t=>{
  const {run,opening,internal,manage}=fixture(t);
  await opening(line(8));
  const payload={opId:id(),recordId:id(),requestId:id(),ownerId:staff.id,actorId:staff.id,revision:1,
    businessDate:'2025-12-31',reviewReason:'전환 이전',lines:[{id:'power',...line(2)}]};
  await internal('cs.event',payload);
  await internal('cs.event',payload);
  const view=await run('snapshot');
  assert.equal(view.events.length,1);
  assert.equal(view.events[0].status,'REVIEW');
  assert.equal(view.events[0].lines[0].qty,2);
  await assert.rejects(run('retryEvent',{id:view.events[0].id}),/관리자 확인/);
  const excluded=await manage('resolveEvent',{id:view.events[0].id,lines:[],reason:'기초 실사 반영 완료'});
  assert.equal(excluded.movements.length,1);
  assert.equal(model(excluded).qty(variantId,staff.id),8);
  assert.deepEqual(excluded.sync.lines,[]);
});

test('same process observes the scheduled cutover on its next request',t=>{
  const at=Date.parse(now);
  const get=k=>k==='INVENTORY_SINCE'?now:'true';
  const clock=t.mock.method(Date,'now',()=>at-1);
  assert.equal(inventoryOptions(get).inventoryEnabled,false);
  clock.mock.mockImplementation(()=>at);
  assert.equal(inventoryOptions(get).inventoryEnabled,true);
});

test('separation of approval is opt-in, needs another manager and is enforced on the server',async t=>{
  const {run,manage}=fixture(t);
  const settings={separateApproval:true,returnDays:7,reminderDays:3};
  await assert.rejects(manage('settings.save',settings),/한 명 더/);
  await manage('role.save',{id:replacement.id,role:'manager'});
  const view=await manage('settings.save',settings);
  await assert.rejects(run('settings.save',{...settings,separateApproval:false,expectedRevision:view.revision},replacement.id),/시스템 관리자/);
  const order=(await run('order.create',{lines:[line(4)]})).orders[0];
  await assert.rejects(run('order.approve',{id:order.id}),/다른 관리자/);
  await run('order.approve',{id:order.id},replacement.id);
  const count=(await manage('stocktake.create',{locationId:'office',lines:[line(5)]})).stocktakes[0];
  await assert.rejects(run('stocktake.approve',{id:count.id}),/다른 관리자/);
  assert.equal(model(await run('stocktake.approve',{id:count.id},replacement.id)).qty(variantId),5);
});

test('12 simultaneous receipts retry the fence, preserve opIds and reject stale edits and duplicate serials',async t=>{
  const {run,db}=fixture(t);
  const inputs=Array.from({length:12},()=>({type:'RECEIPT',opId:id(),lines:[line(1)]}));
  const post=p=>run('receive',p);
  await Promise.all(inputs.map(post));
  await Promise.all(inputs.map(post));
  const snapshot=await run('snapshot');
  assert.equal(model(snapshot).qty(variantId),12);
  assert.equal(snapshot.revision,12);
  assert.equal(snapshot.movements.length,12);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM inventory_receipts').get().n,12);
  await assert.rejects(post({...inputs[0],lines:[line(2)]}),/작업 번호/);
  await assert.rejects(run('stocktake.create',{expectedRevision:0,locationId:'office',lines:[line(12)]}),/새로고침/);
  const sn={type:'RECEIPT',lines:[hp('UNIT-X')]};
  const results=await Promise.allSettled([post(sn),post({...sn,lines:[hp('unit-Ｘ')]})]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/등록된 SN/);
  assert.equal((await run('integrity')).errors,0);
});

test('scoped pages include old history, count all open work and reject mixed revisions',async t=>{
  const {run,db,opening}=fixture(t);
  await opening(hp('ACTIVE'));
  const insert=(table,record)=>db.sqlite.prepare('INSERT INTO inventory_'+table+'(id,body) VALUES(?,?)').run(record.id,JSON.stringify(record));
  for(let i=0;i<105;i++){
    const meta={id:id(),ownerId:staff.id,recordId:'REC-'+i,at:now};
    insert('events',{...meta,source:'cs',status:i?'APPLIED':'REVIEW',lines:[line(1)],pendingCorrection:i?null:{correctionId:'hidden'}});
    insert('returns',{...meta,hospitalName:'Fixture '+i,status:i?'RECEIVED':'REPAIRING',variantId,dueAt:now,previous:{sn:'hidden'}});
    insert('serials',{id:id(),variantId:hp().variantId,sn:'OLD-'+i,status:'INSTALLED',locationId:staff.id});
  }
  const view=await run('snapshot',{},staff.id);
  assert.equal(view.events.length,25);
  assert.equal(view.summary.waiting,1);
  assert.equal(view.summary.pending[0].recordId,'REC-0');
  assert.equal(view.summary.owners[0].n,105);
  assert.deepEqual(model(view).serialsAt(hp().variantId,staff.id),['ACTIVE']);
  const page=(kind,params={},actor=staff.id)=>run('collection',{kind,expectedRevision:view.revision,...params},actor);
  const first=await page('returns',{filter:'open'});
  const last=await page('returns',{filter:'open',offset:100,asOf:first.asOf});
  assert.equal(first.counts.overdue,1);
  assert.equal(first.rows[0].recordId,'REC-0');
  assert.equal(first.rows.length,100);
  assert.equal(last.rows.length,5);
  assert.equal(new Set([...first.rows,...last.rows].map(r=>r.id)).size,105);
  assert.equal((await page('returns',{filter:'overdue',search:'fixture 0'})).rows[0].previous,undefined);
  assert.equal((await page('events',{search:'part',variants:[variantId]})).total,105);
  assert.equal((await page('events',{ownerId:staff.id},replacement.id)).total,0);
  assert.deepEqual((await page('serials',{search:'old-0',lookup:true},replacement.id)).variants,[]);
  const form=await run('cs.form',{recordId:'REC-0'},staff.id);
  assert.equal(form.events.length,1);
  assert.equal(form.events[0].pendingCorrection,undefined);
  assert.equal(form.events[0].syncPending,true);
  assert.equal(form.serials.length,1);
  assert.equal((await run('cs.form',{recordId:'REC-0'},replacement.id)).events.length,0);
  await assert.rejects(run('receive',{type:'RECEIPT',lines:[hp('old-0')]}),/등록된 SN/);
  await run('receive',{type:'RECEIPT',lines:[line(1)]});
  await assert.rejects(page('events',{offset:100}),/새로고침/);
  assert.equal((await run('snapshot')).summary.applied,104);
});
