// BAZ BIOMEDIC CS Field Tools - Service Worker
// 오프라인 사용을 위한 캐시.
// ★ 파일을 수정해 새로 배포할 때마다 아래 CACHE_VERSION 숫자를 반드시 올리세요. ★
//   (버전을 올리지 않으면 폰이 옛 버전을 계속 사용합니다)
const CACHE_VERSION = 'baz-cs-v448';
const PUSH_BINDING_CACHE = 'baz-push-binding-v1';
const PUSH_BINDING_URL = new URL('__push_binding__',self.registration.scope).href;
let pushBindingTask=Promise.resolve();

// 프리캐시(설치 시 미리 받는 파일) — "셸 최소 구성"만 둔다.
// ★ 여기에 큰 파일을 추가하지 마세요. 버전을 올릴 때마다 전 사용자가 전량 재다운로드합니다. ★
//   각 도구 페이지(inspection·hospital·guide…)와 폰트는 첫 방문 시 자동으로 런타임 캐시되므로
//   오프라인 사용에는 지장이 없고, 업데이트 시 불필요한 대용량 재다운로드만 사라집니다.
//   ※ js/baz-*.js(hospital-pc 공용 모듈)도 같은 이유로 프리캐시하지 않습니다.
//     아래 fetch 처리가 네트워크 우선 → 실패 시 캐시이므로, 페이지를 한 번 열면
//     함께 런타임 캐시되어 오프라인에서도 동작하고 배포 직후에는 항상 최신을 받습니다.
const ASSETS = [
  './',
  './index.html',
  './auth.js',          // 서버 인증 공통 라이브러리 (필수)
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// 내용이 바뀌지 않는 자산 → 캐시 우선(있으면 네트워크를 타지 않음)
// 폰트(2MB)·아이콘·로고가 재방문마다 다시 내려오는 것을 막는다.
const IMMUTABLE = /\/(fonts\/|js\/vendor\/(?:html2canvas-1\.4\.1\.min|jspdf-2\.5\.1\.umd\.min)\.js(?:\?|$)|logo\.png|icon-192\.png|icon-512\.png)/;

// VOC 유형별 대표 사진 중 "내용 해시 파일명"만 불변으로 본다.
//   assets/type-examples/media/<sha256 앞 12자리>.webp
// 내용이 바뀌면 파일명이 바뀌므로 캐시 우선이어도 옛 사진이 남지 않는다.
// 첫 요청 이후에는 오프라인에서도 그대로 다시 쓸 수 있다.
// ★ 프리캐시(ASSETS)에는 절대 넣지 않는다 — 배포마다 전 사용자가 사진을 전량 재다운로드한다.
//   기존 폴더(equipment-*·handpiece-*)의 사진과 index.json 은 해시 파일명이 아니므로
//   지금처럼 네트워크 우선으로 둔다(교체 즉시 반영되어야 한다).
const TYPE_EXAMPLE_IMMUTABLE = /\/assets\/type-examples\/media\/[0-9a-f]{12}\.webp$/;
// 짧은 예시 영상은 최대 5MB라 CacheStorage에 쌓지 않는다. 브라우저 HTTP 캐시는 사용할 수 있지만
// 서비스워커 프리캐시·런타임 캐시에서는 제외해 저장공간 증가와 Range 응답(206) 문제를 피한다.
const TYPE_EXAMPLE_VIDEO = /\/assets\/type-examples\/media\/[0-9a-f]{12}\.mp4$/;

// ※ 네트워크 우선 요청에 "타임아웃 후 캐시 표시"는 의도적으로 넣지 않는다.
//    느린 회선에서 옛 HTML이 표시되어 배포 직후 이전 화면이 보이는 문제가 생기기 때문.
//    (오프라인·연결 실패는 fetch가 즉시 실패하므로 아래 catch에서 캐시로 처리된다)

// 설치: 셸 파일만 캐시에 저장하고 즉시 활성화 대기 해제
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      // 일부 파일이 없어도(404) 전체 설치가 실패하지 않도록 개별 처리
      .then((cache) => Promise.allSettled(ASSETS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

// 활성화: 예전 버전 캐시 삭제 후 즉시 모든 페이지 장악
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION&&k!==PUSH_BINDING_CACHE&&k!=='curejet-as-notices-v2'&&k!=='baz-sales-binding-v1').map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Persist only an opaque account ID, never a login token or a work record.
self.addEventListener('message',(event)=>{
 const p=event.data||{};
 if(!['BAZ_PUSH_BINDING','BAZ_PUSH_LOGOUT'].includes(p.type)||!event.source?.url?.startsWith(self.registration.scope))return;
 pushBindingTask=pushBindingTask.catch(()=>{}).then(async()=>{
  const cache=await caches.open(PUSH_BINDING_CACHE);
  if(p.type==='BAZ_PUSH_LOGOUT'){
   await cache.delete(PUSH_BINDING_URL);
   const sub=await self.registration.pushManager.getSubscription();
   if(sub){const endpoint=sub.endpoint;await sub.unsubscribe();if(p.token){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
    try{await fetch('https://yuyoung-production.coaptation.workers.dev',{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'notification_unsubscribe',endpoint,token:p.token}),signal:controller.signal});}catch{}finally{clearTimeout(timer);}
   }}
  }else if(/^[gp]:[A-Za-z0-9_-]{43}$/.test(p.uid||''))await cache.put(PUSH_BINDING_URL,new Response(p.uid));
  else await cache.delete(PUSH_BINDING_URL);
  event.ports?.[0]?.postMessage({ok:true});
 });
 event.waitUntil(pushBindingTask);
});

