import { excludedParts, partKey, replacementText } from './catalog.mjs';
import { evaluateAlerts, notify, managers } from './operations-alerts.mjs';

export { evaluateAlerts };

function check(ok, message) {
  if (!ok) throw new Error(message);
}
function text(value, max = 100) {
  check(typeof value === 'string' && value.trim() && value.trim().length <= max && !/[\u0000-\u001f]/.test(value),
    '입력한 이름·코드·사유의 길이와 내용을 확인하세요.');
  return value.trim();
}
function flag(value, fallback) {
  if (value === undefined) return fallback;
  check(typeof value === 'boolean', '설정값을 확인하세요.');
  return value;
}
function count(value, min = 0, max = 1000000) {
  check(Number.isSafeInteger(value) && value >= min && value <= max,
    min + ' 이상 ' + max + ' 이하 정수로 입력하세요.');
  return value;
}
function find(rows, id) {
  const row = rows.find(x => x.id === id);
  check(row, '대상을 찾을 수 없습니다. 새로고침 후 다시 확인하세요.');
  return row;
}
function record(rows, existing, fields, ctx) {
  const changes = {...fields, updatedAt: ctx.now, updatedBy: ctx.actor.id};
  if (existing) return Object.assign(existing, changes);
  const row = {id: ctx.id(), ...changes};
  rows.push(row);
  return row;
}
function unique(rows, existing, key, code) {
  check(!rows.some(r => r !== existing && partKey(r[key]) === partKey(code)), '이미 등록된 코드입니다.');
}
function activeDemand(s, variantId) {
  return s.balances.some(b => b.variantId === variantId && b.qty > 0)
    || s.orders.some(o => ['PENDING','APPROVED','PARTIAL'].includes(o.status)
      && o.lines.some(l => l.variantId === variantId && l.qty > l.received))
    || s.returns.some(r => r.variantId === variantId && ['RETURN_PENDING','RECEIVED','REPAIRING'].includes(r.status))
    || s.events.some(e => ['PENDING','REVIEW'].includes(e.status) && e.lines?.some(l => l.variantId === variantId))
    || s.stocktakes.some(t => t.status === 'PENDING' && t.lines.some(l => l.variantId === variantId))
    || (s.transfers || []).some(t => ['PENDING','TRANSIT','IN_TRANSIT'].includes(t.status)
      && t.lines?.some(l => l.variantId === variantId));
}
function saveItem(ctx, p) {
  ctx.requireManager();
  const s = ctx.state;
  const old = p.id ? find(s.items, p.id) : null;
  const merged = {...old, ...p};
  const name = text(merged.name), code = text(merged.code || 'ITEM-' + ctx.id().slice(0, 12), 64);
  unique(s.items, old, 'code', code);
  const aliases = merged.aliases ?? [];
  check(Array.isArray(aliases) && aliases.length <= 32, '동의어는 32개까지 등록할 수 있습니다.');
  const aliasNames = [...new Set(aliases.map(a => text(a)))];
  const keys = new Set([name, ...aliasNames].map(partKey));
  check(!excludedParts.some(a => keys.has(partKey(a))), '재고 제외 항목은 품목명으로 사용할 수 없습니다.');
  check(!s.items.some(i => i !== old && [i.name, ...i.aliases].some(a => keys.has(partKey(a))))
    && !s.variants.some(v => v.itemId !== old?.id && v.legacyName && keys.has(partKey(v.legacyName))),
    '이미 등록된 품목명 또는 동의어입니다.');
  const serial = flag(merged.serial, false), active = flag(merged.active, true);
  if (old) {
    const children = s.variants.filter(v => v.itemId === old.id);
    check(old.serial === serial || !children.length, '세부 품목이 등록된 후에는 SN 관리 방식을 바꿀 수 없습니다.');
    check(active || !children.some(v => activeDemand(s, v.id)), '보유 수량이나 진행 중인 업무를 먼저 정리하세요.');
  }
  const row = record(s.items, old, {
    name, code, aliases: aliasNames, category: text(merged.category || '기타', 60),
    unit: text(merged.unit || 'EA', 16), serial, active,
    returnable: flag(merged.returnable, serial), csEnabled: flag(merged.csEnabled, true)
  }, ctx);
  if (!old && p.variant) saveVariant(ctx, {...p.variant, id: null, itemId: row.id});
}
function saveVariant(ctx, p) {
  ctx.requireManager();
  const s = ctx.state, old = p.id ? find(s.variants, p.id) : null;
  const merged = {...old, ...p}, item = find(s.items, merged.itemId);
  const condition = merged.condition || 'STANDARD', active = flag(merged.active, true);
  check(['NEW','REPAIR','STANDARD'].includes(condition), '제품 구분을 확인하세요.');
  const version = merged.version ? text(merged.version, 40) : '';
  const sku = text(merged.sku || [item.code, condition, version].filter(Boolean).join('-'), 128);
  unique(s.variants, old, 'sku', sku);
  check(!old || (old.itemId === item.id && old.condition === condition && old.version === version),
    '이미 등록한 재고의 품목·구분·버전은 변경할 수 없습니다. 새 세부 품목으로 등록하세요.');
  check(!active || item.active, '상위 품목을 먼저 활성화하세요.');
  check(!old || active || !activeDemand(s, old.id), '보유 수량이나 진행 중인 업무를 먼저 정리하세요.');
  check(!s.variants.some(v => v !== old && v.itemId === item.id && v.condition === condition
    && partKey(v.version) === partKey(version)), '같은 구분과 버전이 이미 등록되어 있습니다.');
  record(s.variants, old, {itemId: item.id, condition, version, sku, active}, ctx);
  if(old?.openingDeferred&&active)old.openingDeferred=false;
}
function savePolicy(ctx, p) {
  ctx.requireManager();
  const s = ctx.state, {locationId, variantId} = p;
  find(s.variants, variantId);
  if (!['office','total'].includes(locationId)) find(s.people, locationId);
  const old = s.policies.find(row => row.locationId === locationId && row.variantId === variantId);
  const safety = count(p.safety), target = count(p.target, safety);
  const enabled = flag(p.enabled, true);
  const reminderDays = count(p.reminderDays ?? s.settings[0]?.reminderDays ?? 3, 1, 365);
  const ids = p.recipientIds ?? old?.recipientIds ?? [];
  check(Array.isArray(ids) && ids.length <= 30, '알림 대상은 30명까지 지정할 수 있습니다.');
  for (const id of ids) find(s.people, id);
  record(s.policies, old, {locationId, variantId, safety, target, enabled, reminderDays,
    recipientIds: [...new Set(ids)]}, ctx);
}
function saveRole(ctx, p) {
  check(ctx.actor.role === 'admin', '시스템 관리자만 권한을 변경할 수 있습니다.');
  const person = find(ctx.state.people, p.id);
  check(person.id !== ctx.actor.id && person.role !== 'admin', '시스템 관리자 권한은 변경할 수 없습니다.');
  check(['manager','lead','staff'].includes(p.role), '권한 종류를 확인하세요.');
  const rows = ctx.state.roles;
  record(rows, rows.find(r => r.id === person.id), {id: person.id, role: p.role}, ctx);
}

