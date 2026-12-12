// Inserted inside createWorkReservations by assemble-worker.mjs.
  async function staffAvailability(request, engineers, windows, at) {
    const guards = [
      key6("meta"),
      key6("reservationRevision"),
      ...[...new Set(windows.flatMap(window => days({ start: window.start, end: window.end + (request.reservationTravelMinutes || 0) * minute }).map(day => day.slice(0, 7))))].map(month => key6("rosterMonth", month))
    ];
    for (let attempt = 0; attempt < 3; attempt++) {
      const checks = await readEntries(guards);
      const [requests, roster, slots] = await Promise.all([rows("request"), rows("roster"), rows("reservationSlot")]);
      const snapshot = { requests, roster, slots };
      const results = [];
      for (const window of windows) {
        const available = [], reasons = new Set();
        if (window.start <= at) {
          results.push({ startAt: window.startAt, endAt: window.endAt, available, reason: "지난 시간" });
          continue;
        }
        for (const engineer of engineers) {
          const span = { engineer, start: window.start, end: window.end + (request.reservationTravelMinutes || 0) * minute };
          const { conflicts } = await obstacles(span, request.id, "", snapshot);
          if (!conflicts.length) available.push(engineer);
          else for (const conflict of conflicts) reasons.add(conflict.kind);
        }
        const descriptions = { request: "방문 일정 겹침", off: "담당자 휴무", duty: "담당자 당직", block: "예약 차단 시간", closed: "예약 닫힘" };
        const reason = reasons.size === 1 ? descriptions[[...reasons][0]] : "배정 가능 인원 없음";
        results.push({ startAt: window.startAt, endAt: window.endAt, available, reason: available.length ? "" : reason });
      }
      const latest = await readEntries(guards);
      if (latest.every((entry, index) => entry.versionstamp === checks[index].versionstamp)) {
        return { results, checks: checks.slice(1) };
      }
    }
    throw Error("가용 일정이 변경되고 있습니다. 다시 확인해 주세요.");
  }
