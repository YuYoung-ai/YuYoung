import { googleSheetsValuesUrl, hospitalSheetsValuesUrl, parseHospitalSheet } from './hospital-sheets.mjs';

const slimAliases = [
  ['장비SN', '장비 SN', 'SN'], ['N-Care', 'NCare', 'N케어', '엔케어'], ['보증기한', '보증'],
  ['유/무상', '유무상', '유·무상'], ['노즐 재사용', '노즐재사용'], ['NS 충진 여부', 'NS충진여부', 'NS 충진'],
  ['NS 충진량', 'NS충진량'], ['젯 분사 판단', '젯분사 판단', '젯 분사'],
];
const reviewColumns = {
  hospitalName: ['병원명'], date: ['처리일'], sn: ['장비SN', '장비 SN', '장비 S/N', 'S/N(장비)', 'SN'],
  engineer: ['CS 담당자'], gubun: ['점검/AS', '점검/A/S', '구분'], cat: ['대분류'], type: ['유형'], part: ['교체품'],
  cost: ['교체비용'], detail: ['내용'], result: ['A/S 결과', 'AS 결과', '처리 결과', '처리결과'],
  remark: ['비고', '비고/특이사항', '특이사항', '비고 / 특이사항'], nozzleReuse: ['노즐 재사용'],
  nsFill: ['NS 충진 여부'], nsAmt: ['NS 충진량'], jet: ['젯 분사 판단'],
};
const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
});
const normalize = value => String(value ?? '').replace(/\s+/g, '').toLowerCase();

function headerName(headers, aliases) {
  const candidates = aliases.map(normalize);
  return candidates.map(candidate => headers.find(name => normalize(name) === candidate)).find(Boolean)
    || candidates.map(candidate => headers.find(name => normalize(name).includes(candidate))).find(Boolean);
}

function versionColumn(headers, name) {
  const index = headers.indexOf(name);
  return index < 0 ? -1 : headers.indexOf('Ver', index + 1);
}

function reviewMap(values) {
  if (values.length < 2) return new Map();
  if (values[0].slice(0, 3).join('|') !== 'recordId|version|json') throw new Error('Handover review headers did not match');
  return new Map(values.slice(1).map(([recordId, , data]) => [String(recordId ?? ''), JSON.parse(data)]));
}

export function dashboardHandoverRows(values, reviews) {
  const headerRow = values.slice(0, 6).findIndex(row => ['처리일', '병원명'].every(name => row.map(normalize).includes(name)));
  if (headerRow < 0) throw new Error('Handover dashboard headers did not match');
  const headers = values[headerRow].map(value => String(value ?? '').trim());
  const dateColumn = headers.indexOf('처리일'), hospitalColumn = headers.indexOf('병원명');
  if (dateColumn < 0 || hospitalColumn < 0) throw new Error('Handover dashboard columns did not match');
  const verIn = versionColumn(headers, 'HP_SN(IN)'), verOut = versionColumn(headers, 'HP_SN(OUT)');
  const revisions = reviewMap(reviews);
  const recordColumn = headerName(headers.filter(Boolean), ['기록 ID', '기록ID', 'recordId']);
  const columnCache = new Map(), data = [];
  let gap = 0;

  for (const cells of values.slice(headerRow + 1)) {
    const hasDate = String(cells[dateColumn] ?? '').trim() !== '';
    if (hasDate || String(cells[hospitalColumn] ?? '').trim()) gap = 0;
    else if (++gap === 20) break;
    if (!hasDate) continue;

    const raw = Object.create(null);
    headers.forEach((header, index) => { if (header) raw[header] = cells[index] ?? ''; });
    if (verIn >= 0) raw.VerIN = cells[verIn] ?? '';
    if (verOut >= 0) raw.VerOUT = cells[verOut] ?? '';
    const revision = revisions.get(String(raw[recordColumn] || ''));
    if (revision) {
      for (const [field, labels] of Object.entries(reviewColumns)) {
        const key = labels.find(label => Object.hasOwn(raw, label)) || labels[0];
        raw[key] = revision.source[field] || '';
      }
    }

    const keys = Object.keys(raw), signature = keys.join('\u001f');
    let aliases = columnCache.get(signature);
    if (!aliases) {
      aliases = slimAliases.map(options => headerName(keys, options));
      columnCache.set(signature, aliases);
    }
    const get = key => raw[key] || '';
    const [sn, ncare, warranty, paid, reuse, nsFill, nsAmt, jet] = aliases.map(get);
    data.push({
      date: get('처리일'), hosp: get('병원명'), fse: get('CS 담당자'), gubun: get('점검/AS'), cat: get('대분류'),
      type: get('유형'), part: get('교체품'), cost: get('교체비용'), detail: get('내용'), sn, ncare, warranty, paid,
      hpIn: get('HP_SN(IN)'), verIn: get('VerIN'), hpOut: get('HP_SN(OUT)'), verOut: get('VerOUT'),
      nozzleReuse: String(reuse).trim().toUpperCase() === 'O' ? 'O' : 'X', nsFill, nsAmt, jet,
    });
  }
  return data;
}

export function dashboardSheetsUrls(hospitalId, handoverId) {
  return {
    hospitals: hospitalSheetsValuesUrl(hospitalId, true),
    handover: googleSheetsValuesUrl(handoverId, "'현장 처리 현황(handover)'", 'FORMATTED_VALUE'),
    reviews: googleSheetsValuesUrl(handoverId, "'업무Handover검수'!A:C", 'UNFORMATTED_VALUE'),
    hospitalExtras: googleSheetsValuesUrl(handoverId, "'병원정보DB'!B901:J", 'FORMATTED_VALUE'),
  };
}

async function dashboardSnapshot(data, previousRevision, updated) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
  const rev = [...new Uint8Array(bytes, 0, 12)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const snapshot = { success: true, count: data.length, updated, rev };
  return rev === previousRevision ? { ...snapshot, nochange: true } : { ...snapshot, data };
}

export function createDashboardSheetsReader({ urls, readValues }) {
  if (!readValues || Object.values(urls).some(url => !url)) return null;
  return async ({ allRev, hospitalRev }) => {
    const signal = AbortSignal.timeout(8000);
    const [hospitalValues, handoverValues, reviewValues, hospitalExtras] = await Promise.all([
      readValues(urls.hospitals, { signal }), readValues(urls.handover, { signal }),
      readValues(urls.reviews, { signal, optionalSheet: true }),
      readValues(urls.hospitalExtras, { signal }),
    ]);
    const hospitalRows = parseHospitalSheet(hospitalValues);
    if (hospitalExtras.some(row => String(row[0] ?? '').trim())) {
      hospitalRows.push(...parseHospitalSheet([hospitalValues[0], ...hospitalExtras]));
    }
    const hospitals = hospitalRows.slice(0, 800).map(h => ({ n: h.name, ncare: h.ncare, r: h.region, sale: h.sales }));
    const updated = dateFormatter.format(new Date());
    const [all, hospdb] = await Promise.all([
      dashboardSnapshot(dashboardHandoverRows(handoverValues, reviewValues), allRev, updated),
      dashboardSnapshot(hospitals, hospitalRev, updated),
    ]);
    return { success: true, source: 'google-sheets', all, hospdb };
  };
}
