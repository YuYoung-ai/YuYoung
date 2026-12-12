(function(){
 'use strict';
 var $=function(id){return document.getElementById(id);},page=document.body.dataset.page,runtime=window.QrCustomerRuntime,busy=false,latest=null;
 var device=read('curejet-as-device')||random();save('curejet-as-device',device);
 function random(){return btoa(String.fromCharCode.apply(null,crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
 function read(k){try{return JSON.parse(localStorage.getItem(k)||'null');}catch{return null;}}
 function save(k,v){if(window.BazBrowserStorage)return BazBrowserStorage.setJSON(k,v);try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,JSON.stringify(v));return true;}catch{return false;}}
 function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
 function guide(stage,state,count){try{document.dispatchEvent(new CustomEvent('cudori:ui',{detail:{stage:stage,state:state,count:Number(count)||0}}));}catch(e){/* Optional guide must never block intake. */}}
 function message(text,error){if(!$('message'))return;$('message').hidden=!text;$('message').textContent=text;$('message').className='notice'+(error?' error':'');if(error)guide('error','error');}
 function gate(){if(!runtime||!(runtime.local&&runtime.api==='/_local/customer'&&runtime.file==='/_local/file'||runtime.environment==='pilot'&&runtime.api==='https://yuyoung-production.coaptation.workers.dev'&&runtime.file===runtime.api&&runtime.customerAction==='qr_customer'&&runtime.fileAction==='qr_file'))throw Error('고객 접수 연결을 확인하세요. 담당자에게 문의하세요.');}
 var portalModule;
 async function customerBody(action,p){var params=Object.assign({},p||{});if(runtime.registration&&action==='upload')params.hospitalId=new URLSearchParams(location.search).get('hospital');if(runtime.registration){portalModule=portalModule||import('./portal-api.mjs?v=321');var body=await (await portalModule).signCustomer(action,params,device);if(runtime.customerAction)body.action=runtime.customerAction;return body;}return Object.assign({},params,{action:runtime.customerAction||action,customerAction:runtime.customerAction?action:undefined,deviceId:device});}
 async function call(action,p){gate();var measured=window.BazPerf?BazPerf.start('qr_customer_'+action):function(){};var ctl=new AbortController(),timer=setTimeout(function(){ctl.abort();},30000);try{var response=await fetch(runtime.api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(await customerBody(action,p)),cache:'no-store',credentials:'omit',signal:ctl.signal}),data=await response.json();if(typeof data.success!=='boolean')throw Error('서버 응답을 확인하지 못했습니다.');if(runtime.registration&&data.code==='PORTAL_CONNECTION_REQUIRED'){try{var returnId=new URLSearchParams(location.hash.slice(1)).get('r');if(/^[-a-zA-Z0-9_]{8,90}$/.test(returnId||''))sessionStorage.setItem('curejet-portal-return',JSON.stringify(returnId));sessionStorage.removeItem('curejet-portal-login');localStorage.removeItem('curejet-portal-login');sessionStorage.removeItem('curejet-portal-hospital');}catch(e){}document.querySelector('main')?.replaceChildren();location.replace('index.html?reconnect=1');throw Error('병원 접속 권한을 다시 확인해 주세요.');}return data;}finally{clearTimeout(timer);measured();}}
 var saved=read('curejet-as-requests')||[],hospitalContext=read('curejet-as-hospital');
 function hospitalUrl(h){if(runtime.registration)return 'index.html';return h?'as-request.html?hospital='+encodeURIComponent(h.id)+(h.qrCode?'&qr='+encodeURIComponent(h.qrCode):''):'index.html';}
 function bindHospital(h){hospitalContext={id:h.id,name:h.name,qrCode:h.qrCode||((hospitalContext?.id===h.id)?hospitalContext.qrCode:'')};save('curejet-as-hospital',hospitalContext);if($('hospital-home'))$('hospital-home').href=hospitalUrl(hospitalContext);}
 function link(id,secret){return new URL('as-status.html',location.href).href+'#r='+encodeURIComponent(id)+'&k='+encodeURIComponent(secret);}
 function remember(id,secret,name,hospitalId,requestNumber,status){saved=saved.filter(function(r){return r.id!==id;});saved.unshift({id:id,secret:secret,name:name||id,hospitalId:hospitalId||hospitalContext?.id,requestNumber:requestNumber,status:status});save('curejet-as-requests',saved.slice(0,15));}
 async function copy(text){try{await navigator.clipboard.writeText(text);message('복사했습니다.');}catch{message('자동 복사가 지원되지 않습니다. 표시된 링크 또는 코드를 직접 보관하세요.');}}
 if(runtime?.local)document.querySelectorAll('[data-local]').forEach(function(el){el.hidden=false;});
 if(window.QrCustomerPush&&!runtime?.local)QrCustomerPush.worker().catch(function(){/* The connection dialog shows retryable preparation errors. */});
 try{gate();}catch(e){message(e.message,true);document.querySelectorAll('form button').forEach(function(b){b.disabled=true;});return;}
 document.querySelectorAll('form').forEach(function(form){form.addEventListener('invalid',function(e){var el=e.target,id=el.id+'-error';if(!el.id)return;var error=$(id);if(!error){error=document.createElement('small');error.id=id;error.className='field-error';el.after(error);el.setAttribute('aria-describedby',id);}error.textContent=el.validationMessage;el.setAttribute('aria-invalid','true');},true);form.addEventListener('input',function(e){e.target.removeAttribute('aria-invalid');var error=$(e.target.id+'-error');if(error)error.remove();});});
 if(page==='request')startRequest();else if(page==='status')startStatus();else startHome();
 function portalNav(hospitalId){if(!runtime.registration||!['request','status'].includes(page))return;var nav=document.getElementById('portal-app-nav');if(!nav){nav=document.createElement('nav');nav.id='portal-app-nav';nav.className='portal-nav';nav.setAttribute('aria-label','CUREJET AS');document.body.append(nav);}var url='as-request.html?hospital='+encodeURIComponent(hospitalId||'');nav.innerHTML='<a href="'+esc(url)+'" '+(page==='request'&&!new URLSearchParams(location.search).has('intent')?'aria-current="page"':'')+'>AS 접수</a><a href="'+esc(url+'&intent=status')+'" '+(page==='status'||new URLSearchParams(location.search).get('intent')==='status'?'aria-current="page"':'')+'>진행 확인</a>';if(!document.getElementById('portal-device-settings'))import('./portal-settings.mjs?v=340').then(function(m){m.mountSettings(document.querySelector('main'),{device:true});}).catch(function(){});}

 portalNav(new URLSearchParams(location.search).get('hospital')||hospitalContext?.id);
 function startRequest(){
  if(runtime.registration){var selected;try{selected=JSON.parse(sessionStorage.getItem('curejet-portal-hospital')||'null');}catch{}var targetHospital=new URLSearchParams(location.search).get('hospital');if(!selected||selected.id!==targetHospital){location.replace('index.html?hospital='+encodeURIComponent(targetHospital||''));return;}var rememberedPhone;try{rememberedPhone=JSON.parse(sessionStorage.getItem('curejet-portal-login')||'null')?.phone;}catch{}if(rememberedPhone)$('phone').value=rememberedPhone;}
  var query=new URLSearchParams(location.search),hospitalId=query.get('hospital')||'',qrCode=query.get('qr')||((hospitalContext?.id===hospitalId)?hospitalContext.qrCode:''),draftKey='curejet-as-draft:'+hospitalId,draft=read(draftKey)||{secret:random(),operationId:crypto.randomUUID(),hospitalId:hospitalId,photoIds:[]},info=null;
  var pendingKey='curejet-as-create:'+hospitalId,pending=read(pendingKey),photoIds=draft.photoIds||[],photoUploading=false,preferences=Array.isArray(draft.preferredStartAts)?draft.preferredStartAts.slice(0,3):draft.startAt?[draft.startAt]:[];draft.qrCode=qrCode;
  ['contact-name','phone','email','symptom','equipment','request-type'].forEach(function(id){if(draft[id]!==undefined)$(id).value=draft[id];$(id).addEventListener('input',persist);});
  function persist(){['contact-name','phone','email','symptom','equipment','request-type'].forEach(function(id){draft[id]=$(id).value;});draft.startAt=preferences[0]||'';draft.preferredStartAts=preferences.slice();draft.photoIds=photoIds;save(draftKey,draft);}
  var hospitalLoaded=false,hospitalTask=null;
  function showHospital(h){if(!h||h.id!==hospitalId)throw Error('병원 정보가 일치하지 않습니다.');hospitalLoaded=true;bindHospital({id:hospitalId,name:h.name,qrCode:qrCode});$('hospital-name').textContent=h.name;$('equipment').value=h.equipment||'Curejet (S/N 미기록)';var terms=$('service-terms');if(terms){terms.innerHTML='<dt>AS 유/무상</dt><dd>'+esc(h.asType||'미기록')+'</dd><dt>N-CARE 서비스</dt><dd>'+esc(/^(basic|premium|plus|standard|pro)$/i.test(String(h.ncare||''))?'가입 · '+h.ncare:h.ncare||'미기록')+'</dd>';terms.setAttribute('aria-busy','false');$('paid-service-note').hidden=!/^유상/.test(String(h.asType||''));}}
  function hospitalDetails(){if(hospitalLoaded||hospitalTask)return hospitalTask;hospitalTask=(async function(){try{var result=await call('hospital_info',{hospitalId:hospitalId,qrCode:qrCode});if(result.success&&!hospitalLoaded)showHospital(result.hospital);}catch(e){/* The full booking response remains a fresh, validated fallback. */}finally{hospitalTask=null;}})();return hospitalTask;}
  var infoTask=null,infoReceivedAt=performance.now();
  function times(){
   if(infoTask)return infoTask;
   hospitalDetails();
   // Start the read concurrently, and apply it only after checking the hospital policy.
   var entrySecret=pending?.secret||draft.secret;
   var entry=call('hospital_entry',{hospitalId:hospitalId,qrCode:qrCode,secret:entrySecret})
    .then(function(value){return {value:value};},function(error){return {error:error};});
   infoTask=(async function(){try{var response=await call('info',{hospitalId:hospitalId,qrCode:qrCode});if(!response.success)throw Error(response.error);info=response;infoReceivedAt=performance.now();showHospital(info.hospital);window.CurejetPhoneLogin=info.phoneLogin===true;window.dispatchEvent(new Event('curejet:phone-policy'));if(info.phoneLogin&&query.get('intent')==='status'){renderHistory();return;}var recovered=await entry;
   if(busy)return;
   if(recovered.error)throw recovered.error;
   if(resumeHospital(recovered.value,entrySecret))return;
   guide('ready',info.preparing?'closed':'open');$('request-form').hidden=!!info.preparing;var preparing=$('preparing-intake');if(info.preparing){if(!preparing){preparing=document.createElement('section');preparing.id='preparing-intake';preparing.className='card';var heading=document.createElement('h2'),copy=document.createElement('p'),refresh=document.createElement('button');heading.textContent='접수 준비 중';copy.textContent=info.closed;refresh.type='button';refresh.textContent='운영 상태 새로고침';refresh.onclick=times;preparing.append(heading,copy,refresh);$('request-form').before(preparing);}preparing.hidden=false;return;}if(preparing)preparing.hidden=true;
   if(response.times.length){$('booking-date').min=response.times[0].startAt.slice(0,10);$('booking-date').max=response.times.at(-1).startAt.slice(0,10);$('booking-date').value=$('booking-date').value||draft.startAt?.slice(0,10)||response.times[0].startAt.slice(0,10);}else if(!$('booking-date').value){$('booking-date').value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());}if(info.dateRange){$('booking-date').min=info.dateRange.first;$('booking-date').max=info.dateRange.last;}var checked=$('booking-checked');if(!checked){checked=document.createElement('p');checked.id='booking-checked';checked.className='help';$('times').before(checked);}checked.textContent='시간 확인 '+new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit'}).format(new Date(info.serverNow||Date.now()));renderTimes();
  }catch(e){message(e.message+' 예약 시간을 다시 확인해 주세요.',true);}finally{infoTask=null;}})();return infoTask;}
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!busy&&!pending&&(!info||performance.now()-infoReceivedAt>=15000))times();});setInterval(function(){if(!document.hidden&&!busy&&info&&!$('request-form').hidden&&!document.activeElement?.closest('#times'))renderTimes();},60000);
  function renderPreferences(){var list=$('preferred-times');if(!list)return;var count=$('preference-count');if(!count){count=document.createElement('h3');count.id='preference-count';list.before(count);}count.hidden=!preferences.length;count.textContent='선택한 희망 일정 '+preferences.length+' / 3';var available=new Set(info.times.map(function(t){return t.startAt;}));list.innerHTML=preferences.map(function(at,index){return '<li><span><strong>'+(index+1)+'순위</strong> '+esc(window.BazDesign?BazDesign.date(at,true):at.replace('T',' '))+(available.has(at)?'':' <small>현재 예약 불가</small>')+'</span><div><button type="button" data-up="'+index+'" aria-label="'+(index+1)+'순위 올리기" '+(index===0?'disabled':'')+'>↑</button><button type="button" data-remove="'+index+'" aria-label="'+(index+1)+'순위 삭제">삭제</button></div></li>';}).join('');list.querySelectorAll('button').forEach(function(button){button.onclick=function(){if(button.dataset.remove!==undefined)preferences.splice(Number(button.dataset.remove),1);else{var n=Number(button.dataset.up);[preferences[n-1],preferences[n]]=[preferences[n],preferences[n-1]];}persist();renderTimes();};});}
  function unavailableReason(at){if(info.closed)return '접수 중지';var day=new Date(at.slice(0,10)+'T00:00Z').getUTCDay();if(day===0||day===6)return '주말 휴무';if(info.dateRange&&(at.slice(0,10)<info.dateRange.first||at.slice(0,10)>info.dateRange.last))return '운영 기간 외';if(Date.parse(at+':00+09:00')<=(info.serverNow?info.serverNow+performance.now()-infoReceivedAt:Date.now())+120*60000)return '접수 마감';return (info.unavailable||[]).find(function(t){return t.startAt===at;})?.reason||'방문 가능 인원 없음';}
  function renderTimes(){if(!info)return;var date=$('booking-date').value,list=info.times.filter(function(t){return t.startAt.slice(0,10)===date;}),allowed=new Set(list.map(function(t){return t.startAt;}));$('times').innerHTML=Array.from({length:(info.bookingHours?.lastHours?.[new Date(date+'T00:00:00Z').getUTCDay()]||15)-9},function(_,i){var time=String(10+i)+':00',at=date+'T'+time,available=!!date&&allowed.has(at)&&Date.parse(at+':00+09:00')>(info.serverNow?info.serverNow+performance.now()-infoReceivedAt:Date.now())+120*60000,rank=preferences.indexOf(at);return '<label class="'+(available?'':'slot-unavailable')+'"><input type="checkbox" name="startAt" value="'+esc(at)+'" '+(rank>=0?'checked':'')+' '+(available?'':'disabled')+'>'+time+(available?(rank>=0?'<small>'+(rank+1)+'순위</small>':''):'<small>'+esc(unavailableReason(at))+'</small>')+'</label>';}).join('');if(!list.length){var note=document.createElement('p');note.className='notice';note.textContent=info.closed||'이 날짜에는 예약 가능한 시간이 없습니다. 다른 날짜를 선택해 주세요.';$('times').append(note);}$('times').querySelectorAll('input').forEach(function(input){input.onchange=function(){if(input.checked){if(preferences.length>=3){message('방문 희망 시간은 최대 3개까지 선택할 수 있습니다.',true);renderTimes();return;}preferences.push(input.value);}else preferences=preferences.filter(function(at){return at!==input.value;});persist();renderTimes();guide('selected','ready',preferences.length);};});renderPreferences();}
  var historyLoaded=false,historyTask=null,historyCursor=null,historyRows=[];
  function renderHistory(){
   guide('ready','closed');$('request-form').hidden=true;$('continue-result').hidden=true;if($('cudori-slot'))$('cudori-slot').hidden=true;document.querySelector('main h1').textContent='접수 내역';if(historyLoaded)return;historyLoaded=true;
   var panel=document.createElement('section');panel.id='receipt-history';panel.className='card receipt-history';panel.innerHTML='<div class="receipt-history-heading"><h2>진행·완료 내역</h2><button type="button" id="history-refresh">새로고침</button></div><p id="history-state" class="help" role="status"></p><div id="history-list"></div><button type="button" id="history-more" class="full" hidden>더 보기</button><a class="button full" href="'+esc('as-request.html?hospital='+encodeURIComponent(hospitalId))+'">AS 접수로 이동</a>';$('request-form').before(panel);$('history-refresh').onclick=function(){loadHistory(false);};$('history-more').onclick=function(){loadHistory(true);};loadHistory(false);
  }
  async function loadHistory(append){if(historyTask)return historyTask;historyTask=(async function(){try{$('history-refresh').disabled=true;$('history-more').disabled=true;$('history-state').textContent='접수 내역을 불러오고 있습니다…';var data=await call('receipts',{hospitalId:hospitalId,cursor:append?historyCursor||'':''});if(!data.success)throw Error(data.error);if(!$('history-list'))return;historyRows=append?Array.from(new Map(historyRows.concat(data.items).map(function(r){return [r.id,r];})).values()):data.items;historyCursor=data.nextCursor;$('history-list').replaceChildren();for(const r of historyRows){var row=document.createElement('article');row.className='receipt-history-row';row.innerHTML='<span class="status-pill">'+esc(r.status)+'</span><strong>'+esc(r.requestNumber||r.id)+'</strong><small>'+esc(r.registeredAt?r.registeredAt.replace('T',' '):r.createdAt?.slice(0,10)||'')+'</small><p>'+esc(r.symptom||'')+'</p>';const button=document.createElement('button');button.type='button';button.textContent='접수 상세 보기';button.onclick=async function(){this.disabled=true;try{var opened=await call('receipt_open',{requestId:r.id,secret:random()});if(!opened.success)throw Error(opened.error);remember(opened.requestId,opened.secret,opened.hospitalName,opened.hospitalId,opened.requestNumber,r.status);location.assign(link(opened.requestId,opened.secret));}catch(e){message(e.message,true);this.disabled=false;}};row.append(button);$('history-list').append(row);}$('history-state').textContent=historyRows.length?'최근 접수부터 표시합니다.':'아직 접수 내역이 없습니다.';$('history-more').hidden=!historyCursor;}catch(e){if($('history-state'))$('history-state').textContent=e.message+' 새로고침으로 다시 확인해 주세요.';}finally{if($('history-refresh'))$('history-refresh').disabled=false;if($('history-more'))$('history-more').disabled=false;historyTask=null;}})();return historyTask;}
  function resumeHospital(result,secret){
   if(!result.success)throw Error(result.error);
   if(!result.active)return false;
   remember(result.requestId,secret,result.hospitalName,hospitalId,result.requestNumber);
   save(draftKey,null);save(pendingKey,null);location.replace(link(result.requestId,secret));return true;
  }
  $('booking-date').onchange=function(){renderTimes();};
  function lock(on){busy=on||photoUploading;guide(photoUploading?'upload':on?'saving':'idle',busy?'busy':'idle');window.BazDesign?.busy($('submit-request'),busy);document.querySelectorAll('#request-form input,#request-form select,#request-form textarea,#request-form button').forEach(function(el){el.disabled=busy||!!pending;});if(!busy&&!pending)renderTimes();updatePhotoControls();$('retry-create').disabled=on;$('retry-create').hidden=!pending;$('pending-note').hidden=!pending;$('pending-note').textContent='결과 확인이 필요한 접수가 있습니다. 같은 접수로 다시 확인하여 중복 접수를 방지하세요.';}
  async function send(){
   if(!pending||busy)return;
   var sent=pending;
   lock(true);message('접수를 전송하고 있습니다…');
   try{
    var result=await call('create',sent);
    if(!result.success){
     if(result.activeRequest){
      var entry=await call('hospital_entry',{hospitalId:hospitalId,qrCode:qrCode,secret:sent.secret});
      if(resumeHospital(entry,sent.secret))return;
     }
     if(result.retrySameOperation)throw Error(result.error);
     pending=null;save(pendingKey,null);message(result.error,true);void times();return;
    }
    if(!result.requestId)throw Error('접수번호를 확인하지 못했습니다.');
    remember(result.requestId,sent.secret,info?.hospital?.name,hospitalId,result.requestNumber);
    save(draftKey,null);save(pendingKey,null);
    message('접수 완료'+(result.requestNumber?' · '+result.requestNumber:'')+' · 방문 시간 확인 중');
    location.assign(link(result.requestId,sent.secret)+'&notify=1');
   }catch(e){message('전송 결과 확인 중 · 같은 접수로 다시 확인하세요. '+e.message,true);}
   finally{lock(false);}
  }
  function withIntakeLock(task){
   if(!navigator.locks)return task();
   return navigator.locks.request(pendingKey,{ifAvailable:true},function(guard){
    if(guard)return task();
    message('다른 탭에서 이 접수를 전송 중입니다. 그 탭에서 결과를 확인해 주세요.');
   });
  }
  $('request-form').onsubmit=function(event){
   event.preventDefault();
   return withIntakeLock(submitRequest);
  };
  async function submitRequest(){
   if(busy||pending)return;
   if(!info||info.preparing||info.closed){message('접수 가능 시간을 먼저 확인해 주세요.',true);return;}
   var persisted=read(pendingKey);
   if(persisted){pending=persisted;await send();return;}
   persist();var startAt=preferences[0];if(!startAt){message('방문 시간을 선택하세요.',true);return;}
   pending={hospitalId:hospitalId,qrCode:qrCode,secret:draft.secret,operationId:draft.operationId,contact:{name:$('contact-name').value,phone:$('phone').value,email:$('email').value},requestType:$('request-type').value,equipment:$('equipment').value,symptom:$('symptom').value,startAt:startAt,preferredStartAts:preferences.slice(),photoIds:photoIds};
   if(!save(pendingKey,pending)){pending=null;message('재시도 기록을 보관하지 못해 접수를 시작하지 않았습니다. 브라우저 저장 공간을 확인하세요.',true);return;}
   await send();
  }
  var photoUrls=new Map();
  function updatePhotoControls(){if(!$('add-photos'))return;$('add-photos').disabled=busy||!!pending;$('photos').disabled=busy||!!pending;$('add-photos').querySelector('span').textContent=photoUploading?'추가 중…':'사진 추가';$('photo-count-value').textContent=photoIds.length;$('photo-preview').setAttribute('aria-busy',String(photoUploading));$('photo-preview').querySelectorAll('button').forEach(function(button){button.disabled=busy||!!pending;});}
  function addPhotoPreview(id,file){var img=document.createElement('img'),holder=document.createElement('figure'),remove=document.createElement('button');img.src=URL.createObjectURL(file);photoUrls.set(id,img.src);img.alt='첨부한 증상 사진 '+photoIds.length;holder.className='photo-preview-item';holder.dataset.photoId=id;remove.type='button';remove.className='photo-remove';remove.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/></svg><span>삭제</span>';remove.setAttribute('aria-label','증상 사진 '+photoIds.length+' 삭제');remove.onclick=function(){if(busy||pending)return;photoIds=photoIds.filter(function(photoId){return photoId!==id;});URL.revokeObjectURL(photoUrls.get(id));photoUrls.delete(id);holder.remove();$('photo-preview').querySelectorAll('figure').forEach(function(item,index){item.querySelector('img').alt='첨부한 증상 사진 '+(index+1);item.querySelector('button').setAttribute('aria-label','증상 사진 '+(index+1)+' 삭제');});persist();updatePhotoControls();$('add-photos').focus();};holder.append(img,remove);$('photo-preview').append(holder);}
  $('add-photos').onclick=function(){if(busy||pending)return;if(photoIds.length>=3){message('사진은 최대 3장까지 첨부하세요.',true);return;}$('photos').click();};
  var failedPhotos=[],retryPhotos=document.createElement('button');
  retryPhotos.type='button';retryPhotos.textContent='실패한 사진 다시 보내기';retryPhotos.hidden=true;
  $('photo-preview').after(retryPhotos);
  retryPhotos.onclick=function(){void uploadPhotos(failedPhotos);};
  $('photos').onchange=function(){var files=Array.from(this.files);this.value='';void uploadPhotos(files);};
  async function uploadPhotos(files){
   if(busy||pending||!files.length)return;
   if(photoIds.length+files.length>3){message('사진은 최대 3장까지 첨부하세요.',true);return;}
   photoUploading=true;lock(true);retryPhotos.hidden=true;failedPhotos=[];
   var results=new Array(files.length),nextPhoto=0,failures=[],uploads=[];
   function finishPhoto(index,result){results[index]=result;while(nextPhoto<results.length&&results[nextPhoto]){var item=results[nextPhoto],file=files[nextPhoto++];if(item.error){failures.push(item.error);continue;}if(!photoIds.includes(item.id)){photoIds.push(item.id);addPhotoPreview(item.id,file);persist();}updatePhotoControls();}}
   try{for(let index=0;index<files.length;index++){const file=files[index];try{if(!['image/jpeg','image/png'].includes(file.type))throw Error('PNG 또는 JPEG 사진을 선택하세요.');var prepared=file;if(file.size>700000||!runtime.local){var bitmap=await createImageBitmap(file),ratio=Math.min(1,1024/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*ratio);canvas.height=Math.round(bitmap.height*ratio);var ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();prepared=await new Promise(function(resolve){canvas.toBlob(resolve,'image/jpeg',0.8);});}if(!prepared||prepared.size>2*1024*1024)throw Error('사진 용량을 줄여 다시 선택하세요.');var base64=await new Promise(function(resolve,reject){var reader=new FileReader();reader.onload=function(){resolve(String(reader.result).split(',')[1]);};reader.onerror=reject;reader.readAsDataURL(prepared);});uploads.push(call('upload',{secret:draft.secret,base64:base64}).then(function(result){if(!result.success)throw Error(result.error);finishPhoto(index,result);}).catch(function(error){failedPhotos.push(file);finishPhoto(index,{error:error.message});}));}catch(error){finishPhoto(index,{error:error.message});}}
    await Promise.all(uploads);if(failures.length)message([...new Set(failures)].join(' '),true);else message('사진 첨부를 준비했습니다.');}finally{photoUploading=false;lock(false);retryPhotos.hidden=!failedPhotos.length;guide('upload',failures.length?'error':'complete',photoIds.length);}
  }
  window.addEventListener('pagehide',function(event){if(!event.persisted)photoUrls.forEach(function(url){URL.revokeObjectURL(url);});});
  updatePhotoControls();
  $('refresh-times').onclick=times;$('retry-create').onclick=function(){return withIntakeLock(send);};
  $('continue-draft').onclick=async function(){persist();var code=random();try{var result=await call('continue_create',{code:code,payload:{kind:'draft',hospitalId:hospitalId,draft:draft,pending:pending}});if(!result.success)throw Error(result.error);$('continue-result').hidden=false;$('continue-code').textContent=code;$('copy-continue').onclick=function(){copy(code);};}catch(e){message(e.message,true);}};
  lock(false);
  void times();
 }
 function startStatus(){
  var hash=new URLSearchParams(location.hash.slice(1)),requestId=hash.get('r'),secret=hash.get('k'),privateData={requestId:requestId,secret:secret},intakePrompt=hash.get('notify')==='1';
  if(!requestId||!secret){message('병원 QR로 다시 접속해 주세요.',true);return;}
  var pushState=null,pushRead=0,appConnectTask=null;var lastStatusRender='',statusTask=null,statusEpoch=0,statusFailures=0,lastPoll=0;var pendingKey='curejet-as-status-pending:'+requestId,pending=read(pendingKey),surveyComplete=false,surveyIntent='open';
  var retry=document.createElement('button');retry.id='retry-status';retry.textContent='같은 기록으로 다시 확인';retry.hidden=!pending;$('message').after(retry);retry.onclick=function(){if(pending)mutate(pending.action,{});};
  var changeForm=$('change-form'),changeSubmit=changeForm.querySelector('button[type="submit"]')||changeForm.querySelector('button');
  var changeKind=$('change-kind'),changePreferences=$('change-preferences');
  function showChangePreferences(){if(changePreferences)changePreferences.hidden=changeKind.value!=='reschedule';}
  changeKind.addEventListener('change',showChangePreferences);
  $('change-state').setAttribute('role','status');
  function showChangeState(request){
   var state=$('change-state');
   state.hidden=!request;
   if(request){
    var label=request.kind==='cancel'?'취소 요청':'일정 변경 요청';
    state.textContent=label+(request.state==='pending'?'이 접수되었습니다. CS 담당자 확인을 기다려 주세요.':' 처리 완료');
    var submitted=request.preferredStartAts||[request.preferredAt].filter(Boolean);
    if(request.kind==='reschedule'&&request.state==='pending'&&submitted.length){
     var times=document.createElement('ol');
     submitted.forEach(function(at){var item=document.createElement('li');item.textContent=at.replace('T',' ');times.append(item);});
     state.append(times);
    }
   }
   $('change-section').querySelector('summary').textContent=request?.state==='pending'?
    (request.kind==='cancel'?'취소 요청':'일정 변경 요청')+' · CS 확인 대기':'일정 변경 · 취소 요청';
   changeForm.hidden=request?.state==='pending';
  }
  async function mutate(action,p){
   if(busy||pending&&pending.action!==action){message('먼저 결과 확인이 필요한 저장을 다시 시도하세요.',true);return;}
   if(!pending){
    pending={action:action,payload:Object.assign({},privateData,p,{operationId:crypto.randomUUID()})};
    if(!save(pendingKey,pending)){pending=null;message('저장 재시도 기록을 보관할 수 없습니다.',true);return;}
   }
   var submitted=pending;
   statusEpoch++;busy=true;retry.disabled=true;changeSubmit.disabled=true;
   try{
    var result=await call(submitted.action,submitted.payload);
    if(!result.success){if(result.retrySameOperation)throw Error(result.error);pending=null;save(pendingKey,null);throw Error(result.error);}
    pending=null;save(pendingKey,null);
    if(action==='change'){
     message('');
     $('change-section').open=true;
     showChangeState({kind:submitted.payload.kind,state:'pending',preferredStartAts:submitted.payload.preferredStartAts});
     changeForm.reset();
     showChangePreferences();
    }else message('저장했습니다.');
    if(statusTask)await statusTask;
    await load();
    return result;
   }catch(e){message(e.message+(pending?' 같은 기록으로 재시도하세요.':''),true);}
   finally{busy=false;retry.hidden=!pending;retry.disabled=false;changeSubmit.disabled=false;}
  }
  function load(){if(statusTask)return statusTask;var epoch=statusEpoch;statusTask=(async function(){try{var data=await call('status',privateData);if(epoch!==statusEpoch)return;if(!data.success)throw Error(data.error);latest=data;window.CurejetPhoneLogin=data.phoneLogin===true;window.dispatchEvent(new Event('curejet:phone-policy'));statusFailures=0;void refreshPush(data.push).catch(function(){if(epoch===statusEpoch)$('push-state').textContent='점검 필요';});surveyComplete=!!data.document&&!data.document.accessRequired;var fingerprint=JSON.stringify(data);if(fingerprint===lastStatusRender)return;lastStatusRender=fingerprint;var r=data.request;$('change-section').hidden=['완료','취소'].includes(r.status);bindHospital({id:r.hospitalId,name:r.hospitalName});remember(requestId,secret,r.hospitalName,r.hospitalId,r.requestNumber,r.status);$('return-hospital').href=hospitalUrl(hospitalContext);$('request-state').textContent=r.status==='접수'||r.status==='방문예정'&&!r.visitConfirmed?'접수 확인 중':r.status;var steps=$('progress-steps');if(!steps){steps=document.createElement('ol');steps.id='progress-steps';steps.className='progress-steps';$('request-state').after(steps);}var stages=['접수','방문예정','처리중','완료'],position=r.status==='결과확인'?2:r.status==='방문예정'&&!r.visitConfirmed?0:stages.indexOf(r.status);if(position<0)$('request-state').setAttribute('aria-label',r.status+' · 진행이 중단되었습니다.');else $('request-state').removeAttribute('aria-label');steps.dataset.halted=String(position<0);var halted=$('halted-status');if(position<0){if(!halted){halted=document.createElement('p');halted.id='halted-status';halted.className='notice';steps.after(halted);}halted.hidden=false;halted.textContent=r.status==='취소'?'접수가 취소되었습니다. 새 접수는 병원 접수에서 진행해 주세요.':'접수가 보류되어 있습니다. 담당자가 확인 후 안내합니다.';}else if(halted)halted.hidden=true;steps.innerHTML=stages.map(function(step,index){return '<li '+(position===index?'aria-current="step"':'')+' class="'+(position>=index?'reached':'')+'">'+['접수','방문 예정','처리 중','완료'][index]+'</li>';}).join('');$('status-hospital').textContent=r.hospitalName;portalNav(r.hospitalId);
   $('status-facts').innerHTML=[['접수 번호',r.requestNumber||'확인 중'],[r.visitConfirmed?'확정 방문':'방문 일정',r.visitConfirmed?(window.BazDesign?BazDesign.date(r.visitAt,true):r.visitAt.replace('T',' ')):'접수 확인 중'],['방문 희망',''],['대상 장비',r.equipment||'미확인'],['요청 내용',r.symptom],['연락처',r.contact.phone],['이메일',r.contact.email||'미입력']].map(function(pair){return '<dt>'+pair[0]+'</dt><dd class="'+(pair[0]==='방문 희망'?'preference-lines':pair[0]==='확정 방문'?'confirmed-visit':'')+'">'+(pair[0]==='방문 희망'?'<details><summary>제출한 희망 시간 보기</summary>'+(r.preferredStartAts||[r.requestedVisitAt]).filter(Boolean).map(function(at,i){return '<div class="status-preference"><span>'+(i+1)+'순위</span><time datetime="'+esc(at)+'">'+esc(window.BazDesign?BazDesign.date(at,true):at.replace('T',' '))+'</time></div>';}).join('')+'</details>':esc(pair[1]))+'</dd>';}).join('');

   $('survey-section').hidden=r.status!=='완료';$('public-result').textContent=r.result||'';
   offerSurvey(r,data.survey);
   showChangeState(r.changeRequest);
   if(intakePrompt){guide('received','success');intakePrompt=false;hash.delete('notify');history.replaceState(null,'',location.pathname+location.search+'#'+hash.toString());}
  }catch(e){statusFailures++;if(epoch===statusEpoch)message(e.message+' 새로고침으로 다시 확인하세요.',true);}finally{statusTask=null;}})();return statusTask;}
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!busy&&!pending)load();});
  $('refresh-status').onclick=load;
  $('open-survey').onclick=async function(){this.disabled=true;message('');try{var result=await call('survey_link',privateData);if(!result.success)throw Error(result.error);var u=new URL(result.surveyUrl),expected=new URL(runtime.local?'../customer-survey.html':'https://yuyoung-ai.github.io/YuYoung/customer-survey.html',location.href);if(u.origin!==expected.origin||u.pathname!==expected.pathname||!/^h=[a-f0-9]{48}$/.test(u.hash.slice(1)))throw Error('조사 주소를 확인하세요.');location.assign(u.href);}catch(e){message(e.message,true);}finally{this.disabled=false;}};
  function offerSurvey(r,survey){var modal=$('survey-dialog');if(r.status!=='완료'||survey?.submittedAt){if(modal.open)modal.close();return;}if(read('curejet-as-survey-prompt:'+requestId)||modal.open)return;if($('notification-dialog').open)$('notification-dialog').close();modal.showModal();}
  function deferSurvey(){save('curejet-as-survey-prompt:'+requestId,'later');$('survey-dialog').close();}
  $('survey-later').onclick=deferSurvey;
  $('survey-dialog').addEventListener('cancel',function(){save('curejet-as-survey-prompt:'+requestId,'later');});
  $('survey-participate').onclick=async function(){this.disabled=true;$('survey-error').hidden=true;try{await $('open-survey').onclick.call(this);var error=$('message');if(!error.hidden&&error.classList.contains('error')){$('survey-error').textContent=error.textContent;$('survey-error').hidden=false;}}finally{this.disabled=false;}};
  changeForm.onsubmit=function(event){
   event.preventDefault();
   var kind=changeKind.value,preferredStartAts=kind==='reschedule'?Array.from(
    changePreferences?.querySelectorAll('input')||[$('preferred-at')],function(input){return input.value;}
   ).filter(Boolean):[];
   if(new Set(preferredStartAts).size!==preferredStartAts.length){message('서로 다른 희망 일정을 입력해 주세요.',true);return;}
   return mutate('change',{kind:kind,preferredAt:preferredStartAts[0]||'',preferredStartAts:preferredStartAts,note:$('change-note').value});
  };
  async function refreshPush(push){
   if(!push)return;var generation=++pushRead,state=runtime.local?{supported:true,permission:window.Notification?.permission||'default',connected:!!push.connected,code:push.connected?'connected':'default',help:''}:await QrCustomerPush.inspect(push);if(generation!==pushRead)return;pushState=state;
   $('push-state').textContent=({connected:'켜짐',denied:'Chrome 알림 차단',default:'허용 전',reconnect:'다시 연결 필요',check_failed:'점검 필요',unsupported:'지원 확인 필요',app_required:'앱에서만 가능'})[state.code]||'꺼짐';$('push-state').dataset.state=state.code;
   $('connect-push').hidden=!state.supported||state.connected||push.mode==='disabled'||state.permission==='denied';$('connect-push').textContent=state.code==='reconnect'?'다시 연결':'알림 받기';$('disconnect-push').hidden=!push.connected;$('check-push').hidden=push.mode==='disabled';$('push-options').hidden=!state.supported||push.mode==='disabled';$('push-unblock').hidden=state.permission!=='denied';$('push-state').closest('.notification-inline').hidden=push.mode==='disabled';
  }
  function openNotification(fromIntake,diagnostics){if(!runtime.local&&!QrCustomerPush.supported()){message(QrCustomerPush.guidance(QrCustomerPush.permission()));return;}guide('modal','open');fromIntake=fromIntake===true;diagnostics=diagnostics===true;var state=pushState||{permission:window.Notification?.permission||'default',supported:runtime.local||QrCustomerPush.supported()},blocked=state.permission==='denied';$('notification-title').textContent=fromIntake?'접수가 완료되었습니다':'알림을 받으시겠어요?';$('notification-description').textContent='접수 진행 상황을 실시간 알림으로 받으려면 아래 알림 허용을 눌러 주세요.';$('notification-details').textContent=runtime.local?'가상 알림 연결 시험입니다.':QrCustomerPush.guidance(state.permission);$('notification-help').hidden=!blocked&&state.supported&&!diagnostics;$('notification-help').open=diagnostics||!state.supported;$('notification-help').querySelector('summary').textContent=blocked?'알림이 차단된 경우':'알림 설정 도움말';$('notification-error').hidden=true;$('notification-allow').hidden=!state.supported;$('notification-allow').textContent=state.permission==='granted'?'알림 연결':'알림 허용';$('notification-test').hidden=!diagnostics||runtime.local||state.permission!=='granted';$('notification-later').textContent='나중에';if(!$('notification-dialog').open)$('notification-dialog').showModal();}
  $('connect-push').onclick=openNotification;
  $('check-push').onclick=async function(){$('push-options').open=false;await refreshPush(latest?.push);openNotification(false,true);};
  $('push-unblock').onclick=function(){$('push-options').open=false;openNotification(false,true);};
  document.addEventListener('click',function(e){if(!$('push-options').contains(e.target))$('push-options').open=false;});$('push-options').addEventListener('keydown',function(e){if(e.key==='Escape'){this.open=false;this.querySelector('summary').focus();}});
  $('notification-later').onclick=function(){save('curejet-as-notify:'+requestId,'later');$('notification-dialog').close();};
  $('notification-dialog').addEventListener('close',function(){guide('modal','closed');});
  $('notification-dialog').addEventListener('cancel',function(){save('curejet-as-notify:'+requestId,'later');});
  $('notification-allow').onclick=async function(){this.disabled=true;try{
   var subscription;if(runtime.local){if(!('Notification' in window))throw Error('이 브라우저는 알림을 지원하지 않습니다.');var permission=Notification.permission;if(permission==='default')permission=await Notification.requestPermission();if(permission!=='granted')throw Error('브라우저 설정에서 알림을 허용해 주세요.');}else{if(latest?.push.mode!=='web-push')throw Error('알림 발송 설정을 확인하지 못했습니다.');subscription=await QrCustomerPush.connect(latest.push.publicKey);}
   statusEpoch++;var response=await call('subscribe',Object.assign({},privateData,runtime.local?{endpoint:'mock:qr-local:'+device}:{subscription:subscription.toJSON(),channel:'installed-app-v1',displayMode:'standalone'}));if(!response.success)throw Error(response.error);save('curejet-as-notify:'+requestId,'granted');save('curejet-as-app-notify',true);$('notification-dialog').close();if(statusTask)await statusTask;await load();
  }catch(e){save('curejet-as-notify:'+requestId,window.Notification?.permission||'unsupported');$('notification-error').hidden=false;$('notification-error').textContent=e.message;await refreshPush(Object.assign({},latest?.push,{connected:false}));if(pushState?.permission==='denied'){$('notification-error').textContent='Chrome에서 알림이 차단되어 이 창에서 변경할 수 없습니다. 알림 차단 해제 방법에서 허용 방법을 확인해 주세요.';$('notification-help').hidden=false;$('notification-help').querySelector('summary').textContent='알림 차단 해제 방법';$('notification-details').textContent=QrCustomerPush.guidance('denied');$('notification-allow').textContent='허용 후 다시 연결';}}finally{this.disabled=false;}};
  $('notification-test').onclick=async function(){this.disabled=true;try{await QrCustomerPush.displayTest();$('notification-error').hidden=false;$('notification-error').textContent='이 기기에 알림 표시를 요청했습니다. 알림이 보이지 않으면 Chrome과 휴대폰의 알림 설정을 확인해 주세요. 이 시험은 서버 발송 시험과 별개입니다.';}catch(e){$('notification-error').hidden=false;$('notification-error').textContent=e.message;}finally{this.disabled=false;}};
  $('disconnect-push').onclick=async function(){try{statusEpoch++;var response=await call('subscribe',Object.assign({},privateData,{endpoint:runtime.local?'mock:qr-local:'+device:undefined,disabled:true}));if(!response.success)throw Error(response.error);save('curejet-as-notify:'+requestId,'paused');if(statusTask)await statusTask;await load();}catch(e){message(e.message,true);}};
  async function connectAppReceipt(){if(appConnectTask||runtime.local||!QrCustomerPush.supported()||QrCustomerPush.permission()!=='granted'||!read('curejet-as-app-notify')||!latest||latest.push.mode!=='web-push'||read('curejet-as-notify:'+requestId)==='paused')return;appConnectTask=(async function(){try{var subscription=await QrCustomerPush.connect(latest.push.publicKey),response=await call('subscribe',Object.assign({},privateData,{subscription:subscription.toJSON(),channel:'installed-app-v1',displayMode:'standalone'}));if(!response.success)throw Error(response.error);save('curejet-as-notify:'+requestId,'granted');if($('notification-dialog').open)$('notification-dialog').close();await load();}catch(e){message('알림 연결을 완료하지 못했습니다. '+e.message,true);}finally{appConnectTask=null;}})();return appConnectTask;}
  window.addEventListener('curejet:notifications-enabled',connectAppReceipt);
  if(!runtime.local)QrCustomerPush.observe(function(){if(latest)refreshPush(latest.push);});
  load().then(connectAppReceipt);setInterval(function(){if(!document.hidden&&!busy&&!pending&&Date.now()-lastPoll>=Math.min(120000,(latest&&['완료','취소'].includes(latest.request.status)?60000:8000)*Math.pow(2,statusFailures))){lastPoll=Date.now();load();}},8000);if(pending)message('이전에 결과를 확인하지 못한 저장이 있습니다. 같은 동작의 버튼을 다시 누르면 재시도합니다.');
 }
 function startHome(){
  var h=hospitalContext,fragment=new URLSearchParams(location.hash.slice(1));
  if(fragment.get('request')){var match=saved.find(function(r){return r.id===fragment.get('request');});if(match){location.replace(link(match.id,match.secret));return;}}
  if(h){bindHospital(h);$('home-hospital').textContent=h.name;$('new-hospital-request').hidden=false;$('new-hospital-request').href=hospitalUrl(h);}
  $('saved-requests').innerHTML=h?saved.filter(function(r){return r.hospitalId===h.id;}).map(function(r){return '<p><a class="button" href="'+esc(link(r.id,r.secret))+'">'+esc(r.requestNumber||'접수 진행 확인')+' · '+esc(r.status||'진행 중')+'</a></p>';}).join(''):'병원 QR로 접속해 주세요.';
  $('consume-form').onsubmit=async function(event){event.preventDefault();try{var response=await call('continue_consume',{code:$('consume-code').value.trim()});if(!response.success)throw Error(response.error);var payload=response.payload;if(payload.kind==='status'){remember(payload.requestId,payload.secret);location.assign(link(payload.requestId,payload.secret));}else if(payload.kind==='draft'){if(!save('curejet-as-draft:'+payload.hospitalId,payload.draft))throw Error('입력 내용을 보관하지 못했습니다.');if(payload.pending)save('curejet-as-create:'+payload.hospitalId,payload.pending);location.assign('as-request.html?hospital='+encodeURIComponent(payload.hospitalId)+(payload.draft.qrCode?'&qr='+encodeURIComponent(payload.draft.qrCode):''));}else throw Error('이어가기 코드를 확인하세요.');}catch(e){message(e.message,true);}};
 }
})();

