// End-to-end domain + storage tests. The only DB is the memory adapter in store.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute } from '../src/service.mjs';
import { localDB } from './store.mjs';

const admin = 'test-admin', manager = 'test-manager', lead = 'test-lead', staff = 'test-tech';
const accounts = [admin, manager, lead, staff].map(id => ({id, name: id, admin: id === admin}));
function harness(t) {
  const db = localDB();
  t.after(() => db.close());
  let seq = 0;
  const now = day => new Date(Date.UTC(2020, 0, day ?? 1)).toISOString();
  const read = (actorId = admin) => execute(db, {actorId, accounts, action: 'snapshot'}, now());
  async function run(action, payload = {}, actorId = admin, day = 1) {
    const {revision} = await read(actorId);
    return execute(db, {actorId, accounts, action, payload: {
      opId: 'workflow-' + (++seq), expectedRevision: revision, ...payload
    }}, now(day));
  }
  const scheduled = (action, payload, day) => execute(db, {accounts, internal:true, action, payload}, now(day));
  const tick = async day => (await scheduled('tick',{},day)).notifications;
  const ack = (rows,day) => scheduled('ack',{ids: rows.map(r => r.id)},day);
  return {run, read, tick, ack};
}
const office = 'office';
const amount = (s, v, at = office) => s.balances.find(b => b.variantId === v && b.locationId === at)?.qty ?? 0;
const sku = (s, itemId) => s.variants.find(v => v.itemId === itemId).id;

test('catalog creation, revocation, audit and stale edits use the persisted directory', async t => {
  const {read,run} = harness(t);
  const initial = await read();
  assert.equal(initial.items.length, 42);
  assert.equal(initial.variants.length, 58);
  assert.equal(initial.balances.length, 0);
  const draft = {
    name:'통합 시험용 품목', category:'시험용', code:'TEST-CATALOG',
    variant:{sku:'TEST-CATALOG-V1',condition:'NEW',version:'1'}
  };
  await assert.rejects(run('item.save',draft,manager), /권한/);
  await run('role.save',{id:manager,role:'manager'});
  assert.equal((await read(manager)).me.role, 'manager');
  const created = await run('item.save', draft, manager);
  const item = created.items.find(i => i.code === draft.code);
  const v = sku(created, item.id);
  await run('item.save', {id:item.id, aliases:['테스트 동의어']}, manager);
  await assert.rejects(run('item.save',{id:item.id, active:false, expectedRevision:created.revision},manager), /새로고침/);
  const updated = await run('variant.save',{itemId:item.id,version:'2',condition:'NEW'},manager);
  assert.equal(updated.variants.filter(v => v.itemId === item.id).length,2);
  await run('variant.save',{id:v,active:false},manager);
  await assert.rejects(run('receive',{type:'RECEIPT',lines:[{variantId:v,qty:1}]},manager), /중지/);
  await run('item.save',{id:item.id,active:false},manager);
  const final = await run('role.save',{id:manager,role:'staff'});
  assert.equal(final.items.find(i => i.id === item.id).active,false);
  assert.ok(final.audit.some(event => event.actorId === manager && event.action === 'variant.save'));
  assert.equal((await read(manager)).audit.length,0);
  await assert.rejects(run('item.save',{id:item.id,active:true},manager), /권한/);
});

test('failed multi-line order receipt is atomic, retries idempotent, serial and quantity balances agree', async t => {
  const {run,read} = harness(t);
  const s = await run('role.save',{id:lead,role:'lead'});
  const part = sku(s,'item-PWR-CBL'), hp = sku(s,'item-HP');
  const request = {lines:[{variantId:part,qty:5},{variantId:hp,qty:2}],reason:'통합 시험'};
  const id = (await run('order.create',request,lead)).orders[0].id;
  await assert.rejects(run('order.approve',{id},lead), /권한/);
  await run('order.approve',{id});
  const partial = {
    id,opId:'test-partial-receipt',expectedRevision:(await read()).revision,
    lines:[{variantId:part,qty:2},{variantId:hp,qty:1,sn:'TEST-001'}]
  };
  const received = await run('order.receive',partial);
  const retried = await run('order.receive',partial);
  assert.equal(retried.revision,received.revision);
  assert.equal(retried.orders[0].status,'PARTIAL');
  const finish = sn => ({id,lines:[{variantId:part,qty:3},{variantId:hp,qty:1,sn}]});
  await assert.rejects(run('order.receive',finish('test-001')), /등록된 SN/);
  const unchanged = await read();
  assert.equal(unchanged.revision,received.revision);
  assert.equal(amount(unchanged,part),2);
  assert.equal(unchanged.orders[0].lines[0].received,2);
  assert.equal(unchanged.movements.length,2);
  const result = await run('order.receive',finish('TEST-002'));
  assert.equal(result.orders[0].status,'RECEIVED');
  assert.equal(amount(result,part),5);
  assert.equal(amount(result,hp),2);
  assert.equal(result.serials.filter(x => x.status==='AVAILABLE').length,2);
  assert.deepEqual((await read(staff)).orders,[]);
});

