import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const [input,output]=process.argv.slice(2);
if(!input||!output||input===output)throw Error('Expected distinct production baseline and output');
let code=(await readFile(input,'utf8')).replaceAll('\r\n','\n');
const oldRelease='a0568a9154554900663fa247211832567b154a72a04b36afaf8973416ff4a12d';
function replace(a,b){if(code.split(a).length!==2)throw Error('Unexpected Worker baseline: '+a);code=code.replace(a,()=>b);}
const modules=[
 ['inspection-publication','createInspectionPublication'],
 ['inspection-publication-google','createInspectionGoogleWriters,createInspectionDriveWriter,inspectionSourceFields,inspectionSheetFields,inspectionSha256'],
 ['work-inspection-publication','createWorkInspectionPublisher'],
 ['inspection-owner-worker','createInspectionOwnerRoutes'],
];
const parts=[];
for(const [name,exports] of modules){
 const src=(await readFile(new URL('./'+name+'.mjs',import.meta.url),'utf8')).replace(/^import [^\n]+\n/gm,'').replace(/^export /gm,'');
 parts.push('const {'+exports+'}=(()=>{\n'+src+'\nreturn {'+exports+'};\n})();');
}
const reader=await readFile(new URL('./inspection-source-sheets.mjs',import.meta.url),'utf8');
const readerStart=code.indexOf('const sheet =',code.indexOf('const { createInspectionSourceReader,'));
const readerEnd=code.indexOf('return { createInspectionSourceReader,',readerStart);
if(readerStart<0||readerEnd<0)throw Error('Source reader baseline missing');
code=code.slice(0,readerStart)+reader.replace(/^import [^\n]+\n/gm,'').replace(/^export /gm,'')+'\n'+code.slice(readerEnd);
replace('  }, async background(phase) {','  }, async background(phase) {\n    if(phase==="inspectionPublication")return ownerRoutes.drain();');
replace('var phases = ["indexes",','var phases = ["inspectionPublication","indexes",');
const app='function createApplication(runtime) {';
const wake='      const customerPush = result.headers.get(customerPushHeader);';
replace(wake,`      if(result.ok && result.headers.get('X-Inspection-Accepted')==='1' && ctx?.waitUntil)
        ctx.waitUntil(app(env).background('inspectionPublication').catch(()=>console.warn('inspection_publication_deferred')));
`+wake);
replace('cached.value?.schema === 3 && cached.value?.revision','cached.value?.schema === 4 && cached.value?.revision');
replace('schema: 3, requestId: id2, revision: r.value.revision, attachment:', 'schema: 4, requestId: id2, revision: r.value.revision, attachment:');
replace('historyId: h.id, attachment: { kind: a.kind, url: a.url,','historyId: h.id, attachment: { sourceRecordId:h.sourceRecordId,access:a.access,uploadId:a.uploadId,kind: a.kind, url: a.url,');
replace('const records = (await history(r.id)).filter((h2) => h2.kind === "result"','const entries = await history(r.id); const attached = new Set(entries.filter(h=>!h.deletedAt && h.kind==="comment" && h.attachment?.kind==="inspection_pdf").map(h=>h.sourceRecordId));\n      const records = entries.filter((h2) => !h2.deletedAt && h2.kind === "result"');
replace('hasPdf: !!h2.source.pdf','hasPdf: attached.has(h2.source.recordId)');
replace(app,parts.join('\n')+'\n'+app);
const route='    if (action.startsWith("sales_")) return salesForward(action, p, clientIp);';
replace(route,`    if (["work_inspection_publication_config","work_inspection_begin","work_inspection_sheet","work_inspection_publish","work_inspection_accept","work_inspection_progress","work_inspection_advance","work_inspection_private_pdf"].includes(action)) {
      return ownerRoutes(action,p);
    }
`+route);
replace('  async function runtimeStore(kv) {',`  const ownerRoutes=createInspectionOwnerRoutes({env:n=>Deno.env.get(n),verify:verifyToken,getKv,getStore:runtimeStore,network:runtime.ownerGoogleNetwork,accounts:notificationAccounts,readPublicationSheet:readInspectionSource,
    async signPublication(payload,actor){
      const grant={at:Date.now(),actor:actor.name,uid:actor.uid};
      grant.signature=await hmacB64u('handover-publication-v1\\n'+JSON.stringify([grant.at,grant.actor,grant.uid,payload]));
      return grant;
    }});
  async function runtimeStore(kv) {`);
replace('checkedAt:new Date().toISOString(),stageTimings};','checkedAt:new Date().toISOString(),attachedAt:comment.value.createdAt,stageTimings};');
replace('  const application = createApplication({ env:', '  const application = createApplication({ ownerGoogleNetwork: network, env:');
replace(oldRelease,createHash('sha256').update(code).digest('hex'));
await writeFile(output,code);
