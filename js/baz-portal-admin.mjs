const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let tab='requests',items=[],busy=false,epoch=0,pending=null,nextOffset=null,searchTimer,detailEpoch=0;const reads=new Map();let directoryCache=null,readGeneration=0,detailLocks=null;const pendingKey='curejet-portal-admin-pending:'+window.BazAuth?.name();try{pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');}catch{}
function note(s=''){const top=$('admin-status');top.textContent=s;top.hidden=!s;const detail=$('admin-detail');if(detail&&!detail.hidden){let feedback=detail.querySelector('[data-detail-feedback]');if(!feedback){feedback=document.createElement('p');feedback.dataset.detailFeedback='';feedback.id='review-feedback';feedback.className='portal-error';feedback.setAttribute('role','alert');feedback.tabIndex=-1;const actions=detail.querySelector('.portal-actions');if(actions)actions.before(feedback);else detail.append(feedback);}feedback.textContent=s;feedback.hidden=!s;top.setAttribute('aria-live','off');}else top.setAttribute('aria-live','polite');}
function showFeedback(){const detail=$('admin-detail'),message=detail&&!detail.hidden?detail.querySelector('[data-detail-feedback]:not([hidden])'):$('admin-status');message?.scrollIntoView({block:'nearest'});}
function invalidReview(message,field){note(message);field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby','review-feedback');showFeedback();field.focus({preventScroll:true});}

async function rawCall(action,p={},write=false){if(!window.BazAuth?.token())throw Error('직원 로그인 후 다시 열어 주세요.');const r=await window.BazWorkAPI[write?'post':'get'](action,p);if(r.results?.some(x=>!x.success))throw Object.assign(Error(r.results.filter(x=>!x.success).map(x=>x.error).join(' ')),{definitive:true});if(!r.success)throw Object.assign(Error(r.error||'처리 결과를 확인하지 못했습니다.'),{definitive:!r.retrySameOperation});return r;}
function call(action,p={},write=false){if(write)return rawCall(action,p,true);const key=window.BazAuth?.token()+'\n'+readGeneration+'\n'+action+'\n'+JSON.stringify(p);if(reads.has(key))return reads.get(key);const task=rawCall(action,p).finally(()=>{if(reads.get(key)===task)reads.delete(key);});reads.set(key,task);return task;}
function invalidateReads(){directoryCache=null;readGeneration++;}
function directory(force=false){if(force)invalidateReads();const generation=readGeneration,auth=window.BazAuth?.token();if(!force&&directoryCache?.auth===auth&&directoryCache.until>Date.now())return Promise.resolve(directoryCache.data);return call('qr_portal_directory').then(data=>{if(window.BazAuth?.token()===auth&&generation===readGeneration)directoryCache={auth,data,until:Date.now()+30000};return data;});}
const adminPage = new URLSearchParams(location.search).get('view') === 'admin';
let access = null;
let bootSequence = 0;
const managing = () => adminPage && access?.isAdmin === true;
const registrationFilter = () => managing() ? $('admin-filter').value : 'pending';
const reviewHospitals = () => call('qr_portal_review_hospitals');
const viewCopy = {
  requests: {
    description: '담당자 추가, 미검색 병원, 재등록, 번호 변경 등 확인이 필요한 신청만 표시합니다.',
    label: '병원·담당자 검색', placeholder: '병원명, 담당자, 전화번호 끝 4자리',
  },
  members: {
    description: '병원별 접수 내역 조회 범위와 연결 기기를 확인합니다.',
    label: '병원·담당자 검색', placeholder: '병원명, 담당자, 전화번호 끝 4자리',
  },
  operations: {
    description: '접수 중인 병원에서 신규 번호로 자동 등록하고 AS를 접수할 수 있습니다.',
    label: '병원 검색', placeholder: '병원명, 지역',
  },
};
const scopeLabels = {
  own: '본인 접수만 조회', hospital: '병원 접수 내역 조회',
};
const requestDate = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short',
});
const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase('ko').replace(/[^\p{L}\p{N}]/gu, '');
const activeMemberships = person => (person.memberships || []).filter(m => m.state === 'active' || m.state === 'intake');
const ownScope = membership => membership.scope === 'own-device' || membership.state === 'intake';
const automatic = request => request.automatic === true || request.method === 'directory-intake-v1';

