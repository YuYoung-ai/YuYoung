import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createDashboardSheetsReader, dashboardHandoverRows, dashboardSheetsUrls } from '../deno-auth/dashboard-sheets.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const handoverGas = read('../handover_gas.gs');
const workGas = read('../hospital_work_kv_gas.gs');
function sourceFunction(source, name) {
  const begin = source.indexOf(`function ${name}(`), end = source.indexOf('\n}', begin);
  assert.ok(begin >= 0 && end > begin);
  return source.slice(begin, end + 2);
}

const headers = ['NO', '처리일', '병원명', 'CS 담당자', '점검/AS', '대분류', '유형', '교체품', '교체비용', '내용',
  'HP_SN(IN)', 'Ver', 'HP_SN(OUT)', 'Ver', 'ERP회수처리', '노즐 재사용', '장비SN', 'NS 충진 여부', 'NS 충진량',
  '젯 분사 판단', '장비 S/N 사진', 'A/S 결과', '비고', '기록 ID', '엔케어'];
const filled = (date, name, id, cost) => ['7', date, name, '엔지니어', 'A/S', '분류', '유형', '부품', cost, '상세',
  'HP099', '1.0', 'HP012', '2.0', 'FALSE', ' o ', '00023', '기준', '2', '정상', '', '수리', '비고', id, '가입'];
const values = [[], headers, filled('2026. 12. 1', 'A 병원', 'A', '₩100,000'), [],
  filled('2026. 12. 2', 'B 병원', 'B', '0'), filled('', '처리일 누락', 'C', '1'),
  ...Array.from({ length: 20 }, () => []), filled('2026. 12. 3', '빈 행 뒤의 병원', 'D', '1')];
const reviews = [['recordId', 'version', 'json'], ['B', 1, JSON.stringify({ version: 1, source: {
  date: '2026-12-03', hospitalName: '검수 병원', gubun: '점검', engineer: '검수 기사', type: '검수 유형',
  cost: '123,000', sn: '0123', nozzleReuse: 'X', nsFill: '아니오', nsAmt: '1', jet: '정상',
} })]];
function sheet(grid) {
  const width = grid.reduce((n, row) => Math.max(n, row.length), 0);
  return {
    getLastRow: () => grid.length, getLastColumn: () => width,
    getRange(row, col, height, width) {
      const result = Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => grid[row - 1 + r]?.[col - 1 + c] ?? ''));
      return { getDisplayValues: () => result.map(row => row.map(String)), getValues: () => result };
    },
  };
}
const legacy = {
  CONFIG: { HEADER_SCAN: 6, SHEET_NAME: 'Handover' }, sheet_: () => sheet(values),
  ss_: () => ({ getSheetByName: () => sheet(reviews) }), HW_REVIEW: 'review',
  HANDOVER_FIELD_COLS: { result: ['A/S 결과'], remark: ['비고'] }, REC_ID_COLS: ['기록 ID', '기록ID', 'recordId'],
};
vm.createContext(legacy);
const aliases = /var SLIM_ALIASES_=[\s\S]+?\];/.exec(handoverGas)[0];
vm.runInContext([
  /function norm_\(s\)\{[^\n]+/.exec(handoverGas)[0], aliases,
  ...['findHeader_', 'lastDataRow_', 'readAll_', 'pickH_', 'makeSlimMapper_', 'slim_'].map(name => sourceFunction(handoverGas, name)),
  sourceFunction(workGas, 'hwReviewRows_'),
].join('\n'), legacy);
const legacyAll = JSON.parse(vm.runInContext('JSON.stringify(hwReviewRows_(readAll_().rows).map(makeSlimMapper_()))', legacy));
assert.equal(legacyAll.length, 2);
assert.deepEqual(dashboardHandoverRows(values, reviews), legacyAll);
assert.equal(legacyAll[0].verIn, '1.0');
assert.equal(legacyAll[0].verOut, '2.0');
assert.equal(legacyAll[1].hosp, '검수 병원');
assert.equal(legacyAll[1].cost, '123,000');
assert.equal(dashboardHandoverRows(values, [])[1].hosp, 'B 병원');

const hospitalRows = [['병원명', 'Serial No.', '지역', '주소', '최근 점검일자', '점검 상태', '영업 담당자', 'AS 유/무상', 'N-CARE'],
  ['A 병원', '00023', '서울', '', '', '', '담당자', '', '가입']];
const hospitals = [{ n: 'A 병원', ncare: '가입', r: '서울', sale: '담당자' }, { n: '별도 등록 병원', ncare: '', r: '', sale: '' }];
const rev = data => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 24);
const urls = dashboardSheetsUrls('fixture-hospital-workbook-1234', 'fixture-handover-workbook-1234');
const inputs = new Map([[urls.hospitals, hospitalRows], [urls.handover, values], [urls.reviews, reviews],
  [urls.hospitalExtras, [['별도 등록 병원', '00090']]]]);
