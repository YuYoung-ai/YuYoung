// Transform the assembled Worker. Fail closed on source drift. No credentials, deployment or DB access.
import {queueEntriesSource} from './queue-entries.mjs';

export function stabilize(source) {
  function replace(before, after) {
    const at = source.indexOf(before);
    if (at < 0 || source.indexOf(before, at + before.length) >= 0) {
      throw Error('Unexpected Worker source at ' + before.slice(0, 52));
    }
    source = source.slice(0, at) + after + source.slice(at + before.length);
  }

  const oldBatch = '    const entries = type => {\n      const keys = ids.map(id => key9(type, id));\n      return kv.getMany ? kv.getMany(keys) : Promise.all(keys.map(key => kv.get(key)));\n    };\n    const [requests, extensions] = await Promise.all([entries("request"), entries("qrRequest")]);';
  const batch = '    ' + queueEntriesSource + '\n    const [requests, extensions] = await Promise.all(["request", "qrRequest"].map(type =>\n      queueEntries(kv, ids.map(id => key9(type, id)))));';
  if (!source.includes(batch)) replace(oldBatch, batch);

  // A pending confirmation may outlive the visit. Do not send or skip based on a
  // stale read: include the current records in the same compare-and-set as the claim.
  // Retain visitAt internally for reschedules too. The public notification
  // mapping continues to include it only for a scheduled notification.
  replace('...kind2 === "scheduled" && visitAt ? { visitAt } : {}',
    '...(kind2 === "scheduled" || kind2 === "rescheduled") && visitAt ? { visitAt } : {}');
  const eligibility = '    const ext = (await get("qrRequest", job.requestId)).value;\n    if (job.policy !== 2 || !noticeKinds.has(job.kind) || !ext || ext.purgedAt || job.scheduleConfirmation && ext.scheduleHistory?.at(-1)?.noticeId !== id2) {';
  replace(eligibility, [
    '    const visitJob = job.kind === "scheduled" || job.kind === "rescheduled";',
    '    const visitKeys = [key9("qrRequest", job.requestId), key9("request", job.requestId)];',
    '    const readVisit = keys => kv.getMany ? kv.getMany(keys) : Promise.all(keys.map(k => kv.get(k)));',
    '    const [extension, current] = visitJob ? await readVisit(visitKeys) : [await get("qrRequest", job.requestId)];',
    '    const ext = extension.value;',
    '    const guards = current ? [entry, extension, current] : [entry];',
    '    function outdatedVisit(details, request) {',
    '      const saved = details?.scheduleHistory?.at(-1);',
    '      return !details || details.purgedAt || !request || request.deletedAt || request.purgedAt || !visitConfirmed(request) ||',
    '        (job.visitAt && request.visitAt !== job.visitAt) ||',
    '        (job.scheduleConfirmation && (saved?.noticeId !== id2 || (saved?.startAt && saved.startAt !== request.visitAt)));',
    '    }',
    '    if (job.policy !== 2 || !noticeKinds.has(job.kind) || !ext || ext.purgedAt || visitJob && outdatedVisit(ext, current.value)) {'
  ].join('\n'));
  replace('kv.atomic().check(entry).set(entry.key, { ...job, state: "skipped", skipReason: "notification_policy"',
    'kv.atomic().check(...guards).set(entry.key, { ...job, state: "skipped", skipReason: "notification_policy"');
  replace('kv.atomic().check(entry).set(entry.key, claimed).commit()', 'kv.atomic().check(...guards).set(entry.key, claimed).commit()');
  // Resolving subscriptions may take longer than the send lease. Check the
  // attempt and current visit again immediately before handing off to push.
  const delivery = '      const delivery = options.recordPush ? await options.recordPush(job, subscriptions) : null;';
  replace(delivery, [
    '      if (visitJob) {',
    '        const latest = await readVisit([entry.key, ...visitKeys]);',
    '        const [lease, details, request] = latest;',
    '        if (lease.value?.attempt !== attempt || lease.value.state !== "sending" || lease.value.leaseUntil <= now()) return;',
    '        if (outdatedVisit(details.value, request.value)) {',
    '          await kv.atomic().check(...latest).set(lease.key, { ...job, state: "skipped", skipReason: "notification_policy", processedAt: stamp(now()) }).commit();',
    '          return;',
    '        }',
    '      }',
    delivery
  ].join('\n'));

  // Exclude only intervals proven to have ended. Retain malformed and undated
  // records for the existing uncertainty checks. No state survives this request.
  const booking = '    const snapshot = { requests, roster, slots: entries.map((e) => e.value) };\n    const candidates = [];';
  replace(booking, [
    '    const boundary = now();',
    '    const relevant = wanted ? requests : requests.filter(r => {',
    '      if (r.deletedAt || r.purgedAt || r.status === "취소") return false;',
    '      if (!r.visitAt || !(r.engineer || r.reservationEngineer)) {',
    '        if (!r.visitAt || !/^20\\d{2}-\\d\\d-\\d\\dT/.test(r.visitAt)) return true;',
    '        return String(r.visitAt).slice(0, 10) >= config.firstDate;',
    '      }',
    '      try { return occupancy(r).end > boundary; } catch { return true; }',
    '    });',
    '    const snapshot = { requests: relevant, roster, slots: entries.map((e) => e.value) };',
    '    const candidates = [];'
  ].join('\n'));

  // Filter inside SQLite using the same packed-value shape as the subscription
  // reader. The caller also enforces exact requestId equality after decoding.
  const subscriptions = '  async customerPushSubscriptions(requestId) {\n    const prefix = keyHex(key9("qrSubscription"));';
  replace(subscriptions, [
    '  async customerPushEvents(requestId) {',
    '    const prefix = keyHex(key9("qrPushOutbox"));',
    '    const sql = "SELECT value FROM kv_entries WHERE k>? AND k<? AND (expires IS NULL OR expires>?) " +',
    '      "AND instr(value,?)>0 ORDER BY k";',
    '    const { results } = await this.db.prepare(sql).bind(prefix, prefixEnd(prefix), this.now(), JSON.stringify(requestId)).all();',
    '    return results.map(row => unpack(row.value));',
    '  }',
    subscriptions
  ].join('\n'));
  replace('const events = (await rows("qrPushOutbox")).filter((x) => x.requestId === r.id)',
    'const events = (await (kv.customerPushEvents ? kv.customerPushEvents(r.id) : rows("qrPushOutbox"))).filter((x) => x.requestId === r.id)');
  return source;
}
