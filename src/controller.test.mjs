import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from './controller.mjs';

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(options = {}) {
  let at = new Date(2026, 10, 7, 9).getTime(), timerId = 0;
  let decision = { due: false, key: 'Korea Standard Time|2026-11-07', reason: '로컬 08시 대기' };
  let days = [];
  const timers = new Map(), changes = [], calls = [];
  const controller = createController({
    preview: async () => { calls.push('preview'); return structuredClone(decision); },
    history: async () => { calls.push('history'); return structuredClone(days); },
    run: async ({ manual }) => { calls.push({ manual }); return { ran: true, code: 0 }; },
    onChange: value => changes.push(value), now: () => at,
    setTimer: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimer: id => timers.delete(id), ...options
  });
  return {
    controller, calls, changes, timers,
    setDecision(value) { decision = value; }, setDays(value) { days = value; },
    async fire() { const [id, scheduled] = timers.entries().next().value; timers.delete(id); at += scheduled.delay; scheduled.callback(); await flush(); },
    advance(ms) { at += ms; }, get now() { return at; }
  };
}

test('기본 상태는 자동 실행 꺼짐이며 시작·새로고침은 조회만 한다', async () => {
  const f = fixture();
  await f.controller.start(); await f.controller.refresh();
  assert.equal(f.controller.snapshot().automaticEnabled, false);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.calls, ['preview', 'history', 'preview', 'history']);
  assert.equal(f.changes.length, 1);
  const value = f.controller.snapshot(); value.days.push('외부 변경');
  assert.deepEqual(f.controller.snapshot().days, []);
});

test('수동 요청은 즉시 접수하고 실제 완료 전까지 중복 실행을 거절한다', async () => {
  const pending = deferred(), executions = [];
  const f = fixture({ run: input => { executions.push(input); return pending.promise; } });
  await f.controller.start();
  const accepted = f.controller.startManual();
  assert.equal(accepted.accepted, true); assert.equal(accepted.snapshot.busy, true);
  assert.equal(f.controller.startManual().accepted, false);
  await flush(); assert.deepEqual(executions, [{ manual: true }]);
  assert.equal(f.controller.snapshot().busy, true);
  pending.resolve({ ran: true, code: 0 }); await flush();
  assert.equal(f.controller.snapshot().busy, false);
  assert.equal(f.controller.snapshot().message, '업데이트 검사를 완료했습니다.');
});

test('대기 검사는 업데이트를 실행하지 않고 동일 상태 알림을 반복하지 않는다', async () => {
  const f = fixture(); await f.controller.start(); f.controller.startAutomatic(); await flush();
  assert.equal(f.timers.size, 1); assert.equal([...f.timers.values()][0].delay, 60_000);
  const changes = f.changes.length;
  await f.fire(); await f.fire();
  assert.equal(f.calls.some(value => typeof value === 'object'), false);
  assert.equal(f.changes.length, changes);
});

test('완료된 오늘 결과가 있으면 다음 날 로컬 08시까지 기록을 다시 조회하지 않는다', async () => {
  const f = fixture();
  f.setDecision({ due: false, key: 'Korea Standard Time|2026-11-07', reason: '오늘 실행한 검사로 일일 실행 충족' });
  f.setDays([{ key: 'Korea Standard Time|2026-11-07', finished: '2026-11-07T00:00:00Z' }]);
  await f.controller.start(); f.controller.startAutomatic(); await flush();
  const expected = new Date(2026, 10, 8, 8).getTime();
  assert.equal(f.controller.snapshot().nextCheckAt, expected);
  assert.equal([...f.timers.values()][0].delay, expected - f.now);
  assert.equal(f.calls.some(value => typeof value === 'object'), false);
});

test('어제 완료 기록만으로 오늘 검사를 다음 날까지 미루지 않는다', async () => {
  const f = fixture();
  f.setDays([{ key: 'Korea Standard Time|2026-11-06', finished: '2026-11-06T00:00:00Z' }]);
  f.controller.startAutomatic(); await flush();
  assert.equal([...f.timers.values()][0].delay, 60_000);
});

