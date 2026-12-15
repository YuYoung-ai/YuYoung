const link = document.getElementById('registration-queue');
const format = new Intl.NumberFormat('ko-KR');
const auth = () => window.BazAuth?.token();
const onService = () => (window.BazWorkTabs?.current() || 'service') === 'service';
let request = null;
let lastToken;
let lastRead = 0;
let allowed = false;

function clear() {
  request = null;
  lastToken = undefined;
  lastRead = 0;
  allowed = false;
  link.hidden = true;
}

async function refresh(force = false) {
  const token = auth();
  if (token !== lastToken) {
    clear();
    lastToken = token;
  }
  if (!token || !onService()) {
    link.hidden = true;
    return;
  }
  link.hidden = !allowed;
  if (document.hidden || request || (!force && Date.now() - lastRead < 12000)) return;

  const pending = window.BazWorkAPI.get('qr_portal_pending_count');
  request = pending;
  try {
    const result = await pending;
    if (auth() !== token || request !== pending) return;
    allowed = result.success === true && Number.isSafeInteger(result.pendingCount) && result.pendingCount >= 0;
    if (allowed) link.textContent = '등록 확인 대기 '+format.format(result.pendingCount)+'건';
    link.hidden = !allowed || !onService();
  } catch {
    if (auth() === token && request === pending && allowed) {
      // Keep a working link when a transient network error prevents recounting.
      link.textContent = '등록 확인 대기';
    }
  } finally {
    if (request === pending) {
      request = null;
      lastRead = Date.now();
    }
  }
}

window.addEventListener('baz-auth-login', () => refresh(true));
window.addEventListener('baz-auth-logout', clear);
window.addEventListener('baz-work-tab', () => refresh());
window.addEventListener('pageshow', event => { if (event.persisted) refresh(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
document.getElementById('sync')?.addEventListener('click', () => refresh(true));
window.setInterval(refresh, 60000);
void refresh();

