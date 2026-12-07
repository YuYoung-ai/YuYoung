import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import {
  createHospitalSheetsReader, HOSPITAL_GOOGLE_TOKEN_URL, hospitalReferenceRows, hospitalSheetsValuesUrl, parseHospitalSheet,
} from '../deno-auth/hospital-sheets.mjs';

const spreadsheetId = 'fixture-spreadsheet-for-hospital-12345';
const headers = ['병원명', 'Serial No.', '지역', '주소', '최근 점검일자', '점검 상태', '영업 담당자', 'AS 유/무상', 'N-CARE'];
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const email = 'fixture@hospital-sheets.iam.gserviceaccount.com';
const serviceAccount = JSON.stringify({ type: 'service_account', client_email: email, private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }) });
assert.equal(createHospitalSheetsReader({}), null);
assert.equal(hospitalSheetsValuesUrl('path/elsewhere'), '');
assert.throws(() => parseHospitalSheet([headers]), /empty/);
assert.throws(() => parseHospitalSheet([[], ['A']]), /headers/);
assert.throws(() => parseHospitalSheet([headers, ['#REF!']]), /spreadsheet errors/);

let tokens = 0, reads = 0, apiStatus = 200;
const read = createHospitalSheetsReader({ spreadsheetId, serviceAccount, request: async (url, init) => {
  if (url === HOSPITAL_GOOGLE_TOKEN_URL) {
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [head, body, signature] = init.body.get('assertion').split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(body, 'base64url'));
    assert.equal(claims.iss, email);
    assert.equal(claims.aud, HOSPITAL_GOOGLE_TOKEN_URL);
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly');
    assert.equal(claims.exp - claims.iat, 300);
    assert.equal(verify('RSA-SHA256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(signature, 'base64url')), true);
    return Response.json({ access_token: `token-${++tokens}`, expires_in: 3600 });
  }
  assert.equal(url, hospitalSheetsValuesUrl(spreadsheetId));
  assert.equal(decodeURIComponent(new URL(url).pathname).split('/values/')[1], "'병원정보DB'!B2:J900");
  assert.equal(new URL(url).searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
  assert.equal(init.headers.Authorization, `Bearer token-${tokens}`);
  assert.equal(init.cache, 'no-store');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  reads++;
  return Response.json({ values: [headers, [], [' 병원 A ', '', ' 서울 ', '', '', '', '', `유상 ${reads}`, '가입']] }, { status: apiStatus });
} });

const first = await read();
const second = await read();
assert.equal(first.source, 'google-sheets');
assert.equal(first.count, 1);
assert.deepEqual(first.data[0], { name: '병원 A', sn: '', region: '서울', sales: '', asType: '유상 1', ncare: '가입' });
assert.equal(second.data[0].asType, '유상 2');
assert.equal(tokens, 1);
assert.equal(reads, 2);
apiStatus = 401;
await assert.rejects(read, /401/);
apiStatus = 200;
assert.equal((await read()).count, 1);
assert.equal(tokens, 2);
const [saved] = await hospitalReferenceRows(first.data, [{ key: '병원 A\u001f\u001f서울', id: 'existing-id' }]);
assert.equal(saved.id, 'existing-id');
const [created] = await hospitalReferenceRows(first.data, [{ key: saved.key, id: 'flow-id', origin: 'flow' }]);
assert.match(created.id, /^hosp_[0-9a-f]{24}$/);
console.log('PASS: signed read-only OAuth, fresh Sheets reads, validated source and compatible hospital IDs');
