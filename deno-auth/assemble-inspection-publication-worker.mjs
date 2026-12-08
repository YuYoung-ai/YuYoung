import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const [input,output]=process.argv.slice(2);
if(!input||!output||input===output)throw Error('Expected distinct production baseline and output');
let code=(await readFile(input,'utf8')).replaceAll('\r\n','\n');
const oldRelease='a0568a9154554900663fa247211832567b154a72a04b36afaf8973416ff4a12d';
function replace(a,b){if(code.split(a).length!==2)throw Error('Unexpected Worker baseline: '+a);code=code.replace(a,()=>b);}
const modules=[
 ['inspection-publication','createInspectionPublication,handoverArchiveRecordPrefix'],
 ['inspection-service-store','createInspectionServiceStore'],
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
replace('var phases = ["indexes",','var phases = ["inspectionPublication","purgeCleanup","indexes",');
replace('    if (phase === "indexes") return indexes.prepare(1);',
  '    if (phase === "purgeCleanup") return drainPurgeCleanup();\n    if (phase === "indexes") return indexes.prepare(1);');
replace('    for (const table of ["operation", "change", "outbox"]) for await (const e of kv.list({ prefix: key7(table) })) {',
  '    for (const table of ["operation", "change", "outbox"]) for (const e of await kv.purgeRelated(key7(table),r.id)) {');
const purgeCleanupStart='    if (output.success) try {\n      await cleanupPurge(output.request);\n    } catch {\n      output.cleanupPending = true;\n    }\n    return output;\n  }\n  __name(purge, "purge");';
replace(purgeCleanupStart,`    return output;
  }
  __name(purge, "purge");
  async function drainPurgeCleanup(){
    for (const r of await values(["purgeCleanup"], { limit: 2 })) {
      try { await cleanupPurge(r); } catch { console.warn("work_purge_cleanup_pending"); }
    }
  }`);
const getManyMethod='  async getMany(keys) {\n    if (!Array.isArray(keys) || keys.length > 10)';
replace(getManyMethod,`  async purgeRelated(key,requestId) {
    const prefix=keyHex(key);
    const response="(SELECT json_extract(f.value, '$[1]') FROM json_each(kv_entries.value, '$[1]') f WHERE json_extract(f.value, '$[0]')='response')";
    const container=key[1]==="operation"?response:"kv_entries.value";
    const sql="SELECT key_json,value,version FROM kv_entries WHERE k>? AND k<? AND (expires IS NULL OR expires>?) "+
      "AND EXISTS (SELECT 1 FROM json_each("+container+", '$[1]') r, "+
      "json_each(CASE WHEN json_type(r.value, '$[1][1]')='array' THEN json_extract(r.value, '$[1][1]') ELSE '[]' END) f "+
      "WHERE json_extract(r.value, '$[0]')='request' AND json_extract(f.value, '$[0]')='id' AND json_extract(f.value, '$[1][1]')=?) ORDER BY k";
    const {results}=await this.db.prepare(sql).bind(prefix,prefixEnd(prefix),this.now(),requestId).all();
    return results.map(r=>({key:unpack(r.key_json),value:unpack(r.value),versionstamp:r.version}));
  }
`+getManyMethod);
const app='function createApplication(runtime) {';
const wake='      const customerPush = result.headers.get(customerPushHeader);';
replace(wake,`      if(result.ok && result.headers.get('X-Inspection-Accepted')==='1' && ctx?.waitUntil)
        ctx.waitUntil(runInspectionBackground(env).catch(()=>console.warn('inspection_publication_deferred')));
`+wake);
replace('var live_worker_default = {',`async function runInspectionBackground(env) {
  if (env.CUTOVER_STATE === "live" && await app(env).background("inspectionPublication")) await kickNotificationBurst(env);
}
var live_worker_default = {`);
replace('  scheduled(_event, env, ctx) {\n    ctx.waitUntil(dispatchCycle(env));',`  scheduled(event, env, ctx) {
    if(event.cron==="*/1 * * * *"){
      ctx.waitUntil(runInspectionBackground(env));
      if(env.CUTOVER_STATE==="live")ctx.waitUntil(app(env).background("purgeCleanup"));
    }else ctx.waitUntil(dispatchCycle(env));`);
replace('cached.value?.schema === 3 && cached.value?.revision','cached.value?.schema === 4 && cached.value?.revision');
replace('schema: 3, requestId: id2, revision: r.value.revision, attachment:', 'schema: 4, requestId: id2, revision: r.value.revision, attachment:');
replace('historyId: h.id, attachment: { kind: a.kind, url: a.url,','historyId: h.id, attachment: { sourceRecordId:h.sourceRecordId,access:a.access,uploadId:a.uploadId,kind: a.kind, url: a.url,');
replace('const records = (await history(r.id)).filter((h2) => h2.kind === "result"','const entries = await history(r.id); const attached = new Set(entries.filter(h=>!h.deletedAt && h.kind==="comment" && h.attachment?.kind==="inspection_pdf").map(h=>h.sourceRecordId));\n      const records = entries.filter((h2) => !h2.deletedAt && h2.kind === "result"');
replace('hasPdf: !!h2.source.pdf','hasPdf: attached.has(h2.source.recordId)');
replace('  async function notificationSources(requestId) {',`  const localInspectionResults=createInspectionServiceStore({get,request,mutate,bodyHash,workKind,historicalLinkDate});
  async function notificationSources(requestId) {`);
replace('    linkSheetInspection,','    linkSheetInspection,\n    ...localInspectionResults,');
replace('      const incoming = copy(s);',`      if(s.recordId.startsWith(handoverArchiveRecordPrefix)&&(await kv.get(['inspection-sheet-only',s.recordId])).value)continue;
      const incoming = copy(s);`);
replace('        const previousName = index.value?.hospitalName',`        if(linkedHistory?.value?.source?.origin==="inspection")break;
        const previousName = index.value?.hospitalName`);
replace('old.value.source?.origin !== "flow" && old.value.source?.version !== src.value.version','!["flow","inspection"].includes(old.value.source?.origin) && old.value.source?.version !== src.value.version');
replace('const pointer = await get("sourceIndex", recordId), source = (await get("source", pointer.value?.hospitalName || h.source.hospitalName, recordId)).value;',
  'const pointer = await get("sourceIndex", recordId), source = h.source.origin==="inspection" ? h.source : (await get("source", pointer.value?.hospitalName || h.source.hospitalName, recordId)).value;');
replace('      return { success: true, request: r, source: { ...(await get("source", doc.context.hospitalName, recordId)).value || doc.context, recordId, pdf: pdf2 },',
  `      const linked=owner.entry.value?.requestId===r.id?await get("history",r.id,owner.entry.value.historyId):null;
      const current=linked?.value?.source?.origin==="inspection"?linked.value.source:null;
      return { success: true, request: r, source: { ...current || (await get("source", doc.context.hospitalName, recordId)).value || doc.context, recordId, pdf: pdf2 },`);
replace('  function eligible(e, a, d, ignoreCurejetPreference = false) {',
  '  function eligible(e, a, d, ignoreCurejetPreference = false) {\n    if(e.audience==="uid")return e.recipientUid===a.uid;');
replace('function notificationText(e) {',`function notificationText(e) {
  if(e.kind==="sheet_saved"||e.kind==="sheet_failed")
    return {title:e.kind==="sheet_saved"?"Handover 시트 기록 완료":"Handover 시트 기록 확인 필요",
      body:String(e.hospitalName+" · "+e.visitAt).slice(0,280)};`);
replace(app,parts.join('\n')+'\n'+app);
const route='    if (action.startsWith("sales_")) return salesForward(action, p, clientIp);';
replace(route,`    if (["work_inspection_publication_config","work_inspection_begin","work_inspection_sheet","work_inspection_publish","work_inspection_accept","work_inspection_progress","work_inspection_advance","work_inspection_private_pdf","work_inspection_result_edit"].includes(action)) {
      return ownerRoutes(action,p);
    }
`+route);
replace('  async function runtimeStore(kv) {',`  const ownerRoutes=createInspectionOwnerRoutes({env:n=>Deno.env.get(n),verify:verifyToken,getKv,getStore:runtimeStore,network:runtime.ownerGoogleNetwork,accounts:notificationAccounts,readPublicationSheet:readInspectionSource,appendNotification,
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
