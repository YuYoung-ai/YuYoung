import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {localDB} from '../cloudflare/cs-inventory/test/store.mjs';
import worker from '../cloudflare/cs-inventory/src/worker.mjs';
import {buildInventoryWorker} from '../deno-auth/assemble-inventory-worker.mjs';

// Use only the verified baseline, fake accounts and two in-memory stores.
// This test never contacts a Worker or opens a production database.
if(!process.permission||process.permission.has('net'))throw Error('Use a network-disabled Node permission sandbox.');
const root=new URL('../',import.meta.url);
const from=p=>readFile(new URL(p,root),'utf8').then(s=>s.replaceAll('\r\n','\n'));
const measurements={outgoing:0,calls:0};
globalThis.fetch=async()=>{measurements.outgoing++;throw Error('Outbound networking forbidden');};
const candidate=await buildInventoryWorker(await readFile(process.argv[2],'utf8'));
assert.equal(createHash('sha256').update(candidate).digest('hex'),process.argv[3]);
const built=new vm.SourceTextModule(candidate+'\nexport {createWorkStore,createApplication,inventoryDetails,attachInventoryDetails,notificationText,notificationKey,apps};',{identifier:'local-candidate.mjs'});
await built.link(()=>{throw Error('Unexpected external dependency');});
await built.evaluate({timeout:5000});
const fixture=await from('test/inventory-cs.mjs');
const tests=new vm.SourceTextModule(fixture+'\nexport {Memory};',{identifier:'local-cs.mjs'});
await tests.link(async spec=>{
  if(spec==='../deno-auth/work-store.ts')return built;
  if(!['node:assert/strict','../deno-auth/inventory-outbox.mjs','../cloudflare/cs-inventory/test/store.mjs','../cloudflare/cs-inventory/src/service.mjs','../deno-auth/inventory-gateway.mjs'].includes(spec))throw Error('Test import not allowed');
  const lib=await import(spec);
  return new vm.SyntheticModule(Object.keys(lib),function(){for(const key of Object.keys(lib))this.setExport(key,lib[key]);});
});
await tests.evaluate();
const {Memory}=tests.namespace;
const {createWorkStore,createApplication,inventoryDetails,attachInventoryDetails,notificationText,notificationKey}=built.namespace;
const kv=new Memory();
let reads=0;
kv.getMany=async keys=>{assert.ok(keys.length<=10);reads++;return Promise.all(keys.map(k=>kv.get(k)));};
const history=Array.from({length:100},(_,i)=>({kind:'result',source:{recordId:'fixture-'+i}}));
await attachInventoryDetails(kv,history,{level:1,uid:'fixture'});
assert.equal(reads,10);
const unavailable=structuredClone(history);
await attachInventoryDetails({getMany:async()=>{throw Error('offline');}},unavailable,{level:1,uid:'fixture'});
assert.ok(unavailable.every(h=>h.inventory.restricted&&h.inventory.unavailable));
assert.deepEqual(notificationText({kind:'inventory',hospitalName:'fixture',summary:'stock'}),{title:'fixture',body:'stock'});
console.log('PASS: assembled CS release, 100-record batch, safe secondary read failure, alert presentation');

