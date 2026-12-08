import { googleSheetsValuesUrl } from './hospital-sheets.mjs';

const sheet = "'현장 처리 현황(handover)'";
const headerRange = '1:6';
const recordLabels = ['기록 ID', '기록ID', 'recordId'];
const serialLabels = ['장비SN', '장비 SN', '장비 S/N', 'S/N(장비)', 'SN'];
const pdfLink = 'PDF 링크', pdfInfo = 'PDF 정보';
const recordPattern = /^[A-Za-z0-9_-]{8,90}$/;
const currentIdRange = 'AD3:AD';
const normalizeHeader = value => String(value ?? '').replace(/\s+/g, '').toLowerCase();
const normalizeDate = value => {
  const match = String(value ?? '').match(/(\d{4})[-.\/]\s*(\d{1,2})[-.\/]\s*(\d{1,2})/);
  return match ? [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-') : '';
};
const normalizeHospital = value => value.normalize('NFKC').replace(/[\s_]+/g, '').replace(/의원/g, '').toLowerCase();
const serials = value => value.normalize('NFKC').toUpperCase().split(/[,;\s/|、，]+/).filter(Boolean);
const encoder = new TextEncoder();

function sourceUrl(spreadsheetId, range) {
  return googleSheetsValuesUrl(spreadsheetId, sheet + '!' + range, 'FORMATTED_VALUE');
}

// The Worker transport accepts only these generated, read-only Handover ranges.
export function isInspectionSourceSheetsUrl(url, spreadsheetId) {
  if (!spreadsheetId || url.origin !== 'https://sheets.googleapis.com') return false;
  const prefix = '/v4/spreadsheets/' + spreadsheetId + '/values/';
  if (!url.pathname.startsWith(prefix)) return false;
  let a1;
  try { a1 = decodeURIComponent(url.pathname.slice(prefix.length)); }
  catch { return false; }
  if (!a1.startsWith(sheet + '!')) return false;
  const range = a1.slice(sheet.length + 1);
  const idColumn = /^([A-Z]{1,3})[2-7]:\1$/;
  const singleRow = /^([1-9]\d{0,6}):\1$/;
  return (range === headerRange || idColumn.test(range) || singleRow.test(range)) && url.href === sourceUrl(spreadsheetId, range);
}

function label(headers, aliases) {
  const names = aliases.map(normalizeHeader);
  for (const name of names) {
    const exact = headers.find(header => normalizeHeader(header) === name);
    if (exact) return exact;
  }
  for (const name of names) {
    const partial = headers.find(header => normalizeHeader(header).includes(name));
    if (partial) return partial;
  }
  return '';
}

function columnName(index) {
  let name = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

class InspectionSourceError extends Error {
  constructor(code, message, status, retryable = false) {
    super(message);
    Object.assign(this, { code, status, retryable });
  }
}

function sourceReadError(stage, error) {
  const kind = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'deadline' : 'upstream';
  const failure = new InspectionSourceError('SOURCE_UNAVAILABLE', '시트 원본 조회 연결이 지연되고 있습니다. 보관된 PDF로 다시 확인해 주세요.', 502, true);
  failure.sourceStage = stage;
  failure.sourceFailure = kind;
  return failure;
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function storedPdf(value) {
  if (!value) return null;
  let pdf;
  try { pdf = JSON.parse(value); } catch { /* Report the standard metadata error below. */ }
  if (!pdf?.fileId || !/^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]+\/view(?:\?resourcekey=[A-Za-z0-9_-]+)?$/.test(pdf.url || '') ||
      !pdf.url.includes('/' + pdf.fileId + '/') || !pdf.sha256 || !pdf.revision) {
    throw new InspectionSourceError('SOURCE_INVALID', 'PDF 파일 정보를 확인하세요.', 409);
  }
  const out = {
    fileId: String(pdf.fileId), url: String(pdf.url), filename: String(pdf.filename || 'AS_점검_내역서.pdf').slice(0, 240),
    bytes: Number(pdf.bytes) || 0, sha256: String(pdf.sha256), revision: Number(pdf.revision), uploadedAt: String(pdf.uploadedAt || ''),
    uploadedBy: String(pdf.uploadedBy || ''), uploadId: String(pdf.uploadId || ''),
  };
  if (pdf.sourceBasis?.v === 1 && /^[a-f0-9]{64}$/.test(pdf.sourceBasis.fingerprint || '')) out.sourceBasis = pdf.sourceBasis;
  return out;
}

// Field order, display values, and hashes match hwSource_ and inspectionPdfBasis_ in GAS.
async function receiptForRow(headers, cells, context) {
  const raw = Object.create(null);
  headers.forEach((header, i) => { if (header) raw[header] = String(cells[i] ?? ''); });
  const keys = Object.keys(raw);
  const read = (...aliases) => raw[label(keys, aliases)] || '';
  const kind = (read('점검/AS', '점검/A/S', '구분') || raw['점검/AS'] || '').normalize('NFKC').trim();
  const source = {
    date: normalizeDate(raw['처리일']), hospitalName: raw['병원명'] || '', engineer: raw['CS 담당자'] || '',
    sn: read(...serialLabels), gubun: /^a\s*\/?\s*s$/i.test(kind) ? 'A/S' : kind,
    cat: raw['대분류'] || '', type: raw['유형'] || '', part: raw['교체품'] || '', cost: raw['교체비용'] || '',
    detail: raw['내용'] || '', result: read('A/S 결과', 'AS 결과', '처리 결과', '처리결과'),
    remark: read('비고', '비고/특이사항', '특이사항', '비고 / 특이사항'),
    nozzleReuse: read('노즐 재사용', '노즐재사용'), nsFill: read('NS 충진 여부', 'NS충진여부', 'NS 충진'),
    nsAmt: read('NS 충진량', 'NS충진량'), jet: read('젯 분사 판단', '젯분사 판단', '젯 분사'),
  };
  const sourceSerials = serials(source.sn), requestedSerials = serials(context.sn);
  const sameSerial = sourceSerials.some(value => requestedSerials.includes(value)) || (!sourceSerials.length && !requestedSerials.length);
  const recordId = read(...recordLabels).trim();
  if (recordId !== context.recordId || normalizeHospital(source.hospitalName) !== normalizeHospital(context.hospital) ||
      source.date !== normalizeDate(context.date) || !sameSerial || !['A/S', '점검'].includes(source.gubun)) {
    throw new InspectionSourceError('SOURCE_CHANGED', '내역서와 Handover의 병원·처리일·S/N 또는 기록 ID가 다릅니다. Handover 기록 연결 변경에서 원본을 선택하세요.', 409);
  }
  source.schemaVersion = 2;
  source.version = (await digest(JSON.stringify(source))).slice(0, 24);
  source.bodyVersion = source.version;
  const original = read('원본 저장 정보');
  if (original) {
    try {
      const saved = JSON.parse(original);
      source.originalAuthor = saved.createdBy || '';
      source.createdAt = saved.createdAt || '';
    } catch { /* Older records can lack original save metadata. */ }
  }
  if (context.publicationFingerprint) {
    let meta;
    try { meta=JSON.parse(original); } catch {}
    if (!meta?.committed || meta.recordId!==recordId || meta.operationFingerprint!==context.publicationFingerprint ||
        meta.snapshot?.recordId!==recordId || meta.snapshot?.version!==source.version) {
      throw new InspectionSourceError('SHEET_UNCONFIRMED','시트 원본의 확정 정보를 확인 중입니다.',503,true);
    }
    source.recordId=recordId;
    return {recordId,source,version:source.version};
  }
  const pdf = storedPdf(read(pdfInfo));
  if (pdf) source.pdf = pdf;
  source.recordId = recordId;

  const names = ['hospitalName','date','sn','engineer','gubun','cat','type','part','cost','detail','result','remark','nozzleReuse','nsFill','nsAmt','jet'];
  const fields = Object.fromEntries(await Promise.all(names.map(async name => [
    name, await digest(String(source[name] || '').replace(/\r\n?/g, '\n').trim()),
  ])));
  const printed = ['hospitalName','date','sn','gubun','cat','type','part','cost','detail','result','remark'];
  const identity = { hospital: source.hospitalName, date: source.date, sn: source.sn };
  const capturedAt = new Date().toISOString();
  async function basis(format, fieldsToPrint) {
    const relevant = Object.fromEntries(fieldsToPrint.map(name => [name, fields[name]]));
    return { v: 1, recordId, identity, fields, fingerprint: await digest(JSON.stringify(relevant)), capturedAt, format, template: 1 };
  }
  const [standard, simplified] = await Promise.all([basis('standard', [...printed, 'engineer']), basis('simplified', printed)]);
  return { recordId, source, version: source.version, pdfRevision: pdf ? pdf.revision : 0, basis: { standard, simplified } };
}

export function createInspectionSourceReader({ spreadsheetId, readValues }) {
  const headersUrl = sourceUrl(spreadsheetId, headerRange);
  if (!readValues || !headersUrl) return null;
  return async (context, { coherent = false,publicationFingerprint } = {}) => {
    const { recordId, hospital, date, sn = '' } = context;
    if (typeof recordId !== 'string' || !recordPattern.test(recordId) || typeof hospital !== 'string' || !hospital.trim() ||
        typeof date !== 'string' || !normalizeDate(date) || typeof sn !== 'string') {
      throw new InspectionSourceError('SOURCE_REQUIRED', 'Handover 기록 ID와 병원·처리일·S/N을 확인하세요.', 400);
    }
    const signal = AbortSignal.timeout(8000);
    async function read(range, stage) {
      try { return await readValues(sourceUrl(spreadsheetId, range), { signal }); }
      catch (error) { throw sourceReadError(stage, error); }
    }
    function findHeader(top) {
      const headerIndex = top.slice(0, 6).findIndex(row => {
        const names = row.map(normalizeHeader);
        return names.includes('처리일') && names.includes('병원명');
      });
      const headers = (top[headerIndex] || []).map(value => String(value ?? '').trim());
      const idIndex = headers.indexOf(label(headers.filter(Boolean), recordLabels));
      if (idIndex < 0 || (!publicationFingerprint && (!label(headers.filter(Boolean), [pdfLink]) || !label(headers.filter(Boolean), [pdfInfo])))) {
        throw new InspectionSourceError('SOURCE_INVALID', 'Handover 기록 ID 또는 PDF 열을 확인하세요.', 409);
      }
      return {headerIndex, headers, idIndex};
    }
    function requireUnique(matches) {
      if (matches.length !== 1) {
        throw new InspectionSourceError('SOURCE_CHANGED', matches.length ? 'Handover 기록 ID가 중복되어 있습니다.' :
          '해당 Handover 기록이 없습니다. 먼저 현장 처리 내용을 시트에 기록하세요.', 409);
      }
    }
    if (coherent) {
      // Linking a previously rendered PDF needs a fresh source. Fetch the same
      // Handover values range already used by the dashboard in one request.
      let rows;
      try { rows = await readValues(googleSheetsValuesUrl(spreadsheetId, sheet, 'FORMATTED_VALUE'), { signal }); }
      catch (error) { throw sourceReadError('sheet-snapshot', error); }
      const {headerIndex, headers, idIndex} = findHeader(rows);
      const matches = rows.slice(headerIndex + 1).filter(cells => String(cells[idIndex] ?? '').toLowerCase() === recordId.toLowerCase());
      requireUnique(matches);
      return receiptForRow(headers, matches[0], {recordId, hospital, date, sn,publicationFingerprint});
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      // Read the current production layout in parallel. Use the actual header
      // to select the column if somebody has moved it or moved the header row.
      const headerRead = read(headerRange, 'headers');
      const hintedIds = read(currentIdRange, 'record-id').catch(() => null);
      const top = await headerRead;
      const {headerIndex, headers, idIndex} = findHeader(top);
      const first = headerIndex + 2, column = columnName(idIndex);
      const idsRange = column + first + ':' + column;
      const hinted = idsRange === currentIdRange ? await hintedIds : null;
      const ids = hinted || await read(idsRange, 'record-id');
      const matches = [];
      ids.forEach(([id], index) => {
        if (String(id ?? '').toLowerCase() === recordId.toLowerCase()) matches.push({ id: String(id), row: first + index });
      });
      requireUnique(matches);
      const [{ row, id }] = matches;
      const [cells] = await read(row + ':' + row, 'record-row');
      if (String(cells?.[idIndex] ?? '') === id) return receiptForRow(headers, cells, { recordId, hospital, date, sn,publicationFingerprint });
    }
    throw new InspectionSourceError('SOURCE_BUSY', 'Handover 행이 이동 중입니다. 원본을 다시 확인하고 있습니다.', 503, true);
  };
}

export async function readInspectionLinkSource(readSource, { recordId, hospitalName, date, sn }) {
  if (!readSource) throw new InspectionSourceError('SOURCE_UNAVAILABLE', '직접 원본 조회를 사용할 수 없습니다.', 503, true);
  try {
    return (await readSource({ recordId, hospital: hospitalName, date, sn }, { coherent: true })).source;
  } catch (error) {
    if (error instanceof InspectionSourceError) throw error;
    throw new InspectionSourceError('SOURCE_UNAVAILABLE', '시트 원본 조회 연결이 지연되고 있습니다. 보관된 PDF로 다시 확인해 주세요.', 502, true);
  }
}

export async function inspectionSourceReply(payload, verifyToken, readSource, json) {
  const actor = await verifyToken(String(payload.token || ''));
  if (!actor.ok || !(Number(actor.level) >= 1)) {
    return json({ success: false, code: 'AUTH_REQUIRED', error: '로그인이 필요합니다. 다시 로그인하세요.' }, 401);
  }
  if (!readSource) return json({ success: false, code: 'SOURCE_UNAVAILABLE', retryable: true, error: '직접 원본 조회를 사용할 수 없습니다.' }, 503);
  const started = performance.now();
  try {
    const receipt = await readSource(payload);
    const serverMs = Math.round(performance.now() - started);
    const response = json({ success: true, receipt, serverMs }, 200);
    response.headers.set('Server-Timing', `work;dur=${serverMs}`);
    return response;
  } catch (error) {
    if (error instanceof InspectionSourceError) {
      return json({ success: false, code: error.code, retryable: error.retryable, error: error.message }, error.status);
    }
    return json({ success: false, code: 'SOURCE_UNAVAILABLE', retryable: true, error: '시트 원본 조회 연결이 지연되고 있습니다.' }, 502);
  }
}
