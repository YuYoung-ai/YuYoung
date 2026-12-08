import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { googleSheetsValuesUrl } from '../deno-auth/hospital-sheets.mjs';
import { createInspectionSourceReader, inspectionSourceReply, isInspectionSourceSheetsUrl, readInspectionLinkSource } from '../deno-auth/inspection-source-sheets.mjs';

const spreadsheetId = 'fixture-handover-spreadsheet';
const tab = "'현장 처리 현황(handover)'";
const headers = ['NO','처리일','병원명','CS 담당자','점검/A/S','대분류','유형','교체품','교체비용','내용',
  '장비 S/N','AS 결과','비고/특이사항','노즐재사용','NS 충진','NS충진량','젯 분사','기록ID','원본 저장 정보','PDF 링크','PDF 정보'];
const context = { recordId: 'record_fixture', hospital: '가상 의원', date: '2026-12-07', sn: 'BVB105' };
const pdf = { fileId:'fixture_file', url:'https://drive.google.com/file/d/fixture_file/view?resourcekey=key', revision:3,
  uploadId:'fixture_upload', sha256:'0'.repeat(64), sourceBasis:{v:1,fingerprint:'1'.repeat(64)} };
const row = ['7','2026. 12. 7',' 가상_의원 ','김 기사 ',' ａ / ｓ ','분류','유형','부품','₩100,000','첫 줄\r\n둘째 줄 ',
  '０００２３、ＢＶＢ１０５','수리','비고',' o ','기준','2','정상',context.recordId,
  JSON.stringify({createdBy:'가상 작성자',createdAt:'2026-12-07T07:13:29.608Z'}),pdf.url,JSON.stringify(pdf)];
const previous = [...row];
previous[17] = 'another_fixture';

let grid = [[], headers, previous, [], row];
let afterIds, calls = [];
const readSource = createInspectionSourceReader({ spreadsheetId, readValues: async (input, { signal }) => {
  const url = new URL(input);
  const a1 = decodeURIComponent(url.pathname.split('/values/')[1]);
  assert.ok(isInspectionSourceSheetsUrl(url, spreadsheetId) || a1 === tab);
  assert.ok(signal instanceof AbortSignal);
  calls.push(a1);
  if (a1 === tab) return grid;
  if (a1 === tab + '!1:6') return grid.slice(0, 6);
  if (a1 === tab + '!AD3:AD') return [];
  if (a1 === tab + '!R3:R') {
    const ids = grid.slice(2).map(cells => cells[17] ? [cells[17]] : []);
    afterIds?.();
    return ids;
  }
  const rowIndex = Number(a1.split('!')[1].split(':')[0]) - 1;
  return grid[rowIndex] ? [grid[rowIndex]] : [];
} });

const legacy = vm.createContext({ Utilities:{DigestAlgorithm:{SHA_256:1}, Charset:{UTF_8:1},
  computeDigest(_algorithm, value){ return [...createHash('sha256').update(value, 'utf8').digest()]; } } });
for (const file of ['handover_gas.gs','hospital_work_gas.gs','handover_inspection_pdf_gas.gs','inspection_delivery_gas.gs']) {
  vm.runInContext(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), legacy, { filename:file });
}
const rawRow = cells => Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? '']));
function expected(cells) {
  const raw = rawRow(cells);
  return JSON.parse(JSON.stringify(legacy.inspectionDeliveryReceipt_({source:legacy.hwSource_(raw),pdf:legacy.inspectionPdfStored_(raw,true)})));
}
function omitTimestamps(receipt) {
  const clone = structuredClone(receipt);
  for (const value of Object.values(clone.basis)) delete value.capturedAt;
  return clone;
}

const first = await readSource(context);
assert.deepEqual(omitTimestamps(first), omitTimestamps(expected(row)));
assert.deepEqual(calls, [tab + '!1:6', tab + '!AD3:AD', tab + '!R3:R', tab + '!5:5']);
assert.equal(first.pdfRevision, 3);
assert.notEqual(first.basis.standard.fingerprint, first.basis.simplified.fingerprint);

// A delete between the ID scan and row read must never return the subsequent record.
afterIds = () => { grid.splice(2, 1); afterIds = null; };
grid.push(previous);
calls = [];
assert.deepEqual(omitTimestamps(await readSource(context)), omitTimestamps(first));
assert.deepEqual(calls, [tab + '!1:6', tab + '!AD3:AD', tab + '!R3:R', tab + '!5:5', tab + '!1:6', tab + '!AD3:AD', tab + '!R3:R', tab + '!4:4']);

