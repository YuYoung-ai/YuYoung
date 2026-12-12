// Inserted inside createQrService by assemble-worker.mjs.
  function schedulePreferences(r, ext) {
    const change = ext.changeRequest;
    if (change?.kind === "reschedule" && change.state === "pending") {
      return change.preferredStartAts ?? [change.preferredAt].filter(Boolean);
    }
    return r.qrIntake.preferredStartAts ?? [r.qrIntake.requestedVisitAt || (!visitConfirmed(r) && r.visitAt)].filter(Boolean);
  }

  function schedulingStaff(who, r, ext) {
    staff(who, r, true);
    if (!ongoing(r) || ext.changeRequest?.state === "pending" && ext.changeRequest.kind !== "reschedule") {
      throw Error("방문 일정을 확정할 수 없는 접수입니다.");
    }
    const reschedule = ext.changeRequest?.state === "pending";
    if (reschedule ? who.level < 3 : visitConfirmed(r) || who.level < 3 && !selfSchedule(who, r)) {
      throw Error("이 접수의 방문 일정을 확정할 권한이 없습니다.");
    }
    return [...new Set(who.level >= 3 ? Object.values(config.engineerAccounts) : [config.engineerAccounts[who.uid]])].filter(Boolean);
  }

  function appointmentWindow(startAt, endAt, fallback) {
    const start = seoulMinute(startAt);
    const end = endAt ? seoulMinute(endAt) : start + durationMinutes(fallback) * minute;
    const duration = durationMinutes((end - start) / minute);
    return { startAt, endAt: endAt || new Date(end + 9 * 36e5).toISOString().slice(0, 16), start, end, duration };
  }

  async function readScheduleOptions(p, who, r, ext) {
    const engineers = schedulingStaff(who, r, ext);
    if (r.revision !== p.baseRevision) throw Error("다른 담당자가 접수를 변경했습니다. 최신 내용을 확인해 주세요.");
    const preferences = schedulePreferences(r, ext).map(at => appointmentWindow(at, "", r.reservationDurationMinutes ?? 120));
    const manualWindow = p.startAt && p.endAt ? appointmentWindow(p.startAt, p.endAt) : null;
    const windows = manualWindow ? [...preferences, manualWindow] : preferences;
    const { results, checks } = windows.length
      ? await work.qrReservations.staffAvailability(r, engineers, windows, now())
      : { results: [], checks: [] };
    const slots = results.slice(0, preferences.length);
    return {
      slots, directAllowed: !slots.some(slot => slot.available.length),
      manual: manualWindow ? results.at(-1) : null, manualWindow, preferences, checks
    };
  }

  async function scheduleCase(requestId, who) {
    const [extended, entry] = await Promise.all([get("qrRequest", requestId), get("request", requestId)]);
    const r = entry.value, ext = extended.value;
    if (!r?.qrIntake || !ext || r.deletedAt || r.purgedAt) throw Error("접수를 확인할 수 없습니다.");
    staff(who, r, true);
    return { r, ext };
  }

  async function scheduleNotice(r, ext) {
    const saved = ext.scheduleHistory?.at(-1);
    if (!saved || !visitConfirmed(r) || r.visitAt !== saved.startAt || r.engineer !== saved.engineer ||
        (r.reservationDurationMinutes ?? 120) !== (seoulMinute(saved.endAt) - seoulMinute(saved.startAt)) / minute) return null;
    const job = (await get("qrPushOutbox", saved.noticeId)).value;
    return { ...saved, state: job?.state || "pending" };
  }

  async function handleSchedule(p, who) {
    if (p.action === "qr_schedule_confirm") {
      return privateMutation(p, who, async (r, ext, entry) => {
        if (!p.startAt || !p.endAt || !["preference", "direct"].includes(p.source)) throw Error("확정할 방문 일정을 선택해 주세요.");
        const preferred = p.source === "preference";
        const options = await readScheduleOptions(preferred ? { ...p, startAt: "", endAt: "" } : p, who, r, ext);
        const chosen = preferred ? options.slots.find(slot => slot.startAt === p.startAt && slot.endAt === p.endAt) : options.manual;
        if (!preferred && !options.directAllowed) throw Error("방문 가능한 고객 희망 일정이 있습니다. 희망 일정을 다시 확인해 주세요.");
        if (!chosen?.available.includes(p.engineer)) throw Error("선택한 일정에 방문할 수 없습니다. 가용 여부를 다시 확인해 주세요.");
        const duration = durationMinutes((seoulMinute(p.endAt) - seoulMinute(p.startAt)) / minute);
        const change = ext.changeRequest;
        const saved = { startAt: p.startAt, endAt: p.endAt, engineer: p.engineer, source: p.source,
          previousStartAt: visitConfirmed(r) ? r.visitAt : "", at: stamp(now()), actor: who.name,
          noticeId: p.operationId + ":customer" };
        ext.scheduleHistory = [...ext.scheduleHistory || [], saved].slice(-12);
        if (change?.state === "pending") ext.changeRequest = { ...change, state: "resolved", resolvedAt: saved.at };
        const next = { ...r, visitAt: p.startAt, reservationDurationMinutes: duration, engineer: p.engineer, status: "방문예정" };
        const ev = makeEvent(next, ext, entry, "request_update", who, { qrAppointmentConfirmed: true });
        ev.checks.push(...options.checks);
        return ev;
      });
    }
    const { r, ext } = await scheduleCase(p.requestId, who);
    if (p.action === "qr_schedule_options") {
      const { slots, directAllowed, manual } = await readScheduleOptions(p, who, r, ext);
      return { success: true, slots, directAllowed, manual };
    }
    const notice = await scheduleNotice(r, ext);
    if (p.action === "qr_schedule_notice") return { success: true, notice, history: ext.scheduleHistory || [] };
    if (p.action === "qr_schedule_notice_retry") {
      staff(who, r);
      if (!notice || notice.noticeId !== p.noticeId) throw Error("현재 확정한 일정의 알림을 다시 확인해 주세요.");
      if (notice.state === "failed") await sendPendingPush(notice.noticeId, listPushSubscriptions, true);
      return { success: true, notice: await scheduleNotice(r, ext) };
    }
    throw Error("지원하지 않는 방문 일정 요청입니다.");
  }
