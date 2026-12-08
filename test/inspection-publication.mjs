import assert from 'node:assert/strict';
import { createInspectionPublication } from '../deno-auth/inspection-publication.mjs';

const rows = new Map();
const kv = {
  async get(key) {
    const record = rows.get(JSON.stringify(key));
    return { key, value: structuredClone(record?.value), versionstamp: record?.versionstamp ?? null };
  },
  atomic() {
    const checked=[], written=[];
    return {
      check(...entries) { checked.push(...entries); return this; },
      set(key,value) { written.push({key,value}); return this; },
      async commit() {
        if(checked.some(entry=>(rows.get(JSON.stringify(entry.key))?.versionstamp??null)!==entry.versionstamp))return {ok:false};
        for(const {key,value} of written){
          const id=JSON.stringify(key);
          rows.set(id,{value:structuredClone(value),versionstamp:(rows.get(id)?.versionstamp??0)+1});
        }
        return {ok:true};
      },
    };
  },
};
const input = { requestId:'request_fixture', operationId:'operation_fixture', actorId:'staff:fixture', actorName:'fixture',
  inputHash:'1'.repeat(64), pdfHash:'2'.repeat(64), sheetFields:{detail:'합성 현장 기록'}, pdfBytes:new Uint8Array([1,2]) };
const fileId='drive_fixture_file';
const url='https://drive.google.com/file/d/'+fileId+'/view';
const sheetRows = new Map(), files = new Map(), comments = new Map();
let calls = [], loseSheetReply=true, loseUploadReply=true, loseCommentReply=true, holdSheet;
const publisher = createInspectionPublication(kv, {
  async ensureSheetRecord(ids, fields) {
    calls.push('sheet');
    assert.deepEqual(Object.keys(ids).sort(),['actorName','createdAt','inputHash','recordId','requestId','sheetMarkerId']);
    assert.ok(ids.sheetMarkerId>1000000000);
    assert.deepEqual(fields,{detail:'합성 현장 기록'});
    const row={recordId:ids.recordId,sourceVersion:'canonical'};
    if(!sheetRows.has(ids.recordId))sheetRows.set(ids.recordId,row);
    if(holdSheet)await holdSheet;
    if(loseSheetReply){loseSheetReply=false;throw new Error('sheet ACK lost');}
    return sheetRows.get(ids.recordId);
  },
  async linkSource(){calls.push('link-source');},
  async reserveDriveId(){calls.push('reserve-drive');return fileId;},
  async ensureDrivePdf(job,upload){
    calls.push('drive');
    assert.equal(job.fileId,fileId);
    assert.equal(upload.pdfHash,job.pdfHash);
    if(!files.has(fileId))files.set(fileId,{fileId,sha256:job.pdfHash,url});
    if(loseUploadReply){loseUploadReply=false;throw new Error('drive ACK lost');}
    return files.get(fileId);
  },
  async ensureCommentAttachment(job){
    calls.push('comment');
    assert.equal(job.pdf.url,url);
    if(!comments.has(job.recordId))comments.set(job.recordId,{requestId:job.requestId,recordId:job.recordId,fileId,sha256:job.pdfHash});
    if(loseCommentReply){loseCommentReply=false;throw new Error('comment ACK lost');}
    return comments.get(job.recordId);
  },
});

await assert.rejects(publisher.run(input),/sheet ACK lost/);
const [recordId]=sheetRows.keys();
assert.equal(files.size,0);
await assert.rejects(publisher.run(input),/drive ACK lost/);
assert.equal(sheetRows.size,1);
await assert.rejects(publisher.run(input),/comment ACK lost/);
assert.equal(files.size,1);
const complete=await publisher.run(input);
assert.equal(complete.recordId,recordId);
assert.equal(complete.state,'complete');
assert.equal(comments.size,1);
assert.deepEqual(calls,['sheet','sheet','link-source','reserve-drive','drive','drive','comment','comment']);
calls=[];
assert.deepEqual(await publisher.run(input),complete);
assert.deepEqual(calls,[],'completed jobs never call external systems again');
await assert.rejects(publisher.run({...input,pdfHash:'3'.repeat(64)}),{code:'PUBLICATION_CHANGED'});
await assert.rejects(publisher.run({...input,actorId:'another-staff'}),{code:'PUBLICATION_OWNER'});

let release;
holdSheet=new Promise(resolve=>{release=resolve;});
const other={...input,operationId:'operation_other'};
const inFlight=publisher.run(other);
while(!calls.length)await new Promise(resolve=>setImmediate(resolve));
await assert.rejects(publisher.run(other),{code:'PUBLICATION_BUSY'});
release();
assert.equal((await inFlight).state,'complete');
console.log('PASS: one D1 record ID, no PDF URL in the Sheet write contract, fixed Drive ID and idempotent comment recovery');
