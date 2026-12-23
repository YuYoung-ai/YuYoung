import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localDB} from './store.mjs';
import worker from '../src/worker.mjs';
import {inventoryCall,inventoryOptions,inventoryJobs} from '../../../deno-auth/inventory-gateway.mjs';
import {execute} from '../src/service.mjs';
import {load,commit} from '../src/storage.mjs';

const admin={id:'demo-admin',name:'관리자 예시',admin:true};
const staff={id:'demo-staff',name:'담당자 예시',admin:false};
const accounts=[admin,staff];
const variantId='v-PWR-CBL-NEW';
function setup(t) {
  const db=localDB(); t.after(()=>db.close());
  const env={DB:db,INVENTORY_ENABLED:'true',INVENTORY_SINCE:'2020-01-01T00:00:00Z',
    INVENTORY_SHARED_KEY:crypto.randomUUID(),INVENTORY_WORKER_URL:'https://inventory.invalid/inventory/v1'};
  const call=(action,payload={},actor=admin.id,internal=false)=>
    inventoryCall(k=>env[k],accounts,actor,action,payload,internal,(url,opts)=>worker.fetch(new Request(url,opts),env));
  return {db,env,call};
}
test('disabled routes, no client-to-worker access, trusted identity and explicit CS-only route',async t=>{
  const {env,call}=setup(t);
  assert.equal(inventoryOptions(()=>undefined).inventoryEnabled,false);
  const unsigned=await worker.fetch(new Request(env.INVENTORY_WORKER_URL,{method:'POST',body:'{}'}),env);
  assert.equal(unsigned.status,403);
  assert.equal((await call('snapshot')).body.data.variants.length,58);
  const receipt={opId:crypto.randomUUID(),type:'OPENING',lines:[{variantId,qty:5}]};
  assert.equal((await call('receive',{...receipt,actorId:admin.id,internal:true},staff.id)).status,400);
  assert.equal((await call('cs.event',receipt)).status,400);
  assert.equal((await call('cs.installed',{candidates:[],internal:true})).status,400);
  assert.equal((await call('cs.installed',{candidates:[]},'inactive',true)).status,400);
  assert.deepEqual((await call('cs.installed',{candidates:[]},staff.id,true)).body.data,[]);
  assert.equal((await call('receive',receipt)).body.data.balances[0].qty,5);
  assert.equal((await call('receive',receipt)).body.data.balances[0].qty,5);
  env.INVENTORY_ENABLED='false';
  await assert.rejects(call('snapshot'),/비활성/);
});

test('CS redelivery, partial application, fix the shortage, line retry and actual reversal',async t=>{
  const {call}=setup(t);
  async function run(action,p={},actor=admin.id) {
    const res=await call(action,{opId:crypto.randomUUID(),...p},actor);
    assert.equal(res.status,200,res.body.error);
    return res.body.data;
  }
  async function pay(lines) {
    await run('receive',{type:'RECEIPT',lines});
    const t=await run('transfer',{from:'office',to:staff.id,lines});
    await run('accept',{id:t.transfers.at(-1).id},staff.id);
  }
  const lines=[{id:'first',variantId,qty:1},{id:'second',variantId:'v-MAIN-NEW',qty:2}];
  await pay([lines[0]]);
  const event={recordId:'demo-record',requestId:'demo-request',actorId:staff.id,ownerId:staff.id,engineer:staff.name,
    revision:1,opId:crypto.randomUUID(),lines};
  for (let i=0;i<2;i++) assert.equal((await call('cs.event',event,'',true)).body.data.accepted,true);
  const pending=(await run('snapshot')).events[0];
  assert.equal(pending.appliedCount,1);
  const original=pending.lines[0].documentId;
  await pay([lines[1]]);
  const complete=await run('retryEvent',{id:pending.id});
  assert.equal(complete.events[0].appliedCount,2);
  assert.equal(complete.events[0].lines[0].documentId,original);
  assert.equal(complete.movements.filter(x=>x.type==='USE').length,2);
  assert.equal(complete.alerts[0].status,'RESOLVED');
  const corrected={id:pending.id,ownerId:staff.id,reason:'현장 확인',expectedRevision:complete.revision};
  await assert.rejects(run('resolveEvent',{...corrected,lines:[{...lines[0],id:'another',qty:20}]}),/정정 실패/);
  const after=await run('resolveEvent',{...corrected,lines:[lines[0]]});
  assert.equal(after.movements.filter(x=>x.type==='REVERSAL').length,1);
  assert.equal(after.balances.find(x=>x.variantId===variantId && x.locationId===staff.id).qty,0);
  const notices = [];
  await inventoryJobs({async *list(){},async get(){return {value:null};}},(a,p)=>call(a,p,'',true),async e=>{notices.push(e);return true;});
  assert.ok(notices.every(e=>e.kind==='inventory' && e.audience==='uid'));
});

