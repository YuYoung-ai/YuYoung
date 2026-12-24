// Synthetic Chromium UI test. Every page and every API response is intercepted.
// No listening server, user profile, operating data or production requests.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {initialCatalog} from '../../cloudflare/cs-inventory/src/catalog.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require(process.argv[2]||'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
const base='http://localhost:8256';
const request={id:'service_fixture_01',hospitalName:'합성 테스트',sn:'TEST-A TEST-B',engineer:'방문 담당자',
  gubun:'A/S',status:'접수',revision:4,registeredAt:'2026-12-20T09:00',visitAt:'2026-12-20T15:00'};
const me={id:'one',name:'담당 예시',role:'admin'},other={id:'two',name:request.engineer,role:'staff'};
const hp='v-HP-REPAIR-1.2.2';
const stock={...initialCatalog(),me,people:[me,other],
  balances:[{locationId:me.id,variantId:'v-FS-NEW',qty:3},{locationId:me.id,variantId:hp,qty:1},
    {locationId:other.id,variantId:hp,qty:1},{locationId:other.id,variantId:'v-FS-NEW',qty:8}],
  serials:[{locationId:me.id,variantId:hp,status:'AVAILABLE',sn:'NEW-4532'},
    {locationId:other.id,variantId:hp,status:'AVAILABLE',sn:'OTHER-1246'}]};
const extra='추가 교환품';
stock.items.push({id:'custom',name:extra,code:'TEST-X',active:true,csEnabled:true});
stock.variants.push({id:'custom-new',itemId:'custom',condition:'NEW',sku:'TEST-X-NEW',active:true});
const comparison={engineer:request.engineer,same:false,
  serials:['VISIT-101','VISIT-102','VISIT-103','VISIT-104'].map((sn,i)=>({
    sn,name:"Handpiece Ass'y",version:i?'1.2.1':'1.2.2',detail:i?'신품 · 1.2.1':'Repair · 1.2.2'})),parts:[
  {name:"Foot-SW Ass'y",qty:8},{name:"Handpiece Ass'y",qty:4},{name:extra,qty:2}]};
