import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initialCatalog, excludedParts, lookupLegacy, replacementText } from '../src/catalog.mjs';
import { context } from '../src/ledger.mjs';
import { operate, evaluateAlerts } from '../src/operations.mjs';

const manager = {id:'manager-id', name:'재고 관리자', role:'manager'};
const staff = {id:'user-id', name:'담당자', role:'staff'};
const admin = {id:'admin-id', name:'시스템 관리자', role:'admin'};
const lead = {id:'lead-id', name:'팀장', role:'lead'};
function setup() {
  let seq = 0;
  const s = {
    ...initialCatalog(), people:[manager, staff, admin, lead], roles:[], orders:[], settings:[], notifications:[],
    stocktakes:[], policies:[], alerts:[], events:[], returns:[], transfers:[], serials:[], balances:[], movements:[]
  };
  const at = (day = 1, actor = manager) => context(s, actor, new Date(Date.UTC(2020,0,day)).toISOString(), () => 't' + (++seq));
  const run = (action, payload, actor) => assert.equal(operate(at(1, actor), action, payload), true);
  const hp = s.variants.find(v => v.itemId === 'item-HP' && v.condition === 'NEW' && v.version === '1.2.2').id;
  const v = s.variants.find(v => v.itemId === 'item-PWR-CBL').id;
  return {s, at, run, hp, v};
}

test('all stock variants use exact CS part options, preserving condition and version without repeated labels',()=>{
  const raw=readFileSync(new URL('../../../js/baz-handover-parts.js',import.meta.url),'utf8');
  const options=JSON.parse(raw.match(/const baseParts\s*=\s*(\[[\s\S]*?\]);/)[1]);
  const {items,variants}=initialCatalog();
  const labels=variants.map(v=>replacementText(items.find(i=>i.id===v.itemId),v));
  for(const label of labels)assert.ok(options.includes(label.name),label.name);
  for(const name of options.filter(n=>!excludedParts.includes(n))){
    assert.ok(labels.some(l=>l.name===name)||items.some(i=>i.aliases.includes(name)),name);
    assert.ok(lookupLegacy(items,variants,name).length>0,name);
  }
  const display=sku=>labels[variants.findIndex(v=>v.sku===sku)].full;
  assert.equal(display('FS-REPAIR'),"Foot-SW Ass'y (Repair)");
  assert.equal(display('HP-NEW-1.2.2'),"Handpiece Ass'y · 신품 · 1.2.2");
  assert.equal(display('PISTON-NEW-1.1'),'Piston (V 1.1) · 신품');
  const hp=variants.find(v=>v.itemId==='item-HP');
  assert.equal(replacementText({id:hp.itemId,name:'예시 수정명'},hp).name,'예시 수정명');
});

test('legacy labels: separate ambiguous versions, exact synonyms, no artificial quantities', () => {
  const {s} = setup();
  const lookup = (...args) => lookupLegacy(s.items,s.variants,...args);
  assert.equal(s.variants.filter(v => v.itemId !== 'item-HP').length, 46);
  assert.equal(new Set(s.variants.map(v => v.id)).size, s.variants.length);
  assert.equal(lookup("Handpiece Ass'y").length, 12);
  assert.equal(lookup('핸드피스', 'REPAIR', '1.2.2').length, 1);
  assert.equal(lookup("Foot-SW Ass'y (Repair)")[0].condition, 'REPAIR');
  assert.equal(lookup("Foot-SW Ass'y")[0].condition, 'NEW');
  assert.equal(lookup("HP-Cradle Ass'y(거치대)")[0].id, lookup('Cradle (거치대)')[0].id);
  assert.notEqual(lookup('Plunger (V 1.2.1)')[0].id, lookup('Plunger(1.2.1)')[0].id);
  for (const l of [...excludedParts, 'UNKNOWN']) assert.deepEqual(lookup(l), []);
  assert.deepEqual(s.balances, []);
  s.items[0].aliases.push('가상');
  assert.ok(!initialCatalog().items[0].aliases.includes('가상'));
});

