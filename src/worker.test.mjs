import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker, deactivate } from './worker.mjs';

const day = { key: 'Korea Standard Time|2026-11-07', localDay: '2026-11-07', timezone: 'Korea Standard Time', status: 'success', finished: '2026-11-07T00:00:01Z', providers: [] };
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const handlers = new Map(), commands = new Map(), posts = [], calls = [], logs = [];
  let automaticEnabled = false, listener, runs = 0, resolveRun;
  const done = new Promise(resolve => { resolveRun = resolve; });
  const adapter = {
    preview: async () => ({ due: false, key: day.key, reason: '오늘 성공한 검사로 일일 실행 충족' }),
    history: async () => [structuredClone(day)],
    run: async ({ manual }) => { assert.equal(manual, true); runs++; return done; }
  };
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn), post: (name, value) => posts.push({ name, value }) },
    commands: { register: (name, fn) => commands.set(name, fn) },
    settings: {
      get: async key => { assert.equal(key, 'automaticEnabled'); return automaticEnabled; },
      set: async (key, value) => { assert.equal(key, 'automaticEnabled'); automaticEnabled = value; listener?.(); },
      onDidChange: fn => { listener = fn; return { dispose() { listener = undefined; } }; }
    },
    host: { call: async (method, params) => { assert.equal(method, 'statusBar.update'); calls.push(params); return { ok: true }; } },
    log: value => logs.push(value)
  };
  return { orca, adapter, handlers, commands, posts, calls, logs, resolveRun, get runs() { return runs; } };
}

test('실제 워커 연결은 시작·결과 조회·새로고침에서 업데이트를 호출하지 않는다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    assert.equal(f.runs, 0);
    assert.equal((await f.handlers.get('updater.snapshot')()).automaticEnabled, false);
    assert.equal((await f.handlers.get('updater.refresh')()).days.length, 1);
    assert.ok(f.commands.has('updater.run'));
    assert.ok(f.posts.some(post => post.name === 'updater.changed'));
    assert.ok(f.calls.length > 0);
    assert.equal(f.runs, 0);
  } finally { deactivate(); }
});

test('수동 버튼 연결은 한 배치만 접수하고 요청 인수로 명령·경로를 바꿀 수 없다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    const first = f.handlers.get('updater.run')({ executable: 'UNTRUSTED', root: 'UNTRUSTED' });
    assert.equal(first.accepted, true);
    assert.equal(f.handlers.get('updater.run')().accepted, false);
    await settle();
    assert.equal(f.runs, 1);
    f.resolveRun({ ran: true, code: 0 });
    await settle();
    assert.equal(f.handlers.get('updater.snapshot')().busy, false);
    assert.equal(f.runs, 1);
  } finally { deactivate(); }
});

test('자동 전환은 자체 설정만 바꾸며 완료한 오늘 배치를 다시 실행하지 않는다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    await assert.rejects(f.handlers.get('updater.configure')({ automaticEnabled: true, root: 'UNTRUSTED' }));
    await f.handlers.get('updater.configure')({ automaticEnabled: true });
    await settle();
    assert.equal(f.handlers.get('updater.snapshot')().automaticEnabled, true);
    assert.ok(f.handlers.get('updater.snapshot')().nextCheckAt);
    assert.equal(f.runs, 0);
    await f.handlers.get('updater.configure')({ automaticEnabled: false });
    assert.equal(f.handlers.get('updater.snapshot')().automaticEnabled, false);
    assert.equal(f.handlers.get('updater.snapshot')().nextCheckAt, null);
  } finally { deactivate(); }
});

test('오래 걸린 이전 켜짐 응답이 최신 꺼짐 설정을 되돌릴 수 없다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    const reads = [];
    f.orca.settings.get = () => new Promise(resolve => reads.push(resolve));
    const enabling = f.handlers.get('updater.configure')({ automaticEnabled: true });
    await settle();
    const disabling = f.handlers.get('updater.configure')({ automaticEnabled: false });
    await settle();
    assert.equal(reads.length, 4);
    reads[3](false); reads[2](false);
    await disabling;
    reads[1](true); reads[0](true);
    await enabling; await settle();
    assert.equal(f.handlers.get('updater.snapshot')().automaticEnabled, false);
    assert.equal(f.handlers.get('updater.snapshot')().nextCheckAt, null);
    assert.equal(f.runs, 0);
  } finally { deactivate(); }
});

