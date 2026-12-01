import path from 'node:path';
import {
  atomicJson, dayKey, emptyState, locked, persistReport, readJson,
  reserve, scheduleDecision, startAttempt, validateState
} from './core.mjs';

// The caller supplies native execution and the clock; this module never launches
// an agent or records idle polling. The same batch lock covers read through finish.
// execute returns executeBatch's normalized result; write is synchronous atomicJson.
export function dailyDecision(state, runtime) {
  const decision = scheduleDecision(state, runtime);
  const day = state.days[dayKey(runtime)];
  if (day?.attempts.some(id => state.attempts[id].finished)) {
    return { due: false, key: decision.key, reason: day.attempts.some(id => state.attempts[id].success === true) ? '오늘 성공한 검사로 일일 실행 충족' : '오늘 실행한 검사로 일일 실행 충족' };
  }
  return decision;
}

export async function runDaily({
  root, manual = false, clock, execute, withLock = locked,
  readState = file => readJson(file, emptyState()), write = atomicJson
}) {
  if (!path.isAbsolute(root ?? '') || typeof manual !== 'boolean' || typeof clock !== 'function' || typeof execute !== 'function') {
    throw new Error('일일 실행의 절대 경로·실행 모드·시각·처리기가 필요합니다.');
  }
  return withLock(root, async lock => {
    const runtime = await clock();
    const key = dayKey(runtime);
    const stateFile = path.join(root, 'state.json');
    const state = validateState(await readState(stateFile));
    const unfinished = Object.values(state.attempts).some(a => !a.finished);
    if (manual && unfinished) {
      return { ran: false, code: 10, reason: '실행 시작 후 미완료; 잠금 복구와 수동 확인 필요' };
    }
    let invocation = { mode: 'manual' };
    if (!manual) {
      const decision = dailyDecision(state, runtime);
      if (!decision.due) return { ran: false, code: 0, reason: decision.reason };
      // Consume a new reservation immediately in the same lock, with no agent
      // dispatch gap and no extra precheck record/state write.
      const reservation = reserve(state, runtime);
      if (!reservation.due) return { ran: false, code: 0, reason: reservation.reason };
      invocation = { mode: 'scheduled', token: reservation.token };
    }
    const attempt = startAttempt(state, runtime, invocation);
    if (attempt.skip) return { ran: false, code: manual ? 10 : 0, reason: attempt.reason };
    await write(stateFile, state);
    let batch;
    try {
      batch = await execute({ clock: runtime, lock });
      if (!batch || typeof batch.success !== 'boolean' || !Array.isArray(batch.providers)) throw new Error('배치 결과 형식 오류');
    } catch {
      batch = {
        success: false,
        providers: [{ id: 'inventory', label: '설치 조사', before: null, after: null, status: 'failed', reason: '설치·프로세스 조사 또는 배치 처리 실패; 완료로 기록하지 않음' }]
      };
    }
    let finishedClock;
    try { finishedClock = await clock(); }
    catch { lock.quarantine(); }
    const report = {
      schemaVersion: 2, started: runtime.now,
      finished: finishedClock?.now ?? new Date(Math.max(Date.now(), Date.parse(runtime.now))).toISOString(),
      localDay: runtime.localDay, timezone: runtime.timezone,
      invocation: invocation.mode,
      // Copy only the batch's normalized fields, never a transport transcript.
      success: batch.success, providers: batch.providers,
      logPath: path.join(root, 'logs', `${runtime.localDay}-${attempt.id}.json`)
    };
    let text;
    const code = persistReport({
      report, attempt, finishedClock, stateFile, quarantine: lock.quarantine,
      write, print: value => { text = value; }
    });
    return { ran: true, code, key, report, text };
  });
}

// Visible history is a projection, not a second mutable history file. Manual
// reruns replace the day's visible latest result while all attempts/logs survive.
// The caller must constrain readReport to its own validated log directory.
export async function projectDailyHistory(state, readReport = () => null) {
  validateState(state);
  const rows = [];
  for (const [key, day] of Object.entries(state.days)) {
    const id = day.attempts.at(-1);
    if (!id) continue;
    const attempt = state.attempts[id];
    let report = null;
    if (attempt.finished) {
      try { report = await readReport(attempt.lastReport); }
      catch { /* Missing/corrupt local logs remain a visible record issue. */ }
    }
    const consistent = report && report.started === attempt.started && report.finished === attempt.finished && report.success === attempt.success && Array.isArray(report.providers);
    const separator = key.indexOf('|');
    rows.push({
      key, timezone: key.slice(0, separator), localDay: key.slice(separator + 1),
      attemptId: id, mode: attempt.mode, started: attempt.started,
      finished: attempt.finished ?? null,
      status: !attempt.finished ? 'running' : attempt.success ? 'success' : 'failed',
      success: attempt.finished ? attempt.success : null,
      providers: consistent ? report.providers.filter(row => row && (row.id === 'codex' || row.id === 'claude')) : [],
      logPath: attempt.lastReport ?? null,
      recordIssue: attempt.finished && !consistent ? '상세 결과 기록을 확인할 수 없습니다.' : null
    });
  }
  return rows.sort((a, b) => b.localDay.localeCompare(a.localDay) || b.started.localeCompare(a.started) || a.timezone.localeCompare(b.timezone));
}