test('manager maintains catalog, permissions depend on system admin, existing products retain identities', () => {
  const {s,run,at,v} = setup();
  const item = {name:'예시', code:'EX', variant:{condition:'STANDARD'}, aliases:['다른 표기']};
  assert.throws(() => run('item.save',item,staff), /권한/);
  run('item.save',item);
  const code = s.variants.at(-1).sku;
  assert.equal(code, 'EX-STANDARD');
  assert.throws(() => run('item.save',{name:'다른표기',code:'Y'}), /동의어/);
  assert.throws(() => run('item.save',{name:'재체결',code:'Z'}), /제외/);
  assert.throws(() => run('variant.save',{id:s.variants.at(-1).id,version:'1.0'}), /세부 품목/);
  at().receive([{variantId:v,qty:2}],'OPENING','');
  assert.throws(() => run('item.save',{id:'item-PWR-CBL',active:false}), /보유 수량/);
  assert.throws(() => run('role.save',{id:staff.id,role:'manager'}), /시스템 관리자/);
  assert.throws(() => run('role.save',{id:staff.id,role:'admin'},admin), /권한 종류/);
  assert.throws(() => run('role.save',{id:admin.id,role:'staff'},admin), /시스템 관리자/);
  run('role.save',{id:staff.id,role:'manager'},admin);
  assert.equal(s.roles[0].role,'manager');
  assert.equal(s.roles[0].id,staff.id);
  run('settings.save',{returnDays:7, reminderDays:2});
  assert.equal(s.settings[0].reminderDays,2);
  assert.equal(operate(at(),'unrelated',{}), false);
});

test('order approval, split receipts and completed order cannot be reused', () => {
  const {s,run,v,hp} = setup();
  const create = {lines:[{variantId:v,qty:4},{variantId:hp,qty:2}]};
  assert.throws(() => run('order.create',create,staff), /권한/);
  run('order.create',create,lead);
  const {id} = s.orders[0];
  const pending = {id,lines:[{variantId:v,qty:2}]};
  assert.throws(() => run('order.receive',pending), /입고 가능한/);
  assert.throws(() => run('order.approve',{id},lead), /권한/);
  run('order.approve',{id});
  run('order.receive',pending);
  assert.equal(s.orders[0].status,'PARTIAL');
  assert.throws(() => run('order.receive',{id,lines:[{variantId:v,qty:3}]}), /남은 수량/);
  run('order.receive',{id,lines:[...pending.lines,{variantId:hp,qty:1,sn:'A'},{variantId:hp,qty:1,sn:'B'}]});
  assert.equal(s.orders[0].status,'RECEIVED');
  assert.equal(s.balances[0].qty,4);
  assert.equal(s.serials.length,2);
  assert.throws(() => run('order.receive',pending), /입고 가능한/);
  assert.throws(() => run('order.cancel',{id}), /이미 처리/);
});

test('shortage threshold, escalation, reminder, partial inbound, recovery and fresh episode', () => {
  const {s,run,at,v} = setup();
  const policy = {locationId:'office',variantId:v,safety:5,target:10,recipientIds:[manager.id],reminderDays:2};
  const adjust = qty => at().adjust('office',v,qty,'','시험');
  const notified = () => s.notifications.filter(n => n.alertId === s.alerts[0].id).length;
  adjust(6);
  run('policy.save',policy);
  evaluateAlerts(at());
  assert.equal(s.alerts.length,0);
  adjust(-1);
  evaluateAlerts(at());
  const shortage = s.alerts[0];
  assert.equal(shortage.type,'LOW');
  assert.equal(notified(),1);
  run('order.create',{lines:[{variantId:v,qty:3}]});
  const {id} = s.orders[0];
  run('order.approve',{id});
  evaluateAlerts(at());
  assert.equal(shortage.recommended,2);
  adjust(-5);
  evaluateAlerts(at());
  evaluateAlerts(at(2));
  assert.equal(shortage.type,'EMPTY');
  assert.equal(notified(),2);
  evaluateAlerts(at(3));
  assert.equal(notified(),3);
  run('order.receive',{id,lines:[{variantId:v,qty:1}]});
  evaluateAlerts(at(3));
  assert.equal(shortage.type,'LOW');
  assert.equal(shortage.recommended,7);
  assert.equal(notified(),3);
  adjust(5);
  evaluateAlerts(at(3));
  assert.equal(shortage.status,'RESOLVED');
  assert.equal(notified(),4);
  run('policy.save',{...policy,safety:7});
  evaluateAlerts(at(3));
  assert.equal(s.alerts.length,2);
  assert.equal(s.alerts[1].status,'OPEN');
  run('policy.save',{...policy,enabled:false});
  evaluateAlerts(at(3));
  assert.equal(s.alerts[1].status,'RESOLVED');
});

