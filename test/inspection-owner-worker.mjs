import assert from 'node:assert/strict';
import {createInspectionOwnerRoutes} from '../deno-auth/inspection-owner-worker.mjs';
const pdf=new TextEncoder().encode('%PDF-fixture'),expected=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pdf)),b=>b.toString(16).padStart(2,'0')).join('');
let visible=true,deleted=false,google=0,fileBytes=pdf;
const route=createInspectionOwnerRoutes({
 env:k=>k==='INSPECTION_OWNER_OAUTH'?JSON.stringify({client_id:'test',client_secret:'fixture',refresh_token:'fixture'}):'',
 verify:async t=>({ok:t==='fixture',uid:'u',name:'fixture',level:1}),getKv:async()=>({}),
 getStore:async()=>({async checkAccess(){if(!visible)throw Error();},async handle(p){
   return {success:true,request:{id:'request_fixture'},commentAttached:true,commentDeleted:deleted,sourceLinked:true,
     source:{pdf:{fileId:'file_fixture',bytes:pdf.length,sha256:expected}}};
 }}),
 network:async(url,init)=>{google++;if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'test-only',expires_in:3600});
  assert.equal(url,'https://www.googleapis.com/drive/v3/files/file_fixture?alt=media');
  assert.equal(init.headers.get('Authorization'),'Bearer test-only');return new Response(fileBytes);}
});
const p={requestId:'request_fixture',recordId:'record_fixture',token:'fixture',fileId:'untrusted_ignored'};
const read=p=>route('work_inspection_private_pdf',p);
assert.equal((await read({...p,token:''})).status,401);
visible=false;assert.equal((await read(p)).status,403);visible=true;
deleted=true;assert.equal((await read(p)).status,404);deleted=false;
assert.equal((await read({...p,requestId:'other_fixture'})).status,404);
assert.equal(google,0);
const result=await read(p);
assert.equal(result.headers.get('Cache-Control'),'private, no-store');
assert.deepEqual(new Uint8Array(await result.arrayBuffer()),pdf);
fileBytes=new Uint8Array(pdf.length);
assert.equal((await read(p)).status,503);
assert.equal((await route('work_inspection_publish',p)).status,503);
console.log('PASS: private PDF request authorization, exact file lookup, digest and credential gates');
