import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { emptyState, reserve, startAttempt, validateState } from '../runtime/core.mjs';
import { dailyDecision, projectDailyHistory, runDaily } from '../runtime/daily-run.mjs';

const root = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'daily-run-fixture');
const runtime = (change = {}) => ({
  now: '2026-11-06T23:00:00Z', localDay: '2026-11-07', localHour: 8,
  timezone: 'Korea Standard Time', orcaStartedDay: '2026-11-06', ...change
});
const row = (success = true) => ({
  success, providers: [{ id: 'codex', label: 'Codex', before: '1.0.0', after: '1.0.0', status: success ? 'unchanged' : 'failed', reason: '모의 결과' }]
});

function fixture(initial = emptyState(), clocks = [runtime(), runtime({ now: '2026-11-06T23:00:01Z' })]) {
  let state = structuredClone(initial), inLock = false, executions = 0, clockIndex = 0, quarantined = false;
  const writes = [], reports = new Map();
  const deps = {
    root,
    clock: async () => structuredClone(clocks[Math.min(clockIndex++, clocks.length - 1)]),
    withLock: async (_root, callback) => {
      assert.equal(inLock, false); inLock = true;
      try { return await callback({ quarantine() { quarantined = true; } }); }
      finally { inLock = false; }
    },
    readState: async () => { assert.equal(inLock, true); return structuredClone(state); },
    write: (file, value) => {
      assert.equal(inLock, true); writes.push(file);
      if (file === path.join(root, 'state.json')) state = structuredClone(value);
      else reports.set(file, structuredClone(value));
    },
    execute: async () => { assert.equal(inLock, true); executions++; return row(); }
  };
  return { deps, writes, reports, get state() { return state; }, get executions() { return executions; }, get quarantined() { return quarantined; } };
}

test('08시 대기는 상태·로그·이력을 쓰지 않고 오늘 앱 첫 실행은 즉시 대상이다', async () => {
  const f = fixture(emptyState(), [runtime({ localHour: 7 })]);
  const result = await runDaily(f.deps);
  assert.equal(result.ran, false); assert.equal(result.code, 0);
  assert.equal(f.executions, 0); assert.deepEqual(f.writes, []);
  assert.deepEqual(await projectDailyHistory(f.state), []);
  assert.equal(dailyDecision(f.state, runtime({ localHour: 7, orcaStartedDay: '2026-11-07' })).due, true);
});

test('하루 첫 배치는 같은 잠금에서 예약을 소비하고 성공 뒤 반복 검사는 아무 기록도 추가하지 않는다', async () => {
  const f = fixture();
  const first = await runDaily(f.deps);
  assert.equal(first.ran, true); assert.equal(first.code, 0);
  validateState(f.state);
  const day = f.state.days['Korea Standard Time|2026-11-07'];
  assert.equal(day.leases[0].status, 'consumed');
  assert.equal(day.attempts.length, 1); assert.equal(day.claims, 1);
  const before = structuredClone(f.state), writes = f.writes.length;
  for (let i = 0; i < 20; i++) assert.equal((await runDaily(f.deps)).ran, false);
  assert.equal(f.executions, 1); assert.equal(f.writes.length, writes);
  assert.deepEqual(f.state, before);
  const history = await projectDailyHistory(f.state, file => f.reports.get(file));
  assert.equal(history.length, 1); assert.equal(history[0].status, 'success');
  assert.equal(history[0].providers.length, 1);
});

test('실패도 그날 자동 반복을 막고 명시적인 수동 실행은 하루의 최신 한 결과만 보여준다', async () => {
  const f = fixture();
  const first = await runDaily({ ...f.deps, execute: async () => row(false) });
  assert.equal(first.code, 2);
  const writes = f.writes.length;
  assert.equal((await runDaily(f.deps)).ran, false);
  assert.equal(f.writes.length, writes);
  const manual = await runDaily({ ...f.deps, manual: true });
  assert.equal(manual.ran, true); assert.equal(manual.code, 0);
  assert.equal(Object.keys(f.state.attempts).length, 2);
  assert.equal(f.reports.size, 2);
  const history = await projectDailyHistory(f.state, file => f.reports.get(file));
  assert.equal(history.length, 1); assert.equal(history[0].mode, 'manual');
  assert.equal(history[0].status, 'success');
});

test('예약 없는 수동 실패도 그날 자동 재실행을 만들지 않는다', async () => {
  const f = fixture();
  assert.equal((await runDaily({ ...f.deps, manual: true, execute: async () => row(false) })).code, 2);
  const before = f.writes.length;
  assert.equal((await runDaily(f.deps)).ran, false);
  assert.equal(f.writes.length, before);
  assert.deepEqual(dailyDecision(f.state, runtime({ localHour: 7 })), { due: false, key: 'Korea Standard Time|2026-11-07', reason: '오늘 실행한 검사로 일일 실행 충족' });
});