row[9] = '시트에서 직접 수정한 내용';
row[20] = '';
const edited = await readSource(context);
assert.deepEqual(omitTimestamps(edited), omitTimestamps(expected(row)));
assert.notEqual(edited.version, first.version);
assert.equal(edited.pdfRevision, 0);
const linkContext={ ...context,hospitalName:context.hospital };
calls=[];
assert.deepEqual(await readInspectionLinkSource(readSource,linkContext),edited.source);
assert.deepEqual(calls,[tab]);
await assert.rejects(readInspectionLinkSource(null,linkContext),{code:'SOURCE_UNAVAILABLE',retryable:true});
await assert.rejects(readInspectionLinkSource(() => { throw new Error('network'); },linkContext),{code:'SOURCE_UNAVAILABLE',retryable:true});
await assert.rejects(readInspectionLinkSource(readSource,{...linkContext,sn:'OTHER-DEVICE'}),{code:'SOURCE_CHANGED',retryable:false});
await assert.rejects(readSource({...context, sn:'OTHER-DEVICE'}), { code:'SOURCE_CHANGED' });
await assert.rejects(readSource({...context, hospital:'다른 병원'}), { code:'SOURCE_CHANGED' });
await assert.rejects(readSource({...context, date:'2026-12-08'}), { code:'SOURCE_CHANGED' });
await assert.rejects(readSource({...context, recordId:'missing_fixture'}), { code:'SOURCE_CHANGED' });
const duplicate = [...row];
duplicate[17] = context.recordId.toUpperCase();
grid.push(duplicate);
await assert.rejects(readSource(context), { message:'Handover 기록 ID가 중복되어 있습니다.' });
grid.pop();
row[20] = '<invalid>';
await assert.rejects(readSource(context), { code:'SOURCE_INVALID' });
row[20] = '';

for (const range of [tab+'!A1:B30', tab+'!R3:W', tab+'!1:2', "'병원정보DB'!1:6"]) {
  assert.equal(isInspectionSourceSheetsUrl(new URL(googleSheetsValuesUrl(spreadsheetId, range, 'FORMATTED_VALUE')), spreadsheetId), false);
}
const header = googleSheetsValuesUrl(spreadsheetId, tab+'!1:6', 'FORMATTED_VALUE');
assert.equal(isInspectionSourceSheetsUrl(new URL(header), 'other-handover-spreadsheet'), false);
assert.equal(isInspectionSourceSheetsUrl(new URL(header + '&extra=true'), spreadsheetId), false);

const json = (body, status) => Response.json(body, { status, headers:{'Cache-Control':'no-store'} });
const denied = await inspectionSourceReply({ ...context, token:'invalid' }, async () => ({ok:false}), () => assert.fail('unauthenticated read'), json);
assert.equal(denied.status, 401);
const noLevel = await inspectionSourceReply(context, async () => ({ok:true,level:0}), () => assert.fail('level zero read'), json);
assert.equal(noLevel.status, 401);
const verify = async () => ({ok:true,level:1});
const ok = await inspectionSourceReply(context, verify, readSource, json);
assert.equal(ok.status, 200);
assert.match(ok.headers.get('Server-Timing'), /^work;dur=\d+$/);
assert.equal(ok.headers.get('Cache-Control'), 'no-store');
assert.deepEqual(omitTimestamps((await ok.json()).receipt), omitTimestamps(edited));
const disabled = await inspectionSourceReply(context, verify, null, json);
assert.equal(disabled.status, 503);
assert.equal((await disabled.json()).retryable, true);
const refused = await inspectionSourceReply({...context,sn:'WRONG'}, verify, readSource, json);
assert.equal(refused.status, 409);
assert.equal((await refused.json()).retryable, false);
const unavailable = await inspectionSourceReply(context, verify, () => {throw new Error('upstream timeout');}, json);
assert.equal(unavailable.status, 502);
assert.equal((await unavailable.json()).retryable, true);
console.log('PASS: GAS source/receipt parity, changed data and PDF revision, row movement, identity, allowlisted reads and access control');

grid=[[],headers,previous,[],[...row]];
const confirmed=grid[4];
const fp='7'.repeat(24);
confirmed[18]=JSON.stringify({recordId:context.recordId,operationFingerprint:fp,committed:false});
await assert.rejects(readSource(context,{publicationFingerprint:fp}),{code:'SHEET_UNCONFIRMED'});
const headerOnly=[...headers];headerOnly[19]='';headerOnly[20]='';grid[1]=headerOnly;
const meta={recordId:context.recordId,operationFingerprint:fp,committed:true,createdAt:'2026-12-07T00:00:00Z',snapshot:{recordId:context.recordId,version:edited.version}};
confirmed[18]=JSON.stringify(meta);
const recovered=await readSource(context,{publicationFingerprint:fp});
assert.equal(recovered.version,edited.version);
await assert.rejects(readSource(context,{publicationFingerprint:'8'.repeat(24)}),{code:'SHEET_UNCONFIRMED'});
console.log('PASS: committed row only, original fingerprint, no legacy PDF columns needed');
