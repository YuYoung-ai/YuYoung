import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ownerStockChoices} from '../js/baz-work-inventory.mjs';
import {initialCatalog} from '../cloudflare/cs-inventory/src/catalog.mjs';
import {execute} from '../cloudflare/cs-inventory/src/service.mjs';
import {localDB} from '../cloudflare/cs-inventory/test/store.mjs';

const new1='v-HP-NEW-1.2.1',new2='v-HP-NEW-1.2.2',repair='v-HP-REPAIR-1.2.2',foot='v-FS-NEW';
const line=(variantId,sn='',qty=1)=>({variantId,sn,qty});

test('접수 담당자 수량 비교는 담당자 보유 HP만 별도 목록에 제공하고 다른 사용자·사무실 재고는 제외한다',async t=>{
  const db=localDB();
  t.after(()=>db.close());
  const accounts=[{id:'admin',name:'Admin',admin:true},{id:'a',name:'A'},{id:'b',name:'B',engineer:'담당 B'}];
  const call=(action,payload={},actorId='admin',internal=false)=>execute(db,{action,payload,accounts,actorId,internal});
  const compare=(engineer,actorId='a')=>call('cs.inspection',{engineer},actorId,true);
  for(const [locationId,lines] of [
    ['a',[line(new1,'MINE'),line(foot,'',3)]],
    ['b',[line(new1,'B-1'),line(repair,'B-2'),line(foot,'',8),line('v-FS-REPAIR','',2)]],
    ['office',[line(new2,'OFFICE'),line(foot,'',12)]]
  ]){
    const {revision}=await call('snapshot');
    await call('opening.batch',{expectedRevision:revision,opId:crypto.randomUUID(),locationId,
      reference:'fixture-'+locationId,reason:'fixture',lines});
  }
  await assert.rejects(call('cs.inspection',{engineer:'담당 B'},'a'),/호출 경로/);
  assert.equal((await call('cs.form',{inspectionEngineer:'담당 B'},'a')).assignedStock,undefined);
  for(const actor of ['a','admin']){
    const data=await compare('담당 B',actor);
    assert.deepEqual(data.serials.map(s=>s.sn),actor==='a'?['MINE']:[]);
    assert.deepEqual(data.people.map(p=>p.id),[actor]);
    assert.ok(data.balances.every(b=>b.locationId===actor));
    const {parts,serials,engineer,same}=data.assignedStock;
    assert.equal(engineer,'담당 B');
    assert.equal(same,false);
    assert.deepEqual(parts,[{name:"Handpiece Ass'y",qty:2},{name:"Foot-SW Ass'y",qty:8},{name:"Foot-SW Ass'y (Repair)",qty:2}]);
    assert.deepEqual(serials.map(s=>[s.sn,s.version]).sort(),[['B-1','1.2.1'],['B-2','1.2.2']]);
    assert.ok(serials.every(unit=>!unit.locationId&&!unit.lastDocumentId));
  }
  assert.deepEqual((await compare('A')).assignedStock,{engineer:'A',same:true,parts:[],serials:[]});
  assert.equal((await compare('B')).assignedStock,undefined);
  accounts.push({id:'c',name:'담당 B'});
  assert.equal((await compare('담당 B')).assignedStock,undefined);
});

test('only active CS parts and available units at the selected location can be picked',()=>{
  const catalog=initialCatalog();
  const balances=[new1,new2,repair,foot].map(variantId=>({locationId:'a',variantId,qty:1}));
  const data={...catalog,balances,serials:[
    {...line(new1,'A-111'),locationId:'a',status:'AVAILABLE'},
    {...line(new2,'A-222'),locationId:'a',status:'INSTALLED'},
    {...line(new2,'B-333'),locationId:'b',status:'AVAILABLE'},
    {...line(repair,'A-444'),locationId:'a',status:'RETURN_PENDING'}
  ]};
  const first=ownerStockChoices(data,'a');
  assert.deepEqual([...first.byVariant.keys()],[new1,foot]);
  assert.equal(first.byVariant.get(foot).variant.id,foot);
  assert.equal(ownerStockChoices(data,'b').groups.size,0);
  balances[0].qty=0;
  assert.deepEqual([...ownerStockChoices(data,'a').byVariant.keys()],[foot]);
  balances[0].qty=1;
  data.items.find(i=>i.id==='item-FS').csEnabled=false;
  data.variants.find(v=>v.id===new1).active=false;
  assert.equal(ownerStockChoices(data,'a').groups.size,0);
});

test('CS form resolves each serial to its own SKU, posts it once and removes it from subsequent choices',async t=>{
  const db=localDB();
  t.after(()=>db.close());
  const accounts=[{id:'admin',name:'Admin',admin:true},{id:'a',name:'A'},{id:'b',name:'B'}];
  const call=(action,payload={},actorId='admin')=>execute(db,{action,payload,accounts,actorId,internal:action==='cs.event'});
  for(const [locationId,lines] of [
    ['a',[line(new1,'A-111'),line(new2,'A-222'),line(repair,'A-333'),line(foot,'',2)]],
    ['b',[line(new2,'B-444')]],
    ['office',[line(new2,'OFF-555')]]
  ]){
    const {revision}=await call('snapshot');
    await call('opening.batch',{expectedRevision:revision,opId:crypto.randomUUID(),locationId,
      reference:'TEST-'+locationId,reason:'fixture',lines});
  }
  const form=await call('cs.form'),choices=ownerStockChoices(form,'a');
  const group=choices.byVariant.get(new1);
  assert.equal(group,choices.byVariant.get(new2));
  assert.notEqual(group,choices.byVariant.get(repair));
  assert.equal(group.qty,2);
  assert.deepEqual([...group.bySn.keys()].sort(),['A-111','A-222']);
  assert.equal(group.bySn.get('A-111').version,'1.2.1');
  assert.equal(group.bySn.get('A-222').version,'1.2.2');
  assert.equal(choices.byVariant.get(foot).qty,2);
  assert.equal(ownerStockChoices(form,'b').groups.size,1);
  const scoped=await call('cs.form',{},'b');
  assert.equal(ownerStockChoices(scoped,'a').groups.size,0);
  const picked=group.bySn.get('A-222');
  const payload={recordId:'test-result',requestId:'test-call',revision:1,opId:crypto.randomUUID(),
    hospitalName:'Fixture',actorId:'admin',ownerId:'a',engineer:'A',
    lines:[{id:'unit-1',...line(picked.id,'A-222'),inVersion:picked.version,outSn:'TEST-OUT',outVersion:'1.0'}]};
  await call('cs.event',payload);
  await call('cs.event',payload);
  const next=await call('cs.form',{recordId:payload.recordId});
  const pending=ownerStockChoices(next,'a');
  assert.equal(pending.byVariant.has(new2),false);
  assert.equal(pending.byVariant.get(new1).bySn.size,1);
  assert.equal(next.events[0].applied.lines[0].inVersion,'1.2.2');
  assert.equal(ownerStockChoices(next,'b').byVariant.get(new2).qty,1);
  const {returns}=await call('snapshot');
  assert.equal(returns.length,1);
  assert.equal(returns[0].outVersion,'1.0');
  assert.equal((await call('integrity')).errors,0);
});