let hospitalsById = new Map();
function requestStatus(request) {
  if (request.state === 'approved') return automatic(request) ? ['자동 등록', 'automatic'] : ['CS 승인', 'confirmed'];
  if (request.state === 'rejected') return ['거절', 'stopped'];
  return ['CS 확인 대기', 'waiting'];
}
function requestKind(request) {
  if(request.kind==='additional')return '담당자 추가';
  if (request.kind === 'recovery') return '재등록·번호 변경';
  if (request.kind === 'device') return '기기 재연결';
  if (request.hospitalId === 'unlisted-hospital') return '병원 DB 미검색';
  return '최초 등록';
}
function badge(label, tone) {
  return '<span class="registration-badge" data-tone="'+esc(tone)+'">'+esc(label)+'</span>';
}
function requestTime(value) {
  return Number.isFinite(value) && value > 0 ? requestDate.format(value) : '';
}
function showView() {
  const copy = viewCopy[tab];
  $('registration-title').textContent = managing() ? '병원 등록 관리' : '등록 확인 대기';
  $('registration-admin-tabs').hidden = !managing();
  const adminLink = $('registration-admin-link');
  adminLink.hidden = access?.isAdmin !== true;
  if (access?.isAdmin) {
    adminLink.textContent = managing() ? '등록 확인 대기로' : '관리자 메뉴';
    adminLink.href = managing() ? 'hospital-registrations.html' : 'hospital-registrations.html?view=admin';
  }
  $('admin-description').textContent = tab === 'requests' && managing() ? '자동 등록 내역과 CS 처리 내역을 확인합니다.' : copy.description;
  $('admin-search-label').textContent = copy.label;
  $('admin-search').placeholder = copy.placeholder;
  $('admin-filter-field').hidden = !managing() || tab !== 'requests';
  document.querySelectorAll('[data-admin-tab]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.adminTab === tab));
  });
}
function visibleRows() {
  if (tab === 'requests') return items;
  const query = normalize($('admin-search').value);
  if (!query) return items;
  return items.filter(row => {
    const hospitals = activeMemberships(row).map(m => hospitalsById.get(m.hospitalId)?.name || m.hospitalId);
    return normalize([row.name, row.phoneMasked, row.region, ...hospitals].filter(Boolean).join(' ')).includes(query);
  });
}
function memberScopes(person) {
  const memberships = activeMemberships(person);
  const own = memberships.some(ownScope);
  const confirmed = memberships.some(m => !ownScope(m));
  return [
    ...(own ? [badge(scopeLabels.own, 'automatic')] : []),
    ...(confirmed ? [badge(scopeLabels.hospital, 'confirmed')] : []),
  ].join('');
}
function render() {
  const list = $('admin-list');
  const rows = visibleRows();
  list.replaceChildren();
  $('admin-more').hidden = tab !== 'requests' || nextOffset === null;
  $('admin-summary').textContent = rows.length ? '표시 중 '+rows.length+'건' : '';
  if (!rows.length) {
    if (nextOffset !== null && tab === 'requests') list.textContent = '여기까지 일치하는 내역이 없습니다. 다음 내역을 확인하려면 ‘더 보기’를 눌러 주세요.';
    else if (tab === 'requests' && registrationFilter() === 'pending' && !$('admin-search').value.trim()) list.textContent = 'CS 확인이 필요한 신청이 없습니다.';
    else list.textContent = '표시할 내역이 없습니다.';
    return;
  }
  for (const item of rows) {
    const row = document.createElement('article');
    row.className = 'portal-row registration-row';
    let title, meta, labels, action;
    if (tab === 'requests') {
      title = item.hospitalName || '병원명 미기입';
      meta = [item.name, item.phoneMasked, requestKind(item), requestTime(item.createdAt)].filter(Boolean);
      labels = badge(...requestStatus(item));
      action = item.state === 'pending' ? '확인·처리' : '상세 보기';
    } else if (tab === 'members') {
      title = item.name || '담당자';
      meta = [item.phoneMasked, '등록 병원 '+activeMemberships(item).length+'곳'];
      labels = badge(item.state === 'stopped' ? '이용 중지' : '이용 중', item.state === 'stopped' ? 'stopped' : '') + memberScopes(item);
      action = '담당자 관리';
    } else {
      title = item.name;
      meta = [item.region].filter(Boolean);
      const states = {open:['접수 중', 'confirmed'], preparing:['준비 중', 'waiting'], paused:['접수 중지', 'stopped']};
      labels = badge(...(states[item.state] || ['상태 확인', 'waiting']));
      action = '운영 상태 변경';
    }
    row.innerHTML = '<div><strong>'+esc(title)+'</strong>'+(meta.length ? '<p>'+esc(meta.join(' · '))+'</p>' : '')+'<div>'+labels+'</div></div>';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action;
    button.onclick = () => detail(item, button);
    row.append(button);
    list.append(row);
  }
}
async function refresh(append=false, quiet=false) {
  if (busy || !access || (tab !== 'requests' && !managing())) return;
  const token = ++epoch, view = tab;
  const current = () => token === epoch && view === tab;
  const list = $('admin-list'), more = $('admin-more');
  if (!quiet) note();
  list.setAttribute('aria-busy','true');
  more.disabled = true;
  if (!append) {
    items = []; nextOffset = null;
    more.hidden = true;
    $('admin-summary').textContent = '';
    list.textContent = '목록을 불러오는 중…';
  }
  try {
    let result;
    if (view === 'requests') {
      result = await call('qr_portal_requests', {
        state: registrationFilter(), query: $('admin-search').value.trim(), offset: append ? nextOffset ?? 0 : 0,
      });
    } else if (view === 'members') {
      const [people, db] = await Promise.all([call('qr_portal_members'), directory().catch(() => null)]);
      if (!current()) return;
      hospitalsById = new Map((db?.items || []).map(h => [h.id, h]));
      result = people;
      if (!db) note('병원명을 불러오지 못했습니다. 새로고침하면 다시 조회합니다.');
    } else {
      result = await directory();
    }
    if (!current()) return;
    items = append ? [...new Map([...items, ...result.items].map(row => [row.id, row])).values()] : result.items;
    nextOffset = result.nextOffset ?? null;
    render();
  } catch (error) {
    if (!current()) return;
    note(error.message);
    if (!append) list.textContent = '목록을 불러오지 못했습니다. 새로고침해 주세요.';
  } finally {
    if (current()) {
      more.disabled = false;
      list.setAttribute('aria-busy','false');
    }
  }
}

