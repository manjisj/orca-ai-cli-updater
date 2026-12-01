import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { childEnvironment } from '../runtime/core.mjs';
import { applyWindowsFolders, ensureWindowsEnvironment } from './windows-environment.mjs';

const base = path.resolve('Tools/AiCliUpdater/build/mock-profile');
const folders = { USERPROFILE:base, LOCALAPPDATA:path.join(base,'Local'), APPDATA:path.join(base,'Roaming'), SystemRoot:path.resolve('C:/Windows'), TEMP:path.join(base,'Temp') };

test('비어 있는 워커 환경에는 확인된 Windows 폴더만 채운다', async () => {
  const env = {};
  await ensureWindowsEnvironment({ env, query:async()=>({...folders, PATH:'UNTRUSTED', CODEX_HOME:'SECRET', CLAUDE_CONFIG_DIR:'SECRET', OPENAI_API_KEY:'SECRET', NODE_OPTIONS:'UNTRUSTED'}) });
  assert.deepEqual(env,{...folders,...(process.platform === 'win32' ? {OS:'Windows_NT'} : {})});
});

test('잘못된 폴더 응답은 환경 일부를 바꾸기 전에 거부한다', () => {
  for (const changed of [{USERPROFILE:'relative'}, {APPDATA:'bad\npath'}, {SystemRoot:undefined}, {TEMP:'relative'}]) {
    const env = {};
    assert.throws(()=>applyWindowsFolders(env,{...folders,...changed}));
    assert.deepEqual(env,{});
  }
});

test('폴더가 이미 있어도 Windows 식별값을 복원하고 폴더 조회는 생략한다', async () => {
  const env = {...folders};
  await ensureWindowsEnvironment({ env, query:()=>{throw new Error('호출되면 안 됨');} });
  assert.deepEqual(env,{...folders,...(process.platform === 'win32' ? {OS:'Windows_NT'} : {})});
});

test('복원 경로와 빠른 경로의 자식 환경 모두 공식 Codex 설치기의 Windows 조건을 통과한다', {skip:process.platform !== 'win32'}, async () => {
  const guard = 'if ($env:OS -ne "Windows_NT") { exit 1 }; exit 0';
  const check = env => spawnSync(path.join(folders.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',guard],
    {env:childEnvironment(env),shell:false,windowsHide:true,timeout:15000,encoding:'utf8'});
  assert.equal(check({...folders}).status,1);
  for (const env of [{}, {...folders}, {...folders,OS:'untrusted'}]) {
    await ensureWindowsEnvironment({env,query:async()=>({...folders,OS:'untrusted',OPENAI_API_KEY:'SECRET'})});
    assert.equal(env.OS,'Windows_NT');
    assert.equal(childEnvironment(env).OS,'Windows_NT');
    assert.equal(env.OPENAI_API_KEY,undefined);
    const result = check(env);
    assert.equal(result.status,0,result.stderr);
  }
});
