import {replacementText} from './catalog.mjs';

const DAY = 86400000;

export function managers(state) {
  return state.people.filter(person => ['manager', 'admin'].includes(person.role)).map(person => person.id);
}

export function notify(ctx, recipientIds, title, message, referenceId) {
  const people = new Set(ctx.state.people.map(person => person.id));
  for (const recipientId of new Set(recipientIds)) {
    if (people.has(recipientId)) {
      ctx.state.notifications.push({
        id: ctx.id(), recipientId, title, message, at: ctx.now, alertId: referenceId, deliveredAt: null
      });
    }
  }
}

function stockLevel(s, policy) {
  const {variantId, locationId, safety, target} = policy;
  const places = new Set(['office', ...s.people.map(person => person.id)]);
  let qty = 0, incoming = 0;
  for (const balance of s.balances) {
    if (balance.variantId !== variantId) continue;
    if (locationId === 'total' ? places.has(balance.locationId) : balance.locationId === locationId) qty += balance.qty;
  }
  // Committed purchase orders go to the office. They are not staff allocations.
  if (['total', 'office'].includes(locationId)) {
    for (const o of s.orders) {
      if (!['APPROVED','PARTIAL'].includes(o.status)) continue;
      for (const line of o.lines) if (line.variantId === variantId) incoming += line.qty - line.received;
    }
  }
  const recommended = qty <= safety ? Math.max(0, target - qty - incoming) : 0;
  return {qty, incoming, recommended};
}

// A single open episode per policy/return/CS event. Recompute display fields after
// every write, but send only on entry, escalation, added recipients, reminder or exit.
export function evaluateAlerts(ctx) {
  const s = ctx.state, now = Date.parse(ctx.now);
  const recipients = managers(s), reminderDays = s.settings[0]?.reminderDays ?? 3;
  const opened = new Map(s.alerts.filter(a => a.status === 'OPEN').map(a => [a.key, a]));
  const people = new Map(s.people.map(p => [p.id, p]));
  function reconcile(key, fields, targets, days = reminderDays) {
    const previous = opened.get(key);
    opened.delete(key);
    const ids = [...new Set(targets)].filter(id => people.has(id));
    const alert = previous || {id: ctx.id(), key, status: 'OPEN', at: ctx.now};
    const escalation = previous && previous.type === 'LOW' && fields.type === 'EMPTY';
    const remind = previous && now - Date.parse(previous.lastSentAt) >= days * DAY;
    const sendAll = !previous || escalation || remind;
    const sendTo = sendAll ? ids : ids.filter(id => !previous.recipientIds.includes(id));
    if (sendAll) alert.lastSentAt = ctx.now;
    Object.assign(alert, fields, {recipientIds: ids});
    if (!previous) s.alerts.push(alert);
    notify(ctx, sendTo, fields.title, fields.message, alert.id);
  }
  function close(a, recovered) {
    a.status = 'RESOLVED';
    a.resolvedAt = ctx.now;
    if (recovered) {
      notify(ctx, a.recipientIds, '안전재고 정상 복귀', recovered, a.id);
    }
  }
  for (const p of s.policies) {
    const v = s.variants.find(v => v.id === p.variantId);
    const item = s.items.find(i => i.id === v?.itemId);
    if (!p.enabled || !v?.active || !item?.active) continue;
    const location = p.locationId;
    const place = location === 'office' ? '사무실' : location === 'total' ? '전체' : people.get(location)?.name;
    if (!place) continue;
    const {qty, incoming, recommended} = stockLevel(s, p), key = 'policy:' + p.id;
    const label = replacementText(item,v).full + ' (' + v.sku + ') · ' + place;
    if (qty > p.safety) {
      const prior = opened.get(key);
      if (prior) {
        opened.delete(key);
        Object.assign(prior, {qty, incoming, recommended, safety: p.safety});
        close(prior, label + ' 재고가 ' + qty + item.unit + '로 회복되었습니다.');
      }
      continue;
    }
    const staff = people.has(location);
    const title = qty === 0 ? '재고 소진' : '안전재고 부족';
    const message = label + ' 현재고 ' + qty + ' / 안전재고 ' + p.safety +
      (staff ? ' · 보충 권장 ' : ' · 입고 예정 ' + incoming + ' · 추가 발주 권장 ') + recommended + item.unit;
    const assigned = p.recipientIds.filter(id => people.has(id));
    const ids = assigned.length ? assigned : recipients.slice();
    if (staff) ids.push(location);
    reconcile(key, {type: qty === 0 ? 'EMPTY' : 'LOW', title, message, variantId: v.id,
      locationId: location, qty, safety: p.safety, incoming, recommended}, ids, p.reminderDays);
  }
  for (const r of s.returns) {
    if (!['RETURN_PENDING','REPAIRING'].includes(r.status) || !(Date.parse(r.dueAt) <= now)) continue;
    const title = r.status === 'REPAIRING' ? '수리 기한 초과' : '회수 기한 초과';
    const kst=new Date(Date.parse(r.dueAt)+9*3600000).toISOString().slice(0,10);
    const message = '예정일 ' + kst + ' · 회수·수리 목록을 확인하세요.';
    reconcile('return:' + r.id + ':' + r.status, {type: 'OVERDUE', title, message, returnId: r.id,
      variantId: r.variantId, locationId: r.ownerId}, [...recipients, r.ownerId]);
  }
  for (const e of s.events) {
    if (e.status !== 'REVIEW' && e.status !== 'PENDING') continue;
    // Count the current submitted rows. On revision the stored applied snapshot
    // may still refer to older rows that are awaiting an explicit correction.
    const lines = e.lines || [];
    const appliedCount = lines.filter(line => line.state === 'APPLIED').length;
    const pendingCount = lines.length - appliedCount;
    const message = pendingCount
      ? appliedCount + '건 반영 · ' + pendingCount + '건 대기 · 재고 반영 내역을 확인하세요.'
      : (appliedCount ? appliedCount + '건 반영 · ' : '') + '원본 변경 또는 연결 상태를 확인하세요.';
    reconcile('event:' + e.id, {
      type: 'REVIEW', eventId: e.id, locationId: e.ownerId, appliedCount, pendingCount,
      title: appliedCount && pendingCount ? 'CS 재고 일부 반영' : 'CS 재고 확인 필요', message
    }, [...recipients, e.ownerId]);
  }
  // Disabling a policy or closing a review without replenishment is not recovery.
  for (const alert of opened.values()) close(alert);
  // The delivery worker may still hold the original retry notice. Preserve its
  // delivery ID but do not send obsolete counts after a correction or retry.
  const reviews = new Map(s.alerts.filter(a => a.type === 'REVIEW').map(a => [a.id, a]));
  for (const n of s.notifications) {
    const review = reviews.get(n.alertId);
    if (!review || n.deliveredAt) continue;
    if (review.status === 'RESOLVED' || !review.recipientIds.includes(n.recipientId)) {
      n.title = 'CS 재고 확인 상태 변경';
      n.message = '현재 확인할 항목은 재고 반영 내역에서 조회하세요.';
    } else {
      n.title = review.title;
      n.message = review.message;
    }
  }
}
