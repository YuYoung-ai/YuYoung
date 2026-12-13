const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '../..');
const date = '2030-06-18';
const now = () => Date.parse('2030-06-17T00:00:00+09:00');
const hours = ['10:00', '13:00', '16:00'].map(time => date + 'T' + time);
const staff = {uid: 'local:cs', name: 'CS 담당자', level: 3};
const engineers = { 'local:a': '김민준', 'local:b': '박서윤' };
const isolationId = 'qr-local-schedule';
const isolation = {
  environment: 'local', isolationId, origin: 'http://localhost',
  resources: Object.fromEntries(['workKv', 'worker', 'd1', 'gas', 'drive', 'pushKeys', 'subscriptions']
    .map(name => [name, (name === 'workKv' ? 'memory:' : 'mock:') + isolationId])),
  pushMode: 'record-only', cron: false, staffUids: [staff.uid, ...Object.keys(engineers)],
  engineerAccounts: engineers, pilotHospitals: ['fake-gaon', 'fake-daon'],
  firstDate: '2030-06-17', lastDate: '2030-07-17', cutoffMinutes: 120
};

function memoryKv() {
  const data = new Map();
  let serial = 0;
  function read(key) {
    return structuredClone(data.get(JSON.stringify(key)) || {key, value: null, versionstamp: null});
  }
  function set(key, value) { data.set(JSON.stringify(key), structuredClone({key, value, versionstamp: String(++serial)})); }
  return {
    get: async key => read(key), getMany: async keys => keys.map(read), set,
    delete: async key => data.delete(JSON.stringify(key)),
    async *list(selector, options = {}) {
      const prefix = selector.prefix || [];
      const ordered = [...data.values()].sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
      if (options.reverse) ordered.reverse();
      let count = 0;
      for (const entry of ordered) {
        if (!prefix.every((part, index) => part === entry.key[index])) continue;
        if (selector.start && entry.key.at(-1) < selector.start.at(-1)) continue;
        if (options.limit && count++ >= options.limit) break;
        yield structuredClone(entry);
      }
    },
    atomic() {
      const checks = [], writes = [];
      return {
        check(...entries) { checks.push(...entries); return this; },
        set(key, value) { writes.push(() => set(key, value)); return this; },
        delete(key) { writes.push(() => data.delete(JSON.stringify(key))); return this; },
        async commit() {
          if (checks.some(entry => entry.versionstamp !== read(entry.key).versionstamp)) return {ok: false};
          for (const write of writes) write();
          return {ok: true};
        }
      };
    }
  };
}