function lock(on){busy=on;document.querySelectorAll('button,input,select,textarea').forEach(e=>e.disabled=on);if(!on)detailLocks?.();}
async function mutate(action,p){if(busy)return;const fingerprint=JSON.stringify({action,p});if(pending&&pending.fingerprint!==fingerprint){note('먼저 결과 확인이 필요한 기존 작업을 다시 확인해 주세요.');return;}try{if(!pending){pending={action,p:{...p,operationId:crypto.randomUUID()},fingerprint};sessionStorage.setItem(pendingKey,JSON.stringify(pending));}lock(true);note('등록 정보를 저장하는 중입니다…');showFeedback();const result=await call(pending.action,pending.p,true);if(pending.action==='qr_portal_review'&&result.state){items=items.map(i=>i.id===pending.p.requestId?{...i,state:result.state}:i);render();}invalidateReads();detailEpoch++;epoch++;pending=null;sessionStorage.removeItem(pendingKey);$('admin-detail').hidden=true;note('저장했습니다.');showFeedback();}catch(e){note(e.message+(pending?' 같은 작업으로 다시 확인할 수 있습니다.':''));if(e.definitive){pending=null;sessionStorage.removeItem(pendingKey);}showFeedback();}finally{lock(false);await refresh(false,true);}}
function showResolvedRequest(panel, request) {
  const entries = [
    ['병원', request.hospitalName], ['담당자', request.name || '미기입'], ['휴대폰번호', request.phone],
    ['등록 구분', requestKind(request)], ['등록 요청', requestTime(request.createdAt)],
    ['처리 일시', requestTime(request.reviewedAt)],
    ['처리 기록', automatic(request) ? '병원 DB에서 병원과 지점 일치 확인' : request.method || request.reason],
  ];
  if (request.requestedHospitalName && request.requestedHospitalName !== request.hospitalName)
    entries.splice(1,0,['신청 병원명',request.requestedHospitalName]);
  const scope = automatic(request) ? '<p class="portal-note">자동 등록 시 접수한 기기에서 본인 내역만 조회할 수 있습니다. 현재 권한은 ‘등록 담당자’에서 확인할 수 있습니다.</p>' : '';
  panel.innerHTML = '<h2>등록 처리 내역</h2>'+badge(...requestStatus(request))+
    '<dl class="portal-dl">'+entries.filter(([,value])=>value).map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd>').join('')+'</dl>'+scope;
}
function membershipDetails(person) {
  const memberships = activeMemberships(person);
  if (!memberships.length) return '<h3>등록 병원 및 조회 범위</h3><p>연결된 병원이 없습니다.</p>';
  const rows = memberships.map(m => {
    const hospital = hospitalsById.get(m.hospitalId);
    const title = hospital ? [hospital.name,hospital.region].filter(Boolean).join(' · ') : '병원명 확인 필요';
    return '<li><strong>'+esc(title)+'</strong> '+(ownScope(m) ? badge(scopeLabels.own,'automatic') : badge(scopeLabels.hospital,'confirmed'))+'</li>';
  }).join('');
  const help = memberships.some(ownScope) ? '<p class="muted">본인 접수만 조회하는 경우, 접수를 신청한 기기에서 내역을 확인할 수 있습니다.</p>' : '';
  return '<h3>등록 병원 및 조회 범위</h3><ul class="registration-memberships">'+rows+'</ul>'+help;
}
function addDetailClose(panel, trigger) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'registration-detail-close';
  button.textContent = '상세 닫기';
  button.onclick = () => {
    detailEpoch++;
    detailLocks = null;
    panel.hidden = true;
    if (trigger?.isConnected) trigger.focus();
    else $('admin-search').focus();
  };
  panel.append(button);
}
function showAddition(panel,r,info,trigger) {
  const {hospital,existingCount}=info;
  const ready=hospital?.id===r.hospitalId && existingCount>0;
  const phone=String(r.phone).replace(/^(010)(\d{4})(\d{4})$/,'$1-$2-$3');
  panel.innerHTML=`<section class="contact-review">
    <div class="contact-title"><h2>담당자 추가 요청</h2>${badge(...requestStatus(r))}</div>
    <h3>${esc(r.hospitalName)}</h3>
    <dl class="portal-dl"><dt>신규 담당자</dt><dd>${esc(r.name)}</dd>
      <dt>휴대폰번호</dt><dd>${esc(phone)}</dd></dl>
    <div class="portal-note contact-kept"><strong>${ready?'기존 담당자 '+esc(existingCount)+'명 유지':'기존 담당자 확인 필요'}</strong>
      ${ready?'승인하면 새 번호가 추가됩니다.':'등록된 담당자와 병원 정보를 다시 확인해 주세요.'}</div>
    <label for="review-hospital">연결할 정식 병원</label>
    <input id="review-hospital" readonly value="${esc([hospital?.name,hospital?.region].filter(Boolean).join(' · '))}">
    <label for="review-method">병원 소속 확인 방법 및 처리 사유 (필수)</label>
    <textarea id="review-method" maxlength="200" rows="3" placeholder="기존 병원 연락처나 회사 자료로 확인한 내용을 입력해 주세요." required></textarea>
    <label class="contact-check"><input type="checkbox" id="review-identity" required>회사 자료로 병원 소속을 확인했습니다. (필수)</label>
    <div class="portal-actions"><button type="button" id="reject-registration">거절</button>
      <button type="button" class="primary" id="approve-registration">담당자 추가 승인</button></div>
  </section>`;
  const method=$('review-method'),identity=$('review-identity'),approve=$('approve-registration');
  detailLocks=()=>{approve.disabled=!ready||busy;};
  detailLocks();
  for(const input of [method,identity])input.oninput=()=>{input.removeAttribute('aria-invalid');note();};
  const submit=decision=>{
    if(busy)return;
    if(decision==='approve'){
      if(!ready)return;
      if(!method.value.trim())return invalidReview('병원 소속을 확인한 방법을 입력해 주세요.',method);
      if(!identity.checked)return invalidReview('병원 소속을 확인한 뒤 필수 확인란에 체크해 주세요.',identity);
    }
    if(!confirm(decision==='approve'?hospital.name+'에 '+r.name+' 담당자를 추가할까요? 기존 담당자의 번호는 유지됩니다.':'담당자 추가 요청을 거절할까요?'))return;
    mutate('qr_portal_review',{requestId:r.id,baseRevision:r.revision,decision,resolvedHospitalId:r.hospitalId,
      additionalStaff:true,changePhone:false,identityChecked:identity.checked,method:method.value.trim()});
  };
  approve.onclick=()=>submit('approve');
  $('reject-registration').onclick=()=>submit('reject');
  addDetailClose(panel,trigger);
  panel.setAttribute('aria-busy','false');
}