self.addEventListener('push',(event)=>{
 event.waitUntil((async()=>{
  let p;try{p=event.data?.json();}catch{return;}if(!p)return;
  await pushBindingTask.catch(()=>{});
  const binding=await (await caches.open(PUSH_BINDING_CACHE)).match(PUSH_BINDING_URL);
  if(!binding||await binding.text()!==p.recipient)return;
  if(!p.test&&!/^[A-Za-z0-9_-]{8,90}$/.test(p.requestId||'')&&!(['handover','roster','registration','inventory'].includes(p.kind)&&/^[A-Za-z0-9_-]{8,90}$/.test(p.notificationId||'')))return;
  await self.registration.showNotification(String(p.title||'BAZ CS 접수 알림').slice(0,100),{
   body:String(p.body||'').slice(0,300),icon:new URL('icon-192.png',self.registration.scope).href,
   tag:p.test?'baz-push-test':'baz-work-'+(p.notificationId||p.requestId),renotify:!!p.reminder,
   data:{requestId:p.requestId||'',notificationId:p.notificationId||'',kind:p.kind||'',registrationId:p.registrationId||'',test:!!p.test}
  });
  const customerAs=!p.test&&!p.reminder&&(p.kind==='qr_change'||p.kind==='receipt'&&String(p.requestId||'').startsWith('qr_'));
  const message={type:'BAZ_NOTIFICATION_RECEIVED',customerAs};
  if(p.kind==='receipt'&&!p.reminder&&!p.test&&/^[A-Za-z0-9_-]{8,90}$/.test(p.notificationId||''))message.receiptId=p.notificationId;
  for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true}))if(client.url.startsWith(self.registration.scope))client.postMessage(message);
 })());
});

self.addEventListener('notificationclick',(event)=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const p=event.notification.data||{},valid=v=>/^[A-Za-z0-9_-]{8,90}$/.test(v||'');
  const standalone=!valid(p.requestId)&&['handover','roster','registration','inventory'].includes(p.kind)&&valid(p.notificationId);
  if(!p.test&&!valid(p.requestId)&&!standalone)return;
  const registration=p.kind==='registration'&&valid(p.registrationId)&&valid(p.notificationId);
  const url=new URL(p.test?'install.html':registration?'hospital-registrations.html':standalone?'notification.html':'hospital-work.html',self.registration.scope);
  if(registration)url.searchParams.set('registration',p.registrationId);
  if(!p.test){if(valid(p.requestId))url.searchParams.set('request',p.requestId);if(valid(p.notificationId))url.searchParams.set('notification',p.notificationId);}
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const existing=windows.find(c=>{const u=new URL(c.url);return u.origin===url.origin&&u.pathname===url.pathname&&(!standalone||u.search===url.search);});
  if(existing){await existing.focus();if(standalone)await existing.navigate(url.href);else if(!p.test)existing.postMessage({type:'BAZ_OPEN_NOTIFICATION',...p});return;}
  await self.clients.openWindow(url.href);
 })());
});