function checkLines(lines) {
  check(Array.isArray(lines) && lines.length && lines.length <= 60, '품목을 1~60줄로 입력하세요.');
}
function uniqueLines(s, lines, build) {
  checkLines(lines);
  const seen = new Set();
  return lines.map(l => {
    const v = find(s.variants, l.variantId), i = find(s.items, v.itemId);
    check(v.active && i.active, '비활성 품목은 사용할 수 없습니다.');
    check(!seen.has(v.id), '같은 품목의 수량은 한 줄에 합산하세요.');
    seen.add(v.id);
    return build(l, i);
  });
}
function order(ctx, action, p) {
  const s = ctx.state, actorId = ctx.actor.id, at = ctx.now;
  if (action === 'order.create') {
    if (ctx.actor.role !== 'lead') ctx.requireManager();
    const lines = uniqueLines(s, p.lines, l => ({variantId: l.variantId, qty: count(l.qty, 1), received: 0}));
    const row = {id: ctx.id(), lines, status:'PENDING', actorId, at, reason: p.reason ? text(p.reason, 300) : ''};
    s.orders.push(row);
    notify(ctx, managers(s), '발주 승인 요청', lines.length + '개 품목의 발주 승인을 확인하세요.', row.id);
    return;
  }
  ctx.requireManager();
  const o = find(s.orders, p.id);
  if (action === 'order.receive') {
    check(['APPROVED','PARTIAL'].includes(o.status), '입고 가능한 발주가 아닙니다.');
    checkLines(p.lines);
    const receipts = p.lines.map(l => {
      const row = o.lines.find(x => x.variantId === l.variantId);
      const qty = count(l.qty, 1);
      check(row && row.received + qty <= row.qty, '발주 품목 또는 남은 수량을 확인하세요.');
      row.received += qty;
      return {variantId: l.variantId, qty, sn: l.sn};
    });
    ctx.receive(receipts, 'ORDER_RECEIPT', '발주 입고 ' + o.id);
    o.status = o.lines.every(l => l.received === l.qty) ? 'RECEIVED' : 'PARTIAL';
    o.receivedAt = at;
    o.receivedBy = actorId;
    const arrived=new Map();
    for(const l of receipts)arrived.set(l.variantId,(arrived.get(l.variantId)||0)+l.qty);
    const summary=Array.from(arrived,([id,n])=>{
      const v=find(s.variants,id);
      return replacementText(find(s.items,v.itemId),v).full+' × '+n;
    }).join(' / ');
    notify(ctx, [o.actorId, ...managers(s)], o.status === 'RECEIVED' ? '발주 입고 완료' : '발주 부분 입고',
      summary.length<=180?summary:'입고 품목 '+arrived.size+'종 · 발주 상세에서 품목별 수량을 확인하세요.', o.id);
    return;
  }
  const cancel = action === 'order.cancel';
  check(o.status === 'PENDING' || (cancel && ['APPROVED','PARTIAL'].includes(o.status)), '이미 처리한 발주입니다.');
  if(action==='order.approve' && s.settings[0]?.separateApproval)
    check(o.actorId!==actorId,'등록자와 다른 관리자가 승인해야 합니다.');
  o.status = cancel ? 'CANCELLED' : action === 'order.approve' ? 'APPROVED' : 'REJECTED';
  o.reviewedAt = at;
  o.reviewedBy = actorId;
  if (o.status === 'APPROVED') {
    o.approvedAt = at;
    o.approvedBy = actorId;
  }
  if (p.reason) o.reviewReason = text(p.reason, 300);
  notify(ctx, [o.actorId], '발주 처리', cancel ? '미입고 수량을 취소했습니다.' :
    o.status === 'APPROVED' ? '발주가 승인되었습니다.' : '발주가 반려되었습니다.', o.id);
}