const workerPath = process.env.QR_SCHEDULE_WORKER;
const screenshotDir = process.env.QR_SCHEDULE_SCREENSHOTS;
assert.ok(workerPath, 'Set QR_SCHEDULE_WORKER to an assembled Worker module.');
const probePath = workerPath + '.test.mjs';
async function run() {
  await fs.writeFile(probePath, (await fs.readFile(workerPath, 'utf8')) + '\nexport {createWorkStore, createQrService};\n');
  const {createWorkStore, createQrService} = await import(pathToFileURL(probePath));
  const kv = memoryKv(), key = (...parts) => ['hospitalwork-v2', ...parts];
  const put = (table, id, value) => kv.set(key(table, id), value);
  kv.set(key('meta'), {ready:true, seq:0});
  kv.set(key('refs'), {minimumLevel:1, engineers:Object.values(engineers)});
  const work = createWorkStore(kv, {qrIsolation:isolation, now, qrDefaultOpen:true, qrCommonEntry:true});
  let failPush = true, loseReply = true;
  const qr = createQrService(kv, { ...work }, {
    isolation, visitConfirmation:true, teamCaseVisibility:true, documentIntegration:false, now, blobs:{},
    survey:async endpoint => endpoint==='/staff/results' ? {success:true,items:[{request_id:'case-preferred',answers:JSON.stringify({booking:5,courtesy:5,resolution:5,explanation:5,overall:5,comment:'검증용 의견'})}]} : {success:true,events:[],invites:[],responses:[]},
    async recordPush(job) {
      if (job.requestId === 'case-direct' && failPush) { failPush = false; throw Error('시험 발송 실패'); }
    }
  });
  const doStaff = p => qr.handleStaff(p, staff);
  const seed = (id, hospitalId, hospitalName, preferences, duration, requested) => {
    put('request', id, {id, hospitalId, hospitalKey:hospitalId, hospitalName, requestNumber:'AS-'+id,
      sn:'SN-'+id, symptom:'출력 불안정', engineer:'김민준', visitAt:'2030-06-20T14:00', cs:staff.name,
      createdAt:'2030-06-17T10:00:00Z', registeredAt:'2030-06-17T19:00',
      status:'방문예정', revision:1, reservationDurationMinutes:duration,
      qrIntake:{source:'hospital-qr', confirmationRequired:true, appointmentConfirmed:true, preferredStartAts:hours}});
    put('qrRequest', id, {requestId:id, tokenGeneration:1, contact:{name:'테스트',phone:'01000000000'},
      photos:[], documents:[], survey:{}, changeRequest:{kind:'reschedule', state:'pending',
      note:'오전 진료 중입니다.', requestedAt:requested, preferredStartAts:preferences}});
    put('qrSubscription', id, {id, requestId:id, generation:1, endpoint:'mock:'+id});
  };
  seed('case-preferred', 'fake-gaon', '가온의원', hours, 60, '2030-06-17T10:00:00Z');
  seed('case-direct', 'fake-daon', '다온의원', ['2030-06-19T10:00','2030-06-19T13:00','2030-06-19T16:00'], 60, '2030-06-17T11:00:00Z');
  const preferredExt = (await kv.get(key('qrRequest','case-preferred'))).value;
  put('qrRequest','case-preferred',{...preferredExt,photos:[{id:'image-1'}, {id:'image-2'}]});
  for (const [index, engineer] of Object.values(engineers).entries()) {
    put('roster', 'off-'+index, {person:engineer, date:'2030-06-19', type:'휴무'});
    put('request', 'busy-'+index, { id:'busy-'+index, engineer, visitAt:hours[0], reservationDurationMinutes:60, status:'방문예정' });
  }
  const initial = await doStaff({action:'qr_schedule_options', requestId:'case-preferred', baseRevision:1});
  assert.equal(initial.success, true, initial.error);
  assert.equal(initial.directAllowed, false);
  assert.deepEqual(initial.slots.map(slot => slot.available.length), [0, 2, 2]);
  const illegal = await doStaff({action:'qr_schedule_confirm', requestId:'case-preferred', baseRevision:1,
    source:'direct', operationId:'reject-direct', startAt:'2030-06-20T09:00', endAt:'2030-06-20T10:00', engineer:'김민준'});
  assert.equal(illegal.success, false);
  assert.match(illegal.error, /가능한 고객 희망 일정/);
  assert.equal((await kv.get(key('request','case-preferred'))).value.revision, 1);

  const writes = [];
  const availabilityReads = [];
  const calls = [];
  let failAvailability = false, failPhoto = true, failDetail = false;
  const workFixture = {success:true,requests:[],hospitals:[],engineers:Object.values(engineers),who:staff,updatedAt:'2030-06-17T10:00:00Z'};
  const apiReply = async payload => {
    calls.push(payload);
    if (payload.action==='qr_config') return {success:true,enabled:true,scheduleVersion:1};
    if (payload.action==='qr_cases' && !payload.summaryOnly) {
      const response=await doStaff(payload);
      return {...response,serviceJobs:[{requestId:'case-preferred',state:'pending'}],pushEvents:[{requestId:'case-preferred',kind:'scheduled',state:'delivered'}]};
    }
    if (payload.action==='work_reservation_list') return {success:true,enabled:true,off:[],schedule:[],slots:[],hours:{enabled:true},engineers:Object.values(engineers),admin:true};
    if (payload.action==='work_reservation_ingress') {
      kv.set(key('reservationIngress'),{enabled:payload.enabled,revision:(payload.baseRevision||0)+1});
      return {success:true};
    }
    if (payload.action==='work_bootstrap'||payload.action==='work_sync') {
      const requests=[];
      for await (const entry of kv.list({prefix:key('request')})) {
        if(entry.value.qrIntake)requests.push({gubun:'A/S',latest:'',region:'서울',...entry.value});
      }
      const revision=(await kv.get(key('meta'))).value.seq;
      return {...workFixture,storage:'kv',revision,snapshotSeq:revision,requests,roster:[],rosterMonth:payload.rosterMonth};
    }
    if (payload.action==='work_detail') {
      const request=(await kv.get(key('request',payload.id))).value;
      return {...workFixture,request:{gubun:'A/S',latest:'',region:'서울',...request},requests:request?[request]:[],history:[],logs:[]};
    }
    if (payload.action==='qr_case'&&failDetail) {
      failDetail=false;
      return {success:false,error:'시험용 상세 조회 실패'};
    }
    if (payload.action==='qr_schedule_options' && failAvailability) {
      failAvailability=false;
      return {success:false,error:'시험용 가용 여부 조회 실패'};
    }
    if (!payload.action.startsWith('qr_')) return {...workFixture,items:[],unread:0};
    let result = await doStaff(payload);
    if (payload.action === 'qr_schedule_options') availabilityReads.push({payload,result});
    if (payload.action === 'qr_schedule_confirm') {
      writes.push(payload);
      if (result.success) await qr.sendPendingPush(payload.operationId + ':customer');
      if (payload.requestId === 'case-preferred' && loseReply && result.success) {
        loseReply = false;
        result = {success:false, retrySameOperation:true, error:'응답 확인 필요'};
      }
    }
    return result;
  };
  const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json'};
  const server = http.createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    try {
      const contents = await fs.readFile(path.join(root, pathname));
      res.setHeader('Content-Type', mime[path.extname(pathname)]||'application/octet-stream');
      return res.end(contents);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath: process.env.BROWSER_EXECUTABLE});
    const origin='http://127.0.0.1:' + server.address().port;
    const page = await browser.newPage({viewport:{width:1440,height:1100},locale:'ko-KR',serviceWorkers:'block'});
    await page.clock.install();
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    let snapshotGate;
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/auth.js*',route=>route.fulfill({contentType:'text/javascript',body:
      'window.BazAuth={name:()=> "CS 검증 계정", token:()=> "fixture-token", cachedLevel:()=> 3, currentLevel:async()=>3};'
    }));
    await page.route('https://yuyoung-production.coaptation.workers.dev/**',async route=>{
      const req=route.request();
      const headers={'Access-Control-Allow-Origin':'*'};
      if(req.method()!=='POST')return route.fulfill({json:{success:true},headers});
      const p=JSON.parse(req.postData());
      if(snapshotGate&&p.action==='qr_cases'&&p.snapshot){
        await snapshotGate;
        return route.fulfill({json:{success:false,error:'시험용 목록 조회 실패'},headers});
      }
      if(p.action==='qr_file'){
        if(failPhoto&&p.photoId==='image-1'){failPhoto=false;return route.fulfill({status:503,headers});}
        return route.fulfill({contentType:'image/svg+xml',headers,body:p.photoId==='image-1'
          ?'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="650"><rect width="100%" height="100%" fill="#7897bf"/></svg>'
          :'<svg xmlns="http://www.w3.org/2000/svg" width="750" height="750"><rect width="100%" height="100%" fill="#648c76"/></svg>'});
      }
      return route.fulfill({json:await apiReply(p),headers});
    });
    await page.route('https://script.google.com/**',route=>route.fulfill({json:workFixture,headers:{'Access-Control-Allow-Origin':'*'}}));
    await page.goto(origin+'/hospital-work.html?view=customers');
    const controls=page.locator('#qr-workflow-panel');
    const message=controls.locator('#qr-workflow-message');
    const selectCase=id=>controls.locator('[data-qr-select="'+id+'"]');
    const filter=id=>controls.locator('[data-filter="'+id+'"]');
    const snapshots=()=>calls.filter(p=>p.action==='qr_cases'&&p.snapshot).length;
    await controls.waitFor();
    const theme=await page.locator('html').getAttribute('data-theme');
    await page.locator('#theme').click();
    assert.notEqual(await page.locator('html').getAttribute('data-theme'),theme);
    await page.locator('#theme').click();
    await page.locator('[data-notification-open]').click();
    await page.locator('[data-inbox-close]').click();
    await page.locator('#roster-open').click();
    await page.locator('#roster-dialog[open]').waitFor();
    await page.locator('#roster-close').click();
    await page.locator('#sync').click();
    await page.waitForFunction(()=>document.querySelector('#sync').getAttribute('aria-busy')==='false');
    await filter('active').waitFor();
    const firstSnapshot=snapshots();
    for(const name of ['unchecked','awaiting','unassigned','today','active','confirmed-unassigned','completed','all','changes']){
      await filter(name).click();
      try{await page.waitForFunction(key=>document.querySelector('#qr-filters [data-filter="'+key+'"]')?.getAttribute('aria-pressed')==='true'&&document.querySelector('#qr-workflow-panel').getAttribute('aria-busy')==='false',name);}
      catch(error){console.error({filter:name,requests:calls.filter(p=>p.action==='qr_cases').slice(-3).map(p=>p.view),message:await message.textContent(),pageErrors});throw error;}
    }
    await controls.getByLabel('조회 날짜 기준').selectOption('visit');
    await controls.getByLabel('방문 조회 기간').selectOption('today');
    await selectCase('case-preferred').waitFor({state:'hidden'});
    await controls.getByLabel('방문 조회 기간').selectOption('all');
    await selectCase('case-preferred').waitFor();
    await controls.getByLabel('접수 정렬').selectOption('new');
    await page.waitForFunction(()=>document.querySelector('#qr-sort').value==='new'&&document.querySelector('#qr-workflow-panel').getAttribute('aria-busy')==='false');
    await controls.locator('#qr-search').fill('SN-case-preferred');
    await selectCase('case-direct').waitFor({state:'hidden'});
    await controls.locator('#qr-search').fill('');
    await selectCase('case-direct').waitFor();
    await controls.getByLabel('접수 정렬').selectOption('priority');
    await controls.getByLabel('조회 날짜 기준').selectOption('created');
    await filter('changes').click();
    assert.equal(snapshots(),firstSnapshot,'filters, sorting, search and repeated click use the cached snapshot');
    await controls.getByRole('button',{name:'새로고침',exact:true}).click();
    await message.filter({hasText:'접수 목록을 새로고침했습니다.'}).waitFor();

    failDetail=true;
    await selectCase('case-preferred').click();
    await controls.getByText('시험용 상세 조회 실패').waitFor();
    failAvailability=true;
    await controls.getByRole('button',{name:'상세 다시 불러오기'}).click();
    await controls.getByText('시험용 가용 여부 조회 실패').waitFor();
    await controls.getByRole('button',{name:'가용 여부 다시 확인'}).click();
    await controls.getByText('방문 일정 겹침', {exact:true}).waitFor();
    await controls.getByText('첨부 사진 2장',{exact:true}).click();
    await controls.getByText('사진 다시 불러오기',{exact:true}).click();
    await controls.getByRole('button',{name:'접수 사진 1 확대'}).click();
    const photo=page.locator('#qr-photo-viewer');
    await photo.locator('[data-photo-step="1"]').click();
    await page.waitForFunction(()=>document.querySelector('#qr-photo-large').naturalWidth===750);
    await photo.locator('[data-photo-step="-1"]').click();
    await page.waitForFunction(()=>document.querySelector('#qr-photo-large').naturalWidth===1000);
    const photoWidth=await photo.locator('#qr-photo-large').evaluate(el=>el.getBoundingClientRect().width);
    await photo.locator('[data-photo-zoom="0.25"]').click();
    assert.ok(await photo.locator('#qr-photo-large').evaluate(el=>el.getBoundingClientRect().width)>photoWidth);
    await photo.locator('[data-photo-zoom="-0.25"]').click();
    await photo.getByRole('button',{name:'확대 사진 닫기'}).click();
    await photo.waitFor({state:'hidden'});
    assert.equal(await page.locator(':focus').getAttribute('aria-label'),'접수 사진 1 확대');
    await controls.getByText('첨부 사진 2장',{exact:true}).click();
    const beforeLatest=calls.filter(p=>p.action==='qr_case').length;
    await controls.getByRole('button',{name:'최신 내용 확인'}).click();
    try{await message.filter({hasText:'최신 내용을 불러왔습니다.'}).waitFor();}
    catch(error){console.error({message:await message.textContent(),detailCalls:calls.filter(p=>p.action==='qr_case').length-beforeLatest,pageErrors});throw error;}
    assert.ok(calls.filter(p=>p.action==='qr_case').length>beforeLatest);
    await controls.getByRole('button',{name:'이력 보기'}).click();
    await controls.getByText('기록된 일정 확정 이력이 없습니다.').waitFor();
    await controls.getByRole('button',{name:'이력 닫기'}).click();

    await page.locator('#modeToggle [data-mode="mobile"]').click();
    await controls.locator('#qr-list-back').click();
    seed('case-cancel','fake-cancel','해솔의원',hours,60,'2030-06-17T11:00:00Z');
    const cancelExt=(await kv.get(key('qrRequest','case-cancel'))).value;
    put('qrRequest','case-cancel',{...cancelExt,changeRequest:{kind:'cancel',state:'pending',note:'일정을 취소합니다.'}});
    await controls.getByRole('button',{name:'새로고침',exact:true}).click();
    await selectCase('case-cancel').click();
    page.once('dialog',dialog=>dialog.dismiss());
    await controls.getByRole('button',{name:'접수 취소 확정'}).click();
    assert.equal((await kv.get(key('request','case-cancel'))).value.status,'방문예정');
    page.once('dialog',dialog=>dialog.accept());
    await controls.getByRole('button',{name:'접수 취소 확정'}).click();
    await message.filter({hasText:'저장했습니다.'}).waitFor();
    assert.equal((await kv.get(key('request','case-cancel'))).value.status,'취소');
    await controls.locator('#qr-list-back').click();

    await selectCase('case-preferred').waitFor();
    assert.equal(await controls.locator('#qr-case-detail').isVisible(),false);
    await selectCase('case-preferred').click();
    await controls.locator('#qr-list-back').waitFor();
    await page.locator('#modeToggle [data-mode="window"]').click();
    await controls.locator('#qr-list-back').waitFor({state:'hidden'});
    assert.equal(await page.getByRole('radio').count(), 3);
    assert.equal(await page.getByRole('radio').first().isDisabled(), true);
    assert.equal(await page.getByText('직접 일정 설정', {exact:true}).isVisible(), false);
    assert.match(await page.locator('.qr-change-note').innerText(), /오전 진료 중/);
    await page.getByRole('radio').nth(1).check();
    await controls.locator('.qr-schedule-form select[name="engineer"]').selectOption('박서윤');
    assert.match(await controls.locator('.qr-schedule-summary').innerText(),/박서윤/);
    await controls.locator('.qr-schedule-form select[name="engineer"]').selectOption('김민준');
    const desktopGeometry=await controls.locator('.qr-schedule-form').evaluate(form=>{
      const slot=form.querySelector('.qr-slot');
      return {display:getComputedStyle(form).display,form:form.clientWidth,slot:slot.clientWidth};
    });
    assert.equal(desktopGeometry.display,'grid');
    assert.ok(desktopGeometry.slot>desktopGeometry.form*.9,'appointment options use the detail panel width');
    if(screenshotDir){
      await fs.mkdir(screenshotDir,{recursive:true});
      await page.evaluate(()=>{document.activeElement.blur();scrollTo(0,0);});
      await page.screenshot({path:path.join(screenshotDir,'customer-as-pc.png'),fullPage:true,animations:'disabled'});
    }
    await page.getByRole('button', {name:'변경 확정 및 고객 알림'}).click();
    await page.getByRole('button', {name:'같은 기록으로 재시도'}).click();
    await page.getByText('일정 확정 완료', {exact:true}).waitFor();
    await page.getByText('시험 알림 기록 완료', {exact:true}).waitFor();
    assert.deepEqual(writes[0], writes[1]);
    assert.equal((await kv.get(key('request','case-preferred'))).value.revision, 2);
    assert.equal((await kv.get(key('request','case-preferred'))).value.visitAt, hours[1]);
    assert.equal((await kv.get(key('qrRequest','case-preferred'))).value.changeRequest.state,'resolved');
    await page.getByText('이력 보기', {exact:true}).click();
    await page.getByText(/2030-06-18 13:00.*김민준/).last().waitFor();
    await page.locator('[data-qr-select="case-direct"]').click();
    await page.getByText('제출된 희망 일정 모두 방문 불가', {exact:true}).waitFor();
    assert.equal(await page.getByRole('radio', {disabled:true}).count(), 3);
    await page.setViewportSize({width:390,height:844});
    await page.locator('#modeToggle [data-mode="mobile"]').click();
    const schedule=controls.locator('.qr-schedule-form');
    await schedule.getByLabel('방문일', {exact:true}).fill('2030-06-20');
    await schedule.getByLabel('시작 시간').fill('10:30');
    await schedule.getByLabel('종료 시간').fill('12:00');
    try { await page.getByText('방문 가능',{exact:true}).waitFor(); }
    catch (error) {
      console.error({availability: availabilityReads.at(-1), visibleCheck: await page.locator('.qr-schedule-check').innerText(), pageErrors});
      throw error;
    }
    assert.match(await page.locator('.qr-schedule-summary').innerText(), /10:30–12:00/);
    const overflow = await page.locator('#qr-case-detail').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 2, 'mobile detail has no horizontal overflow');
    if(screenshotDir){
      await page.evaluate(()=>{document.activeElement.blur();scrollTo(0,0);});
      await page.screenshot({path:path.join(screenshotDir,'customer-as-mobile.png'),fullPage:true,animations:'disabled'});
    }
    await page.getByRole('button', {name:'변경 확정 및 고객 알림'}).click();
    await page.getByText('일정 확정 완료', {exact:true}).waitFor();
    await page.getByText('고객 알림 발송 실패', {exact:true}).waitFor();
    assert.equal((await kv.get(key('request','case-direct'))).value.reservationDurationMinutes, 90);
    await page.getByRole('button', {name:'알림 재시도'}).click();
    await page.getByText('시험 알림 기록 완료', {exact:true}).waitFor();
    assert.equal((await kv.get(key('request','case-direct'))).value.revision, 2);
    await controls.locator('#qr-list-back').click();
    await controls.locator('.qr-system-tools>summary').click();
    await controls.locator('#qr-jobs').getByText(/case-preferred.*pending/).waitFor();
    await controls.locator('.qr-system-tools details>summary').click();
    await controls.locator('#qr-push-log').getByText(/scheduled.*delivered/).waitFor();
    await controls.getByRole('button',{name:'대기 중인 연동 작업 처리'}).click();
    await message.filter({hasText:'알림 처리'}).waitFor();
    await controls.getByRole('button',{name:'연동 누락 복구'}).click();
    await message.filter({hasText:'누락 초대 0건'}).waitFor();
    await controls.getByRole('button',{name:'설문 점수·의견'}).click();
    await controls.getByText('검증용 의견').waitFor();
    await controls.locator('#qr-toggle-ingress').click();
    await page.waitForFunction(()=>document.querySelector('#qr-toggle-ingress').textContent==='신규 접수 중지');
    assert.equal((await kv.get(key('reservationIngress'))).value.enabled,true);
    await controls.locator('#qr-toggle-ingress').click();
    await page.waitForFunction(()=>document.querySelector('#qr-toggle-ingress').textContent==='신규 접수 열기');
    assert.equal((await kv.get(key('reservationIngress'))).value.enabled,false);
    await controls.locator('.qr-system-tools>summary').click();
    await page.getByRole('tab',{name:'예약 시간 관리'}).click();
    await page.locator('#reservation-panel').waitFor();
    await page.getByRole('tab',{name:'고객 AS 접수 관리'}).click();
    await controls.waitFor();
    if(await controls.locator('#qr-list-back').isVisible())await controls.locator('#qr-list-back').click();
    await filter('all').click();
    await selectCase('case-direct').click();
    await controls.getByRole('button',{name:'서비스 현황에서 열기'}).click();
    await page.waitForFunction(()=>document.body.dataset.workView==='service');
    const serviceDetail=page.locator('#detail [data-action="close-detail"]');
    try{await serviceDetail.click();}
    catch(error){console.error({notification:await page.locator('#notification-launch-message').textContent(),
      notice:await page.locator('#notice').textContent(),detailStatus:await page.locator('#detail').getAttribute('aria-busy'),pageErrors});throw error;}
    await page.getByRole('tab',{name:'고객 AS 접수 관리'}).click();
    if(await controls.locator('#qr-list-back').isVisible())await controls.locator('#qr-list-back').click();

    for(let index=0;index<23;index++){
      const id='case-queue-'+String(index).padStart(2,'0');
      const hospital='fake-queue-'+index;
      seed(id,hospital,'검증용 '+(index+1)+'의원',hours,60,'2030-06-17T11:00:00Z');
      const slot=(await kv.get(key('request',id))).value;
      const ext=(await kv.get(key('qrRequest',id))).value;
      put('request',id,{...slot,status:'접수',engineer:'',qrIntake:{...slot.qrIntake,appointmentConfirmed:false}});
      put('qrRequest',id,{...ext,changeRequest:null});
    }
    await controls.getByRole('button',{name:'새로고침',exact:true}).click();
    await message.filter({hasText:'접수 목록을 새로고침했습니다.'}).waitFor();
    await filter('awaiting').click();
    const more=controls.getByRole('button',{name:'다음 접수 더 보기'});
    await more.waitFor();
    const beforePage=snapshots();
    await more.click();
    await selectCase('case-queue-22').waitFor();
    assert.equal(snapshots(),beforePage,'pagination uses the snapshot');
    const source=(await kv.get(key('request','case-queue-00'))).value;
    const incoming={...source,id:'case-new-incoming',hospitalId:'fake-incoming',hospitalKey:'fake-incoming',hospitalName:'신규 가상 접수',requestNumber:'AS-NEW'};
    async function addIncoming(request) {
      const event=await work.qrMutate({action:'qr_customer',operationId:request.id+'-create'},staff,async()=>({
        kind:'request_create',request,qrWrites:[{parts:['qrRequest',request.id],value:{
          requestId:request.id,contact:{name:'검증',phone:'01000000000'},documents:[],survey:{},photos:[]
        }}],response:{success:true,request}
      }));
      assert.equal(event.success,true);
    }
    const updates=()=>calls.filter(p=>p.action==='qr_queue_updates').length;
    const push=customerAs=>page.evaluate(value=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{
      data:{type:'BAZ_NOTIFICATION_RECEIVED',customerAs:value}
    })),customerAs);
    await addIncoming(incoming);
    const beforeAlert=updates();
    await page.evaluate(()=>{window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'));});
    await push(false);
    await page.clock.fastForward(16000);
    assert.equal(updates(),beforeAlert,'timer, reconnect, visibility and unrelated alerts do not query the queue');
    assert.equal(await selectCase(incoming.id).count(),0);
    await push(true);
    await selectCase(incoming.id).waitFor();
    await selectCase('case-queue-22').waitFor();
    assert.equal(snapshots(),beforePage,'new receipt updates the queue without a replacement snapshot');
    assert.equal(updates(),beforeAlert+1);

    const missed={...incoming,id:'case-missed-incoming',hospitalId:'fake-missed',hospitalKey:'fake-missed',hospitalName:'미반영 가상 접수'};
    await addIncoming(missed);
    await page.evaluate(()=>{
      window.queueAnimations=[];
      document.addEventListener('animationstart',e=>{if(e.target.closest('.qr-queue-update'))window.queueAnimations.push(e.animationName);});
    });
    const banner=controls.locator('.qr-queue-update'),refresh=controls.locator('#qr-refresh');
    await page.getByRole('tab',{name:'예약 시간 관리'}).click();
    await controls.waitFor({state:'hidden'});
    await push(true);
    assert.equal(await banner.getAttribute('data-attention'),null);
    await page.getByRole('tab',{name:'고객 AS 접수 관리'}).click();
    await controls.locator('#qr-queue-status').filter({hasText:'새 AS 요청이 접수됐습니다. 새로고침을 눌러 주세요.'}).waitFor();
    await page.waitForFunction(()=>window.queueAnimations.length===2);
    assert.deepEqual((await page.evaluate(()=>window.queueAnimations)).sort(),['qr-queue-attention','qr-refresh-attention']);
    assert.deepEqual(await banner.evaluate(el=>[getComputedStyle(el).animationDuration,getComputedStyle(el.querySelector('button')).animationDuration]),['3s','3s']);
    await page.clock.fastForward(3100);
    await push(true);
    assert.equal(await banner.getAttribute('data-attention'),null);
    assert.equal(await selectCase(missed.id).count(),0);
    assert.equal(updates(),beforeAlert+1,'returning to the tab keeps the missed indicator and does not query');
    let release;
    snapshotGate=new Promise(resolve=>{release=resolve;});
    await refresh.click();
    await controls.getByRole('button',{name:'목록 갱신 중…',exact:true}).waitFor();
    assert.equal(await refresh.isDisabled(),true);
    assert.equal(await banner.getAttribute('data-missed'),'true');
    assert.equal(await refresh.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 199, 120)');
    release();
    await controls.getByRole('button',{name:'새로고침 다시 시도',exact:true}).waitFor();
    assert.equal(await banner.getAttribute('data-missed'),'true');
    snapshotGate=null;
    await refresh.click();
    await selectCase(missed.id).waitFor();
    await message.filter({hasText:'신규 접수 1건을 확인했습니다.'}).waitFor();
    assert.doesNotMatch(await controls.locator('#qr-queue-status').innerText(),/새 AS 요청이 접수됐습니다/);
    assert.match(await controls.locator('#qr-queue-status').innerText(),/마지막 목록 확인/);
    assert.equal(await banner.getAttribute('data-missed'),'false');
    await controls.locator('[data-qr-confirm="case-queue-00"]').click();
    await page.waitForFunction(()=>document.activeElement?.id==='qr-workflow-heading');
    await controls.getByRole('radio').nth(1).check();
    await controls.locator('.qr-schedule-form select[name="engineer"]').selectOption('박서윤');
    await controls.getByRole('button',{name:'방문 확정 및 고객 알림'}).click();
    await controls.getByText('일정 확정 완료',{exact:true}).waitFor();
    assert.equal((await kv.get(key('request','case-queue-00'))).value.status,'방문예정');
    assert.deepEqual(pageErrors, []);
    console.log('PASS: all 9 list filters, search, dates, sorting, refresh, pagination, device modes and return, photo controls and retry, status, new/changed visit confirmation, cancellation, history, notification-only retry, linked tabs and integration controls');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
