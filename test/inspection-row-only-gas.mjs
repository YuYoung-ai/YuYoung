import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const gas=readFileSync(new URL('../handover_gas.gs',import.meta.url),'utf8');
const block=(start,end)=>gas.slice(gas.indexOf(start),gas.indexOf(end,gas.indexOf(start)));
const headers=['NO','처리일','병원명','CS 담당자','점검/AS','대분류','유형','교체품','교체비용','내용','HP_SN(IN)',
  'Ver','HP_SN(OUT)','Ver','ERP회수처리','노즐 재사용','장비SN','NS 충진 여부','NS 충진량','젯 분사 판단',
  '장비 S/N 사진','장비 구분','UI Ver','HP Ver','노즐 제조일자','A/S 결과','비고','유형 코드','로그인 사용자','기록 ID',
  'PDF 링크','PDF 정보','원본 저장 정보'];
const map=Object.fromEntries(headers.map((label,i)=>[label,i+1]));
map.__VER_IN=12;map.__VER_OUT=14;
const rows=new Map(),properties=new Map();
let writes=0,queries=0,failFlush=false,locked=false,maximum=50;
const sheet={
  getMaxRows:()=>maximum,
  insertRowsAfter(start,count){assert.equal(start,maximum);maximum+=count;},
  getRange(row,start,height,width){
    assert.ok(row<=maximum);
    assert.equal(start,2);
    assert.equal(height,1);
    assert.equal(width,29);
    return {
      getValues:()=>{queries++;return [(rows.get(row)||Array(width).fill('')).slice()];},
      getFormulas:()=>[Array.from({length:width},(_,i)=>i===13?'=FALSE()':'')],
      setValues(values){assert.equal(locked,true);writes++;rows.set(row,values[0]);},
    };
  },
};
const lock={
  tryLock(){assert.equal(locked,false);locked=true;return true;},
  releaseLock(){assert.equal(locked,true);locked=false;},
};
const context=vm.createContext({
  CONFIG:{SHEET_NAME:'현장 처리 현황(handover)'},REC_ID_COLS:['기록 ID'],REQ_TTL_MS:86400000,
  sheet_:()=>sheet,findHeader_:()=>({map,row:2}),colBy_:(_,names)=>names.map(name=>map[name]).find(Boolean),
  reqKey_:id=>'hvreq_'+id,lastDataRow_:()=>Math.max(2,...rows.keys()),
  syncRevOf_:value=>createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties.get(k),setProperty:(k,v)=>properties.set(k,v)})},
  SpreadsheetApp:{flush(){if(failFlush)throw Error('response lost after write');}},
});
vm.runInContext(block('var HANDOVER_FIELD_COLS =','/* ── 멱등성 저장소')+
  block('function hvWritePublicationRow_','/* ================= GET: 조회'),context);
const input={reqId:'first-record',publicationStartedAt:Date.now(),sheetMode:'row-only',date:'2026-12-08',
  hosp:'합성 병원',fse:'테스트',gubun:'점검',sn:'TEST-1',detail:'=수식이 아닌 기록',part:'',nozzleReuse:'X'};
const write=p=>context.hvWritePublicationRow_(p,'테스트',lock);
const saved=write(input);
assert.equal(saved.rowOnly,true);
assert.equal(saved.row,3);
assert.equal(rows.get(3)[8],"'=수식이 아닌 기록");
assert.equal(rows.get(3)[13],'=FALSE()');
assert.equal(write(input).row,3);
assert.equal(writes,1);
assert.equal(queries,1);
assert.equal(write({...input,detail:'changed'}).code,'SHEET_WRITE_CONFLICT');

const pending={...input,reqId:'interrupted-record'};
failFlush=true;
assert.throws(()=>write(pending),/response lost/);
failFlush=false;
assert.equal(write(pending).row,4);
assert.equal(writes,2);
assert.equal(rows.size,2);
const movedBoundary={...input,reqId:'reserved-row-beyond-grid'};
const fingerprint=createHash('sha256').update(JSON.stringify(movedBoundary)).digest('hex');
maximum=50;
properties.set('hvreq_'+movedBoundary.reqId,JSON.stringify({ts:Date.now(),row:54,fingerprint}));
assert.equal(write(movedBoundary).row,54);
assert.equal(maximum,54);
console.log('PASS: one Handover row write, no PDF columns, existing formula preserved, no sheet read for a saved receipt, no duplicate after interrupted acknowledgement');
