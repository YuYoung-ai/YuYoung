import fs from 'node:fs/promises';

const [baseline, output] = process.argv.slice(2);
if (!baseline || !output || baseline === output) throw Error('Usage: node assemble-queue.mjs BASELINE.mjs OUTPUT.mjs');
let source = await fs.readFile(baseline, 'utf8');
function replace(before, after) {
  const at = source.indexOf(before);
  if (at < 0 || source.indexOf(before, at + before.length) >= 0) throw Error('Expected exactly one occurrence of: ' + before);
  source = source.slice(0, at) + after + source.slice(at + before.length);
}
replace('      if (ev.history) tx = tx.set(key7("history", ev.history.requestId, ev.history.id), ev.history);', `      if (ev.request.qrIntake && ["request_create", "qr_change_request"].includes(ev.kind)) {
        tx = tx.set(key7("qrQueueHead"), seq)
          .set(key7("qrQueueEvent", seq), { seq, id: ev.request.id }, { expireIn: 30 * 864e5 });
      }
      if (ev.history) tx = tx.set(key7("history", ev.history.requestId, ev.history.id), ev.history);`);
replace('      if (p.action === "qr_cases") {', `      if (p.action === "qr_queue_updates") return await readQueueUpdates(p, who);
      if (p.action === "qr_cases") {`);
replace('        if (p.summaryOnly === true) {\n          const globalCounts', `        if (p.summaryOnly === true && p.snapshot === true) {
          const ingress = (await get("reservationIngress")).value || { enabled: false };
          return { success: true, items: items.map(i => queueSummary(i.request, i, who)),
            cursor: Number(snapshotMeta.value?.seq) || 0, admin: who.level >= 3,
            engineers: Object.values(config.engineerAccounts), ownEngineer: config.engineerAccounts[who.uid] || "",
            ingress, ingressRevision: ingress.revision || 0 };
        }
        if (p.summaryOnly === true) {
          const globalCounts`);
const anchor = '  async function scheduleCase(requestId, who) {';
replace(anchor, `  function queueSummary(r, ext, who) {
    const change = ext.changeRequest;
    return { request: r, canSchedule: who.level >= 3 || selfSchedule(who, r),
      contact: { name: ext.contact?.name || "", phone: ext.contact?.phone || "" },
      changeRequest: change ? { state: change.state, kind: change.kind, preferredAt: change.preferredAt,
        preferredStartAts: change.preferredStartAts } : null, detailLoaded: false };
  }

  async function readQueueUpdates(p, who) {
    const since = p.cursor;
    if (!Number.isSafeInteger(since) || since < 0) throw Error("접수 목록을 먼저 불러와 주세요.");
    const head = Number((await get("qrQueueHead")).value) || 0;
    if (head <= since) return { success: true, cursor: since, items: [], more: false };
    const changed = new Set();
    let cursor = since;
    for await (const { value: event } of kv.list({ prefix: key9("qrQueueEvent"), start: key9("qrQueueEvent", since + 1) }, { limit: 50 })) {
      if (event.seq > head) break;
      cursor = event.seq;
      changed.add(event.id);
    }
    if (cursor === since) return { success: true, cursor: head, items: [], more: false, refreshRequired: true };
    const ids = [...changed];
    const entries = type => {
      const keys = ids.map(id => key9(type, id));
      return kv.getMany ? kv.getMany(keys) : Promise.all(keys.map(key => kv.get(key)));
    };
    const [requests, extensions] = await Promise.all([entries("request"), entries("qrRequest")]);
    const items = requests.map((request, index) => {
      const r = request.value, ext = extensions[index].value;
      if (!r?.qrIntake || !ext || r.deletedAt || r.purgedAt) return null;
      try { staff(who, r, true); } catch { return null; }
      return queueSummary(r, ext, who);
    }).filter(Boolean);
    return { success: true, cursor, items, more: cursor < head };
  }

` + anchor);
await fs.writeFile(output, source, { flag: 'wx' });
