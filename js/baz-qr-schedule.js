(function (root) {
  'use strict';

  const stamp = value => Date.parse(value + ':00+09:00');
  const endOf = (start, minutes) => new Date(stamp(start) + (minutes + 540) * 60000).toISOString().slice(0, 16);
  const range = (start, end) => end && end.slice(0, 10) === start.slice(0, 10)
    ? start.replace('T', ' ') + '–' + end.slice(11, 16)
    : [start, end].filter(Boolean).map(value => value.replace('T', ' ')).join('–');
  const labels = {
    pending: '고객 알림 발송 대기', sending: '고객 알림 발송 중',
    delivered: '고객 알림 발송 완료', failed: '고객 알림 발송 실패',
    no_subscription: '고객 알림 수신 기기 없음', recorded: '시험 알림 기록 완료',
    skipped: '고객 알림 발송 대상 없음'
  };

  function outcome(target, notice, { api, request, canEdit, signal }) {
    if (!notice?.startAt) return;
    const box = document.createElement('section');
    box.className = 'qr-schedule-outcome';
    box.innerHTML = '<p class="qr-outcome-saved">일정 확정 완료</p><p class="qr-outcome-notice" role="status"></p><button type="button" hidden>알림 재시도</button>';
    target.append(box);
    const status = box.querySelector('.qr-outcome-notice');
    const retry = box.querySelector('button');
    function paint(value) {
      status.textContent = labels[value] || '고객 알림 결과 확인 중';
      status.dataset.state = value || 'pending';
      retry.hidden = !canEdit || value !== 'failed';
    }
    async function refresh() {
      if (signal.aborted) return;
      try {
        const result = await api.get('qr_schedule_notice', { requestId: request.id }, { signal });
        if (!result.success) throw Error(result.error);
        paint(result.notice?.state);
        if (['pending', 'sending'].includes(result.notice?.state)) setTimeout(refresh, 3000);
      } catch {
        if (!signal.aborted) status.textContent = '고객 알림 결과 조회 실패 · 최신 내용을 확인해 주세요.';
      }
    }
    retry.onclick = async () => {
      retry.disabled = true;
      try {
        const result = await api.post('qr_schedule_notice_retry', { requestId: request.id, noticeId: notice.noticeId }, { signal });
        if (!result.success) throw Error(result.error);
        await refresh();
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      } finally {
        retry.disabled = false;
      }
    };
    paint(notice.state);
    if (['pending', 'sending'].includes(notice.state)) setTimeout(refresh, 1000);
  }

  function mount({ target, api, request, confirmed, isChange, canEdit, send, onDirty, blocked, signal, esc }) {
    const form = document.createElement('form');
    form.className = 'qr-schedule-form';
    const oldStart = confirmed ? request.visitAt : '';
    const oldEnd = oldStart ? endOf(oldStart, request.reservationDurationMinutes || 120) : '';
    form.innerHTML = `
      <div class="qr-schedule-current"><strong>기존 확정</strong><span>${oldStart ? esc(range(oldStart, oldEnd)) : '일정 미확정'}</span><span>${esc(request.engineer || '미배정')}</span></div>
      <fieldset class="qr-schedule-preferences"><legend>고객 희망 일정</legend><div class="qr-slot-choices"></div></fieldset>
      <p class="qr-schedule-check" role="status">희망 일정 가용 여부를 확인하고 있습니다…</p>
      <button type="button" class="qr-schedule-recheck" hidden>가용 여부 다시 확인</button>
      <div class="qr-schedule-fields" hidden>
        <section class="qr-schedule-manual" hidden>
          <h4>직접 일정 설정</h4><p class="qr-manual-reason"></p>
          <div class="qr-schedule-times">
            <label>방문일<input type="date" name="day"></label>
            <label>시작 시간<input type="time" name="start"></label>
            <label>종료 시간<input type="time" name="end"></label>
          </div>
        </section>
        <label class="qr-schedule-engineer" for="qr-schedule-engineer">담당 엔지니어</label>
        <select id="qr-schedule-engineer" name="engineer"><option value="">담당 선택</option></select>
        <span class="qr-schedule-availability" role="status"></span>
      </div>
      <p class="qr-schedule-summary" hidden><strong>변경 요약</strong><span></span></p>
      <div class="qr-schedule-actions"><button type="button" class="qr-schedule-history-toggle" aria-expanded="false">이력 보기</button>
        ${canEdit ? '<button type="submit" class="primary" disabled>' + (isChange ? '변경 확정 및 고객 알림' : '방문 확정 및 고객 알림') + '</button>' : ''}
      </div>
      <p class="qr-schedule-feedback" role="status"></p>`;
    target.append(form);

    const get = selector => form.querySelector(selector);
    const choices = get('.qr-slot-choices');
    const fields = get('.qr-schedule-fields');
    const manual = get('.qr-schedule-manual');
    const check = get('.qr-schedule-check');
    const recheck = get('.qr-schedule-recheck');
    const status = get('.qr-schedule-availability');
    const summary = get('.qr-schedule-summary');
    const submit = get('[type=submit]');
    const feedback = get('.qr-schedule-feedback');
    const assignee = form.elements.engineer;
    const day = form.elements.day;
    const start = form.elements.start;
    const end = form.elements.end;
    const history = document.createElement('div');
    history.className = 'qr-schedule-history';
    history.hidden = true;
    form.append(history);
    let slots = [], pick = '', direct = false, loaded = false, people = [];
    let serial = 0, timer, saving = false, historyLoaded = false, historyLoading = false, checking = false;

    function renderChoices() {
      choices.replaceChildren();
      if (!slots.length && loaded) choices.textContent = '제출된 희망 일정 없음';
      slots.forEach((slot, index) => {
        const row = document.createElement('label');
        row.className = 'qr-slot';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'preference';
        input.value = slot.startAt;
        input.checked = slot.startAt === pick;
        input.disabled = !canEdit || !slot.available.length;
        const title = document.createElement('strong');
        title.textContent = (index + 1) + '안';
        const time = document.createElement('span');
        time.textContent = range(slot.startAt, slot.endAt);
        const badge = document.createElement('span');
        badge.className = 'qr-slot-badge';
        badge.dataset.available = String(!!slot.available.length);
        badge.textContent = slot.available.length ? slot.available.length + '명 가능' : slot.reason;
        row.append(input, title, time, badge);
        choices.append(row);
      });
    }

    function selectedVisit() {
      if (!direct) return slots.find(slot => slot.startAt === pick);
      if (!day.value || !start.value || !end.value) return;
      const startAt = day.value + 'T' + start.value;
      const endAt = day.value + 'T' + end.value;
      const minutes = (stamp(endAt) - stamp(startAt)) / 60000;
      if (minutes < 30 || minutes % 30) return;
      return { startAt, endAt };
    }

    function updatePeople(available = []) {
      people = available;
      const previous = assignee.value;
      assignee.replaceChildren(new Option('담당 선택', ''));
      for (const person of people) assignee.add(new Option(person, person));
      assignee.value = people.includes(previous) ? previous : people.includes(request.engineer)
        ? request.engineer : people.length === 1 ? people[0] : '';
      assignee.disabled = !people.length;
      updateSummary();
    }

    function updateSummary() {
      const visit = selectedVisit(), ready = !!(visit && people.includes(assignee.value));
      summary.hidden = !ready;
      if (ready) summary.lastElementChild.textContent = [
        oldStart ? range(oldStart, oldEnd) + ' → ' : '',
        range(visit.startAt, visit.endAt), ' · ', assignee.value
      ].join('');
      status.textContent = ready ? '방문 가능' : '';
      if (submit) submit.disabled = !ready || checking || saving || blocked();
    }

    async function read(params = {}) {
      const result = await api.get('qr_schedule_options', { requestId: request.id, baseRevision: request.revision, ...params }, { signal });
      if (!result.success) throw Error(result.error);
      return result;
    }

    async function load() {
      const attempt = ++serial;
      clearTimeout(timer);
      checking = true;
      choices.inert = true;
      recheck.hidden = true;
      fields.hidden = true;
      updatePeople();
      check.textContent = '희망 일정 가용 여부를 확인하고 있습니다…';
      try {
        const result = await read();
        if (signal.aborted || attempt !== serial) return;
        loaded = true;
        slots = result.slots;
        direct = result.directAllowed;
        if (!slots.some(slot => slot.startAt === pick && slot.available.length)) pick = '';
        renderChoices();
        manual.hidden = !direct;
        get('.qr-manual-reason').textContent = slots.length ? '제출된 희망 일정 모두 방문 불가' : '직접 방문 일정을 지정해 주세요.';
        check.textContent = slots.length && !direct && !pick ? '방문 가능한 희망 일정을 선택해 주세요.' : '';
        if (canEdit) {
          fields.hidden = !direct && !pick;
          if (pick) updatePeople(selectedVisit().available);
        }
      } catch (error) {
        if (signal.aborted || attempt !== serial) return;
        check.textContent = error.message;
        recheck.hidden = false;
      } finally {
        if (attempt === serial && !signal.aborted) {
          choices.inert = false;
          checking = false;
          updateSummary();
        }
      }
      if (attempt === serial && !signal.aborted && !recheck.hidden) return;
      if (attempt === serial && canEdit && direct && selectedVisit()) await checkManual();
    }

    async function checkManual() {
      const visit = selectedVisit();
      const attempt = ++serial;
      if (!direct) return;
      recheck.hidden = true;
      updatePeople();
      if (!visit) {
        check.textContent = day.value && start.value && end.value ? '종료 시간은 시작 시간 이후로, 방문 시간은 30분 단위로 설정해 주세요.' : '';
        return;
      }
      check.textContent = '직접 설정한 일정의 가용 여부를 확인하고 있습니다…';
      try {
        const result = await read(visit);
        if (signal.aborted || attempt !== serial) return;
        if (!result.directAllowed) {
          await load();
          return;
        }
        check.textContent = result.manual.available.length ? '' : result.manual.reason;
        updatePeople(result.manual.available);
      } catch (error) {
        if (signal.aborted || attempt !== serial) return;
        check.textContent = error.message;
        recheck.hidden = false;
      }
    }

    choices.onchange = event => {
      if (blocked() || checking || saving || event.target.name !== 'preference') return;
      pick = event.target.value;
      fields.hidden = false;
      check.textContent = '';
      onDirty();
      updatePeople(selectedVisit()?.available);
    };
    for (const input of [day, start, end]) input.oninput = () => {
      onDirty();
      ++serial;
      updatePeople();
      clearTimeout(timer);
      timer = setTimeout(checkManual, 200);
    };
    assignee.onchange = () => {
      onDirty();
      updateSummary();
    };
    recheck.onclick = load;
    form.onsubmit = async event => {
      event.preventDefault();
      if (!submit || submit.disabled || blocked()) return;
      const visit = selectedVisit();
      const engineer = assignee.value;
      saving = true;
      fields.inert = true;
      choices.inert = true;
      feedback.textContent = '선택한 일정을 확인하고 있습니다…';
      updateSummary();
      try {
        const saved = await send('qr_schedule_confirm', { source: direct ? 'direct' : 'preference', startAt: visit.startAt, endAt: visit.endAt, engineer });
        if (!saved && !signal.aborted) {
          feedback.textContent = blocked() ? '저장 결과를 확인한 뒤 같은 기록으로 재시도해 주세요.' : '저장 안내를 확인해 주세요.';
          if (!blocked()) await load();
        }
      } finally {
        saving = false;
        fields.inert = false;
        choices.inert = false;
        updateSummary();
      }
    };
    const historyToggle = get('.qr-schedule-history-toggle');
    historyToggle.onclick = async () => {
      history.hidden = !history.hidden;
      historyToggle.setAttribute('aria-expanded', String(!history.hidden));
      historyToggle.textContent = history.hidden ? '이력 보기' : '이력 닫기';
      if (history.hidden || historyLoaded || historyLoading) return;
      historyLoading = true;
      history.textContent = '이력을 불러오고 있습니다…';
      try {
        const result = await api.get('qr_schedule_notice', { requestId: request.id }, { signal });
        if (!result.success) throw Error(result.error);
        history.replaceChildren();
        for (const entry of result.history) {
          const line = document.createElement('p');
          line.textContent = [entry.at?.replace('T', ' '), entry.actor, range(entry.startAt, entry.endAt), entry.engineer].filter(Boolean).join(' · ');
          history.append(line);
        }
        if (!result.history.length) history.textContent = '기록된 일정 확정 이력이 없습니다.';
        historyLoaded = true;
      } catch (error) {
        history.textContent = error.message;
      } finally { historyLoading = false; }
    };
    signal.addEventListener('abort', () => { ++serial; clearTimeout(timer); }, { once: true });
    void load();
  }

  root.BazQrSchedule = { mount, outcome };
})(window);
