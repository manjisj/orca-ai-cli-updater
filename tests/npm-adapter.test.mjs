import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PROVIDERS, busyReason, childEnvironment, executeBatch, npmOutcome, runningInPackage } from '../runtime/core.mjs';
import { cleanupNpmTrash, npmInstall, updateCommand, updateEnvironment } from '../runtime/inventory.mjs';

const prefix = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'npm-user', 'AppData', 'Roaming', 'npm');
const nodeExe = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'nodejs', 'node.exe');
const npmCli = path.join(path.dirname(nodeExe), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const codex = PROVIDERS.find(p => p.id === 'codex');
const claude = PROVIDERS.find(p => p.id === 'claude');
const packageDir = provider => path.join(prefix, 'node_modules', ...provider.npm.split('/'));
const evidence = (provider, version = '1.2.3') => [{ name: provider.npm, version, metadata: path.join(packageDir(provider), 'package.json') }];
const shims = command => ['', '.cmd', '.ps1'].map(ext => path.join(prefix, `${command}${ext}`));
const command = (code = 0, extra = {}) => ({ code, timedOut: false, capped: false, launchError: false, output: '', bytes: 0, ...extra });

test('단일 npm 전역 패키지와 같은 prefix의 실행 래퍼만 npm 설치로 인정한다', () => {
  for (const provider of [codex, claude]) {
    const found = npmInstall(provider, shims(provider.commands[0]), evidence(provider));
    assert.equal(found.manager, 'npm');
    assert.equal(found.packageName, provider.npm);
    assert.equal(found.packageDir, packageDir(provider));
    assert.equal(found.prefix, prefix);
    assert.equal(found.packageVersion, '1.2.3');
  }
});

test('혼합·중복·다른 위치·메타데이터 불량은 npm 설치로 인정하지 않는다', () => {
  const ok = shims('codex');
  const other = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'other-bin');
  assert.equal(npmInstall(codex, [...ok, path.join(other, 'codex.cmd')], evidence(codex)), null, '다른 PATH 폴더의 래퍼');
  assert.equal(npmInstall(codex, [...ok, path.join(prefix, 'codex.exe')], evidence(codex)), null, '같은 폴더의 네이티브 exe');
  assert.equal(npmInstall(codex, [...ok, path.join(prefix, 'codex-other.cmd')], evidence(codex)), null, '이름이 다른 파일');
  assert.equal(npmInstall(codex, ok, [...evidence(codex), { name: codex.npm, version: '1.0.0', metadata: path.join(other, 'node_modules', '@openai', 'codex', 'package.json') }]), null, '패키지 둘');
  assert.equal(npmInstall(codex, ok, []), null, '패키지 없음');
  assert.equal(npmInstall(codex, [], evidence(codex)), null, '실행 래퍼 없음');
  assert.equal(npmInstall(codex, ok, evidence(codex, null)), null, '버전 없음');
  assert.equal(npmInstall(codex, ok, [{ name: codex.npm, version: '1.2.3', metadata: path.join(prefix, 'elsewhere', '@openai', 'codex', 'package.json') }]), null, 'node_modules 밖');
  assert.equal(npmInstall({ ...claude, npm: undefined }, shims('claude'), evidence(claude)), null, 'npm 패키지명 없음');
});

test('npm 결과는 종료 코드 0과 읽어 온 패키지 버전으로만 성공 처리한다', () => {
  assert.equal(npmOutcome('1.2.3', '1.2.4', command()).status, 'updated');
  assert.equal(npmOutcome('1.2.3', '1.2.3', command()).status, 'unchanged');
  assert.equal(npmOutcome('1.2.3', '1.2.2', command()).status, 'failed', '버전 하락');
  assert.equal(npmOutcome('1.2.3', '1.2.3+other', command()).status, 'failed', '빌드 식별 변경');
  assert.equal(npmOutcome('1.2.3', null, command()).status, 'failed', '버전 읽기 실패');
  assert.equal(npmOutcome(null, '1.2.3', command()).status, 'failed', '이전 버전 없음');
  assert.equal(npmOutcome('1.2.3', '1.2.4', command(1)).status, 'failed', '종료 코드 1');
  assert.equal(npmOutcome('1.2.3', '1.2.4', command(null, { launchError: true })).status, 'failed', '실행 실패');
  assert.match(npmOutcome('1.2.3', '1.2.4', command(0, { timedOut: true })).reason, /제한 시간/);
  assert.match(npmOutcome('1.2.3', '1.2.4', command(0, { capped: true })).reason, /출력 한도/);
});