const snKey = sn => sn.normalize('NFKC').trim().toUpperCase();
function current(s, variantId, locationId, serial) {
  const balance = s.balances.find(b => b.variantId === variantId && b.locationId === locationId);
  const expected = balance?.qty ?? 0;
  const expectedSns = serial ? s.serials.filter(a => a.status === 'AVAILABLE' && a.locationId === locationId
    && a.variantId === variantId).map(a => snKey(a.sn)).sort() : [];
  check(!serial || expectedSns.length === expected, '현재고와 SN 수량이 다릅니다. 관리자 확인이 필요합니다.');
  const marker = balance?.rev ?? s.movements.findLast(m => m.variantId === variantId && m.locationId === locationId)?.id ?? null;
  return {expected, expectedSns, marker};
}
function stocktake(ctx, action, p) {
  const s = ctx.state, actorId = ctx.actor.id, at = ctx.now;
  if (action === 'stocktake.create') {
    const {locationId} = p;
    if (locationId === 'office' || locationId !== actorId) ctx.requireManager();
    if (locationId !== 'office') find(s.people, locationId);
    const lines = uniqueLines(s, p.lines, (l, item) => {
      const {variantId} = l, qty = count(l.qty), raw = l.sns ?? [];
      check(Array.isArray(raw) && raw.length === (item.serial ? qty : 0), '실사 수량과 SN 개수가 다릅니다.');
      const sns = raw.map(sn => text(snKey(text(sn, 96)), 96)).sort();
      check(new Set(sns).size === sns.length, '실사 SN이 중복됩니다.');
      return {variantId, qty, sns, ...current(s, variantId, locationId, item.serial)};
    });
    const allSns = lines.flatMap(l => l.sns);
    check(new Set(allSns).size === allSns.length, '여러 품목에 동일한 SN을 등록할 수 없습니다.');
    const diff = lines.some(l => l.qty !== l.expected || JSON.stringify(l.sns) !== JSON.stringify(l.expectedSns));
    check(!diff || p.reason, '실사 차이 사유를 입력하세요.');
    const row = {id: ctx.id(), actorId, at, locationId, status: 'PENDING', lines, reason: p.reason ? text(p.reason, 300) : ''};
    // Leave room for review fields within the per-row persistence limit.
    check(JSON.stringify(row).length <= 310000, '실사 명세가 너무 큽니다. 품목별로 나누어 등록하세요.');
    s.stocktakes.push(row);
    notify(ctx, managers(s), '실사 승인 요청', '실사 결과와 조정 사유를 확인하세요.', row.id);
    return;
  }
  ctx.requireManager();
  const t = find(s.stocktakes, p.id);
  check(t.status === 'PENDING', '이미 처리한 실사입니다.');
  if (action === 'stocktake.approve') {
    if(s.settings[0]?.separateApproval)check(t.actorId!==actorId,'등록자와 다른 관리자가 승인해야 합니다.');
    for (const l of t.lines) {
      const v = find(s.variants, l.variantId), i = find(s.items, v.itemId);
      const updated = current(s, l.variantId, t.locationId, i.serial);
      check(updated.marker === l.marker && updated.expected === l.expected &&
        JSON.stringify(updated.expectedSns) === JSON.stringify(l.expectedSns),
        '실사 이후 재고가 변경되었습니다. 반려 후 다시 실사하세요.');
      const adjust = (delta, sn) => ctx.adjust(t.locationId, l.variantId, delta, sn, ('실사 ' + t.id + ' ' + t.reason).slice(0,300));
      if (!i.serial) {
        if (l.qty !== l.expected) adjust(l.qty - l.expected, '');
      } else {
        const before = new Set(l.expectedSns), after = new Set(l.sns);
        for (const sn of before) if (!after.has(sn)) adjust(-1, sn);
        for (const sn of after) if (!before.has(sn)) adjust(1, sn);
      }
    }
    t.status = 'APPROVED';
  } else {
    t.status = 'REJECTED';
  }
  t.reviewedAt = at;
  t.reviewedBy = actorId;
  if (p.reason) t.reviewReason = text(p.reason, 300);
  notify(ctx, [t.actorId], '재고 실사 처리', t.status === 'APPROVED' ? '실사가 승인되었습니다.' : '실사가 반려되었습니다.', t.id);
}