test('워커를 종료한 뒤 도착한 켜짐 응답은 자동 실행을 재개하지 않는다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    const reads = [];
    f.orca.settings.get = () => new Promise(resolve => reads.push(resolve));
    const enabling = f.handlers.get('updater.configure')({ automaticEnabled: true });
    await settle();
    deactivate();
    for (const resolve of reads) resolve(true);
    await enabling; await settle();
    assert.equal(f.handlers.get('updater.snapshot')().automaticEnabled, false);
    assert.equal(f.handlers.get('updater.snapshot')().nextCheckAt, null);
    assert.equal(f.runs, 0);
  } finally { deactivate(); }
});

test('기본 폴더를 기다리는 동안 워커가 종료되면 늦은 초기화가 실행기를 되살리지 않는다', async () => {
  const f = fixture();
  let resolveAdapter;
  const activation = createWorker(() => new Promise(resolve => { resolveAdapter = resolve; }))(f.orca);
  deactivate();
  resolveAdapter(f.adapter);
  await activation;
  await settle();
  assert.equal(f.handlers.size,0);
  assert.equal(f.commands.size,0);
  assert.equal(f.calls.length,0);
  assert.equal(f.runs,0);
});

function updateFixture(initial = true) {
  const f = fixture();
  const checks = [];
  let enabled = initial;
  const baseGet = f.orca.settings.get;
  f.orca.settings.get = async key => (key === 'updateCheckEnabled' ? enabled : baseGet(key));
  const selfUpdate = { current: '0.2.6', check: async () => { checks.push(1); return { state: 'ok', latest: '0.3.0', available: true }; } };
  return { f, checks, selfUpdate, setEnabled(value) { enabled = value; } };
}

test('새 버전 확인은 설정이 켜져 있을 때만 시작하고 패널 요청으로 즉시 확인할 수 있다', async () => {
  const u = updateFixture(true);
  try {
    await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    assert.equal(u.checks.length, 1);
    assert.equal(u.f.handlers.get('updater.snapshot')().selfUpdate.available, true);
    assert.ok(u.f.handlers.has('updater.checkUpdate'));
    const answer = await u.f.handlers.get('updater.checkUpdate')({ url: 'UNTRUSTED' });
    assert.equal(u.checks.length, 2);
    assert.equal(answer.selfUpdate.latest, '0.3.0');
  } finally { deactivate(); }
});

test('새 버전 확인 설정이 꺼져 있으면 시작할 때 요청하지 않고, 설정을 바꾸면 따른다', async () => {
  const u = updateFixture(false);
  try {
    await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    assert.equal(u.checks.length, 0);
    assert.equal(u.f.handlers.get('updater.snapshot')().selfUpdate.state, 'disabled');
    u.setEnabled(true);
    await u.f.orca.settings.set('automaticEnabled', false);
    await settle();
    assert.equal(u.checks.length, 1, '설정이 켜지면 확인한다');
    u.setEnabled(false);
    await u.f.orca.settings.set('automaticEnabled', false);
    await settle();
    assert.equal(u.f.handlers.get('updater.snapshot')().selfUpdate.state, 'disabled');
  } finally { deactivate(); }
});

test('자기 업데이트 의존성이 없으면 새 버전 확인 처리기는 있어도 설정을 읽거나 요청하지 않는다', async () => {
  const f = fixture();
  try {
    await createWorker(() => f.adapter)(f.orca);
    await settle();
    assert.equal(f.handlers.get('updater.snapshot')().selfUpdate, undefined);
    const answer = await f.handlers.get('updater.checkUpdate')();
    assert.equal(answer.selfUpdate, undefined);
  } finally { deactivate(); }
});

