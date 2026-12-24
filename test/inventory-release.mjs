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
    INSPECTION_OWNER_OAUTH:JSON.stringify({client_id:'fixture',client_secret:'fixture',refresh_token:'fixture'}),
    INSPECTION_PDF_FOLDER_ID:'fixture_folder',INSPECTION_PUBLICATION_ENABLED:'true',
    INSPECTION_SEPARATE_RESULTS:'true',INSPECTION_SHEET_ROW_ONLY:'true',
    TOKEN_SECRET:randomUUID()+randomUUID(),INVENTORY_SHARED_KEY:randomUUID()+randomUUID()
  };
  kv.set(['user_email',fixtureUser.email],fixtureUser);
  kv.set(notificationKey('mapping',uid),{engineer:client.name});
  const hospital={id:'fixture',key:'fixture',name:'test location',sn:'TEST-A'};
  const request={id:'task',hospitalId:hospital.id,hospitalName:hospital.name,hospitalKey:hospital.key,sn:hospital.sn,revision:1,status:'접수',engineer:client.name};
  const past={...request,id:'past',status:'완료'};
  const entry={id:'history',requestId:past.id,kind:'result',source:{recordId:'past-install',sn:hospital.sn,part:'핸드피스',hpIn:'OUT-01',uVer:'1.0',date:'2026-01-02',createdAt:'2026-01-02T01:00:00Z'}};
  const store=createWorkStore(kv);
  const combined={...request,id:'combined_task',visitAt:'2026-12-20T09:00',sn:'TEST-A TEST-B TEST-C'};
  const delegated={...combined,id:'assigned_hp_test',sn:'UNIT-ST UNIT-LD'};
  const delegatedParts={...combined,id:'assigned_part_test',sn:'PART-ST PART-LD'};
  const cancelled={...combined,id:'cancelled_task',status:'취소'};
  await store.bridge('seed',{hospitals:[hospital],references:{engineers:[client.name],minimumLevel:1},requests:[request,past,combined,delegated,delegatedParts,cancelled],history:[entry]});
  await store.bridge('activate',{manifest:await store.manifest()});
  let handle,offline=false,loseReply=false,uploads=0;
  const sheets=[],bytes=Buffer.from('%PDF-offline-publication');
  async function mockGoogle(url,opts){
    if(url.includes('/token'))return Response.json({access_token:'fixture-only',expires_in:3600});
    if(url.includes('/generateIds'))return Response.json({ids:['fixture_pdf_'+(uploads+1)]});
    if(url.includes('/upload/drive/'))return Response.json({id:'fixture_pdf_'+(++uploads),parents:['fixture_folder'],
      mimeType:'application/pdf',size:bytes.length,sha256Checksum:createHash('sha256').update(bytes).digest('hex')});
    if(url.startsWith('https://script.google.com/macros/s/')){
      const fields=JSON.parse(opts.body);
      sheets.push(fields.sn);
      assert.equal(fields.sheetMode,'row-only');
      assert.ok(!('inventory' in fields)&&!('inspectionPublication' in fields));
      return Response.json({rowOnly:true,success:true,row:3,recordId:fields.reqId,recordedAt:new Date().toISOString()});
    }
    throw Error('Unexpected fixture request');
  }
  const app=createApplication({
    env:{get:key=>settings[key]},openKv:async()=>kv,serve:fn=>{handle=fn;},cron:()=>{},
    fetch:globalThis.fetch,ownerGoogleNetwork:mockGoogle,createPushSender:()=>async()=>{},
    inventoryService:{fetch:async req=>{
      assert.equal(req.url,'https://cs-inventory.internal/inventory/v1');
      assert.equal(req.redirect,'manual');
      assert.equal(req.method,'POST');
      measurements.calls++;
      if(offline)throw Error('Inventory unreachable');
      const event=loseReply&&(await req.clone().json()).action==='cs.event';
      const response=await worker.fetch(req,{DB:db,INVENTORY_ENABLED:'true',INVENTORY_SHARED_KEY:settings.INVENTORY_SHARED_KEY});
      if(event&&response.ok){loseReply=false;throw Error('Lost response after commit');}
      return response;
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
  const today=new Date(Date.now()+32400000).toISOString().slice(0,10);
  const preview=await post({...query,date:'2099-01-06'});
  assert.equal(preview.asOfDate,today);
  assert.deepEqual(preview.installations,[previous]);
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
  const stockLines=[{id:randomUUID(),variantId:'v-HP-NEW-1.2.2',qty:1,sn:'IN-03'},
    {id:randomUUID(),variantId:'v-FS-NEW',qty:2}];
  await call('receive',{type:'OPENING',opId:randomUUID(),lines:stockLines});
  const transfer=await call('transfer',{opId:randomUUID(),from:'office',to:uid,lines:stockLines});
  await call('accept',{opId:randomUUID(),id:transfer.transfers.find(t=>t.status==='PENDING').id});
  const publish=(sn,deviceSlot,part,extra={})=>{
    const date=combined.visitAt.slice(0,10);
    const fields={date,sn,part,engineer:client.name,gubun:'A/S',hospitalName:combined.hospitalName,detail:'fixture',...extra};
    const operationId='cfi_'+createHash('sha256').update(JSON.stringify([combined.id,date,sn])).digest('hex');
    return action=>post({action:'work_inspection_'+action,requestId:combined.id,operationId,deviceSlot,
      sheetFields:fields,filename:'fixture.pdf',base64:bytes.toString('base64')});
  };
  const hp=publish('TEST-A',0,"Handpiece Ass'y",{hpIn:'IN-03',hpOut:'IN-02',uVer:'1.2.2',wVer:'1.2.2'});
  const fs=publish('TEST-B',1,"Foot-SW Ass'y");
  const skip=publish('TEST-C',2,'내부 세척');
  const events=()=>db.sqlite.prepare('SELECT body FROM inventory_events').all().map(row=>JSON.parse(row.body));
  const originalNow=Date.now;
  let now=originalNow();
  try{
    Date.now=()=>now;
    const before=measurements.calls;
    offline=true;
    const first=await hp('begin');
    assert.ok(first.separateSheet&&!first.sheetDone);
    assert.equal((await hp('accept')).state,'complete');
    assert.equal(measurements.calls,before,'no stock fetch during publication');
    assert.equal(events().length,1);
    offline=false;
    await minute();
    assert.equal(events().length,1,'unconfirmed sheet');
    assert.equal((await call('queue.status')).entries[0].code,'sheet');
    assert.ok((await hp('sheet')).sheetDone);
    now+=61000;
    offline=true;
    await minute();
    offline=false;
    assert.equal(events().length,1,'inventory server unavailable');
    assert.equal((await call('queue.status')).failed,1);
    now+=6000;
    loseReply=true;
    await minute();
    assert.equal(loseReply,false);
    const applied=events().find(e=>e.recordId===first.recordId);
    assert.equal(applied.status,'APPLIED');
    assert.equal(applied.lines[0].sn,'IN-03');
    assert.equal(applied.lines[0].outSn,'IN-02');
    assert.equal(applied.lines[0].variantId,'v-HP-NEW-1.2.2');
    assert.equal(applied.hospitalName,hospital.name);
    now+=6000;
    await minute();
    assert.equal((await hp('accept')).recordId,first.recordId);
    await minute();
    assert.equal(events().length,2);
    assert.equal((await call('queue.status')).waiting,0);
    assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM inventory_returns').get().n,2);
    const second=await fs('begin');
    assert.ok((await fs('sheet')).sheetDone);
    await minute();
    assert.equal(events().length,2,'sheet without issued PDF');
    assert.equal((await fs('accept')).state,'complete');
    await skip('begin');
    await skip('sheet');
    assert.equal((await skip('accept')).state,'complete');
    await Promise.all([minute(),minute()]);
    assert.equal(events().length,3);
    const used=events().find(e=>e.recordId===second.recordId);
    assert.equal(used.status,'APPLIED');
    assert.equal(used.lines[0].qty,1);
    assert.equal(used.lines[0].variantId,'v-FS-NEW');
    assert.equal(used.lines[0].sn,'');
    assert.equal((await call('cs.form')).balances.find(b=>b.locationId===uid&&b.variantId==='v-FS-NEW').qty,1);
    assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM inventory_returns').get().n,2);
    assert.equal(uploads,3);
    assert.deepEqual(sheets,['TEST-A','TEST-B','TEST-C']);
    assert.equal(measurements.outgoing,0);
    console.log('PASS: integrated publication, both receipt orders, outage, lost ACK, reissue, concurrent dispatch, HP return, quantity-only and no-stock selections');
    for(const [slot,role] of ['staff','lead'].entries()){
      const user={email:role+'@example.invalid',name:'writer-'+role,level:1,status:'active'};
      const writerId='g:'+createHash('sha256').update(user.email).digest('base64url');
      await kv.set(['user_email',user.email],user);
      const login=b64(JSON.stringify({n:user.name,u:writerId,l:user.level,e:Math.floor(now/1000)+300,ep:1}));
      const token=login+'.'+b64(await crypto.subtle.sign('HMAC',fixtureKey,enc.encode(login)));
      if(role==='lead')await call('role.save',{opId:randomUUID(),expectedRevision:(await call('cs.form')).revision,id:writerId,role});
      const hpIn='ASSIGNED-'+slot;
      const lines=[{id:randomUUID(),variantId:'v-HP-REPAIR-1.2.2',sn:hpIn,qty:1},
        {id:randomUUID(),variantId:'v-FS-NEW',qty:1}];
      await call('receive',{type:'RECEIPT',opId:randomUUID(),lines});
      const move=await call('transfer',{opId:randomUUID(),from:'office',to:uid,lines});
      await call('accept',{opId:randomUUID(),id:move.transfers.find(t=>t.status==='PENDING').id});
      const mine=(await post({action:'inventory_api',inventoryAction:'cs.form',token})).data;
      assert.equal(mine.me.role,role);
      assert.equal(mine.serials.length,0);
      assert.equal(mine.assignedStock,undefined);
      const context={inspectionRequestId:delegated.id,assignedEngineer:delegated.engineer};
      const picker=async(extra={})=>(await post({action:'inventory_api',inventoryAction:'cs.form',token,
        payload:{...context,...extra}})).data;
      const view=await picker({ownerId:'office',engineer:user.name});
      assert.equal(view.assignedStock.engineer,client.name);
      assert.equal(view.assignedStock.same,false);
      assert.equal(view.people.length,1);
      assert.equal(view.people[0].id,writerId);
      assert.equal(view.serials.length,0);
      assert.equal(view.assignedStock.serials.length,1);
      const [chosen]=view.assignedStock.serials;
      assert.equal(chosen.sn,hpIn);
      assert.equal(chosen.version,'1.2.2');
      assert.equal(chosen.name,"Handpiece Ass'y");
      assert.ok(view.balances.every(b=>b.locationId===writerId));
      assert.deepEqual(view.assignedStock.parts.find(p=>p.name==="Handpiece Ass'y"),{name:"Handpiece Ass'y",qty:1});
      assert.deepEqual(view.assignedStock.parts.find(p=>p.name==="Foot-SW Ass'y"),{name:"Foot-SW Ass'y",qty:2});
      assert.deepEqual((await call('cs.form',context)).assignedStock,{engineer:client.name,same:true,parts:[],serials:[]});
      for(const change of [{inspectionRequestId:'missing'},{inspectionRequestId:cancelled.id},{assignedEngineer:user.name}])
        assert.equal((await picker(change)).assignedStock,undefined);
      await post({action:'inventory_api',inventoryAction:'cs.inspection',token,payload:{engineer:client.name}},400);
      const publishForEngineer=async(task,fields)=>{
        const sn=task.sn.split(' ')[slot],date=task.visitAt.slice(0,10);
        const operationId='cfi_'+createHash('sha256').update(JSON.stringify([task.id,date,sn])).digest('hex');
        const sheetFields={date,sn,engineer:task.engineer,gubun:'A/S',hospitalName:hospital.name,
          detail:'fixture',...fields};
        const issue=step=>post({action:'work_inspection_'+step,token,requestId:task.id,operationId,
          deviceSlot:slot,sheetFields,filename:'assigned.pdf',base64:bytes.toString('base64')});
        const started=await issue('begin');
        assert.ok((await issue('sheet')).sheetDone);
        assert.equal((await issue('accept')).state,'complete');
        await minute();await minute();
        const matches=events().filter(e=>e.recordId===started.recordId);
        assert.equal(matches.length,1);
        const [event]=matches;
        assert.equal(event.status,'APPLIED',event.error);
        assert.equal(event.ownerId,uid);
        assert.equal(event.actorId,writerId);
        assert.equal(event.lines.length,1);
        assert.equal(event.lines[0].qty,1);
        return event.lines[0];
      };
      const hp=await publishForEngineer(delegated,{part:chosen.name,hpIn:chosen.sn,uVer:chosen.version});
      assert.equal(hp.sn,hpIn);
      assert.equal(hp.inVersion,'1.2.2');
      assert.ok(!(await call('cs.form')).serials.some(unit=>unit.sn===hpIn));
      const quantity=async()=>(await call('cs.form')).balances.find(b=>b.locationId===uid&&b.variantId==='v-FS-NEW').qty;
      const before=await quantity();
      const part=await publishForEngineer(delegatedParts,{part:"Foot-SW Ass'y"});
      assert.equal(part.variantId,'v-FS-NEW');
      assert.equal(part.sn,'');
      assert.equal(await quantity(),before-1);
      const after=(await picker()).assignedStock;
      assert.equal(after.serials.length,0);
      const updated=after.parts;
      assert.equal(updated.find(p=>p.name==="Foot-SW Ass'y").qty,before-1);
      assert.ok(!updated.some(p=>p.name==="Handpiece Ass'y"));
      assert.equal(measurements.outgoing,0);
      console.log('PASS: '+role+' published HP and quantity-only exchanges for the assigned engineer without manual approval');
    }
  }finally{Date.now=originalNow;}
}finally{db.close();}
