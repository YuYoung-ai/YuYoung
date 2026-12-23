// Exercise just the CS card workflow with a local fake API and picker.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync(new URL('../js/baz-work-manager.js',import.meta.url),'utf8');
const start=src.indexOf('  async function editStockResult(');
const end=src.indexOf('  async function refreshPdfReviews(',start);
assert.ok(start>0&&end>start);
const snippet=src.slice(start,end).replaceAll("import('./baz-work-inventory.mjs')","loadPicker()");
function fixture(){
  const request={id:'fixture-1',status:'접수'};
  const seen={opened:0,chosen:0,confirmations:0,submitted:0,stock:null,notices:[]};
  const ctx={state:{detail:{request},requests:[request]},role:{admin:false},busy:false,pending:null,bulkWorking:false,
    detailLoading:false,detailError:null,notificationOpening:false,syncing:false,localNow:()=> '2026-01-01T09:30',
    hasPendingDevices:()=>false,inventoryOn:()=>true,notify:x=>seen.notices.push(x),
    window:{confirm:()=>{seen.confirmations++;return true;}},
    navigateFromInspectionCard:()=>seen.opened++,openDetail:async()=>{},
    api:{get:async action=>{assert.equal(action,'work_document_status');return {success:true,request,records:[]};}},
    write:async()=>{seen.submitted++;return {success:true};},
    loadPicker:async()=>({chooseRegistration:async()=>{seen.chosen++;return 'direct';},editInventory:async arg=>{seen.stock=arg;}})
  };
  return {ctx,seen,open:runInNewContext(snippet+'\nopenDocumentFlow',ctx)};
}
{
  const {ctx,seen,open}=fixture();
  ctx.loadPicker=async()=>{throw Error('offline');};
  await open('fixture-1');
  assert.equal(seen.opened,1);
  assert.equal(seen.confirmations,1);
  assert.equal(ctx.notificationOpening,false);
  ctx.window.confirm=()=>false;
  await open('fixture-1');
  assert.equal(seen.opened,1);
  assert.equal(ctx.notificationOpening,false);
  ctx.inventoryOn=()=>false;
  await open('fixture-1');
  assert.equal(seen.opened,2);
}
{
  const {ctx,seen,open}=fixture();
  await Promise.all([open('fixture-1'),open('fixture-1')]);
  assert.equal(seen.chosen,1);
  assert.equal(seen.opened,0);
  ctx.pending={action:'unrelated'};
  assert.equal((await seen.stock.save({})).success,false);
  assert.equal(seen.submitted,0);
  ctx.pending=null;
  assert.equal((await seen.stock.save({})).success,true);
  assert.equal(seen.submitted,1);
  ctx.write=async()=>null;
  assert.equal((await seen.stock.save({})).success,false);
  ctx.openDetail=async()=>{throw Error('detail unavailable');};
  await open('fixture-1');
  assert.equal(seen.confirmations,0);
  assert.equal(seen.opened,0);
}
console.log('PASS CS result entry fallback, cancel, disabled inventory, rapid repeat, conflicting write and direct error');