const calls = [];
const readDashboard = createDashboardSheetsReader({ urls, readValues: async (url, options) => {
  calls.push(url);
  assert.equal(!!options.optionalSheet, url === urls.reviews);
  assert.ok(options.signal instanceof AbortSignal);
  return inputs.get(url);
} });
const same = await readDashboard({ allRev: rev(legacyAll), hospitalRev: rev(hospitals) });
assert.equal(same.all.nochange, true);
assert.equal(same.hospdb.nochange, true);
assert.deepEqual(calls, Object.values(urls));
const data = await readDashboard({});
assert.deepEqual(data.all.data, legacyAll);
assert.deepEqual(data.hospdb.data, hospitals);
assert.equal(data.source, 'google-sheets');
assert.equal(calls.length, 8, 'each refresh reads all four Google Sheets ranges');

let finishLegacy, finishManual, requestCount = 0, booted;
const html = read('../dashboard-pc.html');
const refreshButton = { disabled: false };
const browser = {
  HANDOVER_URL: 'legacy', DASHBOARD_WORKER_URL: 'worker', DASH_TIMEOUT_POLL: 12000,
  DASH_LOAD_GENERATION: 0, DASH_LOAD_IN_FLIGHT: null, DASH_LOAD_FORCE: false, DATA_READY: true,
  RAW: [], HOSPDB: [], DASH_DATA_REV: '', HOSPDB_REV: '', EX_HISTORY_STATE: null, CACHE_KEY: 'cached',
  window: { BazAuth: {} }, BazAuth: { token: () => 'session' }, document: { getElementById: () => refreshButton },
  localStorage: { getItem: () => null, setItem() {} }, toast() {},
  loadHospDB: () => new Promise(resolve => { finishLegacy = resolve; }),
  fetchAllRetry() { throw new Error('A superseded initial query started another request'); },
  fetchTimeout: (_url, _budget, init) => {
    assert.equal(JSON.parse(init.body).action, 'dashboard_refresh');
    requestCount++;
    return new Promise(resolve => { finishManual = resolve; });
  },
  boot(result) { booted = result; }, exRefreshHistoryForHospitalDB_() {},
};
vm.createContext(browser);
vm.runInContext(['refreshDashboardFromSheets_', 'loadData'].map(name => sourceFunction(html, name)).join('\n'), browser);
const oldRequest = browser.loadData(false);
const manualRequest = browser.loadData(true);
assert.equal(browser.loadData(true), manualRequest);
assert.equal(refreshButton.disabled, true);
assert.equal(requestCount, 1);
finishManual(data);
assert.equal(await manualRequest, true);
assert.equal(refreshButton.disabled, false);
assert.deepEqual(booted.data, legacyAll);
finishLegacy(true);
assert.equal(await oldRequest, false);
assert.deepEqual(booted.data, legacyAll);
console.log('PASS: legacy Handover formatting, review overlays, row bounds, and exact revision parity');