async function detail(i, trigger){if(busy)return;detailLocks=null;const token=++detailEpoch,view=tab,el=$('admin-detail'),current=()=>token===detailEpoch&&view===tab&&!el.hidden;el.hidden=false;el.setAttribute('aria-busy','true');el.innerHTML='<h2>'+esc(view==='requests'?(i.kind==='additional'?'담당자 추가 요청':i.kind==='recovery'?'병원 재등록 확인':i.kind==='device'?'기기 재연결 확인':'최초 병원 등록 확인'):i.name||'상세 확인')+'</h2><p role="status">등록 정보를 불러오는 중…</p>';el.focus({preventScroll:true});el.scrollIntoView({block:'start'});try{if(view==='requests'){
 const info=await call('qr_portal_detail',{requestId:i.id});
 const {item:r,candidates,existingPhonePersonId}=info;
 if(!current())return;
 if(r.state!=='pending'){
   showResolvedRequest(el,r);addDetailClose(el,trigger);el.setAttribute('aria-busy','false');return true;
 }
 if(r.kind==='additional'){showAddition(el,r,info,trigger);return true;}
 const directoryTask=reviewHospitals();directoryTask.catch(()=>{});
 const initialHospitals=r.hospitalId==='unlisted-hospital'?[]:[{id:r.hospitalId,name:r.hospitalName}];let directoryReady=false,candidateReady=true;

 el.innerHTML='<h2>'+esc(r.kind==='recovery'?'병원 재등록 확인':r.kind==='device'?'기기 재연결 확인':'최초 병원 등록 확인')+'</h2>'+badge(...requestStatus(r))+'<dl class="portal-dl"><dt>병원</dt><dd>'+esc(r.hospitalName)+'</dd><dt>담당자</dt><dd>'+esc(r.name||'미기입')+'</dd><dt>휴대폰번호</dt><dd>'+esc(r.phone)+'</dd><dt>요청 사유</dt><dd>'+esc([requestKind(r),r.reason].filter(Boolean).join(' · '))+'</dd></dl><label for="review-hospital">연결할 정식 병원</label><select id="review-hospital"><option value="">정식 병원을 선택해 주세요</option>'+initialHospitals.map(h=>'<option value="'+esc(h.id)+'" '+(h.id===r.hospitalId?'selected':'')+'>'+esc(h.name)+'</option>').join('')+'</select><label for="review-person">기존 담당자 연결</label><select id="review-person"><option value="">새 담당자로 등록</option>'+candidates.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name||'담당자')+' · '+esc(c.phoneMasked)+'</option>').join('')+'</select><label><input id="review-phone-change" type="checkbox" style="width:22px;min-height:22px"> 기존 담당자의 휴대폰번호 변경</label><label><input id="review-additional" type="checkbox" style="width:22px;min-height:22px"> 별도 담당자 추가 (기존 담당자·번호 유지)</label><label for="review-method">병원 소속 확인 방법·처리 사유 (필수)</label><textarea id="review-method" required maxlength="200" placeholder="기존 병원 연락처·영업/출하 자료 등으로 확인한 내용을 입력"></textarea><label><input id="review-identity" type="checkbox" style="width:22px;min-height:22px"> 회사가 보유한 자료로 병원 소속을 확인했습니다. (필수)</label><div class="portal-note">번호 변경은 기존 담당자와 병원을 확인한 뒤 선택하세요. 다른 담당자 추가라면 기존 번호를 변경하지 마세요. 등록 승인과 병원 접수 운영 상태는 별도로 관리합니다.</div><div class="portal-actions"><button id="approve-registration" class="primary" type="button">확인 후 승인</button><button id="reject-registration" type="button">거절</button></div>';
 const hospitalSelect=$('review-hospital'),hint=document.createElement('p'),retry=document.createElement('button');hint.className='muted';hint.setAttribute('role','status');hint.textContent='병원 목록을 불러오는 중…';retry.type='button';retry.textContent='병원 목록 다시 불러오기';retry.hidden=true;hospitalSelect.after(hint,retry);hospitalSelect.disabled=true;hospitalSelect.setAttribute('aria-busy','true');el.setAttribute('aria-busy','false');
 const personSelect=$('review-person'),personHint=document.createElement('p');personHint.className='muted';personHint.hidden=true;personSelect.after(personHint);let personTouched=false,recommendedPerson=null;personSelect.onchange=()=>{personTouched=true;personHint.hidden=personSelect.value!==recommendedPerson;};
 function fillCandidates(list,recommended){const previous=personSelect.value;personSelect.innerHTML='<option value="">새 담당자로 등록</option>'+list.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name||'담당자')+' · '+esc(c.phoneMasked)+(c.id===recommended?' · 등록 번호 일치':'')+'</option>').join('');recommendedPerson=list.some(c=>c.id===recommended&&c.state==='active')?recommended:null;if(previous&&list.some(c=>c.id===previous))personSelect.value=previous;else if(!personTouched&&!$('review-additional').checked&&!$('review-phone-change').checked&&recommendedPerson)personSelect.value=recommendedPerson;personHint.textContent='등록 번호가 정확히 일치하는 기존 담당자를 선택했습니다. 소속 확인 후 승인하면 이번 기기를 연결합니다.';personHint.hidden=!recommendedPerson||personSelect.value!==recommendedPerson;}
 fillCandidates(candidates,existingPhonePersonId);$('review-method').addEventListener('input',e=>e.target.removeAttribute('aria-invalid'));$('review-identity').addEventListener('change',e=>e.target.removeAttribute('aria-invalid'));
 function approvalState(){if(!current())return;hospitalSelect.disabled=busy||r.state!=='pending'||!directoryReady;$('review-person').disabled=busy||r.state!=='pending'||!candidateReady;$('approve-registration').disabled=r.state!=='pending'||!directoryReady||!candidateReady||busy;}detailLocks=approvalState;
 async function loadDirectory(task){try{const data=await task;if(!current())return;const selected=hospitalSelect.value;hospitalSelect.innerHTML='<option value="">정식 병원을 선택해 주세요</option>'+data.items.map(h=>'<option value="'+esc(h.id)+'">'+esc([h.name,h.region].filter(Boolean).join(' · '))+'</option>').join('');hospitalSelect.value=data.items.some(h=>h.id===selected)?selected:'';directoryReady=true;hospitalSelect.disabled=r.state!=='pending';hospitalSelect.setAttribute('aria-busy','false');hint.hidden=true;retry.hidden=true;approvalState();}catch(e){if(!current())return;directoryReady=false;hospitalSelect.setAttribute('aria-busy','false');hint.hidden=false;hint.textContent='병원 목록을 불러오지 못했습니다. 다시 불러오기를 눌러 주세요.';retry.hidden=false;retry.disabled=false;approvalState();}}
 retry.onclick=()=>{retry.disabled=true;hint.textContent='병원 목록을 불러오는 중…';invalidateReads();loadDirectory(reviewHospitals());};
 $('review-hospital').onchange=async()=>{const selected=hospitalSelect.value;candidateReady=false;$('review-person').disabled=true;approvalState();try{const data=await call('qr_portal_detail',{requestId:r.id,resolvedHospitalId:selected});if(!current()||hospitalSelect.value!==selected)return;fillCandidates(data.candidates,data.existingPhonePersonId);candidateReady=true;$('review-person').disabled=r.state!=='pending';approvalState();}catch(e){if(current()&&hospitalSelect.value===selected)note(e.message);}};const submit=decision=>{const p={requestId:r.id,baseRevision:r.revision,decision,personId:$('review-person').value||undefined,resolvedHospitalId:$('review-hospital').value,changePhone:$('review-phone-change').checked,additionalStaff:$('review-additional').checked,identityChecked:$('review-identity').checked,method:$('review-method').value};if(decision==='approve'){if(!p.resolvedHospitalId){invalidReview('연결할 정식 병원을 선택해 주세요.',hospitalSelect);return;}if(!p.method.trim()){invalidReview('병원 소속을 확인한 방법을 입력해 주세요. (필수)',$('review-method'));return;}if(!p.identityChecked){invalidReview('병원 소속을 확인한 뒤 필수 확인란에 체크해 주세요.',$('review-identity'));return;}}if(!confirm((decision==='approve'?'선택한 병원·담당자·번호로 등록을 승인할까요?':'등록 요청을 거절할까요?')) )return;mutate('qr_portal_review',p);};$('approve-registration').onclick=()=>submit('approve');$('reject-registration').onclick=()=>submit('reject');approvalState();await loadDirectory(directoryTask);
 }else if(view==='operations'){el.innerHTML='<h2>'+esc(i.name)+'</h2><p>‘접수 중’이면 신규 고객이 등록 후 바로 AS를 접수할 수 있습니다. 접수 중지와 준비 중에는 신규 접수 및 자동 등록이 제한됩니다.</p><label for="operation-state">접수 운영 상태</label><select id="operation-state"><option value="preparing">준비 중</option><option value="open">접수 중</option><option value="paused">접수 중지</option></select><button id="save-operation" class="primary full" type="button">운영 상태 저장</button>';$('operation-state').value=i.state;$('save-operation').onclick=()=>mutate('qr_hospital_batch',{state:$('operation-state').value,items:[{hospitalId:i.id,baseRevision:i.revision}]});
 }else{el.innerHTML='<h2>'+esc(i.name||'담당자')+'</h2><p>'+esc(i.phoneMasked)+'</p>'+membershipDetails(i)+'<label for="person-state">이용 상태</label><select id="person-state"><option value="active">이용 중</option><option value="stopped">이용 중지</option></select><label for="person-reason">변경 사유</label><textarea id="person-reason" maxlength="300" required></textarea><button id="save-person-state" class="primary full" type="button">상태 저장</button><p class="muted">이용을 중지하면 이 번호로 등록한 병원에 접속할 수 없습니다.</p>';const deviceList=document.createElement('section');deviceList.innerHTML='<h3>연결 기기</h3>';for(const d of i.devices||[]){const row=document.createElement('div');row.className='portal-row';const title=document.createElement('p');title.textContent='기기 '+d.id.slice(-8)+' · '+(({approved:'연결됨',revoked:'중지됨',signedOut:'로그아웃됨'}[d.state]||'확인 중'));row.append(title);if(d.state==='approved'){const button=document.createElement('button');button.type='button';button.textContent='이 기기 로그아웃';button.onclick=()=>{const reason=$('person-reason').value.trim();if(!reason){note('로그아웃 처리 사유를 입력해 주세요.');return;}mutate('qr_portal_revoke',{deviceId:d.id,reason});};row.append(button);}deviceList.append(row);}el.append(deviceList);$('person-state').value=i.state;$('save-person-state').onclick=()=>{if(!$('person-reason').value.trim()){note('변경 사유를 입력해 주세요.');return;}mutate('qr_portal_person_state',{personId:i.id,baseRevision:i.revision,state:$('person-state').value,reason:$('person-reason').value});};}if(current()){addDetailClose(el,trigger);el.setAttribute('aria-busy','false');return true;}
 }catch(e){if(!current())return;el.setAttribute('aria-busy','false');note(e.message);el.innerHTML='<p>상세 정보를 불러오지 못했습니다.</p>';const retry=document.createElement('button');retry.type='button';retry.textContent='다시 불러오기';retry.onclick=()=>detail(i,trigger);el.append(retry);addDetailClose(el,trigger);}}