test('npm 설치는 CLI가 실행 중이어도 보류하지 않고 패키지 폴더 안의 실행 수만 센다', () => {
  const provider = { id: 'claude', manager: 'npm', packageDir: packageDir(claude), executable: shims('claude')[1] };
  const inside = path.join(packageDir(claude), 'bin', 'claude.exe');
  const desktop = path.join(os.tmpdir(), 'ai-cli-updater-tests', 'WindowsApps', 'Claude.exe');
  // npm은 폴더 이름 변경으로 교체하므로 실행 중이어도 보류 사유가 아니다(실험 확인).
  for (const processes of [[], [{ name: 'claude.exe', path: inside }], [{ name: 'claude.exe', path: null }]]) assert.equal(busyReason(provider, processes), null);
  assert.equal(runningInPackage(provider, [{ name: 'claude.exe', path: inside }, { name: 'Claude.exe', path: inside.toUpperCase() }]), 2, '대소문자 무시');
  assert.equal(runningInPackage(provider, [{ name: 'claude.exe', path: desktop }]), 0, '다른 설치(데스크톱 앱)는 세지 않음');
  assert.equal(runningInPackage(provider, [{ name: 'codex.exe', path: inside }, { name: 'claude.exe', path: null }]), 0, '다른 CLI 이름·경로 없음');
  assert.equal(runningInPackage({ ...provider, manager: undefined }, [{ name: 'claude.exe', path: inside }]), 0, '네이티브는 해당 없음');
  // 네이티브 설치의 실행 중 보류 규칙은 그대로다.
  const native = { id: 'claude', executable: shims('claude')[0], realPath: shims('claude')[0] };
  assert.match(busyReason(native, [{ name: 'claude.exe', path: native.executable }]), /실행 중/);
  assert.match(busyReason(native, [{ name: 'claude.exe', path: null }]), /경로 확인 불가/);
});

