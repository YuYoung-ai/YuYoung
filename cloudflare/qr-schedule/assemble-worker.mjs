import fs from 'node:fs/promises';

const [baseline, output] = process.argv.slice(2);
if (!baseline || !output || baseline === output) {
  throw Error('Usage: node assemble-worker.mjs BASELINE.mjs OUTPUT.mjs');
}
let script = await fs.readFile(baseline, 'utf8');
const read = name => fs.readFile(new URL(name, import.meta.url), 'utf8');
function replace(before, after) {
  const first = script.indexOf(before);
  if (first === -1 || script.indexOf(before, first + before.length) !== -1) {
    throw Error('Expected exactly one occurrence of: ' + before);
  }
  script = script.slice(0, first) + after + script.slice(first + before.length);
}

const reservationReturn = '  return { prepare, apply, prepareRoster, rosterConflicts, read, save, config, booking };';
replace(reservationReturn, (await read('reservation-availability.mjs')) + reservationReturn.replace('config, booking', 'config, booking, staffAvailability'));

const caseAnchor = '      if (p.action === "qr_case") {';
replace(caseAnchor, '      if (String(p.action).startsWith("qr_schedule_")) return await handleSchedule(p, who);\n' + caseAnchor);
const detailAnchor = '  work.setQrHook(async (previous, ev, op) => {';
replace(detailAnchor, (await read('staff-schedule.mjs')) + detailAnchor);
replace('staff(who, p.action === "qr_update" && selfSchedule(who, r) ? void 0 : r);',
  'staff(who, ["qr_update", "qr_schedule_confirm"].includes(p.action) && r && selfSchedule(who, r) ? void 0 : r);');
replace('const notice = customerNotice(previous, ev.request);',
  'const notice = customerNotice(previous, ev.request) || (ev.qrAppointmentConfirmed ? (visitConfirmed(previous) ? "rescheduled" : "scheduled") : null);');
replace('const job = push(op + ":customer", ev.request.id, notice, ev.request.revision, visitConfirmed(ev.request) ? ev.request.visitAt : "");',
  'const job = push(op + ":customer", ev.request.id, notice, ev.request.revision, visitConfirmed(ev.request) ? ev.request.visitAt : "");\n      if (ev.qrAppointmentConfirmed) job.value.scheduleConfirmation = true;');
replace('if (intakeLifecycleNotices.has(notice)) {', 'if (intakeLifecycleNotices.has(notice) || ev.qrAppointmentConfirmed) {');
replace('if (!intakeLifecycleNotices.has(job.kind)) return participants;', 'if (!intakeLifecycleNotices.has(job.kind) && !job.scheduleConfirmation) return participants;');
replace('const deviceAudience = job.kind === "duplicate_cancelled" || intakeLifecycleNotices.has(job.kind);',
  'const deviceAudience = job.kind === "duplicate_cancelled" || intakeLifecycleNotices.has(job.kind) || job.scheduleConfirmation;');
replace('async function sendPendingPush(id2, loadSubscriptions = listPushSubscriptions) {',
  'async function sendPendingPush(id2, loadSubscriptions = listPushSubscriptions, forceFailed = false) {');
replace('if (!pushDue(job)) return;',
  'if (!pushDue(job) && !(forceFailed && job?.state === "failed")) return;');
replace('if (job.policy !== 2 || !noticeKinds.has(job.kind) || !ext || ext.purgedAt) {',
  'if (job.policy !== 2 || !noticeKinds.has(job.kind) || !ext || ext.purgedAt || job.scheduleConfirmation && ext.scheduleHistory?.at(-1)?.noticeId !== id2) {');
replace('publicResult: ext.publicResult || "", detailLoaded: true',
  'publicResult: ext.publicResult || "", scheduleNotice: await scheduleNotice(r, ext), scheduleHistory: ext.scheduleHistory || [], detailLoaded: true');
replace('["qr_update", "qr_assign", "qr_reschedule", "qr_cancel_confirm"].includes(action)',
  '["qr_update", "qr_assign", "qr_reschedule", "qr_cancel_confirm", "qr_schedule_confirm"].includes(action)');
