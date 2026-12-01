import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SELF_UPDATE, checkSelfUpdate, createSelfUpdate, isNewer, parseRemoteVersion } from './self-update.mjs';

const manifest = (extra = {}) => JSON.stringify({ id: 'ai-cli-updater', version: '0.3.0', ...extra });
const textResponse = (body, init = {}) => {
  const bytes = new TextEncoder().encode(body);
  return {
    ok: true, headers: { get: name => (name === 'content-length' ? String(bytes.length) : null) },
    body: { getReader() { let finished = false; return { read: async () => (finished ? { done: true } : (finished = true, { done: false, value: bytes })), cancel: async () => {} }; } },
    ...init
  };
};
const streamResponse = chunks => ({
  ok: true, headers: { get: () => null },
  body: { getReader() { let i = 0, cancelled = false; return { read: async () => (i < chunks.length && !cancelled ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => { cancelled = true; } }; } }
});

test('원격 매니페스트는 id와 엄격한 x.y.z 버전이 맞을 때만 버전으로 인정한다', () => {
  assert.equal(parseRemoteVersion(manifest()), '0.3.0');
  assert.equal(parseRemoteVersion(manifest({ version: '12.0.345' })), '12.0.345');
  for (const bad of [
    manifest({ id: 'other' }), manifest({ id: undefined }), manifest({ version: '0.3' }), manifest({ version: '0.3.0-beta' }),
    manifest({ version: '1.2.3; rm -rf' }), manifest({ version: 5 }), manifest({ version: '00000.1.1' }), manifest({ version: '01.002.0' }), manifest({ version: '1.02.3' }), manifest({ version: '0.0.00' }), '{broken', '[]', 'null', '', 'x'.repeat(70000)
  ]) assert.equal(parseRemoteVersion(bad), null, String(bad).slice(0, 40));
  assert.equal(parseRemoteVersion(undefined), null);
});

test('새 버전 비교는 숫자로 하며 같거나 낮은 버전은 새 버전이 아니다', () => {
  assert.equal(isNewer('0.2.7', '0.2.6'), true);
  assert.equal(isNewer('0.10.0', '0.9.9'), true, '문자열이 아니라 숫자 비교');
  assert.equal(isNewer('1.0.0', '0.99.99'), true);
  assert.equal(isNewer('0.2.6', '0.2.6'), false);
  assert.equal(isNewer('0.2.5', '0.2.6'), false);
  assert.equal(isNewer('bad', '0.2.6'), false);
  assert.equal(isNewer('0.2.7', 'bad'), false);
});

test('확인 요청은 고정 주소로 단순 GET만 보내며 리디렉션·자격 증명·본문이 없다', async () => {
  const calls = [];
  const result = await checkSelfUpdate({ current: '0.2.6', fetchImpl: async (url, options) => { calls.push({ url, options }); return textResponse(manifest()); } });
  assert.deepEqual(result, { state: 'ok', latest: '0.3.0', available: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, SELF_UPDATE.url);
  assert.match(calls[0].url, /^https:\/\/raw\.githubusercontent\.com\/manjisj\/orca-ai-cli-updater\/main\/orca-plugin\.json$/);
  const { options } = calls[0];
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.method, undefined, 'GET');
  assert.equal(options.body, undefined);
  assert.deepEqual(Object.keys(options.headers), ['accept'], '식별 정보 헤더 없음');
  assert.ok(options.signal instanceof AbortSignal);
});

test('같거나 낮은 원격 버전은 업데이트 없음으로 보고한다', async () => {
  assert.deepEqual(await checkSelfUpdate({ current: '0.3.0', fetchImpl: async () => textResponse(manifest()) }), { state: 'ok', latest: '0.3.0', available: false });
  assert.deepEqual(await checkSelfUpdate({ current: '0.4.0', fetchImpl: async () => textResponse(manifest()) }), { state: 'ok', latest: '0.3.0', available: false });
});

test('네트워크 오류·HTTP 오류·리디렉션·잘못된 응답은 모두 조용히 실패로 처리한다', async () => {
  const failed = { state: 'failed', latest: null, available: false };
  const cases = {
    '네트워크 오류': async () => { throw new TypeError('fetch failed'); },
    'HTTP 404': async () => textResponse('', { ok: false, status: 404 }),
    '리디렉션 거부': async () => { throw new TypeError('redirect mode is set to error'); },
    '다른 플러그인': async () => textResponse(manifest({ id: 'evil' })),
    '버전 형식 오류': async () => textResponse(manifest({ version: '1.2' })),
    '깨진 JSON': async () => textResponse('<html>'),
    '선언 크기 초과': async () => textResponse(manifest(), { headers: { get: name => (name === 'content-length' ? '999999' : null) } }),
    '본문 크기 초과(텍스트)': async () => textResponse('x'.repeat(70000)),
    '본문 크기 초과(스트림)': async () => streamResponse([new Uint8Array(40000), new Uint8Array(40000)]),
    '응답 없음': async () => undefined
  };
  for (const [name, fetchImpl] of Object.entries(cases)) assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl }), failed, name);
  assert.deepEqual(await checkSelfUpdate({ current: 'bad', fetchImpl: async () => textResponse(manifest()) }), failed, '현재 버전이 이상하면 요청하지 않는다');
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: 'not a function' }), failed, 'fetch가 함수가 아니면 요청하지 않는다');
});

