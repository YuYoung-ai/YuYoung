import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [baselinePath, outputPath] = process.argv.slice(2);
if (!baselinePath || !outputPath) throw new Error('Usage: node assemble-inspection-source-worker.mjs BASELINE.mjs CANDIDATE.mjs');
const [baseline, auth, reader] = await Promise.all([
  readFile(baselinePath, 'utf8'),
  readFile(new URL('./main.ts', import.meta.url), 'utf8'),
  readFile(new URL('./inspection-source-sheets.mjs', import.meta.url), 'utf8'),
]);
let worker = baseline.replaceAll('\r\n', '\n');

function replace(anchor, replacement) {
  if (worker.split(anchor).length !== 2) throw new Error('Missing or ambiguous Worker anchor: ' + anchor);
  worker = worker.replace(anchor, () => replacement);
}

function sourceFrom(pattern) {
  const matches = [...auth.matchAll(pattern)];
  if (matches.length !== 1) throw new Error('Missing or ambiguous source: ' + pattern);
  return matches[0][0];
}

const exports = ['createInspectionSourceReader', 'inspectionSourceReply', 'isInspectionSourceSheetsUrl'].join(', ');
const config = sourceFrom(/^const readInspectionSource = [^;]+;/gm);
const route = sourceFrom(/^  if \(action === 'work_inspection_pdf_source'\) [^;]+;/gm);
const sheetsOpen = 'dashboardSheetsUrls, createDashboardSheetsReader } = (() => {';
const sheetsReturn = 'dashboardSheetsUrls, createDashboardSheetsReader };';
replace(sheetsOpen, sheetsOpen.replace(' }', ', googleSheetsValuesUrl }'));
replace(sheetsReturn, sheetsReturn.replace(' };', ', googleSheetsValuesUrl };'));
const app = 'function createApplication(runtime) {';
const moduleSource = reader.replace(/^import [^\r\n]+\r?\n/, '').replace(/^export /gm, '');
replace(app, `const { ${exports} } = (() => {\n${moduleSource}\nreturn { ${exports} };\n})();\n${app}`);
const dashboardHandler = '  async function dashboardRefresh(';
replace(dashboardHandler, config.split('\n').map(line => '  ' + line).join('\n') + '\n' + dashboardHandler);
const workRoute = '    if (action.startsWith("work_")) return workForward(action, p);';
replace(workRoute, '  ' + route + '\n' + workRoute);

const transport = 'function liveTransport(gasUrl, network, qrSurveyUrl = "", sheetsUrls = new Set()) {';
replace(transport, transport.replace('Set())', 'Set(), inspectionSheetId = "")'));
replace('sheetsUrls.has(u.href)', 'sheetsUrls.has(u.href) || isInspectionSourceSheetsUrl(u, inspectionSheetId)');
const transportConfig = 'env.QR_AS_ENABLED === "true" ? env.QR_AS_SURVEY_URL : "", sheetsUrls)';
replace(transportConfig, transportConfig.slice(0, -1) + ', env.INSPECTION_SOURCE_SHEETS_ENABLED === "true" && env.HOSPITAL_DB_GOOGLE_SERVICE_ACCOUNT ? env.DASHBOARD_HANDOVER_SPREADSHEET_ID : "")');

const release = [...worker.matchAll(/(var release = [^\n]*\? ")[0-9a-f]{64}(" : "development")/g)];
if (release.length !== 1) throw new Error('Missing or ambiguous Worker release marker');
replace(release[0][0], release[0][1] + createHash('sha256').update(worker).digest('hex') + release[0][2]);
await writeFile(outputPath, worker);