test('npm 교체가 남긴 백업 폴더는 정확한 이름만, 지울 수 있는 것만 정리한다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cli-updater-trash-'));
  try {
    const modules = path.join(root, 'node_modules', '@openai');
    const pkgDir = path.join(modules, 'codex');
    const make = name => { fs.mkdirSync(path.join(modules, name, 'bin'), { recursive: true }); fs.writeFileSync(path.join(modules, name, 'bin', 'x.txt'), 'x'); };
    for (const name of ['codex', '.codex-AbCd1234', '.codex-a_b-c9Z0', '.codex', '.codex-short', '.codex-toolongsuffix1234', 'codex-AbCd1234', '.other-AbCd1234']) make(name);
    const result = cleanupNpmTrash({ manager: 'npm', packageDir: pkgDir });
    assert.deepEqual(result, { removed: 2, kept: 0 });
    assert.deepEqual(fs.readdirSync(modules).sort(), ['.codex', '.codex-short', '.codex-toolongsuffix1234', '.other-AbCd1234', 'codex', 'codex-AbCd1234']);
    assert.ok(fs.existsSync(path.join(pkgDir, 'bin', 'x.txt')), '실제 패키지는 그대로');
    assert.deepEqual(cleanupNpmTrash({ manager: 'npm', packageDir: pkgDir }), { removed: 0, kept: 0 });
    assert.deepEqual(cleanupNpmTrash({ packageDir: pkgDir }), { removed: 0, kept: 0 }, '네이티브는 해당 없음');
    assert.deepEqual(cleanupNpmTrash({ manager: 'npm', packageDir: path.join(root, 'missing', 'pkg') }), { removed: 0, kept: 0 }, '폴더 없음은 조용히 무시');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('npm 업데이트 명령은 검증된 Node.js와 npm 진입점을 고정 인수로 실행한다', () => {
  const provider = { id: 'codex', manager: 'npm', eligible: true, nodeExecutable: nodeExe, npmCli, prefix, packageName: codex.npm };
  const run = updateCommand(provider);
  assert.equal(run.executable, nodeExe);
  assert.deepEqual(run.args, [npmCli, 'install', '-g', '--prefix', prefix, '@openai/codex@latest', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error']);
  assert.ok(run.timeoutMs >= 180000);
  assert.deepEqual(updateCommand({ id: 'codex', executable: 'C:\\codex.exe' }), { executable: 'C:\\codex.exe', timeoutMs: 180000, args: ['update'] });
  for (const changed of [{ eligible: false }, { nodeExecutable: 'node.exe' }, { npmCli: 'npm-cli.js' }, { prefix: 'npm' }, { packageName: '' }])
    assert.throws(() => updateCommand({ ...provider, ...changed }), changed.eligible === false ? /검증된 npm/ : /검증된 npm/);
});

test('npm 업데이트 환경은 최소 PATH 뒤에 검증된 Node.js 폴더만 더하고 비밀 변수를 넘기지 않는다', () => {
  const source = {
    USERPROFILE: path.join(os.tmpdir(), 'ai-cli-updater-tests', 'npm-user'), SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    PATH: 'UNTRUSTED_PARENT_PATH', NODE_OPTIONS: '--require=UNTRUSTED', OPENAI_API_KEY: 'SECRET', NPM_TOKEN: 'SECRET', HTTPS_PROXY: 'http://user:pass@proxy'
  };
  const before = structuredClone(source);
  const provider = { id: 'claude', manager: 'npm', eligible: true, nodeExecutable: nodeExe };
  const env = updateEnvironment(provider, source);
  assert.equal(env.PATH, `${childEnvironment(source).PATH}${path.delimiter}${path.dirname(nodeExe)}`);
  assert.equal(env.NO_UPDATE_NOTIFIER, '1');
  for (const name of ['NODE_OPTIONS', 'OPENAI_API_KEY', 'NPM_TOKEN', 'HTTPS_PROXY']) assert.equal(Object.hasOwn(env, name), false);
  assert.equal(env.PATH.includes('UNTRUSTED_PARENT_PATH'), false);
  assert.deepEqual(source, before);
  assert.throws(() => updateEnvironment({ ...provider, eligible: false }, source));
  assert.throws(() => updateEnvironment({ ...provider, nodeExecutable: 'node.exe' }, source));
});

test('일괄 처리는 npm 설치에 npm 판정을 쓰고 실행 중이어도 업데이트하며 재시작·정리 안내를 덧붙인다', async () => {
  const base = { id: 'codex', label: 'OpenAI / Codex', installed: true, eligible: true, manager: 'npm', version: '1.2.3', executable: shims('codex')[1], packageDir: packageDir(codex) };
  const runtime = { elevated: false, processes: [] };
  const calls = [];
  const actions = after => ({
    verify: async provider => ({ ...provider, version: after.current }),
    runtime: async () => runtime,
    update: async provider => { calls.push(provider.manager); after.current = '1.2.4'; return command(); },
    version: async () => after.current,
    quarantine() { throw new Error('격리되면 안 됨'); }
  });
  const ok = await executeBatch([base], runtime, actions({ current: '1.2.3' }));
  assert.equal(ok.providers[0].status, 'updated');
  assert.match(ok.providers[0].reason, /npm/);
  assert.deepEqual(ok.providers[0].command.args, ['npm', 'install', '-g']);
  assert.equal(ok.success, true);
  assert.deepEqual(calls, ['npm']);
  // 실행 중이어도 업데이트하고, 재시작 안내와 백업 폴더 정리 결과를 이유에 덧붙인다.
  const running = { elevated: false, processes: [1, 2, 3].map(() => ({ name: 'codex.exe', path: path.join(packageDir(codex), 'node_modules', 'x', 'codex.exe') })) };
  const withRunning = await executeBatch([base], running, {
    ...actions({ current: '1.2.3' }), runtime: async () => running,
    update: async () => ({ ...command(), cleanup: { removed: 1, kept: 1 } }),
    version: async () => '1.2.4'
  });
  assert.equal(withRunning.providers[0].status, 'updated');
  assert.match(withRunning.providers[0].reason, /실행 중이던 3개 프로세스는 재시작 후 새 버전 사용/);
  assert.match(withRunning.providers[0].reason, /남은 백업 폴더 1개 정리, 1개는 사용 중이라 보류/);
  // 변경 없음에는 재시작 안내를 붙이지 않는다.
  const same = await executeBatch([base], running, { ...actions({ current: '1.2.3' }), runtime: async () => running, update: async () => command(), version: async () => '1.2.3' });
  assert.equal(same.providers[0].status, 'unchanged');
  assert.equal(same.providers[0].reason.includes('재시작'), false);
});