test('스트림 본문은 한도 안에서 끝까지 읽고 한도를 넘으면 취소한다', async () => {
  const body = new TextEncoder().encode(manifest({ version: '0.3.1' }));
  const half = Math.floor(body.length / 2);
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: async () => streamResponse([body.slice(0, half), body.slice(half)]) }), { state: 'ok', latest: '0.3.1', available: true });
});

test('응답이 없으면 제한 시간 뒤 실패로 끝난다', async () => {
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => { if (signal.aborted) return reject(signal.reason); signal.addEventListener('abort', () => reject(signal.reason)); });
  const started = Date.now();
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl, timeoutMs: 20 }), { state: 'failed', latest: null, available: false });
  assert.ok(Date.now() - started < 2000);
});

test('운영 팩토리는 설치된 매니페스트의 id와 버전을 읽고 이상하면 기능을 끈다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cli-updater-self-'));
  try {
    const write = (name, value) => { const file = path.join(dir, name); fs.writeFileSync(file, value); return pathToFileURL(file); };
    const good = createSelfUpdate({ manifestUrl: write('good.json', JSON.stringify({ id: 'ai-cli-updater', version: '0.2.6' })), fetchImpl: async () => textResponse(manifest()) });
    assert.equal(good.current, '0.2.6');
    assert.deepEqual(await good.check(), { state: 'ok', latest: '0.3.0', available: true });
    assert.equal(createSelfUpdate({ manifestUrl: write('other.json', JSON.stringify({ id: 'x', version: '0.2.6' })) }), null);
    assert.equal(createSelfUpdate({ manifestUrl: write('nover.json', JSON.stringify({ id: 'ai-cli-updater' })) }), null);
    assert.equal(createSelfUpdate({ manifestUrl: write('broken.json', '{') }), null);
    assert.equal(createSelfUpdate({ manifestUrl: pathToFileURL(path.join(dir, 'missing.json')) }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('길이를 알 수 없고 스트림도 아닌 응답 본문은 한도를 확인할 수 없어 받지 않는다', async () => {
  const failed = { state: 'failed', latest: null, available: false };
  let read = false;
  const unbounded = { ok: true, headers: { get: () => null }, text: async () => { read = true; return manifest(); } };
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: async () => unbounded }), failed);
  assert.equal(read, false, '본문을 읽지 않는다');
  for (const declared of ['0', 'abc', '-5', '65537']) {
    const bad = { ok: true, headers: { get: name => (name === 'content-length' ? declared : null) }, text: async () => manifest() };
    assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: async () => bad }), failed, declared);
  }
});

test('호출자가 넘긴 취소 신호가 요청을 끊고 결과를 실패로 만든다', async () => {
  const controller = new AbortController();
  let seen;
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => { seen = signal; signal.addEventListener('abort', () => reject(signal.reason)); });
  const pending = checkSelfUpdate({ current: '0.2.6', fetchImpl, signal: controller.signal, timeoutMs: 60000 });
  controller.abort();
  assert.deepEqual(await pending, { state: 'failed', latest: null, available: false });
  assert.equal(seen.aborted, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cli-updater-self-'));
  try {
    const file = path.join(dir, 'm.json'); fs.writeFileSync(file, JSON.stringify({ id: 'ai-cli-updater', version: '0.2.6' }));
    let received;
    const made = createSelfUpdate({ manifestUrl: pathToFileURL(file), fetchImpl: async (url, options) => { received = options.signal; return textResponse(manifest()); } });
    const external = new AbortController();
    await made.check({ signal: external.signal });
    assert.ok(received instanceof AbortSignal);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('스트림이 없는 응답은 본문을 읽지 않고 거부하며, 글자 수 대신 바이트 한도를 적용한다', async () => {
  const failed = { state: 'failed', latest: null, available: false };
  let materialised = false;
  const nonStream = { ok: true, headers: { get: name => (name === 'content-length' ? '1' : null) }, text: async () => { materialised = true; return 'x'.repeat(65537); } };
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: async () => nonStream }), failed);
  assert.equal(materialised, false, '스트림이 없으면 text()를 부르지 않는다');
  const wide = '{"id":"ai-cli-updater","version":"0.3.0","pad":"' + '가'.repeat(30000) + '"}'; // 글자 수는 한도 아래, 바이트는 한도 위
  assert.ok(wide.length < 65536 && Buffer.byteLength(wide) > 65536);
  assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl: async () => textResponse(wide, { headers: { get: () => null } }) }), failed);
});

test('AbortSignal.any가 없는 실행 환경에서도 호출자의 취소와 시간 제한이 요청을 끊는다', async () => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
  try {
    const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => { if (signal.aborted) return reject(signal.reason); signal.addEventListener('abort', () => reject(signal.reason)); });
    const external = new AbortController();
    const pending = checkSelfUpdate({ current: '0.2.6', fetchImpl, signal: external.signal, timeoutMs: 60000 });
    external.abort();
    assert.deepEqual(await pending, { state: 'failed', latest: null, available: false });
    const started = Date.now();
    assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl, signal: new AbortController().signal, timeoutMs: 20 }), { state: 'failed', latest: null, available: false });
    assert.ok(Date.now() - started < 2000, '시간 제한도 동작');
    const already = new AbortController(); already.abort();
    assert.deepEqual(await checkSelfUpdate({ current: '0.2.6', fetchImpl, signal: already.signal, timeoutMs: 60000 }), { state: 'failed', latest: null, available: false });
  } finally { if (original) Object.defineProperty(AbortSignal, 'any', original); else delete AbortSignal.any; }
});