test('전날 완료 판단 뒤 이력 조회 중 자정을 지나면 새날을 건너뛰지 않고 곧 재검사한다', async () => {
  const pending = deferred(); let firstHistory = true;
  const f = fixture({ history: () => firstHistory ? pending.promise : Promise.resolve([]) });
  const beforeMidnight = new Date(2026, 10, 7, 23, 59, 59).getTime();
  f.advance(beforeMidnight - f.now);
  f.setDecision({ due: false, key: 'Korea Standard Time|2026-11-07', localDay: '2026-11-07', reason: '오늘 성공한 검사로 일일 실행 충족' });
  f.controller.startAutomatic(); await flush();
  assert.equal(f.timers.size, 0);
  f.advance(2000);
  pending.resolve([{ key: 'Korea Standard Time|2026-11-07', finished: '2026-11-07T14:00:00Z' }]);
  await flush();
  assert.equal([...f.timers.values()][0].delay, 60_000);
  assert.equal(f.controller.snapshot().nextCheckAt, new Date(2026, 10, 8, 0, 1, 1).getTime());
  firstHistory = false;
  f.setDecision({ due: true, key: 'Korea Standard Time|2026-11-08', localDay: '2026-11-08', reason: '계속 실행 중인 Orca: 로컬 08시 이후' });
  f.advance(new Date(2026, 10, 8, 8).getTime() - f.now);
  await f.fire();
  assert.deepEqual(f.calls.filter(value => typeof value === 'object'), [{ manual: false }]);
});

test('현재 로컬 날짜와 다른 완료 키는 문구만 오늘이라고 해도 다음 날까지 재우지 않는다', async () => {
  const f = fixture();
  f.advance(new Date(2026, 10, 8, 0, 0, 1).getTime() - f.now);
  f.setDecision({ due: false, key: 'Korea Standard Time|2026-11-07', reason: '오늘 실행한 검사로 일일 실행 충족' });
  f.setDays([{ key: 'Korea Standard Time|2026-11-07', finished: '2026-11-07T14:00:00Z' }]);
  f.controller.startAutomatic(); await flush();
  assert.equal([...f.timers.values()][0].delay, 60_000);
});

test('일일 실행 조건이 맞으면 한 배치를 시작하고 완료 뒤 오늘 결과로 대기한다', async () => {
  const pending = deferred();
  const f = fixture({ run: input => { f.calls.push(input); return pending.promise; } });
  f.setDecision({ due: true, key: 'Korea Standard Time|2026-11-07', reason: '오늘 첫 Orca 실행' });
  f.controller.startAutomatic(); await flush();
  assert.equal(f.controller.snapshot().busy, true); assert.equal(f.timers.size, 0);
  assert.deepEqual(f.calls.filter(value => typeof value === 'object'), [{ manual: false }]);
  f.setDecision({ due: false, key: 'Korea Standard Time|2026-11-07', reason: '오늘 실행한 검사로 일일 실행 충족' });
  f.setDays([{ key: 'Korea Standard Time|2026-11-07', finished: '2026-11-07T00:00:00Z' }]);
  pending.resolve({ ran: true, code: 2 }); await flush();
  assert.equal(f.controller.snapshot().message, '업데이트 검사에 미완료 항목이 있습니다.');
  assert.equal(f.controller.snapshot().nextCheckAt, new Date(2026, 10, 8, 8).getTime());
});

test('자동 실행을 끄면 타이머가 사라지고 수동 검사·조회는 계속 쓸 수 있다', async () => {
  const f = fixture(); f.controller.startAutomatic(); await flush();
  f.controller.stopAutomatic(); assert.equal(f.timers.size, 0);
  assert.equal(f.controller.snapshot().automaticEnabled, false);
  await f.controller.refresh(); assert.equal(f.timers.size, 0);
  assert.equal(f.controller.startManual().accepted, true); await flush();
  assert.deepEqual(f.calls.filter(value => typeof value === 'object'), [{ manual: true }]);
});