test('과거 전체 탐색 로그는 보존하면서 일일 화면에는 두 CLI만 표시한다', async () => {
  const f = fixture();
  await runDaily(f.deps);
  const saved = [...f.reports.values()][0];
  saved.providers.push({ id: 'gemini', label: 'Gemini', status: 'skipped', reason: '미설치' });
  const history = await projectDailyHistory(f.state, file => f.reports.get(file));
  assert.deepEqual(history[0].providers.map(row => row.id), ['codex']);
  assert.equal(saved.providers.length, 2);
});

test('기존 미완료 시도와 미소비 예약을 자동으로 복구·교체하거나 새 기록으로 덮지 않는다', async () => {
  const original = emptyState();
  const reservation = reserve(original, runtime());
  const pending = fixture(original);
  assert.equal((await runDaily(pending.deps)).ran, false);
  assert.deepEqual(pending.writes, []);
  startAttempt(original, runtime(), { mode: 'scheduled', token: reservation.token });
  const unfinished = fixture(original);
  assert.equal((await runDaily(unfinished.deps)).ran, false);
  assert.equal((await runDaily({ ...unfinished.deps, manual: true })).code, 10);
  assert.deepEqual(unfinished.writes, []);
  const history = await projectDailyHistory(unfinished.state);
  assert.equal(history.length, 1); assert.equal(history[0].status, 'running');
});

test('자정을 넘긴 배치는 시작일과 종료일에 연결되고 양쪽 날짜에 각 한 행만 표시된다', async () => {
  const before = runtime({ now: '2026-11-07T14:59:59Z', localHour: 23, orcaStartedDay: '2026-11-07' });
  const after = runtime({ now: '2026-11-07T15:00:01Z', localDay: '2026-11-08', localHour: 0, orcaStartedDay: '2026-11-07' });
  const f = fixture(emptyState(), [before, after]);
  const result = await runDaily(f.deps);
  assert.equal(result.code, 0);
  assert.equal(Object.keys(f.state.days).length, 2);
  const history = await projectDailyHistory(f.state, file => f.reports.get(file));
  assert.deepEqual(history.map(r => r.localDay), ['2026-11-08', '2026-11-07']);
  assert.equal(history[0].attemptId, history[1].attemptId);
  assert.equal((await runDaily(f.deps)).ran, false);
});

test('완료 시각 실패는 잠금을 보존하고 상세 로그 문제는 이력에서 숨기지 않는다', async () => {
  const f = fixture();
  let calls = 0;
  const result = await runDaily({ ...f.deps, clock: async () => { if (calls++) throw new Error('모의 시각 실패'); return runtime(); } });
  assert.equal(result.code, 3); assert.equal(f.quarantined, true);
  assert.equal(Object.values(f.state.attempts)[0].finished, undefined);
  const completed = fixture(); await runDaily(completed.deps);
  const history = await projectDailyHistory(completed.state, () => null);
  assert.equal(history.length, 1); assert.ok(history[0].recordIssue);
});

test('종료 상태 저장 실패는 시작 상태와 잠금을 보존하며 자동 재실행을 막는다', async () => {
  const f = fixture();
  let stateWrites = 0;
  const result = await runDaily({ ...f.deps, write: (file, value) => {
    if (file === path.join(root, 'state.json') && ++stateWrites === 2) throw new Error('모의 상태 저장 실패');
    f.deps.write(file, value);
  } });
  assert.equal(result.code, 3); assert.equal(f.quarantined, true);
  assert.equal(Object.values(f.state.attempts)[0].finished, undefined);
  assert.equal((await runDaily(f.deps)).ran, false);
});

test('배치 예외는 원문을 저장하지 않는 실패 결과로 종료하며 손상 상태는 실행 전에 거부한다', async () => {
  const f = fixture();
  const result = await runDaily({ ...f.deps, execute: async () => { throw new Error('SECRET-NEVER-LOG'); } });
  assert.equal(result.code, 2); assert.equal(result.report.success, false);
  assert.equal(JSON.stringify([...f.reports.values()]).includes('SECRET-NEVER-LOG'), false);
  const corrupt = fixture({ schemaVersion: 1, days: {}, attempts: {} });
  await assert.rejects(runDaily(corrupt.deps), /상태 파일 형식/);
  assert.equal(corrupt.executions, 0); assert.deepEqual(corrupt.writes, []);
});
