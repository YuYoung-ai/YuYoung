// Inventory mutation unit. The storage adapter publishes all changes or none.
export function check(ok, message) { if (!ok) throw new Error(message); }
export function clean(value, max = 120) {
  const s = String(value ?? '').normalize('NFKC').trim();
  check(s.length <= max && !/[\u0000-\u001f]/u.test(s), '잘못된 입력 길이 또는 문자입니다.');
  return s;
}
const serialKey = raw => clean(raw, 96).toUpperCase();
const privileged = a => ['admin','manager'].includes(a.role);
const validQty = q => Number.isSafeInteger(q) && q > 0 && q <= 1000000;
export function context(state, actor, now, id) {
  const requireManager = () => check(privileged(actor), '재고관리 권한이 필요합니다.');
  const person = key => state.people.find(x => x.id === key);
  const location = key => check(key === 'office' || person(key), '재고 위치를 확인하세요.');
  const canMove = key => check(privileged(actor) || actor.id === key, '본인의 보유 재고만 처리할 수 있습니다.');
  function product(key, historic = false) {
    const v = state.variants.find(x => x.id === key);
    const item = v && state.items.find(x => x.id === v.itemId);
    check(item && (historic || (v.active && item.active)), '존재하지 않거나 중지된 품목입니다.');
    return { v, item };
  }
  function lines(input, allowEmpty = false, historic = false) {
    check(Array.isArray(input) && (allowEmpty || input.length > 0) && input.length <= 60, '품목은 1~60행으로 입력하세요.');
    const used = new Set(), rowIds = new Set();
    return input.map((l, index) => {
      const { item, v } = product(l.variantId, historic);
      const sn = serialKey(l.sn), outSn = serialKey(l.outSn);
      check(validQty(l.qty), '수량은 1~1,000,000의 정수로 입력하세요.');
      check(item.serial ? !!sn && l.qty === 1 : !sn && !outSn, 'SN 관리 품목은 한 행에 SN 한 개를 입력하세요.');
      check(!outSn || item.returnable, '회수 대상 품목 설정을 확인하세요.');
      for (const key of [sn,outSn].filter(Boolean)) {
        check(!used.has(key), '같은 SN을 중복 사용할 수 없습니다.'); used.add(key);
      }
      const rowId = clean(l.id || ('line-' + index));
      check(rowId && !rowIds.has(rowId), '교체품 행 ID가 중복되었습니다.'); rowIds.add(rowId);
      if (l.inVersion) check(clean(l.inVersion) === v.version, '장착 버전이 재고 버전과 다릅니다.');
      return {id:rowId,variantId:v.id,qty:l.qty,sn,outSn,outVersion:clean(l.outVersion,40),inVersion:v.version};
    });
  }
  function serial(sn) { return state.serials.find(x => x.sn === sn); }
  function log(documentId, line, locationId, delta, type, reason, recordId = '') {
    state.movements.push({id:id(),documentId,variantId:line.variantId,locationId,delta,
      sn:line.sn || '',type,actorId:actor.id,at:now,reason:clean(reason,300),recordId,lineId:line.id || ''});
  }
  function move(doc, l, loc, delta, type, reason, recordId = '') {
    let balance = state.balances.find(b => b.variantId === l.variantId && b.locationId === loc);
    if (!balance) {
      balance = {id:id(),variantId:l.variantId,locationId:loc,qty:0,rev:0};
      state.balances.push(balance);
    }
    const next = balance.qty + delta;
    check(Number.isSafeInteger(next) && next >= 0, '보유 재고가 부족합니다.');
    balance.qty = next;
    balance.rev = (balance.rev || 0) + 1;
    log(doc,l,loc,delta,type,reason,recordId);
  }
  function issue(doc,l,loc,type,reason,recordId = '') {
    if (l.sn) {
      const s = serial(l.sn);
      check(s && s.variantId === l.variantId && s.status === 'AVAILABLE' && s.locationId === loc, '사용 가능한 보유 SN과 품목·위치가 일치하지 않습니다.');
      Object.assign(s,{locationId:'',status:type === 'TRANSFER_OUT' ? 'IN_TRANSIT' : type === 'ADJUST' ? 'LOST' : 'INSTALLED',lastDocumentId:doc,updatedAt:now});
    }
    move(doc,l,loc,-l.qty,type,reason,recordId);
  }
  function add(doc,l,loc,type,reason,existing,recordId = '') {
    if (l.sn) {
      if (!existing) {
        check(!serial(l.sn),'등록된 SN입니다. 반납 또는 수리 절차를 이용하세요.');
        existing = {id:id(),sn:l.sn}; state.serials.push(existing);
      }
      Object.assign(existing,{variantId:l.variantId,locationId:loc,status:'AVAILABLE',lastDocumentId:doc,updatedAt:now});
    }
    move(doc,l,loc,l.qty,type,reason,recordId);
  }
  function receive(input,type,reason) {
    requireManager();
    const doc = id();
    for (const l of lines(input)) {
      check(!l.outSn, '입고에는 탈거 SN을 지정할 수 없습니다.');
      add(doc,l,'office',type,reason);
    }
  }
  function adjust(loc,variantId,delta,sn,reason) {
    requireManager(); location(loc);
    const [l] = lines([{variantId,qty:Math.abs(delta),sn}],false,true);
    if (delta < 0) return issue(id(),l,loc,'ADJUST',reason);
    const s = l.sn && serial(l.sn);
    check(!s || (s.status === 'LOST' && s.variantId === variantId),'다른 위치 또는 상태에 존재하는 SN입니다.');
    add(id(),l,loc,'ADJUST',reason,s);
  }
  return {state,actor,now,id,requireManager,person,location,canMove,product,lines,serial,log,issue,add,receive,adjust};
}

