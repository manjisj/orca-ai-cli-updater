import test from 'node:test';
import assert from 'node:assert/strict';
import { runProcess, outcome } from '../runtime/core.mjs';

const runChild = (script, options) => runProcess(process.execPath, ['--input-type=module', '-e', script], options);

test('실제 자식 프로세스의 청크 경계에 걸친 이모지 UTF-8을 보존한다', async () => {
  const result = await runChild(`
    const bytes = Buffer.from([0xf0, 0x9f, 0x8e, 0x89]);
    process.stdout.write(bytes.subarray(0, 2));
    await new Promise(resolve => setTimeout(resolve, 100));
    process.stdout.write(bytes.subarray(2));
  `);
  assert.equal(result.code, 0);
  assert.equal(result.output, '🎉');
  assert.equal(result.bytes, 4);
  assert.equal(result.capped, false);
});

test('표준 출력과 오류 출력은 독립적으로 분할된 UTF-8을 복원한다', async () => {
  const result = await runChild(`
    const stdout = Buffer.from([0xf0, 0x9f, 0x8e, 0x89]);
    const stderr = Buffer.from([0xed, 0x95, 0x9c]);
    process.stdout.write(stdout.subarray(0, 2));
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stderr.write(stderr.subarray(0, 1));
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stdout.write(stdout.subarray(2));
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stderr.write(stderr.subarray(1));
  `);
  assert.equal(result.code, 0);
  assert.equal(result.output, '🎉한');
  assert.equal(result.bytes, 7);
});

test('정상 완료 문구 뒤 오류 출력의 경고가 있어도 성공으로 판정하지 않는다', async () => {
  const result = await runChild(`
    process.stdout.write('Claude Code is up to date (2.1.318)\\n');
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stderr.write('Warning: Configuration mismatch\\n');
  `);
  assert.equal(result.code, 0);
  assert.match(result.output, /Claude Code is up to date/);
  assert.match(result.output, /Warning: Configuration mismatch/);
  assert.equal(outcome('2.1.318', '2.1.318', result, 'claude').status, 'failed');
});

test('출력 종료 시 미완성 UTF-8을 남기거나 조용히 버리지 않는다', async () => {
  const result = await runChild('process.stdout.write(Buffer.from([0xf0, 0x9f]));');
  assert.equal(result.code, 0);
  assert.equal(result.output, '\ufffd');
  assert.equal(result.bytes, 2);
});

test('UTF-8 복원 중에도 두 스트림의 바이트 한도와 실패 판정을 유지한다', async () => {
  const result = await runChild(`
    process.stdout.write('a'.repeat(48));
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stderr.write('b'.repeat(48));
  `, { maxBytes: 64 });
  assert.equal(result.capped, true);
  assert.equal(result.bytes, 96);
  assert.ok(Buffer.byteLength(result.output) <= 64);
  assert.equal(result.output, 'a'.repeat(48));
  assert.equal(outcome('2.1.318', '2.1.318', result, 'claude').status, 'failed');
});
