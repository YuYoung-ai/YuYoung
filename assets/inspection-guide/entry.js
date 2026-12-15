(() => {
  'use strict';
  const form = document.getElementById('inspectionForm');
  const banner = document.getElementById('guide-banner');
  const welcome = document.getElementById('guide-welcome');
  const reader = document.getElementById('guide-reader');
  if (form.hidden) return;
  banner.hidden = false;
  if (!welcome.showModal || !reader.showModal) return;

  const key = 'baz-inspection-guide-seen';
  let opened = false;
  function firstVisit() {
    for (const area of ['localStorage','sessionStorage']) {
      try {
        const storage = window[area];
        if (storage.getItem(key)) return false;
        storage.setItem(key, '1');
        return true;
      } catch { /* A restricted browser can still open the banner. */ }
    }
    return false;
  }
  function dismiss() {
    welcome.close();
    banner.focus({preventScroll:true});
  }
  function openGuide() {
    opened = true;
    dismiss();
    const guide = document.createElement('iframe');
    guide.title = '처리 결과 등록 영상과 단계별 목차';
    guide.src = banner.href;
    guide.referrerPolicy = 'no-referrer';
    reader.append(guide);
    reader.showModal();
    guide.addEventListener('load', () => {
      const doc = guide.contentDocument;
      doc?.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !doc.fullscreenElement) reader.close();
      });
    });
  }
  reader.addEventListener('close', () => {
    reader.querySelector('iframe')?.remove();
    banner.focus({preventScroll:true});
  });
  reader.querySelector('button').onclick = () => reader.close();
  reader.querySelector('a').onclick = () => reader.close();
  banner.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openGuide();
  };
  welcome.querySelector('button').onclick = dismiss;
  document.getElementById('guide-skip').onclick = dismiss;
  document.getElementById('guide-open').onclick = openGuide;

  // Count the first usable form only, never a failed request or login page.
  function whenReady() {
    const ready = form.contentWindow.inspectionSessionReady;
    if (!ready) return;
    ready.then(state => {
      if (!opened && state?.success && firstVisit()) welcome.showModal();
    }, () => {});
  }
  form.addEventListener('load', whenReady);
  whenReady();
})();