test('정지 후 타이머·준비 중 검사는 실행을 시작하지 않으며 진행 배치는 취소하지 않는다', async () => {
  const ready = deferred(), running = deferred(); let executions = 0;
  const f = fixture({ preview: () => ready.promise, run: () => { executions++; return running.promise; } });
  f.controller.startAutomatic(); f.controller.stop();
  ready.resolve({ due: true, key: 'Korea Standard Time|2026-11-07', reason: '실행 대상' }); await flush();
  assert.equal(executions, 0); assert.equal(f.timers.size, 0);
  assert.equal(f.controller.startManual().accepted, false);
  await f.controller.start();
  f.controller.startManual(); await flush(); assert.equal(executions, 1);
  f.controller.stop(); assert.equal(f.controller.snapshot().busy, true);
  running.resolve({ ran: true, code: 0 }); await flush();
  assert.equal(f.controller.snapshot().busy, false); assert.equal(f.timers.size, 0);
});

test('오류 원문은 노출하지 않고 반복 오류 알림을 합친다', async () => {
  const f = fixture({ preview: async () => { throw new Error('SECRET-NEVER-LOG'); } });
  await f.controller.start();
  assert.equal(JSON.stringify(f.controller.snapshot()).includes('SECRET-NEVER-LOG'), false);
  f.controller.startAutomatic(); await flush();
  const changes = f.changes.length;
  assert.equal([...f.timers.values()][0].delay, 300_000);
  await f.fire(); await f.fire();
  assert.equal(f.changes.length, changes);
});

test('수동 요청을 접수했어도 실제 시작 전에 정지하면 실행하지 않는다', async () => {
  let executions = 0;
  const f = fixture({ run: async () => { executions++; return { ran: true, code: 0 }; } });
  assert.equal(f.controller.startManual().accepted, true);
  f.controller.stop(); await flush();
  assert.equal(executions, 0); assert.equal(f.controller.snapshot().busy, false);
});

test('진행 배치를 유지한 채 제어기를 다시 시작해도 실제 완료 후 사용 중 상태가 풀린다', async () => {
  const pending = deferred(); let executions = 0;
  const f = fixture({ run: () => { executions++; return pending.promise; } });
  f.controller.startManual(); await flush();
  f.controller.stop(); await f.controller.start();
  assert.equal(f.controller.startManual().accepted, false);
  pending.resolve({ ran: true, code: 0 }); await flush();
  assert.equal(executions, 1); assert.equal(f.controller.snapshot().busy, false);
  assert.equal(f.controller.snapshot().message, '업데이트 검사를 완료했습니다.');
});

test('자동 배치가 접수된 직후 자동 실행을 끄면 실제 시작을 막는다', async () => {
  let controller, executions = 0;
  const f = fixture({
    run: async () => { executions++; return { ran: true, code: 0 }; },
    onChange: view => { if (view.busy && view.automaticEnabled) controller.stopAutomatic(); }
  });
  controller = f.controller;
  f.setDecision({ due: true, key: 'Korea Standard Time|2026-11-07', reason: '오늘 첫 Orca 실행' });
  controller.startAutomatic(); await flush();
  assert.equal(executions, 0); assert.equal(controller.snapshot().busy, false);
  assert.equal(controller.snapshot().automaticEnabled, false);
});

function selfUpdateFixture(results) {
  const checks = [];
  const gate = deferred();
  const selfUpdate = { current: '0.2.6', check: async () => { checks.push(1); const next = results.shift(); return next instanceof Promise ? next : next ?? { state: 'ok', latest: '0.2.6', available: false }; } };
  return { selfUpdate, checks, gate };
}