replace('return json({ success: true, enabled: true, pushMode: config.pushMode });',
  'return json({ success: true, enabled: true, pushMode: config.pushMode, scheduleVersion: 1 });');
replace('if (options.recordPush) await options.recordPush(job, subscriptions);',
  'const delivery = options.recordPush ? await options.recordPush(job, subscriptions) : null;\n      const recipients = delivery?.accepted ?? subscriptions.length;');
replace('state: subscriptions.length ? config.pushMode === "web-push" ? "delivered" : "recorded" : "no_subscription", attempts: job.attempts + 1, processedAt: stamp(now()), realDelivery: config.pushMode === "web-push" && subscriptions.length > 0',
  'state: recipients ? config.pushMode === "web-push" ? "delivered" : "recorded" : "no_subscription", attempts: job.attempts + 1, processedAt: stamp(now()), realDelivery: config.pushMode === "web-push" && recipients > 0');
replace('          { deliveryId: eventId + ":" + (deviceAudience && sub.portalDeviceId || sub.id) }\n        );',
  '          { deliveryId: eventId + ":" + (deviceAudience && sub.portalDeviceId || sub.id) }\n        );\n        return true;');
replace('if (failed) throw failed.reason;\n  }, ...extra });',
  'if (failed) throw failed.reason;\n    return { accepted: deliveries.filter(result => result.status === "fulfilled" && result.value === true).length };\n  }, ...extra });');

const changeInput = '      const preferredAt = p.kind === "reschedule" ? p.preferredAt || "" : "";\n      if (preferredAt) seoulMinute(preferredAt);';
replace(changeInput, `      const preferredStartAts = p.kind !== "reschedule" ? [] : p.preferredStartAts ?? [p.preferredAt].filter(Boolean);
      if (!Array.isArray(preferredStartAts) || preferredStartAts.length > 3 || new Set(preferredStartAts).size !== preferredStartAts.length) throw Error("서로 다른 희망 일정을 최대 3개까지 입력해 주세요.");
      for (const at of preferredStartAts) seoulMinute(at);
      const preferredAt = preferredStartAts[0] || "";`);
replace('e.changeRequest = { kind: p.kind, preferredAt, note:',
  'e.changeRequest = { kind: p.kind, preferredAt, preferredStartAts, note:');

replace('matchesQrScheduleQueue(i, filter) || filter === "all"',
  'matchesQrScheduleQueue(i, filter) || filter === "unchecked" && i.request.status === "접수" || filter === "all"');
replace('const counts = Object.fromEntries(["active", "unassigned", "awaiting", "confirmed-unassigned", "today", "changes", "completed", "all"].map((f) => [f, items.filter((i) => match(i, f)).length]));\n          const query',
  'const query');
replace('const r = i.request, delta = (Date.parse(String(r.visitAt || "").slice(0, 10)) - Date.parse(today)) / 864e5;',
  'const r = i.request, date = view.dateType === "created" ? r.registeredAt || r.createdAt : visitConfirmed(r) ? r.visitAt : "", delta = (Date.parse(String(date || "").slice(0, 10)) - Date.parse(today)) / 864e5;');
replace('trim().toLocaleLowerCase(), filtered = items.filter((i) => {', 'trim().toLocaleLowerCase(), scoped = items.filter((i) => {');
replace('return match(i, view.filter || "all") && (!query || [r.hospitalName, r.symptom, r.engineer, i.contact?.phone, i.contact?.name]',
  'return (!query || [r.hospitalName, r.requestNumber, r.sn, r.symptom, r.engineer, i.contact?.phone, i.contact?.name]');
replace('          filtered.sort((a, b) => {',
  '          const counts = Object.fromEntries(["unchecked", "active", "unassigned", "awaiting", "confirmed-unassigned", "today", "changes", "completed", "all"].map(f => [f, scoped.filter(i => match(i, f)).length]));\n          const filtered = scoped.filter(i => match(i, view.filter || "all"));\n          filtered.sort((a, b) => {');

await fs.writeFile(output, script, { flag: 'wx' });
