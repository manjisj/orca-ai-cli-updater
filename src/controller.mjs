const IDLE_DELAY = 60_000;
const ERROR_DELAY = 300_000;
const MAX_TIMER_DELAY = 2_147_483_647;
const copy = value => structuredClone(value);

export function createController({
  preview, history, run, onChange = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, selfUpdate = null
}) {
  if ([preview, history, run, onChange, setTimer, clearTimer, now].some(value => typeof value !== 'function')) {
    throw new Error('업데이트 제어기의 처리기 형식 오류');
  }
  let active = true, generation = 0, readVersion = 0, checking = false;
  let timer = null, lastDecision = null;
  let view = {
    busy: false, automaticEnabled: false, message: '업데이트 기록을 확인하고 있습니다.',
    days: [], nextCheckAt: null
  };
  let published = null;
  // Plugin self-update CHECK (never installs). Off until the worker has read the setting, so no
  // request can leave before the person's choice is known.
  // updateEnabled stays null until the worker has READ the setting: no request, automatic or manual, before that.
  let updateTimer = null, updateEnabled = null, updateChecking = false, updateAbort = null;
  let updateSeq = 0, confirmedEnabled = null, suspended = null, settledView = null; // request ownership, last confirmed value, saved view while the setting is re-read
  if (selfUpdate) view.selfUpdate = { current: selfUpdate.current, latest: null, available: false, checkedAt: null, state: 'unchecked' };

  const snapshot = () => copy(view);
  const publish = () => {
    // Rescheduling an otherwise identical idle/error check is not a UI heartbeat.
    const signature = JSON.stringify({ ...view, nextCheckAt: view.nextCheckAt === null ? null : 'scheduled' });
    if (signature === published) return;
    published = signature;
    try { onChange(snapshot()); } catch { /* UI delivery cannot change batch state. */ }
  };
  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    view.nextCheckAt = null;
  };
  const localDayAt = timestamp => {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const nextDay08 = current => {
    const next = new Date(current);
    next.setDate(next.getDate() + 1);
    next.setHours(8, 0, 0, 0);
    return next.getTime();
  };
  const schedule = (decision = lastDecision, error = false) => {
    cancelTimer();
    if (!active || !view.automaticEnabled || view.busy) return;
    const current = now();
    const decisionDay = decision?.key.slice(decision.key.lastIndexOf('|') + 1);
    // Preview and history are separate awaited reads. A completed preview from
    // before midnight cannot suppress the new day's check until tomorrow.
    const staleDay = decision && (decisionDay !== localDayAt(current) ||
      (decision.localDay !== undefined && decision.localDay !== decisionDay));
    const completedToday = decision && !staleDay && (
      view.days.some(day => day.key === decision.key && day.finished) ||
      /^오늘 .*일일 실행 충족/.test(decision.reason ?? '')
    );
    const delay = Math.min(MAX_TIMER_DELAY, Math.max(1,
      staleDay ? IDLE_DELAY : completedToday ? nextDay08(current) - current : error ? ERROR_DELAY : IDLE_DELAY));
    view.nextCheckAt = current + delay;
    const epoch = generation;
    timer = setTimer(() => {
      timer = null;
      if (active && generation === epoch && view.automaticEnabled) void checkAutomatic();
    }, delay);
    timer?.unref?.();
  };

  async function readCurrent(epoch, version) {
    const decision = await preview();
    const days = await history();
    if (!decision || typeof decision.due !== 'boolean' || typeof decision.key !== 'string' || !Array.isArray(days)) {
      throw new Error('일일 결과 형식 오류');
    }
    if (!active || generation !== epoch || readVersion !== version) return null;
    lastDecision = decision;
    view.days = copy(days);
    return decision;
  }

  async function refresh() {
    if (!active) return snapshot();
    const epoch = generation, version = ++readVersion;
    try {
      const decision = await readCurrent(epoch, version);
      if (decision && !view.busy) {
        view.message = typeof decision.reason === 'string' ? decision.reason : '업데이트 기록을 확인했습니다.';
        schedule(decision);
        publish();
      }
    } catch {
      if (active && generation === epoch && readVersion === version) {
        if (!view.busy) view.message = '업데이트 기록 확인 실패: 상태·경로를 확인하세요.';
        schedule(lastDecision, true);
        publish();
      }
    }
    return snapshot();
  }

  function beginRun(manual) {
    if (!active || view.busy) return { accepted: false, snapshot: snapshot() };
    cancelTimer();
    ++readVersion;
    view.busy = true;
    view.message = 'Codex·Claude 업데이트를 검사하고 있습니다.';
    publish();
    const epoch = generation;
    // Return acceptance before native work starts; panel requests have short deadlines.
    void Promise.resolve().then(async () => {
      if (!active || generation !== epoch || (!manual && !view.automaticEnabled)) {
        view.busy = false;
        if (active) void refresh();
        return;
      }
      let result = null, failed = false;
      try { result = await run({ manual }); }
      catch { failed = true; }
      // stop() never aborts the owned native batch; busy clears only after it settles.
      view.busy = false;
      if (!active) return;
      const completionEpoch = generation;
      const version = ++readVersion;
      try { await readCurrent(completionEpoch, version); }
      catch { failed = true; }
      if (!active || generation !== completionEpoch || readVersion !== version) return;
      if (failed) view.message = '업데이트 처리 실패: 상태·잠금·상세 결과를 확인하세요.';
      else if (result?.ran) view.message = result.code === 0 ? '업데이트 검사를 완료했습니다.' : '업데이트 검사에 미완료 항목이 있습니다.';
      else view.message = typeof result?.reason === 'string' ? result.reason : '이번 검사는 실행되지 않았습니다.';
      schedule(lastDecision, failed);
      publish();
    });
    return { accepted: true, snapshot: snapshot() };
  }

  async function checkAutomatic() {
    if (!active || !view.automaticEnabled || view.busy || checking) return;
    checking = true;
    cancelTimer();
    const epoch = generation, version = ++readVersion;
    try {
      const decision = await readCurrent(epoch, version);
      if (!decision || !active || !view.automaticEnabled || view.busy) return;
      if (decision.due) beginRun(false);
      else {
        view.message = typeof decision.reason === 'string' ? decision.reason : '다음 일일 검사를 기다리고 있습니다.';
        schedule(decision);
        publish();
      }
    } catch {
      if (active && generation === epoch && !view.busy) {
        view.message = '자동 검사 준비 실패: 상태·경로를 확인하세요.';
        schedule(lastDecision, true);
        publish();
      }
    } finally {
      checking = false;
      // An overlapping refresh may supersede this read; retain a future wake-up.
      if (active && view.automaticEnabled && !view.busy && timer === null) schedule(lastDecision);
    }
  }

  function startAutomatic() {
    if (!active) return snapshot();
    if (!view.automaticEnabled) {
      view.automaticEnabled = true;
      publish();
      void checkAutomatic();
    }
    return snapshot();
  }
  function stopAutomatic() {
    view.automaticEnabled = false;
    cancelTimer();
    if (active) publish();
    return snapshot();
  }
  const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;
  const selfState = patch => { view.selfUpdate = { ...view.selfUpdate, ...patch }; };
  const clearUpdateTimer = () => {
    if (updateTimer !== null) clearTimer(updateTimer);
    updateTimer = null;
  };
  function scheduleUpdateCheck() {
    clearUpdateTimer();
    if (!active || !selfUpdate || confirmedEnabled !== true) return;
    updateTimer = setTimer(() => {
      updateTimer = null;
      if (updateEnabled === null) { scheduleUpdateCheck(); return; } // the setting is being re-read: wait another period
      void checkSelfUpdate(false);
    }, UPDATE_INTERVAL);
    updateTimer?.unref?.();
  }
  // Nothing is requested until the setting has been read (updateEnabled !== null). While the worker
  // re-reads it after a change, the permission is suspended (updateEnabled === null) and a failed
  // re-read leaves it suspended. Automatic checks need the setting on; the button is an explicit
  // request and works with it off.
  async function checkSelfUpdate(manual) {
    if (!selfUpdate || !active || updateChecking || updateEnabled === null || (!manual && !updateEnabled)) return snapshot();
    updateChecking = true;
    const epoch = generation, run = ++updateSeq;
    const abort = new AbortController();
    updateAbort = abort;
    if (view.selfUpdate.state !== 'checking') settledView = { ...view.selfUpdate }; // what to show again if this request is cancelled
    selfState({ state: 'checking' });
    publish();
    let result = null;
    try { result = await selfUpdate.check({ signal: abort.signal }); } catch { result = null; }
    // stop() or a restart took over (it bumped updateSeq and reset the flags): this request owns nothing any more.
    if (run !== updateSeq) return snapshot();
    updateChecking = false;
    if (updateAbort === abort) updateAbort = null;
    if (!active || generation !== epoch) {
      if (view.selfUpdate.state === 'checking') selfState({ state: 'unchecked' });
      return snapshot();
    }
    // The permission changed or is being re-read meanwhile: do not use this result.
    if (updateEnabled === null) { selfState({ state: 'unchecked' }); publish(); return snapshot(); }
    if (!manual && !updateEnabled) { selfState({ state: 'disabled', available: false }); publish(); return snapshot(); }
    const ok = result?.state === 'ok' && typeof result.latest === 'string';
    selfState({ latest: ok ? result.latest : null, available: ok && result.available === true, checkedAt: now(), state: ok ? 'ok' : 'failed' });
    scheduleUpdateCheck();
    publish();
    return snapshot();
  }
  // Called as soon as the setting may have changed: the old permission is not used while the new
  // value is read. A failed read leaves this in place.
  function suspendUpdateCheck() {
    if (!selfUpdate || updateEnabled === null) return snapshot();
    // The view to bring back is the last SETTLED one, never "checking".
    const shown = view.selfUpdate.state === 'checking' ? (settledView ?? { ...view.selfUpdate, state: 'unchecked' }) : { ...view.selfUpdate };
    suspended = { enabled: updateEnabled, shown: { ...shown } };
    updateEnabled = null;
    // Revoke the request in flight: it owns no flag, view or timer from here on.
    ++updateSeq;
    updateChecking = false;
    updateAbort?.abort();
    updateAbort = null;
    selfState({ state: 'unchecked' });
    if (active) publish();
    return snapshot();
  }
  // Applying the value that is already in effect does nothing: no new request, no timer reset.
  function setUpdateCheckEnabled(enabled) {
    if (!selfUpdate || typeof enabled !== 'boolean' || updateEnabled === enabled) return snapshot();
    const resume = suspended && suspended.enabled === enabled ? suspended : null;
    suspended = null;
    updateEnabled = enabled;
    confirmedEnabled = enabled;
    if (resume) {
      // The re-read confirmed the value from before: restore what was shown. A request is made only
      // when nothing was ever shown; otherwise just make sure the daily timer is armed again.
      view.selfUpdate = { ...resume.shown };
      if (active && enabled && view.selfUpdate.checkedAt === null) void checkSelfUpdate(false);
      else if (active && enabled && updateTimer === null) scheduleUpdateCheck();
      if (active) publish();
      return snapshot();
    }
    if (!enabled) {
      clearUpdateTimer();
      selfState({ state: 'disabled', available: false });
      if (active) publish();
    } else if (active) {
      if (view.selfUpdate.state === 'disabled') selfState({ state: 'unchecked' });
      void checkSelfUpdate(false);
    }
    return snapshot();
  }
  async function start() {
    if (!active) {
      active = true;
      ++generation;
    }
    if (selfUpdate) {
      // A restart (stop, then start) re-arms the check; a request cut off by stop() is not resumed.
      updateChecking = false;
      if (view.selfUpdate.state === 'checking') selfState({ state: 'unchecked' });
      if (updateEnabled === true) void checkSelfUpdate(false);
      else if (updateEnabled === false) selfState({ state: 'disabled', available: false });
    }
    return refresh();
  }
  function stop() {
    active = false;
    view.automaticEnabled = false;
    ++generation;
    ++readVersion;
    cancelTimer();
    clearUpdateTimer();
    ++updateSeq;
    updateChecking = false;
    updateAbort?.abort();
    updateAbort = null;
    if (selfUpdate && view.selfUpdate.state === 'checking') selfState({ state: 'unchecked' });
  }

  return { snapshot, refresh, startManual: () => beginRun(true), startAutomatic, stopAutomatic, start, stop, checkSelfUpdate: () => checkSelfUpdate(true), setUpdateCheckEnabled, suspendUpdateCheck };
}
