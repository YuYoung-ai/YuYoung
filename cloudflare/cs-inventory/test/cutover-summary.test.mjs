import test from 'node:test';
import assert from 'node:assert/strict';
import {initialCatalog} from '../src/catalog.mjs';
import {cutoverSummary} from './cutover-summary.mjs';

const prepare=rows=>cutoverSummary(initialCatalog(),rows);
const base={sku:'FS-NEW',received:9,issued:7,used:5,held:2,open:2,office:2,linked:4,pending:1};
test('already posted use, matches and pending CS do not debit opening estimates again',()=>{
  const {totals,rows}=prepare([base]);
  assert.equal(totals.remaining,2);
  assert.equal(rows[0].office,2);
  assert.equal(totals.review,1);
  assert.deepEqual(rows[0].problems,['반영 대기','이력 확인']);
});
test('keep repair and new units separate and do not infer serials, versions or owners',()=>{
  const {rows}=prepare(['HP-NEW','HP-REPAIR'].map(sku=>({...base,sku,ownerId:'not-exportable',sn:'private'})));
  assert.equal(rows.length,2);
  for(const r of rows){
    assert.ok(r.problems.includes('버전·SN 확인'));
    assert.ok(!('ownerId' in r||'sn' in r||'version' in r));
  }
});
test('reject invalid, duplicated and unknown summaries and flag empty or inconsistent sources',()=>{
  for(const bad of [{received:-1},{used:1},{issued:1.5},{sku:'unknown'}])
    assert.throws(()=>prepare([{...base,...bad}]));
  assert.throws(()=>prepare([base,base]));
  const {rows}=prepare([{...base,received:0,issued:0,used:0,linked:0},{...base,sku:'FS-REPAIR',open:3}]);
  assert.equal(rows[0].office,null);
  assert.ok(rows[1].problems.includes('집계 확인'));
});