test('staff and global policies are independent; open returns and reviews have separate lifetimes', () => {
  const {s,run,at,v} = setup();
  at().adjust('office',v,6,'','시험');
  for (const locationId of [staff.id,'total']) {
    run('policy.save',{locationId,variantId:v,safety:5,target:15});
  }
  s.returns.push({id:'return', ownerId:staff.id, status:'RETURN_PENDING', dueAt:at(2).now, variantId:v});
  s.events.push({id:'review', ownerId:staff.id, status:'REVIEW'});
  evaluateAlerts(at());
  assert.equal(s.alerts.length,2);
  assert.equal(s.notifications.filter(n => n.recipientId === staff.id).length,2);
  evaluateAlerts(at(2));
  assert.equal(s.alerts.at(-1).type,'OVERDUE');
  s.events[0].status = 'APPLIED';
  s.returns[0].status = 'RECEIVED';
  evaluateAlerts(at(2));
  assert.equal(s.alerts.filter(a => a.status === 'OPEN').length,1);
});

test('missing recipient reroutes to current managers and does not repeat on each tick', () => {
  const {s,run,at,v} = setup();
  run('policy.save',{variantId:v,locationId:'office',safety:0,target:8,recipientIds:[lead.id]});
  evaluateAlerts(at());
  assert.deepEqual(s.notifications.map(n => n.recipientId),[lead.id]);
  s.people = s.people.filter(x => x.id !== lead.id);
  evaluateAlerts(at());
  evaluateAlerts(at());
  assert.deepEqual(s.notifications.map(n => n.recipientId),[lead.id,manager.id,admin.id]);
  assert.equal(s.alerts.length,1);
  assert.equal(s.alerts[0].type,'EMPTY');
  assert.equal(s.alerts[0].recommended,8);
});

test('partial order cancellation keeps already received stock and releases incoming balance', () => {
  const {s,run,at,v} = setup();
  run('policy.save',{variantId:v,locationId:'office',safety:3,target:12});
  run('order.create',{lines:[{variantId:v,qty:6}]});
  const {id} = s.orders[0];
  run('order.approve',{id});
  run('order.receive',{id,lines:[{variantId:v,qty:1}]});
  evaluateAlerts(at());
  assert.equal(s.alerts[0].incoming,5);
  run('order.cancel',{id});
  evaluateAlerts(at());
  assert.equal(s.alerts[0].incoming,0);
  assert.equal(s.alerts[0].recommended,11);
  assert.equal(s.balances[0].qty,1);
  assert.equal(s.orders[0].lines[0].received,1);
  assert.equal(s.orders[0].approvedBy, manager.id);
});

test('stocktake refuses stale count even when quantity returned to the same amount', () => {
  const {s,run,at,v} = setup();
  const payload = {locationId:'office',lines:[{variantId:v,qty:2}],reason:'실사 차이 확인'};
  assert.throws(() => run('stocktake.create',payload,staff), /권한/);
  assert.throws(() => run('stocktake.create',{...payload,reason:''}), /사유/);
  run('stocktake.create',payload);
  const {id} = s.stocktakes[0];
  at().adjust('office',v,1,'','시험');
  at().adjust('office',v,-1,'','시험');
  assert.throws(() => run('stocktake.approve',{id}), /다시 실사/);
  run('stocktake.reject',{id});
  run('stocktake.create',payload);
  run('stocktake.approve',{id:s.stocktakes[1].id});
  assert.equal(s.balances[0].qty,2);
});

test('serial stocktake compares identities, rejects normalized duplicates, and supports empty location', () => {
  const {s,run,at,hp} = setup();
  at().adjust(staff.id,hp,1,'TEST-A','시험');
  const payload = sns => ({locationId:staff.id,lines:[{variantId:hp,qty:sns.length,sns}],reason:'현물 대조'});
  assert.throws(() => run('stocktake.create',payload(['TEST-A','test-Ａ']),staff), /중복/);
  run('stocktake.create',payload(['TEST-B']),staff);
  run('stocktake.approve',{id:s.stocktakes[0].id});
  assert.equal(s.serials[0].status,'LOST');
  assert.equal(s.serials[1].status,'AVAILABLE');
  run('stocktake.create',payload([]),staff);
  run('stocktake.approve',{id:s.stocktakes[1].id});
  assert.equal(s.balances[0].qty,0);
});