test('stale commits roll back the whole batch and movement history is append only',async t=>{
  const {db}=setup(t);
  const snapshot=await load(db,'');
  await execute(db,{accounts,actorId:admin.id,action:'receive',
    payload:{type:'OPENING',opId:crypto.randomUUID(),lines:[{variantId,qty:1}]}});
  await assert.rejects(commit(db,snapshot,'conflicting','synthetic',new Date().toISOString()),/INVENTORY_CONFLICT/);
  const after=await load(db,'conflicting');
  assert.equal(after.fingerprint,undefined);
  assert.equal(after.state.balances[0].qty,1);
  assert.throws(()=>db.sqlite.exec("UPDATE inventory_movements SET body=body"),/APPEND_ONLY/);
});
test('transit, receipt, installation, repair and SN replacement retain traceable ownership',async t=>{
  const {db}=setup(t);
  const run=(action,payload,actorId=admin.id)=>execute(db,{accounts,actorId,action,payload:{opId:crypto.randomUUID(),...payload}});
  const hp={variantId:'v-HP-REPAIR-1.2.2',sn:'sample-001',qty:1};
  await run('receive',{type:'OPENING',lines:[hp]});
  const given=await run('transfer',{from:'office',to:staff.id,lines:[hp]});
  await run('accept',{id:given.transfers[0].id},staff.id);
  const installed=await run('use',{recordId:'sample-visit',ownerId:staff.id,lines:[{...hp,outSn:'sample-002',outVersion:'1.2.1'}]});
  const id=installed.returns[0].id;
  for (const status of ['RECEIVED','REPAIRING']) await run('returnStep',{id,status});
  const back=await run('returnStep',{id,status:'AVAILABLE',sn:'sample-003',variantId:hp.variantId,reason:'SN 교체 확인'});
  assert.deepEqual(back.serials.map(s=>s.status),['INSTALLED','REPLACED','AVAILABLE']);
  assert.equal(back.balances.find(x=>x.locationId==='office').qty,1);
  const report=await run('integrity');
  assert.equal(report.errors,0);
  await assert.rejects(run('integrity',{},staff.id),/권한/);
  // Inject a mismatch only in the disposable in-memory DB, to prove detection.
  db.sqlite.exec("UPDATE inventory_balances SET body=json_set(body,'$.qty',3) WHERE json_extract(body,'$.locationId')='office'");
  assert.equal((await run('integrity')).errors,1);
});
test('optional administrator summary runs once after 09:00 KST',async t=>{
  const {db}=setup(t);
  await execute(db,{accounts,actorId:admin.id,action:'settings.save',payload:{
    opId:crypto.randomUUID(),returnDays:5,reminderDays:2,dailySummary:true,expectedRevision:0}});
  const tick=at=>execute(db,{accounts,internal:true,action:'tick'},at);
  assert.equal((await tick('2026-02-01T23:59:00Z')).notifications.length,0);
  const {notifications}=await tick('2026-02-02T00:00:00Z');
  assert.equal(notifications.length,1);
  assert.equal(notifications[0].recipientId,admin.id);
  assert.equal((await tick('2026-02-02T02:00:00Z')).notifications.length,1);
});