test('새 버전 확인은 설정을 읽어 켜기 전에는 요청하지 않고, 없으면 스냅숏에도 나타나지 않는다', async () => {
  const plain = fixture();
  await plain.controller.start();
  assert.equal(plain.controller.snapshot().selfUpdate, undefined);
  assert.equal(plain.controller.setUpdateCheckEnabled(true).selfUpdate, undefined);
  const s = selfUpdateFixture([]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  await flush();
  assert.equal(s.checks.length, 0, '켜기 전에는 요청 없음');
  assert.deepEqual(f.controller.snapshot().selfUpdate, { current: '0.2.6', latest: null, available: false, checkedAt: null, state: 'unchecked' });
  assert.equal(f.timers.size, 0);
});

test('새 버전 확인을 켜면 한 번 확인하고 결과와 24시간 뒤 재확인을 예약한다', async () => {
  const s = selfUpdateFixture([{ state: 'ok', latest: '0.3.0', available: true }, { state: 'ok', latest: '0.3.0', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(s.checks.length, 1);
  const info = f.controller.snapshot().selfUpdate;
  assert.deepEqual({ ...info, checkedAt: typeof info.checkedAt }, { current: '0.2.6', latest: '0.3.0', available: true, checkedAt: 'number', state: 'ok' });
  assert.equal([...f.timers.values()].filter(t => t.delay === 24 * 60 * 60 * 1000).length, 1);
  await f.fire();
  assert.equal(s.checks.length, 2, '예약 시각에 다시 확인');
});

test('확인이 실패해도 오류 없이 실패 상태가 되고 다음 확인에서 회복한다', async () => {
  const s = selfUpdateFixture([{ state: 'failed', latest: null, available: false }, { state: 'ok', latest: '0.3.0', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'failed');
  assert.equal(f.controller.snapshot().selfUpdate.available, false);
  const again = await f.controller.checkSelfUpdate();
  assert.equal(again.selfUpdate.state, 'ok');
  assert.equal(again.selfUpdate.available, true);
  const thrower = fixture({ selfUpdate: { current: '0.2.6', check: async () => { throw new Error('boom'); } } });
  await thrower.controller.start();
  thrower.controller.setUpdateCheckEnabled(false);
  const snap = await thrower.controller.checkSelfUpdate();
  assert.equal(snap.selfUpdate.state, 'failed');
});

test('설정을 끄면 예약을 지우고 요청하지 않지만, 버튼은 명시적 요청이라 끈 상태에서도 확인한다', async () => {
  const s = selfUpdateFixture([{ state: 'ok', latest: '0.3.0', available: true }, { state: 'ok', latest: '0.3.1', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(s.checks.length, 1);
  f.controller.setUpdateCheckEnabled(false);
  assert.equal(f.timers.size, 0, '예약 제거');
  assert.equal(f.controller.snapshot().selfUpdate.state, 'disabled');
  assert.equal(f.controller.snapshot().selfUpdate.available, false);
  await flush();
  assert.equal(s.checks.length, 1, '꺼진 동안 자동 요청 없음');
  const manual = await f.controller.checkSelfUpdate();
  assert.equal(s.checks.length, 2);
  assert.equal(manual.selfUpdate.latest, '0.3.1');
  assert.equal(f.timers.size, 0, '수동 확인은 자동 예약을 만들지 않는다');
  f.controller.setUpdateCheckEnabled(true);
  await flush();
});

test('확인이 겹치면 한 번만 요청하고, 중지된 뒤 도착한 결과는 반영하지 않는다', async () => {
  const slow = deferred();
  const s = selfUpdateFixture([slow.promise]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(false);
  const first = f.controller.checkSelfUpdate();
  const second = await f.controller.checkSelfUpdate();
  assert.equal(second.selfUpdate.state, 'checking');
  assert.equal(s.checks.length, 1, '진행 중에는 새 요청을 만들지 않는다');
  f.controller.stop();
  slow.resolve({ state: 'ok', latest: '0.9.9', available: true });
  await first; await flush();
  assert.notEqual(f.controller.snapshot().selfUpdate.latest, '0.9.9');
  assert.equal(f.timers.size, 0, '중지 뒤에는 예약도 없다');
});

test('설정을 읽기 전에는 버튼을 눌러도 요청하지 않고, 읽은 뒤에야 확인한다', async () => {
  const s = selfUpdateFixture([{ state: 'ok', latest: '0.3.0', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  const early = await f.controller.checkSelfUpdate();
  assert.equal(s.checks.length, 0, '설정을 읽기 전 수동 요청은 무시');
  assert.equal(early.selfUpdate.state, 'unchecked');
  f.controller.setUpdateCheckEnabled(false);
  const later = await f.controller.checkSelfUpdate();
  assert.equal(s.checks.length, 1, '읽은 뒤에는 꺼져 있어도 수동 확인');
  assert.equal(later.selfUpdate.available, true);
});

test('같은 설정값을 다시 적용해도 새 요청을 만들지 않고 24시간 예약도 되돌리지 않는다', async () => {
  const s = selfUpdateFixture([{ state: 'ok', latest: '0.3.0', available: true }, { state: 'ok', latest: '0.3.1', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(s.checks.length, 1);
  const timers = [...f.timers.keys()];
  for (let i = 0; i < 3; i++) { f.controller.setUpdateCheckEnabled(true); await flush(); }
  assert.equal(s.checks.length, 1, '같은 값 재적용은 요청 없음');
  assert.deepEqual([...f.timers.keys()], timers, '예약 그대로');
  f.controller.setUpdateCheckEnabled('true');
  f.controller.setUpdateCheckEnabled(undefined);
  await flush();
  assert.equal(s.checks.length, 1, '불리언이 아닌 값은 무시');
  assert.equal(f.controller.snapshot().selfUpdate.latest, '0.3.0');
});

test('중지하면 진행 중인 요청을 취소하고, 다시 시작하면 확인 상태를 되돌려 다시 확인한다', async () => {
  const signals = [];
  const slow = deferred();
  const results = [slow.promise, { state: 'ok', latest: '0.3.2', available: true }];
  const f = fixture({ selfUpdate: { current: '0.2.6', check: async options => { signals.push(options.signal); return results.shift(); } } });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(signals.length, 1);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking');
  f.controller.stop();
  assert.equal(signals[0].aborted, true, '중지가 요청을 취소');
  slow.resolve({ state: 'failed', latest: null, available: false });
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'unchecked', '"확인 중"에 머물지 않는다');
  await f.controller.start();
  await flush();
  assert.equal(signals.length, 2, '다시 시작하면 다시 확인');
  assert.equal(f.controller.snapshot().selfUpdate.latest, '0.3.2');
  assert.ok([...f.timers.values()].some(t => t.delay === 24 * 60 * 60 * 1000), '24시간 예약 복구');
});

test('설정을 다시 읽는 동안에는 허용을 멈추고, 읽기가 실패하면 멈춘 채로 두며, 같은 값이 확인되면 되살린다', async () => {
  const s = selfUpdateFixture([{ state: 'ok', latest: '0.3.0', available: true }, { state: 'ok', latest: '0.3.1', available: true }]);
  const f = fixture({ selfUpdate: s.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(s.checks.length, 1);
  const shown = f.controller.snapshot().selfUpdate;
  f.controller.suspendUpdateCheck();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'unchecked');
  // 다시 읽는 중(또는 읽기 실패): 수동·자동 요청 모두 막힌다. 예약 시각이 와도 요청하지 않고 다시 기다린다.
  assert.equal((await f.controller.checkSelfUpdate()).selfUpdate.state, 'unchecked');
  await f.fire();
  assert.equal(s.checks.length, 1, '예약이 와도 중단 중에는 요청 없음');
  assert.ok([...f.timers.values()].some(t => t.delay === 24 * 60 * 60 * 1000), '예약은 다시 걸린다');
  f.controller.suspendUpdateCheck(); // 중복 호출은 무해
  // 같은 값이 확인되면 이전 화면을 되살리고 새 요청은 없다.
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(s.checks.length, 1);
  assert.deepEqual(f.controller.snapshot().selfUpdate, shown);
  // 다른 값(꺼짐)이 확인되면 적용한다.
  f.controller.suspendUpdateCheck();
  f.controller.setUpdateCheckEnabled(false);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'disabled');
  assert.equal(f.timers.size, 0, '꺼짐이 확인되면 예약이 지워진다');
  assert.equal(s.checks.length, 1, '꺼짐 확인 뒤에는 요청 없음');
});

test('중단된 동안 도착한 결과와 중단 전에 시작한 요청은 쓰지 않는다', async () => {
  const slow = deferred();
  const signals = [];
  const f = fixture({ selfUpdate: { current: '0.2.6', check: async options => { signals.push(options.signal); return slow.promise; } } });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking');
  f.controller.suspendUpdateCheck();
  assert.equal(signals[0].aborted, true, '진행 중 요청은 취소');
  slow.resolve({ state: 'ok', latest: '0.9.9', available: true });
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'unchecked');
  assert.notEqual(f.controller.snapshot().selfUpdate.latest, '0.9.9');
});

test('중지 직후 다시 시작해도 옛 요청이 새 요청의 상태를 건드리지 못하고 요청은 겹치지 않는다', async () => {
  const first = deferred(), second = deferred();
  const queue = [first.promise, second.promise];
  let calls = 0;
  const f = fixture({ selfUpdate: { current: '0.2.6', check: async () => { calls++; return queue.shift(); } } });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(calls, 1);
  f.controller.stop();
  await f.controller.start(); // 재시작: 두 번째 요청이 시작된다
  await flush();
  assert.equal(calls, 2);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking');
  first.resolve({ state: 'ok', latest: '0.8.0', available: true }); // 옛 요청의 늦은 완료
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking', '옛 요청이 새 요청의 상태를 지우지 못한다');
  await f.controller.checkSelfUpdate();
  await f.controller.checkSelfUpdate();
  assert.equal(calls, 2, '진행 중에는 세 번째 요청이 시작되지 않는다');
  second.resolve({ state: 'ok', latest: '0.8.1', available: true });
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.latest, '0.8.1');
  assert.equal(f.controller.snapshot().selfUpdate.state, 'ok');
});

// 취소 신호를 존중하는 가짜 확인: 호출마다 결과를 외부에서 정한다.
function abortAwareCheck() {
  const runs = [];
  return {
    runs,
    selfUpdate: { current: '0.2.6', check: options => new Promise((resolve) => {
      const run = { signal: options.signal, resolve };
      runs.push(run);
      options.signal.addEventListener('abort', () => resolve({ state: 'failed', latest: null, available: false }), { once: true });
    }) }
  };
}

test('수동 확인 중 설정 알림이 오면 요청을 무효로 하고, 같은 값이 확인돼도 새 요청 없이 이전 화면을 되살린다', async () => {
  const a = abortAwareCheck();
  const f = fixture({ selfUpdate: a.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  a.runs[0].resolve({ state: 'ok', latest: '0.3.0', available: true }); // 첫 자동 확인 완료
  await flush();
  const settled = f.controller.snapshot().selfUpdate;
  assert.equal(settled.latest, '0.3.0');
  const manual = f.controller.checkSelfUpdate(); // 수동 확인 진행 중
  await flush();
  assert.equal(a.runs.length, 2);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking');
  f.controller.suspendUpdateCheck(); // 설정 알림: 요청 무효화
  assert.equal(a.runs[1].signal.aborted, true);
  await manual; await flush(); // 취소된 요청이 먼저 끝난다
  f.controller.setUpdateCheckEnabled(true); // 같은 값 확인
  await flush();
  assert.equal(a.runs.length, 2, '세 번째 요청이 시작되지 않는다');
  assert.deepEqual(f.controller.snapshot().selfUpdate, settled, '직전에 확정된 화면이 돌아온다(checking 아님)');
});

test('같은 값이 먼저 재확인되고 취소된 옛 요청이 나중에 끝나도 그 결과는 화면을 덮지 못한다', async () => {
  const a = abortAwareCheck();
  const f = fixture({ selfUpdate: a.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  a.runs[0].resolve({ state: 'ok', latest: '0.3.0', available: true });
  await flush();
  const settled = f.controller.snapshot().selfUpdate;
  void f.controller.checkSelfUpdate();
  await flush();
  f.controller.suspendUpdateCheck();
  f.controller.setUpdateCheckEnabled(true); // 재확인이 먼저
  a.runs[1].resolve({ state: 'ok', latest: '9.9.9', available: true }); // 옛 요청이 나중에 도착
  await flush();
  assert.equal(a.runs.length, 2);
  assert.deepEqual(f.controller.snapshot().selfUpdate, settled);
});

test('수동 확인 중 꺼짐이 확인되면 꺼짐 화면이 유지되고 늦게 끝난 옛 결과가 덮어쓰지 못한다', async () => {
  const a = abortAwareCheck();
  const f = fixture({ selfUpdate: a.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(false);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'disabled');
  void f.controller.checkSelfUpdate();
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'checking');
  f.controller.suspendUpdateCheck();
  f.controller.setUpdateCheckEnabled(false);
  assert.equal(f.controller.snapshot().selfUpdate.state, 'disabled');
  a.runs[0].resolve({ state: 'ok', latest: '0.3.0', available: true });
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.state, 'disabled', '늦은 결과가 꺼짐 화면을 덮지 못한다');
  assert.equal(f.timers.size, 0);
});

test('처음 확인이 진행 중이던 중에 중단·재확인되면 보여 준 것이 없으므로 바로 다시 확인한다', async () => {
  const a = abortAwareCheck();
  const f = fixture({ selfUpdate: a.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(a.runs.length, 1);
  f.controller.suspendUpdateCheck();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(a.runs.length, 2, '결과가 없던 상태이므로 새 요청');
  a.runs[1].resolve({ state: 'ok', latest: '0.3.0', available: true });
  await flush();
  assert.equal(f.controller.snapshot().selfUpdate.latest, '0.3.0');
  assert.ok([...f.timers.values()].some(t => t.delay === 24 * 60 * 60 * 1000), '24시간 예약');
});

test('중단된 동안 정지·재시작해도 같은 값이 확인되면 이전 화면과 24시간 예약이 돌아온다', async () => {
  const a = abortAwareCheck();
  const f = fixture({ selfUpdate: a.selfUpdate });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  a.runs[0].resolve({ state: 'ok', latest: '0.3.0', available: true });
  await flush();
  const settled = f.controller.snapshot().selfUpdate;
  f.controller.suspendUpdateCheck();
  f.controller.stop();
  assert.equal(f.timers.size, 0, '정지가 예약을 지운다');
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.equal(a.runs.length, 1, '새 요청 없음');
  assert.deepEqual(f.controller.snapshot().selfUpdate, settled);
  assert.equal([...f.timers.values()].filter(t => t.delay === 24 * 60 * 60 * 1000).length, 1, '예약이 다시 걸린다');
});

test('취소 신호를 무시하는 옛 요청이 나중에 성공해도 화면을 덮지 못한다', async () => {
  const late = [];
  const f = fixture({ selfUpdate: { current: '0.2.6', check: () => new Promise(resolve => { late.push(resolve); }) } });
  await f.controller.start();
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  late[0]({ state: 'ok', latest: '0.3.0', available: true });
  await flush();
  const settled = f.controller.snapshot().selfUpdate;
  void f.controller.checkSelfUpdate();
  await flush();
  assert.equal(late.length, 2);
  f.controller.suspendUpdateCheck(); // 신호를 무시하는 요청은 계속 달린다
  f.controller.setUpdateCheckEnabled(true);
  await flush();
  assert.deepEqual(f.controller.snapshot().selfUpdate, settled);
  late[1]({ state: 'ok', latest: '9.9.9', available: true }); // 늦은 진짜 성공
  await flush();
  assert.deepEqual(f.controller.snapshot().selfUpdate, settled, '무효화된 요청의 늦은 결과는 쓰지 않는다');
  assert.equal(late.length, 2, '새 요청도 만들지 않는다');
});
