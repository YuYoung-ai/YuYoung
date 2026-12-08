import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const pw=process.env.PLAYWRIGHT_CORE?require(process.env.PLAYWRIGHT_CORE):require(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES
  ?path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,'playwright'):'playwright');
const engine=process.env.PLAYWRIGHT_ENGINE||'webkit';
const browser=await pw[engine].launch({headless:true,
  executablePath:engine==='webkit'?process.env.PLAYWRIGHT_WEBKIT:undefined,
  channel:engine==='chromium'?'chrome':undefined});
const root=fileURLToPath(new URL('../../',import.meta.url));
const base='http://localhost:8256';
const request={id:'request_combined_multiple',hospitalName:'합성 병원',sn:'BWA101',engineer:'검증 담당자',
  registeredAt:'2026-11-19T09:00',visitAt:'2026-11-20T12:00',gubun:'점검',revision:1};
const serials=process.env.INSPECTION_SINGLE?['BWA101']:['BWA101','BX102'];
const separate=process.env.INSPECTION_SEPARATE_SHEET==='1';
const jobs=new Map(),uploads=[],legacy=[],sheetStarts=new Set();
const photoNotes=serial=>[serial+'-photo'];
const media={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css'};
try{
  const context=await browser.newContext({...pw.devices['iPhone 13'],serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    const json=(value,headers={})=>route.fulfill({status:200,contentType:'application/json',
      headers:{'access-control-allow-origin':base,...headers},body:JSON.stringify(value)});
    if(url.origin===base){
      if(url.pathname==='/hospital-work.html')return route.fulfill({contentType:media['.html'],body:'<main>CS 서비스 현황</main>'});
      if(url.pathname==='/auth.js')return route.fulfill({contentType:media['.js'],
        body:"window.BazAuth={name:()=> '검증 담당자',token:()=> 'synthetic-token',withToken:u=>u,currentLevel:async()=>3,cachedLevel:()=>3};"});
      const name=path.join(root,decodeURIComponent(url.pathname));
      const file=fs.existsSync(name)&&fs.statSync(name).isFile()&&name;
      return file?route.fulfill({path:file,contentType:media[path.extname(file)]}):route.fulfill({status:404,body:''});
    }
    const p=JSON.parse(req.postData()||'{}');
    if(url.hostname==='script.google.com' && (p.reqId||String(p.action).startsWith('inspection_pdf')))legacy.push(p.action||'sheet');
    if(p.action==='work_inspection_begin'){
      const sn=p.sheetFields.sn;
      const existing=jobs.get(p.operationId);
      const job=existing||{success:true,parallel:true,separateSheet:separate,requestId:request.id,recordId:'fixture_record_'+sn,state:'pending',sheetDone:false};
      jobs.set(p.operationId,job);
      return json(job);
    }
    if(p.action==='work_inspection_sheet'){
      assert.equal(separate,false,'the browser must leave independent Sheet work to the Worker');
      const job=jobs.get(p.operationId);assert.ok(job);
      sheetStarts.add(job.recordId);
      await new Promise(resolve=>setTimeout(resolve,1800));
      job.sheetDone=true;
      return json(job);
    }
    if(p.action==='work_inspection_accept'){
      const sn=p.sheetFields.sn;assert.ok(Buffer.from(p.base64,'base64').toString().includes(sn));
      const job=jobs.get(p.operationId);assert.ok(job);uploads.push(sn);
      if(!separate)assert.ok(sheetStarts.has(job.recordId),'sheet starts before PDF submission');
      Object.assign(job,{state:'complete',pdf:{fileId:'fixture_file_'+sn,url:'https://drive.google.com/file/d/fixture_file_'+sn+'/view'}});
      if(sn===serials[0])return route.abort('failed');
      return json(job);
    }
    if(p.action==='work_inspection_progress'){
      const job=jobs.get(p.operationId);assert.ok(job);
      return json(job);
    }
    if(p.action==='work_inspection_links')return json({success:true,items:[{requestId:request.id,revision:1,schema:4,
      attachment:{sourceRecordId:'fixture_record_'+serials.at(-1)}}]});
    if(p.action==='work_document_status')return json({success:true,request,records:[]});
    if(p.action==='work_detail')return json({success:true,request,history:[]});
    return json({success:true,data:[]});
  });

  const address=base+'/handover-inspection.html?request='+request.id;
  await page.goto(address);
  const form=page.frameLocator('#inspectionForm');
  const frame=()=>page.frames().find(f=>f.url().includes('inspection.html?combined='));
  async function ready(){
    await form.locator('#combinedDevices').waitFor({state:'visible'});
    await frame().evaluate(()=>{
      BazInspectionPdf.libraries=async()=>{};
      BazInspectionPdf.body=async html=>[html];
      BazInspectionPdf.assemble=async([html])=>({blob:new Blob(['%PDF-fixture '+document.getElementById('serialNo').value]),pdf:null,passes:1});
    });
  }
  async function fill(serial){
    await frame().evaluate(({value,notes})=>{
      document.getElementById('serialNo').value=value;
      document.getElementById('actionDetail').value='조치 '+value;
      document.getElementById('combined-hpOut').value=value+'-HP';
      document.getElementById('combined-nozzleReuse').value='O';
      document.getElementById('combined-nsFill').value='O';
      document.getElementById('combined-nsAmt').value='정상';
      document.getElementById('combined-jet').value='가능';
      document.getElementById('pdfFormat').value='simplified';
      state.results[1]='정상';
      state.photos=notes.map((memo,index)=>({slot:index?'fixture-'+index:'sn',memo,
        data:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'}));
    },{value:serial,notes:photoNotes(serial)});
  }
  const panel=form.locator('#combinedDevices');
  const add=panel.getByRole('button',{name:'+ 장비 추가'});
  const publish=form.locator('#generateBtn');
  const device=index=>panel.locator('[data-device-slot="'+index+'"]');
  await ready();
  await form.locator('#inspectDate').fill('2026-11-20');
  await form.locator('#product').selectOption('CUREJET');
  await form.locator('#version').fill('2.1.1 / 2.6');
  await form.locator('#subscription').fill('구독 1');
  for(const [i,sn] of serials.entries()){
    if(i){await add.click();await device(i).and(panel.locator('[aria-pressed="true"]')).waitFor();}
    await fill(sn);
  }
  await publish.click();
  const progress=form.locator('#ownerPublicationStages');
  await progress.waitFor({state:'visible'});
  await progress.getByText('시트 기록',{exact:false}).first().waitFor();
  await progress.getByText('PDF 댓글 첨부',{exact:false}).first().waitFor();
  const labels=await progress.locator('li').evaluateAll(nodes=>nodes.map(node=>({width:node.clientWidth,content:node.scrollWidth,style:getComputedStyle(node).whiteSpace})));
  assert.ok(labels.every(item=>item.style==='nowrap'&&item.content<=item.width+1),'stage names fit the mobile cards');
  try{await page.waitForURL('**/hospital-work.html?*',{timeout:33000});}
  catch(e){throw Error(JSON.stringify({uploads,legacy,errors,status:await panel.locator('[role=status]').textContent(),url:page.url()}));}
  assert.deepEqual(uploads,serials);assert.deepEqual(legacy,[]);assert.deepEqual(errors,[]);
  if(separate)assert.ok([...jobs.values()].every(job=>job.state==='complete'&&!job.sheetDone));
  console.log(engine,serials.length,'devices, one click, first upload acknowledgement lost, receipt recovered, no duplicate send or GAS PDF call');
}finally{await browser.close();}
