import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createWorkStore} from '../deno-auth/work-store.ts';

const fixture=await readFile(new URL('./work-kv.mjs',import.meta.url),'utf8');
const Kv=vm.runInNewContext(fixture.slice(fixture.indexOf('class Kv{'),fixture.indexOf('\nconst kv='))+'\nKv;', {structuredClone});
const kv=new Kv();
const requestKey=(...parts)=>['hospitalwork-v2',...parts];
const admin={name:'관리자',level:3};
const hospital={id:'clinic',key:'clinic',name:'검증의원',sn:'TEST',region:'서울'};
const store=createWorkStore(kv);
const other={...hospital,id:'other',key:'other',name:'두 번째 검증의원',sn:'TEST2'};
await store.bridge('seed',{hospitals:[hospital,other],references:{engineers:['검증 담당'],minimumLevel:1}});
await store.bridge('activate',{manifest:await store.manifest()});
const form={hospitalKey:hospital.key,cs:admin.name,engineer:'검증 담당',visitAt:'2026-12-08T10:00',registeredAt:'2026-12-08T09:00',symptom:'검증용',status:'접수'};
const write=(action,fields)=>store.handle({action,operationId:crypto.randomUUID(),...fields},admin);
const a=await write('work_save',{form});
const b=await write('work_save',{form:{...form,hospitalKey:other.key,visitAt:'2026-12-09T10:00'}});
assert.ok(a.success,a.error);
assert.ok(b.success,b.error);
const trash=await write('work_delete',{requestId:a.request.id,baseRevision:a.request.revision});
assert.ok(trash.success);
const id=a.request.id;
let lookups=0;
kv.purgeRelated=async(prefix,id)=>{
  lookups++;
  const entries=[];
  for await(const e of kv.list({prefix})){
    const target=prefix[1]==='operation'?e.value.response?.request:e.value.request;
    if(target?.id===id)entries.push(e);
  }
  return entries;
};
const p={action:'work_purge',operationId:crypto.randomUUID(),requestId:id,baseRevision:trash.request.revision,confirmPermanentDelete:true};
assert.equal((await store.handle({...p,confirmPermanentDelete:false},admin)).success,false);
assert.equal((await store.handle(p,{...admin,level:2})).success,false);
assert.equal((await store.handle({...p,baseRevision:0},admin)).conflict,true);
const result=await store.handle(p,admin);
assert.ok(result.success&&result.request.purgedAt);
assert.equal(lookups,0,'purge responds before historical cleanup');
assert.deepEqual(await store.handle(p,admin),result,'lost ACK can be read back with the same operation');
assert.ok((await kv.get(requestKey('purgeCleanup',id))).value,'cleanup survives a lost response');
assert.ok((await store.handle({action:'work_detail',id},admin)).purged);
await store.drainPurgeCleanup();
assert.equal(lookups,3);
assert.equal((await kv.get(requestKey('purgeCleanup',id))).value,null);
assert.ok((await store.handle({action:'work_detail',id:b.request.id},admin)).success);
for await(const entry of kv.list({prefix:requestKey('outbox')})){
  if(entry.value.request.id===id)assert.ok(entry.value.request.purgedAt&&entry.value.kind==='purge');
}
console.log('PASS: admin-confirmed purge responds before cleanup, replays an ambiguous response, and leaves other requests intact.');