// The caller persists only a successfully validated transaction and discards state on errors.
export function operate(ctx, action, p) {
  switch (action) {
    case 'item.save': saveItem(ctx, p); break;
    case 'variant.save': saveVariant(ctx, p); break;
    case 'policy.save': savePolicy(ctx, p); break;
    case 'role.save': saveRole(ctx, p); break;
    case 'settings.save':
      ctx.requireManager();
      if(p.separateApproval!==undefined && p.separateApproval!==!!ctx.state.settings[0]?.separateApproval){
        check(ctx.actor.role==='admin','승인 분리는 시스템 관리자만 설정할 수 있습니다.');
        if(p.separateApproval)check(managers(ctx.state).length>=2,'승인할 관리자를 한 명 더 지정하세요.');
      }
      record(ctx.state.settings, ctx.state.settings[0], {dailySummary:flag(p.dailySummary,ctx.state.settings[0]?.dailySummary??false),returnDays: count(p.returnDays, 1, 365),
        separateApproval:flag(p.separateApproval,ctx.state.settings[0]?.separateApproval??false),
        reminderDays: count(p.reminderDays, 1, 365)}, ctx);
      break;
    case 'order.create': case 'order.approve': case 'order.receive':
    case 'order.reject': case 'order.cancel': order(ctx, action, p); break;
    case 'stocktake.create': case 'stocktake.approve': case 'stocktake.reject': stocktake(ctx, action, p); break;
    default: return false;
  }
  return true;
}