test('stocktake approval rejects stale movement, even after intervening movement ages out of the recent ledger', async t => {
  const {run,read} = harness(t);
  const initial = await read();
  const v = sku(initial,'item-MAIN'), other = sku(initial,'item-FAN');
  const base = {type:'RECEIPT',lines:[{variantId:v,qty:1}]};
  await run('receive',base);
  const candidate = {locationId:office, lines:[{variantId:v,qty:3}], reason:'통합 실사 시험'};
  await assert.rejects(run('stocktake.create',{...candidate,expectedRevision:initial.revision}), /새로고침/);
  const id = (await run('stocktake.create',candidate)).stocktakes.at(-1).id;
  const sent = await run('transfer',{from:office,to:staff,lines:base.lines});
  await run('cancelTransfer',{id:sent.transfers.at(-1).id});
  for (let batch=0; batch<17; batch++) {
    const lines = Array.from({length:60},() => ({variantId:other,qty:1}));
    await run('receive',{type:'RECEIPT',lines});
  }
  assert.equal(amount(await read(),v),1);
  await assert.rejects(run('stocktake.approve',{id}),/다시 실사/);
  await run('stocktake.reject',{id});
  const again = (await run('stocktake.create',candidate)).stocktakes.at(-1);
  const result = await run('stocktake.approve',{id:again.id});
  assert.equal(amount(result,v),3);
  assert.equal(result.movements.at(-1).delta,2);
  await assert.rejects(run('stocktake.approve',{id:again.id}), /이미 처리/);
});

test('a receipt and issue are not double-counted by location policies or transfer acceptance', async t => {
  const {run,read,tick,ack} = harness(t);
  const variantId = sku(await read(),'item-PWR-CBL');
  await run('receive',{type:'OPENING',lines:[{variantId,qty:5}]});
  await run('policy.save',{locationId:office,variantId,safety:3,target:6});
  await run('policy.save',{locationId:staff,variantId,safety:1,target:2});
  const own = await read(staff);
  assert.equal(own.alerts.length,1);
  assert.ok(!('recipientIds' in own.alerts[0]));
  assert.ok(own.policies.every(p => !('recipientIds' in p)));
  await ack(await tick(1),1);
  const sent = await run('transfer',{from:office,to:staff,lines:[{variantId,qty:2}]});
  assert.equal(amount(sent,variantId),3);
  assert.equal(amount(sent,variantId,staff),0);
  const id = sent.transfers[0].id;
  await run('accept',{id},staff);
  await assert.rejects(run('accept',{id},staff),/이미 처리/);
  const accepted = await read();
  assert.equal(amount(accepted,variantId) + amount(accepted,variantId,staff),5);
  assert.deepEqual(accepted.alerts.filter(a=>a.status==='OPEN').map(a=>a.locationId),[office]);
  await run('use',{recordId:'MAN-TEST-001',ownerId:staff,lines:[{variantId,qty:1}]},staff);
  const used = await read();
  assert.equal(amount(used,variantId),3);
  assert.equal(amount(used,variantId,staff),1);
  assert.equal(used.alerts.filter(a=>a.status==='OPEN').length,2);
  assert.equal((await read(staff)).alerts.filter(a=>a.status==='OPEN').length,1);
});

test('stocktake failed serial swap rolls back lost status and all prior line adjustments', async t => {
  const {run,read} = harness(t);
  const start = await read();
  const hp = sku(start,'item-HP'), part = sku(start,'item-EMG');
  const serials = ['TEST-A','TEST-B'].map(sn => ({variantId:hp,qty:1,sn}));
  await run('receive',{type:'OPENING',lines:serials});
  const transfer = await run('transfer',{from:office,to:staff,lines:[serials[1]]});
  await run('accept',{id:transfer.transfers[0].id},staff);
  const lines = [{variantId:part,qty:4},{variantId:hp,qty:1,sns:['TEST-B']}];
  const proposal = await run('stocktake.create',{locationId:office,lines,reason:'통합 시험'});
  await assert.rejects(run('stocktake.approve',{id:proposal.stocktakes[0].id}), /상태/);
  const final = await read();
  assert.equal(amount(final,part),0);
  assert.equal(amount(final,hp),1);
  assert.equal(final.serials.find(x => x.sn === 'TEST-A').status,'AVAILABLE');
  assert.equal(final.stocktakes[0].status,'PENDING');
});

