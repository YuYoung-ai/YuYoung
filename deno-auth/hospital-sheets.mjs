export const HOSPITAL_GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const range = "'병원정보DB'!B2:J900";
const encoder = new TextEncoder();
const cellError = /^#(?:REF!|N\/A|ERROR!|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!)$/;
const text = value => String(value ?? '').trim();

export function googleSheetsValuesUrl(spreadsheetId, sheetRange, valueRenderOption) {
  if (!/^[\w-]{20,100}$/.test(spreadsheetId || '')) return '';
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(sheetRange)}`);
  url.searchParams.set('valueRenderOption', valueRenderOption);
  return url.href;
}

export function hospitalSheetsValuesUrl(spreadsheetId, formatted = false) {
  return googleSheetsValuesUrl(spreadsheetId, range, formatted ? 'FORMATTED_VALUE' : 'UNFORMATTED_VALUE');
}

export function parseHospitalSheet(values) {
  const headers = [[0, '병원명'], [1, 'serialno'], [2, '지역'], [6, '영업담당자'], [7, 'as유무상'], [8, 'ncare']];
  const normalize = value => text(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!Array.isArray(values) || !Array.isArray(values[0]) || headers.some(([column, name]) => normalize(values[0][column]) !== name)) {
    throw new Error('Hospital source headers did not match');
  }
  const data = values.slice(1).filter(row => text(row[0])).map(row => {
    const fields = [0, 1, 2, 6, 7, 8].map(column => text(row[column] || ''));
    if (fields.some(value => cellError.test(value))) throw new Error('Hospital source contains spreadsheet errors');
    const [name, sn, region, sales, asType, ncare] = fields;
    return { name, sn, region, sales, asType, ncare };
  });
  if (!data.length) throw new Error('Hospital source is empty');
  return data;
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function encodeJson(value) {
  return base64url(encoder.encode(JSON.stringify(value)));
}

function readServiceAccount(raw) {
  let account;
  try { account = JSON.parse(raw); }
  catch { throw new Error('Hospital Sheets service account JSON is invalid'); }
  if (account?.type !== 'service_account' || !/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(account.client_email || '')) {
    throw new Error('Hospital Sheets service account is invalid');
  }
  const key = /^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/.exec(account.private_key || '');
  if (!key) throw new Error('Hospital Sheets service account key is invalid');
  return { email: account.client_email, key: Uint8Array.from(atob(key[1].replace(/\s/g, '')), c => c.charCodeAt(0)) };
}

export function createGoogleSheetsValuesReader({ serviceAccount, request }) {
  if (!serviceAccount) return null;
  let signingIdentity, access, pending;

  async function requestAccess(signal) {
    if (!signingIdentity) {
      const { email, key } = readServiceAccount(serviceAccount);
      signingIdentity = { email, key: await crypto.subtle.importKey('pkcs8', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']) };
    }
    const at = Math.floor(Date.now() / 1000);
    const input = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({
      iss: signingIdentity.email, scope, aud: HOSPITAL_GOOGLE_TOKEN_URL, iat: at, exp: at + 300,
    })}`;
    const signed = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingIdentity.key, encoder.encode(input));
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${base64url(new Uint8Array(signed))}`,
    });
    const response = await request(HOSPITAL_GOOGLE_TOKEN_URL, { method: 'POST', body, signal, redirect: 'error' });
    if (!response.ok) throw new Error(`Hospital Sheets OAuth failed (${response.status})`);
    const result = await response.json();
    if (typeof result.access_token !== 'string' || !result.access_token || !Number.isFinite(Number(result.expires_in))) {
      throw new Error('Hospital Sheets OAuth response is invalid');
    }
    access = { token: result.access_token, until: Date.now() + Math.max(0, Number(result.expires_in) - 60) * 1000 };
    return access.token;
  }

  function getAccess(signal) {
    if (access && access.until > Date.now()) return Promise.resolve(access.token);
    pending ||= requestAccess(signal).finally(() => { pending = null; });
    return pending;
  }

  return async function readValues(url, { signal = AbortSignal.timeout(8000), optionalSheet = false } = {}) {
    if (!url) throw new Error('Google Sheets source is not configured');
    const token = await getAccess(signal);
    const response = await request(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal, redirect: 'error' });
    if (!response.ok) {
      if (response.status === 401 && access?.token === token) access = null;
      if (optionalSheet && response.status === 400) {
        const { error } = await response.json();
        if (error?.status === 'INVALID_ARGUMENT' && /^Unable to parse range:/.test(error.message || '')) return [];
      }
      throw new Error(`Google Sheets values read failed (${response.status})`);
    }
    return (await response.json()).values || [];
  };
}

export function createHospitalSheetsReader({ spreadsheetId, serviceAccount = '', request = fetch, readValues = createGoogleSheetsValuesReader({ serviceAccount, request }) }) {
  if (!readValues) return null;
  const url = hospitalSheetsValuesUrl(spreadsheetId);
  return async function readHospitalSheets() {
    const data = parseHospitalSheet(await readValues(url));
    return { success: true, source: 'google-sheets', count: data.length, data };
  };
}

export async function hospitalReferenceRows(rows, existing) {
  const byKey = new Map(existing.filter(h => h.origin !== 'flow').map(h => [h.key, h]));
  return Promise.all(rows.map(async row => {
    const [name, sn, region, sales, asType, ncare] = ['name', 'sn', 'region', 'sales', 'asType', 'ncare'].map(field => text(row[field] || ''));
    const key = [name, sn, region].join('\u001f');
    let id = byKey.get(key)?.id;
    if (!id) {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(key)));
      id = 'hosp_' + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('').slice(0, 24);
    }
    return { id, key, name, sn, region, sales, asType, ncare };
  }));
}
