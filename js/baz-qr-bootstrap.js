(function(root){
 'use strict';
 root.BazQrReady=(async function(){
  if(!root.BazQrRuntime){
   if(!root.BazAuth?.token())return null;
   var config=await root.BazWorkAPI.get('qr_config');
   if(!config.success)throw Error(config.error||'QR 업무 설정을 확인하지 못했습니다.');
   if(!config.enabled)return null;
   var api='https://yuyoung-production.coaptation.workers.dev';
   root.BazQrRuntime={environment:'pilot',api:api,file:api,fileAction:'qr_file',pushMode:config.pushMode,scheduleVersion:config.scheduleVersion};
  }
  if(document.getElementById('work-management-tabs')){
   document.body.classList.add('qr-enhanced');
   function script(path,version){return new Promise(function(resolve,reject){var el=document.createElement('script');el.src='js/'+path+'.js?v='+version;el.onload=resolve;el.onerror=function(){reject(Error('관리 화면을 불러오지 못했습니다. 새로고침하세요.'));};document.body.append(el);});}
   await Promise.all([script('baz-work-reservations','313'),script('baz-qr-schedule','1').then(function(){return script('baz-qr-workflow','351');})]);
  }
  return root.BazQrRuntime;
 })();
 root.BazQrReady.then(function(runtime){
  var params=new URLSearchParams(location.search);
  var view=params.get('view')||(params.get('qr')?'customers':'');
  if(!runtime&&['customers','reservations'].includes(view)&&document.getElementById('work-management-tabs'))show('QR 접수·예약 관리가 아직 활성화되지 않았습니다. 관리자에게 운영 설정을 요청하세요.');
 }).catch(function(e){show(e.message);});
 function show(message){var el=document.createElement('p');el.className='notice';el.setAttribute('role','alert');el.textContent=message;document.querySelector('main')?.prepend(el);}
})(window);