export function warehouse(c, action, p) {
  const { state, actor, now, id, requireManager, canMove, location, lines, issue, add, serial, product, log } = c;
  if (action === 'receive') {
    check(['OPENING','RECEIPT'].includes(p.type),'입고 유형이 잘못되었습니다.');
    if(p.type==='OPENING')check(!state.batches?.some(b=>b.action==='opening.sheet'),
      '시트 기준이 등록되어 있습니다. 이관·인계에서 기초 재고를 등록하세요.');
    c.receive(p.lines,p.type,p.reason);
  } else if (action === 'transfer') {
    location(p.from); location(p.to); canMove(p.from);
    check(p.from !== p.to,'수령 위치를 변경하세요.');
    const doc = id(), batch = lines(p.lines);
    for (const l of batch) {
      check(!l.outSn,'지급에는 회수 SN을 입력하지 않습니다.');
      issue(doc,l,p.from,'TRANSFER_OUT',p.reason);
    }
    state.transfers.push({id:doc,from:p.from,to:p.to,lines:batch,status:'PENDING',at:now,actorId:actor.id,reason:clean(p.reason,300)});
  } else if (['accept','cancelTransfer'].includes(action)) {
    const t = state.transfers.find(x => x.id === p.id);
    check(t?.status === 'PENDING', '이미 처리되었거나 잘못된 이동 요청입니다.');
    const accept = action === 'accept', loc = accept ? t.to : t.from;
    canMove(loc);
    for (const l of t.lines) {
      const s = l.sn && serial(l.sn);
      check(!l.sn || (s?.status === 'IN_TRANSIT' && s.lastDocumentId === t.id),'이동 상태가 변경된 SN입니다.');
      add(t.id,l,loc,accept ? 'TRANSFER_IN' : 'TRANSFER_CANCEL',t.reason,s);
    }
    Object.assign(t,{status:accept?'RECEIVED':'CANCELLED',closedAt:now,closedBy:actor.id});
  } else if (action === 'returnStep') {
    requireManager();
    const r = state.returns.find(x => x.id === p.id);
    const next = {RETURN_PENDING:['RECEIVED','LOST'],RECEIVED:['REPAIRING','AVAILABLE','SCRAPPED','LOST'],REPAIRING:['AVAILABLE','SCRAPPED','LOST']};
    check(r && next[r.status]?.includes(p.status),'허용되지 않는 회수 상태 전환입니다.');
    const s = r.sn && serial(r.sn), doc = id(), reason = clean(p.reason,300);
    check(!r.sn || (s && s.status === r.status),'회수 SN 상태가 다릅니다.');
    if (['LOST','SCRAPPED'].includes(p.status)) check(reason,'분실·폐기 사유를 입력하세요.');
    if (p.status === 'AVAILABLE') {
      const variantId = p.variantId || r.variantId, prod = product(variantId);
      check(prod.item.id === product(r.variantId,true).item.id,'같은 품목의 정상 입고 버전을 선택하세요.');
      const sn = serialKey(p.sn || r.sn);
      const [line] = lines([{variantId,qty:r.qty,sn}]);
      if (s && sn !== r.sn) {
        check(reason && !serial(sn),'변경 사유와 신규 SN을 확인하세요.');
        Object.assign(s,{status:'REPLACED',replacedBy:sn,updatedAt:now,lastDocumentId:doc});
        log(doc,r,'repair',0,'SN_REPLACED',reason,r.recordId);
      }
      add(doc,line,'office','RETURN_IN',reason,sn === r.sn ? s : undefined,r.recordId);
      Object.assign(r,{receivedSn:sn,receivedVariantId:variantId});
    } else {
      if (s) Object.assign(s,{status:p.status,updatedAt:now,lastDocumentId:doc});
      log(doc,r,'repair',0,p.status,reason,r.recordId);
    }
    if (p.status==='REPAIRING') r.dueAt=new Date(Date.parse(now)+(state.settings[0]?.returnDays ?? 7)*86400000).toISOString();
    Object.assign(r,{status:p.status,updatedAt:now,updatedBy:actor.id,reason});
  } else return false;
  return true;
}
