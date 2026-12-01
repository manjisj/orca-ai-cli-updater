import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { backgroundOptions, readDailyReport } from '../runtime/background-run.mjs';

test('모델 없는 실행기는 명시적인 모드와 절대 상태 경로만 받는다', () => {
  const local = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'local');
  const root = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'specific');
  assert.deepEqual(backgroundOptions(['--daily', '--state-dir', root], local), { mode: '--daily', root });
  for (const args of [[], ['--manual', '--daily'], ['--state-dir', 'relative', '--daily'], ['--automation-id', 'abc'], ['--daily', '--unknown']])
    assert.throws(() => backgroundOptions(args, local));
});

test('실행 이력의 로그 참조가 다른 사용자 파일을 읽게 할 수 없다', () => {
  const build = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'test-runs');
  fs.mkdirSync(build, { recursive: true });
  const root = fs.mkdtempSync(path.join(build, 'history-'));
  fs.mkdirSync(path.join(root, 'logs'));
  const file = path.join(root, 'logs', 'result.json');
  fs.writeFileSync(file, JSON.stringify({ success: true }));
  assert.equal(readDailyReport(root, file).success, true);
  for (const wrong of [path.join(root, 'state.json'), path.join(root, 'logs-other', 'result.json'), path.join(root, 'logs', 'nested', 'result.json'), path.join(root, 'logs', 'result.txt'), '../private.json'])
    assert.throws(() => readDailyReport(root, wrong));
});
