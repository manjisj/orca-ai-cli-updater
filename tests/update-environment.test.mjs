import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { childEnvironment } from '../runtime/core.mjs';
import { updateEnvironment } from '../runtime/inventory.mjs';

const source = {
  USERPROFILE: path.join(os.tmpdir(), 'ai-cli-updater-tests', 'test-user'),
  SystemRoot: process.env.SystemRoot || 'C:\\Windows',
  PATH: 'UNTRUSTED_PARENT_PATH', CODEX_HOME: 'MANAGED_CODEX_HOME',
  CLAUDE_CONFIG_DIR: 'MANAGED_CLAUDE_CONFIG', ANTHROPIC_API_KEY: 'SECRET',
  OPENAI_API_KEY: 'SECRET', NODE_OPTIONS: '--require=UNTRUSTED'
};
const provider = {
  id: 'claude', eligible: true, nativeSelfUpdate: true,
  executable: path.join(source.USERPROFILE, '.local', 'bin', 'claude.exe')
};

test('검증된 Claude 업데이트에는 자기 설치 폴더만 시스템 PATH 뒤에 추가한다', () => {
  const before = structuredClone(source);
  const minimal = childEnvironment(source);
  const env = updateEnvironment(provider, source);
  const bin = path.dirname(provider.executable);
  assert.equal(env.PATH, `${minimal.PATH}${path.delimiter}${bin}`);
  assert.ok(env.PATH.split(path.delimiter).includes(bin));
  for (const name of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'NODE_OPTIONS'])
    assert.equal(Object.hasOwn(env, name), false);
  assert.equal(env.PATH.includes('UNTRUSTED_PARENT_PATH'), false);
  assert.deepEqual(source, before);
});

test('미검증·래퍼·다른 위치의 Claude에는 PATH 예외를 주지 않는다', () => {
  for (const changed of [
    { eligible: false }, { nativeSelfUpdate: false },
    { executable: path.join(source.USERPROFILE, 'other', 'claude.exe') },
    { executable: path.join(source.USERPROFILE, '.local', 'bin', 'claude.cmd') }
  ]) assert.throws(() => updateEnvironment({ ...provider, ...changed }, source));
  assert.throws(() => updateEnvironment(provider, { SystemRoot: source.SystemRoot }));
});

test('Codex 업데이트와 일반 자식 환경은 기존 최소 PATH를 유지한다', () => {
  assert.deepEqual(updateEnvironment({ id: 'codex' }, source), childEnvironment(source));
  assert.equal(childEnvironment(source).PATH.includes(path.join(source.USERPROFILE, '.local', 'bin')), false);
});