document.querySelectorAll('[data-admin-tab]').forEach(button => {
  button.onclick = () => {
    if (!managing()) return;
    if (busy || pending) { note('결과 확인이 필요한 작업을 먼저 처리해 주세요.'); return; }
    if (button.dataset.adminTab === tab) return;
    clearTimeout(searchTimer);
    detailEpoch++;
    detailLocks = null;
    tab = button.dataset.adminTab;
    $('admin-search').value = '';
    $('admin-detail').hidden = true;
    showView();
    refresh();
  };
});
$('admin-refresh').onclick = () => {
  invalidateReads();
  if (access) refresh();
  else initialize();
};
$('admin-search').oninput = () => {
  clearTimeout(searchTimer);
  if (tab !== 'requests') { render(); return; }
  // Discard the pending read immediately, even during the typing delay.
  epoch++;
  $('admin-more').disabled = true;
  searchTimer = setTimeout(() => refresh(), 250);
};
$('admin-filter').onchange = () => { clearTimeout(searchTimer); refresh(); };
$('admin-more').onclick = () => refresh(true);
showView();
if(pending){const b=document.createElement('button');b.textContent='저장 결과를 같은 작업으로 다시 확인';b.onclick=()=>mutate(pending.action,Object.fromEntries(Object.entries(pending.p).filter(([k])=>k!=='operationId')));$('admin-detail').before(b);note('이전 저장 결과 확인이 필요합니다.');}
async function openRegistrationNotice(){const q=new URLSearchParams(location.search),id=q.get('registration'),notice=q.get('notification');if(!/^reg_[a-f0-9]{64}$/.test(id||''))return;if(tab!=='requests'){tab='requests';$('admin-search').value='';showView();void refresh();}const opened=await detail({id});if(opened&&/^portal_reg_[a-f0-9]{64}$/.test(notice||'')&&notice==='portal_'+id){try{await call('notification_mark_read',{ids:[notice]},true);}catch{/* Viewing the request never waits on read acknowledgement. */}}}
async function initialize() {
  const token = ++bootSequence;
  try {
    await window.BazAuth?.ensure?.();
    if (token !== bootSequence) return;
    const grants = await call('qr_portal_pending_count');
    if (token !== bootSequence) return;
    access = grants;
    $('admin-filter').value = managing() ? 'automatic' : 'pending';
    showView();
    await refresh();
    if (token === bootSequence) await openRegistrationNotice();
  } catch (error) {
    if (token === bootSequence) {
      note(error.message);
      $('admin-list').textContent = '등록 확인 목록을 불러오지 못했습니다.';
    }
  }
}
function hideStoredRecords() {
  bootSequence++;
  epoch++;
  detailEpoch++;
  clearTimeout(searchTimer);
  invalidateReads();
  access = null;
  tab = 'requests';
  items = [];
  pending = null;
  nextOffset = null;
  detailLocks = null;
  $('admin-detail').replaceChildren();
  $('admin-detail').hidden = true;
  showView();
  render();
}
window.addEventListener('baz-auth-login', () => { hideStoredRecords(); void initialize(); });
window.addEventListener('baz-auth-logout', hideStoredRecords);
void initialize();