test('policy threshold, durable delivery with ack, reminders, escalation and recovery', async t => {
  const {run,read,tick,ack} = harness(t);
  const variantId = sku(await read(),'item-FAN');
  await run('receive',{type:'OPENING',lines:[{variantId,qty:1}]});
  const policy = {locationId:office,variantId,safety:1,target:3,recipientIds:[admin],reminderDays:2};
  const shortage = await run('policy.save',policy);
  assert.equal(shortage.alerts[0].type,'LOW');
  assert.equal(shortage.alerts[0].recommended,2);
  assert.deepEqual((await read(staff)).alerts,[]);
  const first = await tick(1);
  assert.equal(first.length,1);
  assert.equal(first[0].recipientId,admin);
  assert.deepEqual(await tick(1),first);
  await ack(first,1);
  assert.deepEqual(await tick(2),[]);
  const repeat = await tick(3);
  assert.equal(repeat.length,1);
  assert.notEqual(repeat[0].id,first[0].id);
  await ack(repeat,3);
  const depleted = await run('transfer',{from:office,to:staff,lines:[{variantId,qty:1}]},admin,3);
  assert.equal(depleted.alerts.length,1);
  assert.equal(depleted.alerts[0].type,'EMPTY');
  const escalation = await tick(3);
  assert.equal(escalation.length,1);
  assert.match(escalation[0].title,/소진/);
  await ack(escalation,3);
  await run('receive',{type:'RECEIPT',lines:[{variantId,qty:2}]},admin,3);
  const restored = await tick(3);
  assert.equal(restored.length,1);
  assert.match(restored[0].title,/정상 복귀/);
  assert.equal((await read()).alerts[0].status,'RESOLVED');
  await ack(restored,3);
  assert.deepEqual(await tick(10),[]);
});

test('partial posting isolates a failed SN pair, reports current row counts, and retries only pending rows', async t => {
  const {run,read,tick} = harness(t);
  const first = await read();
  const part = sku(first,'item-PWR-CBL'), hp = sku(first,'item-HP'), fan = sku(first,'item-FAN');
  const load = async lines => {
    await run('receive',{type:'RECEIPT',lines});
    const sent = await run('transfer',{from:office,to:staff,lines});
    await run('accept',{id:sent.transfers.at(-1).id},staff);
  };
  await load([{variantId:part,qty:2},{variantId:hp,qty:1,sn:'TEST-IN'},{variantId:hp,qty:1,sn:'TEST-OUT'}]);
  const lines = [
    {id:'used',variantId:part,qty:1},
    {id:'pending-stock',variantId:fan,qty:2},
    {id:'pending-serial',variantId:hp,qty:1,sn:'TEST-IN',outSn:'TEST-OUT'}
  ];
  // The OUT unit is available, not installed. Its paired IN must remain untouched.
  const partial = await run('use',{recordId:'TEST-3-LINES',ownerId:staff,lines},staff);
  const event = partial.events[0];
  assert.deepEqual(event.lines.map(l => l.state),['APPLIED','PENDING','PENDING']);
  assert.equal(amount(partial,hp,staff),2);
  assert.equal(amount(partial,part,staff),1);
  assert.equal(partial.returns.length,0);
  assert.equal(partial.alerts[0].appliedCount,1);
  assert.equal(partial.alerts[0].pendingCount,2);
  assert.match((await tick(1))[0].message,/1건 반영 · 2건 대기/);
  await load([{variantId:fan,qty:2}]);
  const retry = await run('retryEvent',{id:event.id});
  assert.equal(retry.alerts.length,1);
  assert.match(retry.alerts[0].message,/2건 반영 · 1건 대기/);
  assert.match((await tick(1))[0].message,/2건 반영 · 1건 대기/);
  assert.equal(amount(retry,part,staff),1);
  assert.equal(amount(retry,fan,staff),0);
  assert.equal(retry.events[0].lines[0].documentId,event.lines[0].documentId);
  lines[2].outSn = 'TEST-REMOVED';
  const corrected = await run('resolveEvent',{id:event.id,ownerId:staff,lines,reason:'실물 SN 확인'});
  assert.equal(corrected.events[0].status,'APPLIED');
  assert.equal(corrected.alerts[0].status,'RESOLVED');
  assert.ok((await tick(1)).every(n => !n.message.includes('건 대기')));
  assert.equal(corrected.returns.length,1);
  assert.equal(amount(corrected,hp,staff),1);
  assert.equal(corrected.movements.filter(m=>m.type==='USE').length,3);
  assert.equal(corrected.movements.filter(m=>m.type==='REVERSAL').length,0);
});