const db=localDB();
try{
  const fixtureUser={email:'fixture@example.invalid',name:'operator',level:3,status:'active'};
  const uid='g:'+createHash('sha256').update(fixtureUser.email).digest('base64url');
  const client={name:'operator',uid,level:3};
  const settings={
    GOOGLE_CLIENT_ID:'test-only',WORK_API_ENABLED:'true',WORK_GAS_URL:'https://script.google.com/macros/s/TEST_OFFLINE/exec',
    ALLOWED_ORIGINS:'https://test.invalid',INVENTORY_ENABLED:'true',INVENTORY_SINCE:'2026-01-01T00:00:00.000Z',
    TOKEN_SECRET:randomUUID()+randomUUID(),INVENTORY_SHARED_KEY:randomUUID()+randomUUID()
  };
  kv.set(['user_email',fixtureUser.email],fixtureUser);
  kv.set(notificationKey('mapping',uid),{engineer:client.name});
  const hospital={id:'fixture',key:'fixture',name:'test location',sn:'TEST-A'};
  const request={id:'task',hospitalId:hospital.id,hospitalName:hospital.name,hospitalKey:hospital.key,sn:hospital.sn,revision:1,status:'접수',engineer:client.name};
  const past={...request,id:'past',status:'완료'};
  const entry={id:'history',requestId:past.id,kind:'result',source:{recordId:'past-install',sn:hospital.sn,part:'핸드피스',hpIn:'OUT-01',uVer:'1.0',date:'2026-01-02',createdAt:'2026-01-02T01:00:00Z'}};
  const store=createWorkStore(kv);
  await store.bridge('seed',{hospitals:[hospital],references:{engineers:[client.name],minimumLevel:1},requests:[request,past],history:[entry]});
  await store.bridge('activate',{manifest:await store.manifest()});
  let handle;
  const app=createApplication({
    env:{get:key=>settings[key]},openKv:async()=>kv,serve:fn=>{handle=fn;},cron:()=>{},
    fetch:globalThis.fetch,ownerGoogleNetwork:globalThis.fetch,createPushSender:()=>async()=>{},
    inventoryService:{fetch:async req=>{
      assert.equal(req.url,'https://cs-inventory.internal/inventory/v1');
      assert.equal(req.redirect,'manual');
      assert.equal(req.method,'POST');
      measurements.calls++;
      return worker.fetch(req,{DB:db,INVENTORY_ENABLED:'true',INVENTORY_SHARED_KEY:settings.INVENTORY_SHARED_KEY});
    }}
  });
  const b64=s=>Buffer.from(s).toString('base64url');
  const data=b64(JSON.stringify({n:client.name,u:uid,l:client.level,e:Math.floor(Date.now()/1000)+300,ep:1}));
  const enc=new TextEncoder();
  const fixtureKey=await crypto.subtle.importKey('raw',enc.encode(settings.TOKEN_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const fixtureToken=data+'.'+b64(await crypto.subtle.sign('HMAC',fixtureKey,enc.encode(data)));
  const post=async(body,expect=200)=>{
    const result=await handle(new Request('https://offline.invalid/',{
      method:'POST',headers:{'Content-Type':'application/json','Origin':'https://test.invalid'},
      body:JSON.stringify({token:fixtureToken,...body})
    }),{remoteAddr:{hostname:'127.0.0.1'}});
    const json=await result.json();
    assert.equal(result.status,expect,json.error);
    if(expect===200)assert.equal(json.success,true,json.error);
    return json;
  };
  const call=async(inventoryAction,payload={})=>(await post({action:'inventory_api',inventoryAction,payload})).data;
  await post({action:'inventory_api',inventoryAction:'snapshot',token:'invalid'},401);
  assert.equal(measurements.calls,0);
  const initial=await call('cs.form');
  assert.equal(initial.me.id,uid);
  const line={id:randomUUID(),variantId:'v-HP-REPAIR-1.2.2',qty:1,sn:'IN-02'};
  await call('receive',{type:'OPENING',opId:randomUUID(),lines:[line]});
  const moved=await call('transfer',{opId:randomUUID(),from:'office',to:uid,lines:[line]});
  await call('accept',{opId:randomUUID(),id:moved.transfers[0].id});
  const query={action:'work_inventory_previous',requestId:'task',baseRevision:1,date:'2026-01-06',deviceSn:hospital.sn};
  const previous=(await post(query)).installations[0];
  assert.equal(previous.sn,'OUT-01');
  const command={action:'work_result_save',requestId:'task',baseRevision:1,operationId:randomUUID(),
    directResult:{date:query.date,deviceSn:hospital.sn,engineer:client.name,detail:'fixture',result:'done'},
    inventory:{ownerId:uid,baseRevision:0,lines:[{...line,inVersion:'1.2.2',outSn:previous.sn,outVersion:previous.version}]}};
  const saved=await post(command);
  assert.equal(saved.mirrorPending,false);
  assert.equal(saved.history.source.recordId,(await post(command)).history.source.recordId);
  const pending=[],other=[],ctx={waitUntil:p=>pending.push(p)};
  const env={...settings,INTERNAL_DISPATCH_KEY:randomUUID(),CUTOVER_STATE:'live',WRITE_GENERATION:'1',CS_INVENTORY:{},
    DB:{prepare:sql=>{assert.ok(sql.includes('FROM kv_control'));return {first:async()=>({enabled:1,generation:1})};}},
    SELF:{fetch:req=>built.namespace.default.fetch(req,env,ctx)}};
  built.namespace.apps.set(env,{background:async phase=>{
    if(phase==='csInventory')return app.background(phase);
    other.push(phase);
  }});
  const minute=async()=>{
    built.namespace.default.scheduled({cron:'*/1 * * * *'},env,ctx);
    while(pending.length)await Promise.all(pending.splice(0));
  };
  const unsigned=await env.SELF.fetch(new Request('https://internal.invalid/__internal/phase',{method:'POST',body:JSON.stringify({phase:'csInventory'})}));
  assert.equal(unsigned.status,404);
  await minute();await minute();
  assert.deepEqual(other,['inspectionPublication','purgeCleanup','inspectionPublication','purgeCleanup']);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM inventory_returns').get().n,1);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM inventory_serials WHERE json_extract(body,'$.status')='INSTALLED'").get().n,1);
  const next=(await post({...query,baseRevision:saved.request.revision})).installations[0];
  assert.equal(next.sn,'IN-02');
  assert.equal(next.version,'1.2.2');
  const health=await call('queue.health');
  assert.ok(health.metrics.delivery.total===1&&health.metrics.delivery.failed===0);
  assert.ok(health.metrics.jobs.total===2&&health.metrics.jobs.failed===0);
  assert.equal(measurements.outgoing,0);
  console.log('PASS: production handler to private Worker, gated login, form, SN OUT, duplicate submit, debit, return, next installed version, zero external calls');
}finally{db.close();}
