// Build from the verified active Cloudflare entrypoint. All untouched lines
// stay byte-for-byte identical. Never replace a production build with main.ts.
import { createHash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';

const digest=s=>createHash('sha256').update(s).digest('hex');
export const baselineSha='330a6b8335369d72eee6ad810567a3dd3b70f28d9e791bf3eaa1d85318325829';
const source=async name=>(await readFile(new URL(name,import.meta.url),'utf8')).replaceAll('\r\n','\n');
function section(src,open,end){
  const start=src.indexOf(open),stop=src.indexOf(end,start+open.length);
  if(start===-1||stop===-1||src.indexOf(open,start+1)!==-1)throw Error('Ambiguous section '+open);
  return src.slice(start,stop).trimEnd();
}
const strip=s=>stripTypeScriptTypes(s).trimEnd();
function block(s){
  const prefix='async function excerpt(){\n';
  return strip(prefix+s+'\n}').slice(prefix.length,-2);
}

export async function buildInventoryWorker(baseline){
  if(digest(baseline)!==baselineSha)throw Error('Unknown production build. Recheck integration points before proceeding.');
  const lines=baseline.split('\n');
  const patch=(n,needle,next)=>{
    const line=lines[n-1];
    if(!needle||!line||line.split(needle).length!==2)throw Error('Unexpected baseline at line '+n);
    lines[n-1]=line.replace(needle,()=>next);
  };
  const before=(n,anchor,addition)=>patch(n,anchor,addition+'\n'+anchor);
  const after=(n,anchor,addition)=>patch(n,anchor,anchor+'\n'+addition);
  const [main,store,notices,outbox,gateway,catalog,parts,publication]=await Promise.all(
    ['main.ts','work-store.ts','work-notifications.ts','inventory-outbox.mjs','inventory-gateway.mjs',
     '../cloudflare/cs-inventory/src/catalog.mjs','../cloudflare/cs-inventory/src/inspection-parts.mjs',
     'work-inspection-publication.mjs'].map(source));
  const local=s=>s.replace(/^export /gm,'').replace(/^import .*;$/gm,'');
  const helpers='inventoryOptions,inventoryJobs,inventoryCall:sendInventory,inventoryControl,inventoryReadMany,queueCommand,recordInventoryJob,recordInventoryHealth,syncCorrection,inventoryDetails,attachInventoryDetails,stageInventory';
  before(5254,'function notificationText(e) {',
    'const {'+helpers+'}=(()=>{\n'+[catalog,parts,outbox,gateway].map(local).join('\n')+'\nreturn {'+helpers.replace('inventoryCall:sendInventory','inventoryCall')+'};\n})();');
  after(5254,'function notificationText(e) {',notices.split('\n').find(l=>l.includes("if(e.kind==='inventory')return {title:")).trim());
  after(5361,'async function currentEvent(e) {',notices.split('\n').find(l=>l.includes("if(e.kind==='inventory')return e.schema")).trim());
  after(6321,'...r ? { request: r, history: h } : {} });',
    '      if(r&&h&&options.inventoryEnabled===true)await stageInventory(kv,tx,options,{...ev,before:c.linked?.value},who,undefined);');

  before(7075,'function createWorkStore(kv, options = {}) {',
    strip(section(store,'function inventoryDevice(','\nconst workKind=')));
  before(7165,'  async function handoverTarget(id2) {',
    strip(section(store,' async function previousInstall(','\n async function handoverTarget(')).replace('v=>live(v)','v=>live3(v)'));
  for(const [n,name] of [[7167,'h'],[7807,'h2'],[8599,'h']]){
    patch(n,name+'.source?.origin !== "flow"','!["flow","cs-direct"].includes('+name+'.source?.origin)');
  }
  patch(7231,'mirrorPending: true','mirrorPending: ev.history?.source?.origin !== "cs-direct" && ev.kind !== "inventory_edit"');
  patch(7250,'.set(key7("outbox", seq), ev)','');
  before(7251,'      if (ev.request.qrIntake',
    '      if(response2.mirrorPending)tx=tx.set(key7("outbox",seq),ev);');
  after(7260,'if (checks.length) tx = tx.check(...checks);',
    '      if(options.inventoryEnabled===true)await stageInventory(kv,tx,options,ev,who,p.action==="work_result_save"?p.inventory:undefined);');
  before(7435,'  async function result(p, who, automatic = false, sheetProof = null) {',
    strip(section(store,' async function directResult(','\n async function result(')));
  for(const [n,v] of [[7447,'h2'],[8176,'h']]){
    patch(n,v+'.kind === "result"',v+'.kind === "result" && '+v+'.source?.origin !== "cs-direct"');
  }
  patch(7555,'detail(p, reference)','detail(p, reference, who)');
  after(7559,'for await (const x of his) hs.push(x.value);',
    '    if(options.inventoryEnabled===true)await attachInventoryDetails(kv,hs,who);');
  before(7932,'      switch (p.action) {',
    '      if((p.inventory!==undefined||p.directResult!==undefined||p.inventoryOnly)&&(options.inventoryEnabled!==true||p.action!=="work_result_save"||!who.uid))throw new Error("재고 연동을 사용할 수 없습니다.");');
  after(7981,'return await detail(p, reference);','        case "work_inventory_previous":return await previousInstall(p,who);');
  patch(7981,'detail(p, reference)','detail(p, reference, who)');
  patch(7993,'detail({ id: saved.request.id })','detail({ id: saved.request.id }, reference, who)');
  patch(8010,'await result(p, who)','p.directResult||p.inventoryOnly?await directResult(p,who):await result(p, who)');
  after(8011,'if (!saved.success) return saved;',block(section(store,'     if(p.directResult||p.inventoryOnly){','\n     try{await reconcilePdfAttachments')));
  patch(8020,'detail({ id: p.requestId })','detail({ id: p.requestId }, reference, who)');

  // Keep the existing QR and hospital catalog decorators. The shared store
  // must receive the authenticated uid on every call, never capture one user.
  patch(11532,'{ qrStorage:__hcQr,','{ ...extra.inventory, qrStorage:__hcQr,');
  before(12769,'    const publisher = createInspectionPublication(kv, {',
    section(publication,'function inspectionActor(job,input){','\n// Authentication and request parsing'));
  patch(12774,'{ ...input.actor, name: job.actorName }','inspectionActor(job,input)');
  patch(13590,'new Set([','new Set(["work_inventory_previous", ');
  after(13652,'fetch: fetch2,',[
    '      inventory:{...inventoryOptions(inventoryEnv),async installedUnits(candidates,uid){',
    '        const accounts=await inventoryDirectory(kv);',
    '        const result=await inventoryCall(inventoryEnv,accounts,uid,"cs.installed",{candidates},true);',
    '        if(!result.body?.success)throw new Error("장착 이력 확인에 실패했습니다.");',
    '        return result.body.data;',
    '      }},'
  ].join('\n'));
  before(13845,'        const body = await store.handle(',
    '        const inventoryFlags=inventoryOptions(inventoryEnv);\n'+
    block(section(main,'      if (p.inventory || p.inventoryOnly || p.directResult) {','\n      const body=await store.handle(')));
  before(13846,'        if(checkedByStore',block(section(main,'      if(inventoryFlags.inventoryEnabled&&verified.uid){','\n      if(body.success&&')));
  before(13860,'    if(__hcRoutes.read &&',main.split('\n').find(l=>l.includes("if(action==='work_inventory_previous'||p.inventory")).trim());
  const directory=strip(section(main,'async function inventoryDirectory(','\nasync function handleAction('));
  before(14021,'  async function handleAction(',[
    '  const inventoryEnv=n=>n==="INVENTORY_WORKER_URL"?"https://cs-inventory.internal/inventory/v1":Deno.env.get(n);',
    '  const inventoryCall=(get,accounts,uid,action,payload,internal=false)=>sendInventory(get,accounts,uid,action,payload,internal,',
    // Workerd requires a separate compatibility flag for redirect: "error".
    // Request manual redirects only on this private binding, then reject 3xx.
    '    (url,init)=>runtime.inventoryService.fetch(new Request(url.href,{...init,redirect:"manual"})));',
    directory
  ].join('\n'));
  after(14021,'async function handleAction(action, p, clientIp, origin = "", backgroundCtx) {',
    block(section(main,"  if(action==='inventory_api'){","\n  if(action.startsWith('notification_'))")));
  patch(14417,'if (action.startsWith("hospital_")','if (action === "inventory_api" || action.startsWith("hospital_")');
  patch(14893,'createApplication({ ownerGoogleNetwork:', 'createApplication({ inventoryService: env.CS_INVENTORY, ownerGoogleNetwork:');

  // Only the one-minute scheduled branch is registered in this release.
  // Use the existing authenticated self binding to isolate the job budget.
  before(14435,'    if (phase === "inspectionPublication")',[
    '    if(phase==="csInventory"){',
    '      if(!inventoryOptions(inventoryEnv).inventoryEnabled||!WORK_API_ENABLED)return;',
    '      const db=await getKv();if(!db)return;',
    '      try{const result=await runInventoryJobs(db);await recordInventoryJob(db,true);return result.notices>0;}',
    '      catch{await recordInventoryJob(db,false).catch(()=>{});throw Error("inventory_delivery_pending");}',
    '    }'
  ].join('\n'));
  patch(15147,'if (!(phase === "customerQr"','if (!(phase==="csInventory" && env.INVENTORY_ENABLED==="true" && env.CS_INVENTORY) && !(phase === "customerQr"');
  after(15156,'const processed = await a.background(phase);',
    '        if(phase==="csInventory"&&processed===true)ctx.waitUntil(kickNotificationBurst(env).catch(()=>{}));');
  after(15210,'ctx.waitUntil(app(env).background("purgeCleanup"));',[
    '      if(env.CUTOVER_STATE==="live"&&env.INVENTORY_ENABLED==="true"&&env.CS_INVENTORY&&env.SELF&&env.INTERNAL_DISPATCH_KEY){',
    '        ctx.waitUntil((async()=>{',
    '          const reply=await env.SELF.fetch(new Request("https://internal.invalid/__internal/phase",{method:"POST",',
    '            headers:{"X-Internal-Key":env.INTERNAL_DISPATCH_KEY,"Content-Type":"application/json"},body:JSON.stringify({phase:"csInventory"})}));',
    '          if(!reply.ok)throw Error("inventory_phase");',
    '        })().catch(()=>console.warn("inventory_phase_delayed")));',
    '      }'
  ].join('\n'));

  const release=lines[14996].match(/"[a-f0-9]{64}"/)?.[0];
  if(!release)throw Error('Missing release marker');
  patch(14997,release,JSON.stringify(digest(lines.join('\n'))));
  return lines.join('\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [from,to]=process.argv.slice(2);
  if(!from||!to)throw Error('Provide active entrypoint and new output file outside the repository');
  const candidate=await buildInventoryWorker(await readFile(from,'utf8'));
  await writeFile(to,candidate,{flag:'wx'});
  console.log('Verified inventory candidate',digest(candidate));
}