test('설정 읽기가 실패하거나 이상한 값이면 새 버전 확인을 열지 않고, 수동 요청도 설정을 읽기 전에는 무시한다', async () => {
  for (const mode of ['reject', 'string', 'null', 'object']) {
    const u = updateFixture(true);
    try {
      u.f.orca.settings.get = async key => {
        if (key !== 'updateCheckEnabled') return false;
        if (mode === 'reject') throw new Error('settings unavailable');
        return mode === 'string' ? 'false' : mode === 'null' ? null : {};
      };
      await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
      await settle();
      assert.equal(u.checks.length, 0, mode + ': 자동 요청 없음');
      const early = await u.f.handlers.get('updater.checkUpdate')();
      assert.equal(u.checks.length, 0, mode + ': 수동 요청도 무시');
      assert.equal(early.selfUpdate.state, 'unchecked');
    } finally { deactivate(); }
  }
});

test('설정이 아직 해결되지 않은 동안의 수동 요청은 무시되고, 해결된 값이 꺼짐이면 자동 요청이 없다', async () => {
  const u = updateFixture(false);
  let resolveRead;
  u.f.orca.settings.get = key => (key === 'updateCheckEnabled' ? new Promise(resolve => { resolveRead = resolve; }) : Promise.resolve(false));
  try {
    const started = createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    const early = await u.f.handlers.get('updater.checkUpdate')();
    assert.equal(u.checks.length, 0, '읽기 대기 중 수동 요청 무시');
    assert.equal(early.selfUpdate.state, 'unchecked');
    resolveRead(false);
    await started; await settle();
    assert.equal(u.checks.length, 0, '꺼짐으로 해결되면 요청 없음');
    assert.equal(u.f.handlers.get('updater.snapshot')().selfUpdate.state, 'disabled');
  } finally { deactivate(); }
});

test('같은 설정값이 다시 저장돼도 새 버전 확인을 반복하지 않는다', async () => {
  const u = updateFixture(true);
  try {
    await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    assert.equal(u.checks.length, 1);
    for (let i = 0; i < 3; i++) { await u.f.orca.settings.set('automaticEnabled', false); await settle(); }
    assert.equal(u.checks.length, 1, '관련 없는 설정 이벤트에는 다시 확인하지 않는다');
  } finally { deactivate(); }
});

test('설정이 바뀐 뒤 다시 읽기가 실패하면 이전 허용을 쓰지 않고, 다시 읽히면 이어간다', async () => {
  const u = updateFixture(true);
  let failRead = false;
  const baseGet = u.f.orca.settings.get;
  u.f.orca.settings.get = async key => { if (key === 'updateCheckEnabled' && failRead) throw new Error('read failed'); return baseGet(key); };
  try {
    await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    assert.equal(u.checks.length, 1);
    failRead = true;
    u.setEnabled(false); // 실제 값은 꺼짐으로 바뀌었지만 읽지 못한다
    await u.f.orca.settings.set('automaticEnabled', false);
    await settle();
    const stopped = await u.f.handlers.get('updater.checkUpdate')();
    assert.equal(u.checks.length, 1, '읽기 실패 뒤에는 수동 요청도 이전 허용을 쓰지 못한다');
    assert.equal(stopped.selfUpdate.state, 'unchecked');
    failRead = false;
    await u.f.orca.settings.set('automaticEnabled', false);
    await settle();
    assert.equal(u.f.handlers.get('updater.snapshot')().selfUpdate.state, 'disabled', '다시 읽은 꺼짐 값이 적용된다');
    assert.equal(u.checks.length, 1);
  } finally { deactivate(); }
});

test('설정을 다시 읽어 같은 값이 확인되면 화면을 되살리고 새 요청을 만들지 않는다', async () => {
  const u = updateFixture(true);
  try {
    await createWorker(() => u.f.adapter, () => u.selfUpdate)(u.f.orca);
    await settle();
    const before = u.f.handlers.get('updater.snapshot')().selfUpdate;
    for (let i = 0; i < 3; i++) { await u.f.orca.settings.set('automaticEnabled', false); await settle(); }
    assert.equal(u.checks.length, 1);
    assert.deepEqual(u.f.handlers.get('updater.snapshot')().selfUpdate, before);
  } finally { deactivate(); }
});
