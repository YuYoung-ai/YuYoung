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
assert.ok(workerPath, 'Set QR_SCHEDULE_WORKER to an assembled Worker module.');
const probePath = workerPath + '.test.mjs';
const fixture = `<!doctype html><html lang="ko"><head><meta charset="utf-8">
${['baz-brand', 'hospital-work', 'work-reservations', 'qr-usability', 'qr-design', 'qr-staff-schedule', 'baz-theme', 'baz-quality', 'hospital-work-layout']
  .map(name => '<link rel="stylesheet" href="/css/' + name + '.css">').join('')}
</head><body class="staff-work qr-enhanced"><main><button id="qr-workflow-open"></button></main>
<script>
window.BazQrRuntime={api:'/_local/api',scheduleVersion:1};
window.BazWorkTabs={register(name,button,panel){panel.hidden=false;}};
window.BazAuth={name:()=> 'test-admin',token:()=> 'test-token'};
async function call(action,params){return (await fetch('/_local/api',{method:'POST',body:JSON.stringify({action,...params})})).json();}
window.BazWorkAPI={get:call,post:call,id:()=>crypto.randomUUID()};
</script><script src="/js/qr-design.js"></script><script src="/js/baz-qr-schedule.js"></script><script src="/js/baz-qr-workflow.js"></script></body></html>`;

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
    isolation, visitConfirmation:true, teamCaseVisibility:true, documentIntegration:false, now,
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
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/fixture') { res.setHeader('Content-Type','text/html; charset=utf-8'); return res.end(fixture); }
    if (pathname === '/_local/api') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks));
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
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify(result));
    }
    try {
      const type = path.extname(pathname) === '.css' ? 'text/css' : 'text/javascript';
      const contents = await fs.readFile(path.join(root, pathname));
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(contents);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath: process.env.BROWSER_EXECUTABLE});
    const page = await browser.newPage({viewport:{width:1440,height:950}});
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/fixture');
    await page.getByRole('button', {name:/변경 요청 2/}).click();
    await page.locator('[data-qr-select="case-preferred"]').click();
    await page.getByText('방문 일정 겹침', {exact:true}).waitFor();
    assert.equal(await page.getByRole('radio').count(), 3);
    assert.equal(await page.getByRole('radio').first().isDisabled(), true);
    assert.equal(await page.getByText('직접 일정 설정', {exact:true}).isVisible(), false);
    assert.match(await page.locator('.qr-change-note').innerText(), /오전 진료 중/);
    await page.getByRole('radio').nth(1).check();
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
    await page.getByLabel('방문일', {exact:true}).fill('2030-06-20');
    await page.getByLabel('시작 시간').fill('10:30');
    await page.getByLabel('종료 시간').fill('12:00');
    try { await page.getByText('방문 가능',{exact:true}).waitFor(); }
    catch (error) {
      console.error({availability: availabilityReads.at(-1), visibleCheck: await page.locator('.qr-schedule-check').innerText(), pageErrors});
      throw error;
    }
    assert.match(await page.locator('.qr-schedule-summary').innerText(), /10:30–12:00/);
    const overflow = await page.locator('#qr-case-detail').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 2, 'mobile detail has no horizontal overflow');
    await page.getByRole('button', {name:'변경 확정 및 고객 알림'}).click();
    await page.getByText('일정 확정 완료', {exact:true}).waitFor();
    await page.getByText('고객 알림 발송 실패', {exact:true}).waitFor();
    assert.equal((await kv.get(key('request','case-direct'))).value.reservationDurationMinutes, 90);
    await page.getByRole('button', {name:'알림 재시도'}).click();
    await page.getByText('시험 알림 기록 완료', {exact:true}).waitFor();
    assert.equal((await kv.get(key('request','case-direct'))).value.revision, 2);
    assert.deepEqual(pageErrors, []);
    console.log('PASS: preferred and direct scheduling, duration persisted, same-operation retry, history, notification-only retry, mobile layout');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