const types={html:'text/html',js:'application/javascript',mjs:'application/javascript',css:'text/css',png:'image/png'};
const master={success:true,parts:['시트 품목 예시']};
async function scenario({width=390,touch=false,unavailable=false,noModule=false,unmapped=false,same=false,missing=false,empty=false,future=false}={}){
  const current={...request};
  if(same)current.engineer=me.name;
  if(future)current.visitAt='2026-12-28T15:00';
  const context=await browser.newContext({viewport:{width,height:844},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],calls=[],publications=[];
  const item="Handpiece Ass'y";
  let releaseHistory,historyDelay,releaseForm,formDelay;
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    const json=body=>route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':base},body:JSON.stringify(body)});
    if(url.origin===base){
      if(url.pathname==='/auth.js')return route.fulfill({contentType:types.js,body:
        "window.BazAuth={name:()=> '담당 예시',token:()=> 'local-fixture',withToken:u=>u,currentLevel:async()=>3,cachedLevel:()=>3};"});
      if(url.pathname==='/hospital-work.html')return route.fulfill({contentType:types.html,body:'<main>CS</main>'});
      if(noModule&&url.pathname.endsWith('/baz-inspection-inventory.mjs'))return route.abort();
      if(!/^\/(?:inspection\.html|handover-inspection\.html|assets\/inspection-guide\/entry\.(?:css|js)|(?:js|css)\/(?:vendor\/)?[a-zA-Z0-9-_.]+\.(?:css|m?js)|cloudflare\/cs-inventory\/src\/(?:catalog|inspection-parts)\.mjs|(?:icon-192|logo)\.png)$/.test(url.pathname)||
        /-sample|-preview/.test(url.pathname))return route.fulfill({status:404,body:''});
      const file=fileURLToPath(new URL('../..'+url.pathname,import.meta.url));
      if(!existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({path:file,contentType:types[url.pathname.split('.').at(-1)]+'; charset=utf-8'});
    }
    if(url.searchParams.get('action')==='master')return json(master);
    if(url.searchParams.get('action')==='handover_bootstrap')return json({success:true,hospdb:{success:true,data:[]},master});
    let p={};
    try{p=req.postDataJSON()||{};}catch{}
    if(p.action==='work_document_status')return json({success:true,request:current,records:[]});
    if(p.action==='inventory_api'){
      calls.push(p.inventoryAction);
      assert.deepEqual(p.payload,{inspectionRequestId:request.id,assignedEngineer:current.engineer});
      if(formDelay)await formDelay;
      if(unavailable)return json({success:false,error:'offline'});
      const assignedStock=missing?undefined:same||empty?{engineer:current.engineer,same,parts:[],serials:[]}:comparison;
      return json({success:true,data:{...stock,people:unmapped?[other]:[me,other],assignedStock}});
    }
    if(p.action==='work_inventory_previous'){
      calls.push(p.action);
      if(future)assert.equal(p.date,'2026-12-28');
      if(historyDelay)await historyDelay;
      return json({success:true,asOfDate:future?'2026-12-24':p.date,
        installations:p.deviceSn==='TEST-A'?[{itemId:'item-HP',sn:'OLD-7210',version:'1.0',date:'2026-02-05'}]:[]});
    }
    if(['work_inspection_begin','work_inspection_accept'].includes(p.action)){
      publications.push(p);
      const complete=p.action==='work_inspection_accept';
      return json({success:true,requestId:request.id,recordId:'record_fixture_a',parallel:true,separateSheet:true,
        state:complete?'complete':'pending',sheetDone:false,...(complete?{pdf:{fileId:'file_fixture',sha256:'a'.repeat(64)}}:{})});
    }
    if(p.action==='work_inspection_links')return json({success:true,items:[{requestId:request.id,attachment:{sourceRecordId:'record_fixture_a'}}]});
    return json({success:true,data:[]});
  });
  try{
    const address=base+'/handover-inspection.html?request='+request.id;
    await page.goto(address);
    const frame=page.frames().find(f=>f.url().includes('/inspection.html?combined='));
    const ready=await frame.evaluate(()=>inspectionSessionReady);
    assert.ok(ready.success,ready.error||errors.join(' '));
    await page.locator('#guide-skip').click();
    const $=s=>frame.locator(s);
    const interact=async target=>touch?target.tap():target.click();
    const part=$('#replacedPart'),sn=$('#combined-hpIn'),out=$('#combined-hpOut'),ver=$('#combined-uVer'),outVer=$('#combined-wVer');
    const search=$('.inspection-stock-search'),rows=$('.inspection-stock-option');
    const matches=text=>rows.filter({hasText:text});
    assert.equal(await $('#generateBtn').textContent(),'시트 기록 및 PDF 발행');
    assert.equal(await $('#actionCard h2').textContent(),'조치·처리 정보');
    assert.equal(await $('#csName').inputValue(),current.engineer);
    assert.ok(await frame.evaluate(()=>{
      const [detail,part,cost,out,w,inside,u]=['actionDetail','replacedPart','cost','combined-hpOut',
        'combined-wVer','combined-hpIn','combined-uVer'].map(id=>document.getElementById(id).getBoundingClientRect());
      return detail.bottom<=part.top && part.bottom<=out.top && cost.bottom<=w.top &&
        out.bottom<=inside.top && w.bottom<=u.top;
    }),'part and cost precede the HP rows');
    assert.deepEqual(calls,[]);
    if(future){
      await interact(part);
      await search.fill('handpiece');
      await interact(matches(item));
      assert.equal(await $('#inspectDate').inputValue(),'2026-12-28');
      await interact(out);
      const previous=matches('OLD-7210');
      await previous.waitFor();
      assert.match(await $('.inspection-stock-note').textContent(),/2026-12-24 기준 장착 이력 · 방문 준비용/);
      assert.match(await previous.textContent(),/1\.0/);
      assert.equal(await out.inputValue(),'');
      assert.equal(await outVer.inputValue(),'');
      await interact(previous);
      assert.equal(await out.inputValue(),'OLD-7210');
      assert.equal(await outVer.inputValue(),'1.0');
      assert.equal(await $('#inspectDate').inputValue(),'2026-12-28');
      assert.equal(publications.length,0);
      assert.deepEqual(errors,[]);
      console.log('PASS future visit shows the current installation and preserves the date');
      return;
    }
    if(noModule){
      await part.selectOption(item);
      await sn.fill('MANUAL');
      assert.equal(await part.inputValue(),item);
      assert.equal(await sn.inputValue(),'MANUAL');
      assert.deepEqual(calls,[]);
      assert.deepEqual(errors,[]);
      console.log('PASS optional module unavailable, select and manual entry remain');
      return;
    }
    await $('.inspection-stock').waitFor({state:'attached'});
    if(unmapped){
      await interact(sn);
      await $('.inspection-stock-note').filter({hasText:'로그인 계정의 재고를 확인할 수 없습니다'}).waitFor();
      assert.equal(await rows.count(),0);
      await sn.fill('MANUAL');
      await interact(part);
      assert.equal(await matches('보유').count(),0);
      await interact(matches(item));
      assert.equal(await sn.inputValue(),'MANUAL');
      assert.deepEqual(errors,[]);
      console.log('PASS unmapped login never falls back to visitor stock');
      return;
    }
    if(unavailable)formDelay=new Promise(r=>releaseForm=r);
    await interact(part);
    await search.waitFor();
    if(unavailable){
      await search.fill('foot');
      await interact(matches("Foot-SW Ass'y").first());
      assert.equal(await part.inputValue(),"Foot-SW Ass'y");
      await $('#actionDetail').fill('조치 예시');
      assert.equal(await $('#cost').inputValue(),'');
      await $('#pdfFormat').selectOption('simplified');
      await frame.evaluate(()=>{
        BazInspectionPdf.libraries=async()=>{};
        BazInspectionPdf.body=async()=>[];
        BazInspectionPdf.assemble=async()=>({blob:new Blob(['%PDF-offline']),pdf:null,passes:1});
      });
      await $('#generateBtn').click();
      await page.waitForURL(base+'/hospital-work.html?request='+request.id,{timeout:8500}).catch(async()=>{
        throw Error('Publication did not finish ('+publications.length+'): '+
          await frame.evaluate(()=>[document.querySelector('#combinedDevices p')?.textContent,document.querySelector('.field-invalid')?.id,
             document.querySelector('#pdfUploadStatus')?.textContent,document.querySelector('#toast')?.textContent].filter(Boolean).join(' ')));
      });
      assert.deepEqual(publications.map(p=>p.action),['work_inspection_begin','work_inspection_accept']);
      assert.equal(publications[1].sheetFields.part,"Foot-SW Ass'y");
      assert.equal(publications[1].sheetFields.engineer,other.name);
      assert.deepEqual(calls,['cs.form']);
      console.log('PASS unresponsive stock lookup did not block sheet/PDF submission and navigation');
      return;
    }
    const head=$('.inspection-stock-head'),people=head.locator('.inspection-stock-person');
    const loginTab=head.getByRole('tab',{name:/내 재고/}),assignedTab=head.getByRole('tab',{name:/CS 엔지니어/});
    const amounts=name=>matches(name).first().locator('.stock-qty').allTextContents();
    await head.waitFor();
    assert.match(await people.last().textContent(),/내 재고.*담당 예시/);
    if(same||missing||empty){
      assert.equal(await people.count(),same?1:2);
      assert.deepEqual(await amounts("Foot-SW Ass'y"),same?['3개']:[empty?'0개':'—','3개']);
      if(missing)assert.match(await $('.inspection-stock-note').textContent(),/재고를 확인할 수 없습니다/);
      await interact(sn);
      assert.deepEqual(await head.locator('b').allTextContents(),same?['1개']:[empty?'0개':'—','1개']);
      if(!same){
        assert.equal(await rows.count(),0);
        assert.equal(await assignedTab.getAttribute('aria-selected'),'true');
        if(empty)assert.match(await $('.inspection-stock-note').textContent(),/보유한 HP가 없습니다/);
        await interact(loginTab);
      }
      await matches('NEW-4532').waitFor();
      assert.equal(await matches('OTHER-1246').count(),0);
      assert.deepEqual(errors,[]);
      console.log('PASS '+(same?'one column when same owner':empty?'no silent fallback to my HP':'unavailable assignment is not zero'));
      return;
    }
    assert.match(await people.first().textContent(),/CS 엔지니어.*방문 담당자/);
    assert.deepEqual(await amounts("Foot-SW Ass'y"),['8개','3개']);
    assert.deepEqual(await amounts(item),['4개','1개']);
    assert.deepEqual(await amounts(extra),['2개','0개']);
    assert.deepEqual(await amounts('Water Pump'),['0개','0개']);
    assert.equal(await matches('내부 세척').locator('.stock-qty').count(),0);
    assert.ok(await $('.inspection-stock').evaluate(el=>{
      const headings=[...el.querySelectorAll('.inspection-stock-person')];
      return [...el.querySelectorAll('.stock-qty')].every((cell,i)=>{
        const box=cell.getBoundingClientRect(),header=headings[i%2].getBoundingClientRect();
        return Math.abs(box.left-header.left)<2&&Math.abs(box.width-header.width)<2;
      })&&el.scrollWidth<=el.clientWidth;
    }),'quantity cells align with both headers');
    assert.ok(await $('.inspection-stock').evaluate(el=>
      el.getBoundingClientRect().bottom<document.getElementById('generateBtn').closest('.bottom-bar').getBoundingClientRect().top));
    await search.fill('TEST-X');
    await interact(matches(extra));
    assert.equal(await part.inputValue(),extra);
    await interact(part);
    await search.fill('핸드피스');
    await matches(item).waitFor();
    const fit=await $('.inspection-stock').evaluate(el=>{
      const box=el.getBoundingClientRect();
      return box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth;
    });
    assert.equal(fit,true);
    if(!touch)await search.press('Enter');
    else await interact(matches(item));
    assert.equal(await part.inputValue(),item);
    assert.equal(await $('#cost').inputValue(),'','no automatic bill for a free visit');
    await frame.waitForFunction(()=>document.querySelector('#combined-hpOut').value==='OLD-7210');
    assert.equal(await outVer.inputValue(),'1.0');
    await interact(sn);
    await matches('VISIT-102').waitFor();
    assert.equal(await assignedTab.getAttribute('aria-selected'),'true');
    assert.equal(await matches('NEW-4532').count(),0);
    assert.equal(await rows.count(),4);
    assert.deepEqual(await head.locator('b').allTextContents(),['4개','1개']);
    await sn.fill('102');
    assert.equal(await rows.count(),1);
    await interact(matches('VISIT-102'));
    assert.equal(await sn.inputValue(),'VISIT-102');
    assert.equal(await ver.inputValue(),'1.2.1');
    assert.equal((await frame.evaluate(()=>collectFormData())).basic.handoverFields.hpIn,'VISIT-102');
    await interact(sn);
    if(touch)await interact(loginTab);
    else{
      await sn.press('Tab');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
    }
    await matches('NEW-4532').waitFor();
    assert.equal(await loginTab.getAttribute('aria-selected'),'true');
    assert.equal(await matches('VISIT-102').count(),0);
    assert.equal(await sn.inputValue(),'VISIT-102','switching the tab does not change the selected unit');
    assert.match(await $('.inspection-stock-note').textContent(),/방문자 보유 S\/N/);
    assert.equal(await matches('OTHER-1246').count(),0);
    await sn.fill('4532');
    await interact(matches('NEW-4532'));
    assert.equal(await sn.inputValue(),'NEW-4532');
    assert.equal(await ver.inputValue(),'1.2.2');
    await out.fill('MANUAL-122');
    assert.equal(await outVer.inputValue(),'');
    await outVer.fill('1.1');
    const form=await frame.evaluate(()=>collectFormData());
    assert.equal(form.basic.replacedPart,item);
    assert.equal(form.basic.handoverFields.hpIn,'NEW-4532');
    assert.equal(form.basic.handoverFields.uVer,'1.2.2');
    assert.equal(form.basic.handoverFields.hpOut,'MANUAL-122');
    assert.equal(form.basic.handoverFields.wVer,'1.1');
    assert.equal(publications.length,0);
    await $('#csName').fill(me.name);
    assert.equal(await sn.inputValue(),'NEW-4532');
    assert.equal(await ver.inputValue(),'1.2.2');
    await interact(sn);
    await matches('VISIT-102').waitFor();
    assert.equal(await assignedTab.getAttribute('aria-selected'),'true');
    assert.equal(await matches('OTHER-1246').count(),0);
    assert.match(await $('.inspection-stock-note').textContent(),/차감 기준 담당 예시/);
    assert.deepEqual(await head.locator('b').allTextContents(),['4개','1개']);
    await sn.press('Escape');
    await $('#csName').fill(other.name);
    await interact(part);
    await search.fill('Foot-SW');
    await interact(matches("Foot-SW Ass'y").first());
    assert.equal(await part.inputValue(),"Foot-SW Ass'y");
    assert.equal(await sn.inputValue(),'NEW-4532','changing the part preserves HP IN');
    assert.equal(await out.inputValue(),'MANUAL-122','manual OUT must survive a selection change');
    await $('#cost').fill('65000');
    const cost=await $('#cost').inputValue();
    await interact(sn);
    await interact(loginTab);
    await sn.fill('4532');
    await interact(matches('NEW-4532'));
    assert.equal(await ver.inputValue(),'1.2.2');
    assert.equal(await part.inputValue(),"Foot-SW Ass'y");
    assert.equal(await $('#cost').inputValue(),cost);
    assert.equal(await $('#csName').inputValue(),other.name);
    await $('#cost').fill('');
    await out.fill('');
    await outVer.fill('');
    await $('#serialNo').fill('TEST-B');
    await $('#serialNo').fill('TEST-A');
    historyDelay=new Promise(r=>releaseHistory=r);
    await interact(part);
    await search.fill('handpiece');
    await interact(matches(item));
    await out.fill('HAND-77');
    await outVer.fill('1.2');
    const returned=page.waitForResponse(res=>res.request().postData()?.includes('work_inventory_previous'));
    releaseHistory();
    await (await returned).finished();
    await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await out.inputValue(),'HAND-77');
    assert.equal(await outVer.inputValue(),'1.2');
    await frame.getByRole('button',{name:'+ 장비 추가'}).click();
    await $('[data-device-slot="1"][aria-pressed="true"]:enabled').waitFor();
    assert.equal(await sn.inputValue(),'');
    assert.equal(await out.inputValue(),'');
    assert.equal(await part.inputValue(),'');
    await $('#serialNo').fill('TEST-B');
    await interact(sn);
    await interact(matches('VISIT-101'));
    assert.equal(await sn.inputValue(),'VISIT-101');
    assert.equal(await part.inputValue(),item);
    assert.equal(await ver.inputValue(),'1.2.2');
    await interact(out);
    await $('.inspection-stock-note').filter({hasText:'장착 이력이 없습니다'}).waitFor();
    assert.equal(await out.inputValue(),'');
    await out.fill('MANUAL-B');
    await outVer.fill('1.0');
    await $('[data-device-slot="0"]').click();
    await $('[data-device-slot="0"][aria-pressed="true"]:enabled').waitFor();
    assert.equal(await out.inputValue(),'HAND-77');
    assert.equal(await outVer.inputValue(),'1.2');
    assert.equal(publications.length,0);
    assert.ok(calls.every(action=>['work_inventory_previous','cs.form'].includes(action)));
    assert.deepEqual(errors,[]);
    console.log('PASS '+width+'px '+(touch?'touch':'keyboard')+' stock search, ownership, HP IN/OUT versions, manual override, draft only');
  }finally{
    releaseHistory?.();
    releaseForm?.();
    await context.close();
  }
}
try{
  await scenario({width:1180});
  await scenario({future:true});
  await scenario({touch:true});
  await scenario({width:360,touch:true,same:true});
  await scenario({missing:true});
  await scenario({empty:true});
  await scenario({unmapped:true});
  await scenario({noModule:true});
  await scenario({unavailable:true});
}finally{await browser.close();}
