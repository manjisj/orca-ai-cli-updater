import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

let view: TestPanel | undefined
afterEach(() => { view?.unmount(); view = undefined })
const empty = (): Snapshot => ({ busy: false, automaticEnabled: true, message: '오늘 검사를 기다립니다.', days: [], nextCheckAt: null })
const done = (): Snapshot => ({ ...empty(), message: '검사가 완료됐습니다.', days: [{ key: 'Korea Standard Time|2026-11-07', localDay: '2026-11-07', timezone: 'Korea Standard Time', status: 'success', mode: 'manual', started: '2026-11-07T00:00:00Z', finished: '2026-11-07T00:00:10Z', providers: [
  { id: 'codex', label: 'Codex', before: '0.166.0', after: '0.167.0', status: 'updated', reason: '버전 상승 확인' },
  { id: 'claude', label: 'Claude Code', before: '2.1.319', after: '2.1.319', status: 'unchanged', reason: '현재 채널 최신 확인' }
] }] })

test('수동 버튼은 명시적인 실행 요청 한 번만 전달하고 워커 완료 결과를 표시한다', async () => {
  let runs = 0, refreshes = 0
  const busy = { ...empty(), busy: true, message: '검사 중입니다.' }
  const host = mockHost({ requests: {
    'updater.snapshot': () => empty(),
    'updater.run': () => { runs++; return { accepted: true, snapshot: busy } },
    'updater.refresh': () => { refreshes++; return done() }
  } })
  view = await mount(panel, { host })
  assert.equal(view.find({ type: 'EmptyState' })?.props.title, '아직 실행 기록이 없습니다')
  await view.press({ text: '지금 실행' })
  assert.equal(runs, 1)
  assert.equal(view.find({ type: 'Button', text: '지금 실행' })?.props.disabled, true)
  await view.post('updater.changed', done())
  assert.ok(view.find({ text: '0.166.0 → 0.167.0' }))
  assert.ok(view.find({ text: 'Claude Code' }))
  assert.equal(view.findAll({ type: 'Card' }).length, 1)
  await view.press({ text: '새로고침' })
  assert.equal(refreshes, 1)
  assert.equal(runs, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('실행 중에는 버튼을 잠그고 두 CLI 외의 과거 대상은 표시하지 않는다', async () => {
  const value = done()
  value.busy = true
  value.days[0].providers.push({ id: 'gemini', label: 'Gemini', before: null, after: null, status: 'skipped', reason: '미설치' })
  const host = mockHost({ requests: { 'updater.snapshot': () => value, 'updater.run': () => { throw new Error('실행되면 안 됨') }, 'updater.refresh': () => value } })
  view = await mount(panel, { host })
  assert.equal(view.find({ type: 'Button', text: '지금 실행' })?.props.disabled, true)
  assert.equal(view.find({ text: 'Gemini' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('연결 실패를 보여주고 새로고침으로 복구하며 자동 재실행하지 않는다', async () => {
  let runs = 0
  const host = mockHost({ requests: {
    'updater.snapshot': () => { throw new Error('PRIVATE-DETAIL') },
    'updater.refresh': () => done(),
    'updater.run': () => { runs++; return { accepted: false, snapshot: empty() } }
  } })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: /결과를 불러오지 못했습니다/ }))
  assert.equal(JSON.stringify(view.tree()).includes('PRIVATE-DETAIL'), false)
  const loading = view.find({ type: 'Button', text: '자동 실행' })
  assert.equal(loading?.props.disabled, true)
  assert.equal(view.find({ type: 'Button', text: '자동 실행 켜짐' }), null)
  assert.equal(view.find({ type: 'Button', text: '자동 실행 꺼짐' }), null)
  await view.press({ text: '새로고침' })
  assert.ok(view.find({ text: '0.166.0 → 0.167.0' }))
  assert.equal(runs, 0)
  assert.equal(view.find({ text: /결과를 불러오지 못했습니다/ }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('실행 요청의 늦은 응답이 워커의 최신 완료 알림을 덮어쓰지 않는다', async () => {
  let release: (answer: { accepted: boolean; snapshot: Snapshot }) => void = () => {}
  let started: () => void = () => {}
  const requested = new Promise<void>(resolve => { started = resolve })
  const host = mockHost({ requests: {
    'updater.snapshot': () => empty(),
    'updater.refresh': () => done(),
    'updater.run': () => new Promise(resolve => { release = resolve; started() })
  } })
  view = await mount(panel, { host })
  const pressing = view.press({ text: '지금 실행' })
  await requested
  const posting = view.post('updater.changed', done())
  release({ accepted: true, snapshot: { ...empty(), busy: true } })
  await Promise.all([pressing, posting])
  assert.ok(view.find({ text: '0.166.0 → 0.167.0' }))
  assert.equal(view.find({ type: 'Button', text: '지금 실행' })?.props.disabled, false)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('요청 중 패널을 닫고 다시 열면 버튼이 복구되고 이전 응답이 새 기록을 덮지 않는다', async () => {
  for (const action of ['새로고침', '지금 실행']) {
    let started: () => void = () => {}
    const requested = new Promise<void>(resolve => { started = resolve })
    let release: () => void = () => {}
    const stale = { ...empty(), busy: true, message: '이전 패널의 늦은 응답' }
    const oldHost = mockHost({ requests: {
      'updater.snapshot': () => empty(),
      'updater.refresh': () => new Promise<Snapshot>(resolve => { release = () => resolve(stale); started() }),
      'updater.run': () => new Promise<{ accepted: boolean; snapshot: Snapshot }>(resolve => { release = () => resolve({ accepted: true, snapshot: stale }); started() })
    } })
    const oldView = await mount(panel, { host: oldHost })
    const pressing = oldView.press({ text: action })
    await requested
    oldView.unmount()

    const currentHost = mockHost({ requests: {
      'updater.snapshot': () => done(),
      'updater.refresh': () => done(),
      'updater.run': () => ({ accepted: true, snapshot: done() })
    } })
    view = await mount(panel, { host: currentHost })
    assert.equal(view.find({ type: 'Button', text: '지금 실행' })?.props.disabled, false)
    assert.equal(view.find({ type: 'Button', text: '새로고침' })?.props.disabled, false)
    release()
    await pressing
    await view.settled()
    assert.ok(view.find({ text: '0.166.0 → 0.167.0' }))
    assert.equal(view.find({ text: '이전 패널의 늦은 응답' }), null)
    assert.equal(view.find({ type: 'Button', text: '지금 실행' })?.props.disabled, false)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
    view.unmount()
    view = undefined
  }
})

test('자동 업데이트 토글은 설정 요청을 한 번 보내고 켜짐·꺼짐 표시를 바꾼다', async () => {
  const calls: unknown[] = []
  const host = mockHost({ requests: {
    'updater.snapshot': () => empty(),
    'updater.refresh': () => empty(),
    'updater.run': () => ({ accepted: false, snapshot: empty() }),
    'updater.configure': (input: { automaticEnabled: boolean }) => { calls.push(input); return { ...empty(), automaticEnabled: input.automaticEnabled } }
  } })
  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Button', text: '자동 실행 켜짐' }))
  await view.press({ text: '자동 실행 켜짐' })
  assert.deepEqual(calls, [{ automaticEnabled: false }])
  assert.ok(view.find({ type: 'Button', text: '자동 실행 꺼짐' }))
  assert.ok(view.find({ text: /자동 업데이트가 꺼져 있습니다/ }))
  await view.press({ text: '자동 실행 꺼짐' })
  assert.deepEqual(calls, [{ automaticEnabled: false }, { automaticEnabled: true }])
  assert.ok(view.find({ type: 'Button', text: '자동 실행 켜짐' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('자동 업데이트 설정 요청이 실패하면 오류를 보이고 표시를 바꾸지 않는다', async () => {
  const host = mockHost({ requests: {
    'updater.snapshot': () => empty(),
    'updater.refresh': () => empty(),
    'updater.run': () => ({ accepted: false, snapshot: empty() }),
    'updater.configure': () => { throw new Error('PRIVATE-DETAIL') }
  } })
  view = await mount(panel, { host })
  await view.press({ text: '자동 실행 켜짐' })
  assert.ok(view.find({ text: /자동 업데이트 설정을 바꾸지 못했습니다/ }))
  assert.equal(JSON.stringify(view.tree()).includes('PRIVATE-DETAIL'), false)
  assert.ok(view.find({ type: 'Button', text: '자동 실행 켜짐' }))
})

const withUpdate = (selfUpdate: NonNullable<Snapshot['selfUpdate']>): Snapshot => ({ ...empty(), selfUpdate })

test('새 버전이 있으면 안내와 확인 버튼을 보이고, 버튼은 확인 요청 한 번만 전달한다', async () => {
  let checks = 0
  const found = withUpdate({ current: '0.2.6', latest: '0.3.0', available: true, checkedAt: 1, state: 'ok' })
  const host = mockHost({ requests: {
    'updater.snapshot': () => found,
    'updater.refresh': () => found,
    'updater.run': () => ({ accepted: false, snapshot: found }),
    'updater.checkUpdate': () => { checks++; return withUpdate({ current: '0.2.6', latest: '0.3.1', available: true, checkedAt: 2, state: 'ok' }) }
  } })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: /플러그인 0\.2\.6 · 새 버전 0\.3\.0/ }))
  const callout = view.find({ type: 'Callout' })
  assert.equal(callout?.props.title, '플러그인 새 버전')
  assert.ok(view.find({ text: /자동으로 설치하지 않습니다/ }))
  await view.press({ text: '업데이트 확인' })
  assert.equal(checks, 1)
  assert.ok(view.find({ text: /새 버전 0\.3\.1/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('최신·실패·꺼짐 상태는 안내 없이 한 줄 상태만 보이고, 지원하지 않는 워커에는 버튼이 없다', async () => {
  const states: Array<[NonNullable<Snapshot['selfUpdate']>, RegExp]> = [
    [{ current: '0.2.6', latest: '0.2.6', available: false, checkedAt: 1, state: 'ok' }, /최신 버전입니다/],
    [{ current: '0.2.6', latest: null, available: false, checkedAt: 1, state: 'failed' }, /새 버전 확인 실패/],
    [{ current: '0.2.6', latest: null, available: false, checkedAt: null, state: 'disabled' }, /새 버전 확인 꺼짐/],
    [{ current: '0.2.6', latest: null, available: false, checkedAt: null, state: 'checking' }, /새 버전 확인 중/]
  ]
  for (const [info, pattern] of states) {
    const host = mockHost({ requests: { 'updater.snapshot': () => withUpdate(info), 'updater.refresh': () => withUpdate(info), 'updater.run': () => ({ accepted: false, snapshot: withUpdate(info) }) } })
    view = await mount(panel, { host })
    assert.ok(view.find({ text: pattern }), String(pattern))
    assert.equal(view.find({ type: 'Callout', title: '플러그인 새 버전' }), null)
    if (info.state === 'checking') assert.equal(view.find({ type: 'Button', text: '업데이트 확인' })?.props.disabled, true)
    view.unmount(); view = undefined
  }
  const host = mockHost({ requests: { 'updater.snapshot': () => empty(), 'updater.refresh': () => empty(), 'updater.run': () => ({ accepted: false, snapshot: empty() }) } })
  view = await mount(panel, { host })
  assert.equal(view.find({ type: 'Button', text: '업데이트 확인' }), null)
  assert.equal(view.find({ text: /플러그인 0\./ }), null)
})

test('새 버전 확인 요청이 실패하면 오류를 보이고 화면을 바꾸지 않는다', async () => {
  const info = withUpdate({ current: '0.2.6', latest: null, available: false, checkedAt: 1, state: 'failed' })
  const host = mockHost({ requests: {
    'updater.snapshot': () => info, 'updater.refresh': () => info, 'updater.run': () => ({ accepted: false, snapshot: info }),
    'updater.checkUpdate': () => { throw new Error('PRIVATE-DETAIL') }
  } })
  view = await mount(panel, { host })
  await view.press({ text: '업데이트 확인' })
  assert.ok(view.find({ text: /새 버전 확인 요청을 전달하지 못했습니다/ }))
  assert.equal(JSON.stringify(view.tree()).includes('PRIVATE-DETAIL'), false)
  assert.ok(view.find({ text: /새 버전 확인 실패/ }))
})

test('저장소보다 새 버전이거나 설정을 읽는 중이면 그에 맞는 문구를 보이고 버튼을 잠근다', async () => {
  const cases: Array<[NonNullable<Snapshot['selfUpdate']>, RegExp, boolean]> = [
    [{ current: '0.3.0', latest: '0.2.6', available: false, checkedAt: 1, state: 'ok' }, /저장소 main\(0\.2\.6\)보다 새 버전입니다/, false],
    [{ current: '0.2.6', latest: null, available: false, checkedAt: null, state: 'unchecked' }, /설정을 읽는 중/, true],
    [{ current: '0.2.6', latest: null, available: false, checkedAt: 1, state: 'failed' }, /네트워크 또는 응답 형식/, false]
  ]
  for (const [info, pattern, locked] of cases) {
    const host = mockHost({ requests: { 'updater.snapshot': () => withUpdate(info), 'updater.refresh': () => withUpdate(info), 'updater.run': () => ({ accepted: false, snapshot: withUpdate(info) }) } })
    view = await mount(panel, { host })
    assert.ok(view.find({ text: pattern }), String(pattern))
    assert.equal(view.find({ type: 'Button', text: '업데이트 확인' })?.props.disabled, locked, String(pattern))
    view.unmount(); view = undefined
  }
})

test('새 버전 안내는 설치 방법에 따라 업데이트 방식이 다르다는 점과 자동 설치를 하지 않는다는 점을 함께 알린다', async () => {
  const found = withUpdate({ current: '0.2.6', latest: '0.3.0', available: true, checkedAt: 1, state: 'ok' })
  const host = mockHost({ requests: { 'updater.snapshot': () => found, 'updater.refresh': () => found, 'updater.run': () => ({ accepted: false, snapshot: found }) } })
  view = await mount(panel, { host })
  for (const part of [/자동으로 설치하지 않습니다/, /저장소 main 기준/, /태그로 설치했다면 최신 태그/, /커밋을 지정했다면 그대로 고정/, /폴더에서 설치했다면 그 폴더를 다시 복사/, /추가 승인 없이 설치/]) assert.ok(view.find({ text: part }), String(part))
})