// 같은 정적 HTML을 쓰는 업무 화면만 경로로 캐시한다. 주소의 병원·접수 정보는
// 브라우저 탐색에만 필요하며 캐시 키와 저장한 Response.url 둘 다에서 제외한다.
function shellPath(url) {
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return '';
  const path = url.pathname.slice(scope.pathname.length);
  return /^(hospital-work|hospital-pc|hospital-registrations|handover-inspection|handover|inspection-pdf|inspection|notification)\.html$/.test(path)
    ? url.origin + url.pathname : '';
}

function putCache(event, res) {
  const request = event.request, url = new URL(request.url);
  if (!res || res.status !== 200 || res.redirected || url.origin !== self.location.origin ||
      /(?:^|,)\s*(?:private|no-store)\b/i.test(res.headers.get('Cache-Control') || '')) return res;
  let key = request, copy;
  const shell = url.search && shellPath(url);
  if (shell) {
    if (request.mode !== 'navigate' || !/^text\/html(?:\s*;|$)/i.test(res.headers.get('Content-Type') || '')) return res;
    const headers = new Headers(res.headers);
    // fetch가 이미 압축을 푼 본문을 새 응답에 넣는다.
    headers.delete('Content-Encoding');
    headers.delete('Content-Length');
    key = shell;
    copy = new Response(res.clone().body, {headers});
  } else {
    copy = res.clone();
  }
  event.waitUntil(caches.open(CACHE_VERSION).then(cache => cache.put(key, copy)).catch(() => {}));
  return res;
}

// 요청 처리
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Hospital QR URLs may contain access capabilities. Never cache their pages
  // or let the browser's old HTTP cache masquerade as a fresh network response.
  const requestUrl=new URL(req.url),customerRoot=new URL('as-app/',self.registration.scope);
  if(requestUrl.origin===customerRoot.origin&&requestUrl.pathname.startsWith(customerRoot.pathname)){
    event.respondWith(fetch(req,{cache:'no-store'}));return;
  }
  if (req.cache === 'no-store') {
    event.respondWith(fetch(req));return;
  }

  // Apps Script(인증/데이터 서버) 요청은 절대 캐시하지 않는다.
  // 캐시되면 옛 인증 응답이 재사용되어 로그인이 꼬일 수 있다.
  if (req.url.includes('script.google.com') ||
      req.url.includes('script.googleusercontent.com')) {
    event.respondWith(fetch(req));
    return;
  }

  // 정적 MP4: GAS와 무관한 직접 요청. 사용자 재생 시에만 네트워크로 받고 CacheStorage에는 넣지 않는다.
  if (TYPE_EXAMPLE_VIDEO.test(requestUrl.pathname) || requestUrl.pathname.endsWith('/assets/inspection-guide/inspection-guide.mp4')) {
    event.respondWith(fetch(req));
    return;
  }

  // ① 불변 자산: 캐시 우선 (폰트·아이콘·로고 + 내용 해시 대표 사진)
  if (IMMUTABLE.test(req.url) || TYPE_EXAMPLE_IMMUTABLE.test(new URL(req.url).pathname)) {
    event.respondWith(
      caches.match(req).then((cached) =>
        cached || fetch(req).then((res) => putCache(event, res))
      )
    );
    return;
  }

  const isNav = req.mode === 'navigate';

  // ② 그 외: 네트워크 우선(항상 최신) → 실패 시에만 캐시로 폴백
  event.respondWith(
    fetch(req)
      .then((res) => putCache(event, res))
      .catch(() =>
        caches.match((isNav && requestUrl.search && shellPath(requestUrl)) || req).then((cached) => {
          if (cached) return cached;
          // 오프라인 내비게이션만: 쿼리스트링이 붙은 주소(hospital-pc.html?hosp=…)는
          // 정확 일치 캐시가 없다. 같은 경로의 캐시가 있으면 그것을 돌려준다.
          // ★ ignoreSearch 는 "네트워크 실패 후"에만 쓴다 — 온라인에서는 위의 네트워크
          //   우선 경로가 항상 먼저 실행되므로 구버전 HTML 이 반환되지 않는다.
          if (isNav) {
            return caches.match(req, { ignoreSearch: true })
              .then((samePath) => samePath || caches.match('./index.html'));
          }
          // ★ 내비게이션이 아닌 요청(JSON·스크립트·이미지)에 HTML을 돌려주면
          //   파싱 오류·빈 화면 등 오작동을 유발하므로 그대로 실패시킨다.
          return Response.error();
        })
      )
  );
});
