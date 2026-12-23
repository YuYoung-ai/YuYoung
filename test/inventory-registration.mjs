// The optional stock correction editor must never intercept a new document.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync(new URL('../js/baz-work-manager.js',import.meta.url),'utf8');
assert.doesNotMatch(src,/chooseRegistration|stock-new|기존 통합 작성 열기/);
const start=src.indexOf('  async function editStockResult(');
const end=src.indexOf('  async function refreshPdfReviews(',start);
assert.ok(start>0&&end>start);
const snippet=src.slice(start,end).replaceAll("import('./baz-work-inventory.mjs')","loadPicker()");
function fixture(){
  const request={id:'fixture-1',status:'접수'};
  const seen={opened:[],chosen:0,confirmations:0,submitted:0,stock:null,notices:[]};
  const ctx={state:{detail:{request,history:[{id:'saved'}]},requests:[request]},role:{admin:false},busy:false,pending:null,bulkWorking:false,
    detailLoading:false,detailError:null,notificationOpening:false,syncing:false,localNow:()=> '2026-01-01T09:30',
    hasPendingDevices:()=>false,inventoryOn:()=>true,notify:x=>seen.notices.push(x),
    window:{confirm:()=>{seen.confirmations++;return true;}},
    navigateFromInspectionCard:url=>seen.opened.push(url),openDetail:async()=>{},
    api:{get:async action=>{assert.equal(action,'work_document_status');return {success:true,request,records:[]};}},
    write:async()=>{seen.submitted++;return {success:true};},
    loadPicker:async()=>{seen.chosen++;return {editInventory:async arg=>{seen.stock=arg;}};}
  };
  return {ctx,seen,...runInNewContext(snippet+'\n({open:openDocumentFlow,edit:editStockResult})',ctx)};
}
{
  const {ctx,seen,open}=fixture();
  await Promise.all([open('fixture-1'),open('fixture-1')]);
  const url='handover-inspection.html?request=fixture-1';
  assert.deepEqual(seen.opened,[url]);
  assert.equal(seen.chosen,0);
  assert.equal(seen.confirmations,0);
  assert.equal(ctx.notificationOpening,false);
  ctx.loadPicker=async()=>{throw Error('offline');};
  ctx.inventoryOn=()=>false;
  await open();
  ctx.hasPendingDevices=()=>true;
  await open('fixture-1');
  assert.deepEqual(seen.opened,[url,url,url]);
  ctx.pending={action:'saving'};
  await open('fixture-1');
  assert.equal(seen.opened.length,3);
  ctx.pending=null;
  ctx.hasPendingDevices=()=>false;
  ctx.state.detail.request.status='취소';
  await open('fixture-1');
  assert.equal(seen.opened.length,3);
  assert.equal(ctx.notificationOpening,false);
}
{
  const {ctx,seen,edit}=fixture();
  await edit();
  await edit({id:'missing'});
  const existing=ctx.state.detail.history[0];
  existing.inventory={awaitingPublication:true};
  await edit(existing);
  assert.equal(seen.chosen,0);
  existing.inventory={};
  await edit(existing);
  assert.equal(seen.chosen,1);
  assert.equal(seen.opened.length,0);
  ctx.pending={action:'unrelated'};
  assert.equal((await seen.stock.save({})).success,false);
  assert.equal(seen.submitted,0);
  ctx.pending=null;
  assert.equal((await seen.stock.save({})).success,true);
  assert.equal(seen.submitted,1);
  ctx.write=async()=>null;
  assert.equal((await seen.stock.save({})).success,false);
  ctx.openDetail=async()=>{throw Error('detail unavailable');};
  await edit(existing);
  assert.equal(seen.confirmations,0);
  assert.equal(seen.opened.length,0);
}
console.log('PASS combined form entry, resume, double-click, disabled stock, cancellation and existing corrections');
