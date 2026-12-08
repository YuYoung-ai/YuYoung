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
const app='function createApplication(runtime) {';
replace(app,parts.join('\n')+'\n'+app);
const route='    if (action.startsWith("sales_")) return salesForward(action, p, clientIp);';
replace(route,`    if (["work_inspection_publication_config","work_inspection_publish","work_inspection_private_pdf"].includes(action)) {
      return ownerRoutes(action,p);
    }
`+route);
replace('  async function runtimeStore(kv) {',`  const ownerRoutes=createInspectionOwnerRoutes({env:n=>Deno.env.get(n),verify:verifyToken,getKv,getStore:runtimeStore,network:runtime.ownerGoogleNetwork});
  async function runtimeStore(kv) {`);
replace('  const application = createApplication({ env:', '  const application = createApplication({ ownerGoogleNetwork: network, env:');
replace(oldRelease,createHash('sha256').update(code).digest('hex'));
await writeFile(output,code);
