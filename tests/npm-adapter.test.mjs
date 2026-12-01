import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PROVIDERS, busyReason, childEnvironment, executeBatch, locked, npmOutcome, runningInPackage } from '../runtime/core.mjs';
import { claimNpmBackups, finishNpmBackups, npmInstall, snapshotBackupParent, sweepNpmBackups, updateCommand, updateEnvironment } from '../runtime/inventory.mjs';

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

function backupFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cli-updater-backup-'));
  const state = path.join(root, 'state');
  fs.mkdirSync(state);
  const modules = path.join(root, 'prefix', 'node_modules', '@openai');
  const pkgDir = path.join(modules, 'codex');
  const make = (name, dir = modules) => { const target = path.join(dir, name); fs.mkdirSync(path.join(target, 'bin'), { recursive: true }); fs.writeFileSync(path.join(target, 'bin', 'x.txt'), 'x'); return target; };
  make('codex');
  const journalFile = path.join(state, 'npm-backups.json');
  return {
    root, state, modules, pkgDir, make, journalFile, provider: { manager: 'npm', packageDir: pkgDir },
    // What npm does for an update: retire the installed package by RENAMING it, then place a fresh copy.
    retire(name) { fs.renameSync(pkgDir, path.join(modules, name)); make('codex'); },
    entries: () => JSON.parse(fs.readFileSync(journalFile, 'utf8')).entries,
    names: () => fs.readdirSync(modules).sort(),
    marker: () => fs.readdirSync(modules).filter(n => /^\.acu-back-codex-[0-9a-f]{8}$/.test(n)),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

test('백업은 업데이트 직전 패키지 폴더와 같은 식별 번호를 가진 형제 폴더만 이름표를 붙여 장부에 올린다', () => {
  const f = backupFixture();
  try {
    f.make('.codex-abcdef'); f.make('.codex-AbCd1234');
    const before = snapshotBackupParent(f.provider);
    assert.ok(before.packageId && before.parentId);
    f.retire('.codex-Zz9Yy8Xx');   // npm이 옮긴 옛 패키지 폴더: 대상
    f.make('.codex-Foreign8');     // 실행 중 다른 곳에서 생긴 npm 형태 폴더: 식별 번호가 달라 대상 아님
    f.make('notes');
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 1, renamed: 1 });
    assert.equal(f.marker().length, 1);
    assert.ok(!f.names().includes('.codex-Zz9Yy8Xx'));
    for (const kept of ['codex', '.codex-abcdef', '.codex-AbCd1234', '.codex-Foreign8', 'notes']) assert.ok(f.names().includes(kept), kept + ' 보존');
    const [entry] = f.entries();
    assert.equal(f.entries().length, 1);
    assert.equal(entry.path, path.join(f.modules, f.marker()[0]));
    assert.equal(entry.id, before.packageId);
    assert.equal(entry.parentId, before.parentId);
  } finally { f.cleanup(); }
});

test('이전부터 있던 폴더는 이름이 바뀌거나 대소문자만 달라져도 새 폴더로 오인하지 않는다', () => {
  const f = backupFixture();
  try {
    f.make('.codex-AbCd1234');
    const before = snapshotBackupParent(f.provider);
    fs.renameSync(path.join(f.modules, '.codex-AbCd1234'), path.join(f.modules, '.codex-abcd1234'));
    f.make('.codex-Zz9Yy8Xx'); // 새로 생겼지만 패키지 폴더의 식별 번호가 아님
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 0, renamed: 0 });
    assert.equal(f.marker().length, 0);
    assert.ok(!fs.existsSync(f.journalFile), '장부를 만들지 않는다');
  } finally { f.cleanup(); }
});

test('정리는 식별 번호가 맞는 장부 항목만 지우고 기존 폴더와 사용자 폴더는 건드리지 않는다', () => {
  const f = backupFixture();
  try {
    f.make('.codex-abcdef');
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 });
    assert.deepEqual(f.names(), ['.codex-abcdef', 'codex']);
    assert.ok(fs.existsSync(path.join(f.modules, '.codex-abcdef', 'bin', 'x.txt')), '사용자 폴더의 데이터는 그대로');
    assert.ok(fs.existsSync(path.join(f.pkgDir, 'bin', 'x.txt')), '실제 패키지는 그대로');
    assert.deepEqual(f.entries(), []);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 });
  } finally { f.cleanup(); }
});

test('이름 변경이 실패하면 npm 이름 그대로 장부에 두고, 식별 번호를 다시 확인한 뒤 다음 정리에서 지운다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state, () => { throw new Error('EBUSY'); }), { claimed: 1, renamed: 0 });
    assert.deepEqual(f.entries().map(e => e.path), [path.join(f.modules, '.codex-Zz9Yy8Xx')]);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 });
    assert.ok(!f.names().includes('.codex-Zz9Yy8Xx'));
  } finally { f.cleanup(); }
});

test('삭제가 막히면 지우지 않은 채 장부에 남겨 다음 실행에서 다시 시도한다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    assert.deepEqual(sweepNpmBackups(f.provider, f.state, () => { throw new Error('EPERM'); }), { removed: 0, kept: 1, orphans: 0 });
    assert.deepEqual(f.entries(), [entry], '장부 유지');
    assert.ok(fs.existsSync(entry.path));
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 }, '다음 실행에서 삭제');
    assert.ok(!fs.existsSync(entry.path));
  } finally { f.cleanup(); }
});

test('같은 이름 자리에 다른 폴더가 새로 생기면 식별 번호가 달라 지우지 않고 장부에서만 뺀다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    fs.rmSync(entry.path, { recursive: true, force: true });
    fs.mkdirSync(path.join(entry.path, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(entry.path, 'bin', 'precious.txt'), 'mine');
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 1 }, '근거 없는 이름표 모양 폴더는 세기만 한다');
    assert.ok(fs.existsSync(path.join(entry.path, 'bin', 'precious.txt')), '바뀐 폴더의 데이터 보존');
    assert.deepEqual(f.entries(), []);
  } finally { f.cleanup(); }
});

test('위조된 장부 항목과 장부에 없는 이름표 폴더는 절대 지우지 않는다', () => {
  const f = backupFixture();
  try {
    const user = f.make('.codex-abcdef');
    const orphan = f.make('.acu-back-codex-0a1b2c3d');
    const outside = path.join(f.root, 'outside-data');
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'precious.txt'), 'data');
    const forged = id => ({ id, parentId: 'x:1' });
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [
      { path: 'relative', ...forged('1:1') }, { path: '\\rooted', ...forged('1:1') }, { path: path.join(outside, 'precious.txt'), ...forged('1:1') },
      { path: user, ...forged('1:1') }, { path: orphan, ...forged('1:1') }, 'not-an-object', { path: user }
    ] }));
    const result = sweepNpmBackups(f.provider, f.state);
    assert.equal(result.removed, 0);
    assert.ok(fs.existsSync(path.join(outside, 'precious.txt')));
    assert.ok(fs.existsSync(path.join(user, 'bin', 'x.txt')), '식별 번호가 맞지 않는 사용자 폴더 보존');
    assert.ok(fs.existsSync(path.join(orphan, 'bin', 'x.txt')), '위조 항목의 이름표 폴더 보존');
    // 장부에 올바른 항목이 없는 이름표 폴더는 세기만 한다.
    fs.rmSync(f.journalFile);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 1 });
    assert.ok(fs.existsSync(path.join(orphan, 'bin', 'x.txt')));
  } finally { f.cleanup(); }
});

test('상위 폴더가 정션으로 바뀌면 시작하지도 이어가지도 않고 바깥 데이터는 그대로 둔다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    // 상위(@openai) 폴더를 치우고 바깥 폴더를 가리키는 정션으로 대체한다. 바깥에 같은 이름의 폴더와 데이터를 둔다.
    const outside = path.join(f.root, 'outside-scope');
    fs.mkdirSync(outside);
    const lookalike = path.join(outside, path.basename(entry.path));
    fs.mkdirSync(path.join(lookalike, 'bin'), { recursive: true }); fs.writeFileSync(path.join(lookalike, 'bin', 'precious.txt'), 'data');
    fs.renameSync(f.modules, path.join(f.root, 'moved-scope'));
    fs.symlinkSync(outside, f.modules, 'junction');
    assert.equal(snapshotBackupParent(f.provider), null, '정션 상위 폴더는 시작하지 않는다');
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 0, renamed: 0 }, '실행 중 바뀐 상위 폴더는 이어가지 않는다');
    const result = sweepNpmBackups(f.provider, f.state);
    assert.equal(result.removed, 0);
    assert.ok(fs.existsSync(path.join(lookalike, 'bin', 'precious.txt')), '정션 바깥 데이터 보존');
    assert.equal(JSON.parse(fs.readFileSync(f.journalFile, 'utf8')).entries.length, 1, '확인할 수 없는 항목은 장부에 남긴다');
  } finally { f.cleanup(); }
});

test('장부가 깨졌거나 읽을 수 없으면 쓰지도 덮어쓰지도 않고, 없으면 빈 장부로 본다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 }, '장부 없음');
    f.retire('.codex-Zz9Yy8Xx');
    fs.writeFileSync(f.journalFile, '{broken');
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 0, renamed: 0 }, '깨진 장부에는 추가하지 않는다');
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 });
    assert.equal(fs.readFileSync(f.journalFile, 'utf8'), '{broken', '장부 원문 보존');
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: 'oops' }));
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 });
    assert.equal(JSON.parse(fs.readFileSync(f.journalFile, 'utf8')).entries, 'oops');
    assert.ok(f.names().includes('.codex-Zz9Yy8Xx'), '아무것도 지우지 않았다');
  } finally { f.cleanup(); }
});

test('npm 실행이 비정상으로 끝나면 이름표도 정리도 하지 않고, 정상 종료일 때만 둘 다 한다', () => {
  const none = { removed: 0, kept: 0, orphans: 0 };
  for (const abnormal of [{ code: 1 }, { code: 0, timedOut: true }, { code: 0, capped: true }, { code: null, launchError: true }, undefined]) {
    const f = backupFixture();
    try {
      // 이전 실행에서 장부에 올린 폴더가 있다. 실패한 실행 뒤에는 npm이 롤백에 쓸 수 있으니 건드리지 않는다.
      const first = snapshotBackupParent(f.provider);
      f.retire('.codex-Old11111');
      claimNpmBackups(f.provider, first, f.state);
      const [previous] = f.entries();
      const before = snapshotBackupParent(f.provider);
      f.retire('.codex-New22222');
      assert.deepEqual(finishNpmBackups(f.provider, before, f.state, abnormal, none), none);
      assert.ok(fs.existsSync(previous.path), '이전 항목 유지: ' + JSON.stringify(abnormal));
      assert.ok(f.names().includes('.codex-New22222'), '방금 옮겨진 폴더는 그대로');
      assert.equal(f.entries().length, 1);
    } finally { f.cleanup(); }
  }
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    const cleanup = finishNpmBackups(f.provider, before, f.state, { code: 0, timedOut: false, capped: false }, { removed: 1, kept: 0, orphans: 0 });
    assert.deepEqual(cleanup, { removed: 2, kept: 0, orphans: 0 });
    assert.deepEqual(f.names(), ['codex']);
  } finally { f.cleanup(); }
});

test('시작 전 목록은 네이티브·없는 폴더·정션 상위 폴더에서 비어 있다', () => {
  const f = backupFixture();
  try {
    assert.equal(snapshotBackupParent({ packageDir: f.pkgDir }), null, '네이티브는 해당 없음');
    assert.equal(snapshotBackupParent({ manager: 'npm', packageDir: path.join(f.root, 'missing', 'pkg') }), null);
    assert.deepEqual(claimNpmBackups(f.provider, null, f.state), { claimed: 0, renamed: 0 });
    assert.deepEqual(sweepNpmBackups({ packageDir: f.pkgDir }, f.state), { removed: 0, kept: 0, orphans: 0 });
    assert.deepEqual(sweepNpmBackups(f.provider, undefined), { removed: 0, kept: 0, orphans: 0 }, '상태 폴더를 모르면 아무것도 하지 않는다');
  } finally { f.cleanup(); }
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
  assert.match(withRunning.providers[0].reason, /npm 백업 폴더 1개 정리, 1개는 지우지 못해 다음 업데이트 때 다시 시도/);
  // 변경 없음에는 재시작 안내를 붙이지 않는다.
  const same = await executeBatch([base], running, { ...actions({ current: '1.2.3' }), runtime: async () => running, update: async () => command(), version: async () => '1.2.3' });
  assert.equal(same.providers[0].status, 'unchanged');
  assert.equal(same.providers[0].reason.includes('재시작'), false);
});

test('일괄 처리에 넘어가는 잠금 컨텍스트가 상태 폴더 경로를 알려 준다(장부 위치)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cli-updater-lock-'));
  try {
    let seen;
    await locked(root, async context => { seen = context.root; });
    assert.equal(seen, root);
    assert.ok(!fs.existsSync(path.join(root, 'updater.lock')), '정상 종료 뒤 잠금은 풀린다');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('npm이 이전부터 있던 이름 자리에 백업을 옮겨도 식별 번호가 증명이므로 잡는다', () => {
  const f = backupFixture();
  try {
    f.make('.codex-Zz9Yy8Xx'); // 이전 실행이 남긴 폴더(소유 불명)
    const before = snapshotBackupParent(f.provider);
    // npm은 결정적인 백업 이름이 이미 있으면 지우고 그 자리에 옮긴다.
    fs.rmSync(path.join(f.modules, '.codex-Zz9Yy8Xx'), { recursive: true, force: true });
    f.retire('.codex-Zz9Yy8Xx');
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 1, renamed: 1 });
    assert.equal(f.marker().length, 1);
  } finally { f.cleanup(); }
});

test('장부에 기록하지 못하면 폴더를 건드리지 않고, 기록은 이름 변경보다 먼저 한다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    const notADirectory = path.join(f.root, 'state-is-a-file');
    fs.writeFileSync(notADirectory, 'x');
    let renames = 0;
    assert.deepEqual(claimNpmBackups(f.provider, before, notADirectory, () => { renames++; }), { claimed: 0, renamed: 0 });
    assert.equal(renames, 0, '장부를 쓸 수 없으면 이름도 바꾸지 않는다');
    assert.ok(f.names().includes('.codex-Zz9Yy8Xx'));
    // 기록은 이름 변경 전에 이미 끝나 있어야 한다: 이름 변경 시점에 장부에 원래 이름이 들어 있다.
    let atRename;
    claimNpmBackups(f.provider, before, f.state, (from) => { atRename = f.entries().map(e => e.path); throw new Error('EBUSY'); });
    assert.deepEqual(atRename, [path.join(f.modules, '.codex-Zz9Yy8Xx')]);
  } finally { f.cleanup(); }
});

test('이름 변경 뒤 장부 갱신이 끊겨도 식별 번호로 이름표 폴더를 다시 찾아 정리한다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    // 끊긴 상황: 장부에는 npm 이름이 남았고 폴더는 이미 이름표로 바뀌었다.
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [{ path: path.join(f.modules, '.codex-Zz9Yy8Xx'), id: entry.id, parentId: entry.parentId }] }));
    assert.equal(f.marker().length, 1);
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 });
    assert.equal(f.marker().length, 0);
    assert.deepEqual(f.entries(), []);
  } finally { f.cleanup(); }
});

test('장부가 어떤 식으로든 이상하면(null·한 줄만 불량·버전 불일치) 쓰지도 덮어쓰지도 않는다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    const good = { path: path.join(f.modules, '.codex-abcdef'), id: '1:1', parentId: '1:2' };
    for (const text of ['null', 'true', '[]', JSON.stringify({ schemaVersion: 2, entries: [good, { path: 'relative', id: '1:1', parentId: '1:2' }] }),
      JSON.stringify({ schemaVersion: 2, entries: [good, { path: good.path, id: 'x', parentId: '1:2' }] }), JSON.stringify({ schemaVersion: 1, entries: [good] }),
      JSON.stringify({ schemaVersion: 2, entries: [good, null] }), JSON.stringify({ schemaVersion: 2, entries: [good], extra: 1 }).replace('"extra":1', '"entries2":1').replace('schemaVersion":2', 'schemaVersion":"2"')]) {
      fs.writeFileSync(f.journalFile, text);
      assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 0, renamed: 0 }, text.slice(0, 50));
      assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 }, text.slice(0, 50));
      assert.equal(fs.readFileSync(f.journalFile, 'utf8'), text, '장부 원문 보존: ' + text.slice(0, 50));
    }
    assert.ok(f.names().includes('.codex-Zz9Yy8Xx'), '아무것도 옮기거나 지우지 않았다');
  } finally { f.cleanup(); }
});

test('정리는 장부 문자열이 아니라 검증된 상위 폴더와 기본 이름으로 경로를 만들어 쓴다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    // 같은 폴더를 가리키되 상위 경로의 대소문자만 다르게 쓴 장부 문자열
    const alt = entry.path.replace(path.basename(f.modules), path.basename(f.modules).toUpperCase());
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [{ ...entry, path: alt }] }));
    const seen = [];
    sweepNpmBackups(f.provider, f.state, target => { seen.push(target); fs.rmSync(target, { recursive: true, force: true }); });
    assert.deepEqual(seen, [path.join(path.dirname(f.pkgDir), path.basename(entry.path))], '검증된 상위 폴더 기준 경로');
  } finally { f.cleanup(); }
});

// 파일 시스템 오류를 한 번 주입한다(실제 fs 함수를 잠시 바꿨다가 복원).
function injectFsFailure(method, shouldFail) {
  const original = fs[method];
  fs[method] = (...args) => { if (shouldFail(args)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return original(...args); };
  return () => { fs[method] = original; };
}

test('식별 번호 검색이 불완전하면 장부 줄을 버리지 않고 남겨 다음 정리에서 이어 지운다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    // 끊긴 상황: 장부에는 npm 이름이 남았고(원래 자리는 비어 있음) 폴더는 이름표로 바뀌어 있다.
    const stale = { ...entry, path: path.join(f.modules, '.codex-Zz9Yy8Xx') };
    for (const mode of ['listing', 'candidate']) {
      fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [stale] }));
      const restore = mode === 'listing'
        ? injectFsFailure('readdirSync', args => String(args[0]) === f.modules)
        : injectFsFailure('lstatSync', args => String(args[0]).includes('.acu-back-codex-'));
      let result;
      try { result = sweepNpmBackups(f.provider, f.state); } finally { restore(); }
      assert.equal(result.removed, 0, mode);
      assert.equal(result.kept, 1, mode + ': 불완전한 검색은 남긴 것으로 센다');
      assert.equal(result.orphans, 0, mode + ': 처리하지 못한 줄의 폴더를 장부에 없는 폴더로 세지 않는다');
      assert.equal(f.entries().length, 1, mode + ': 장부 줄 유지');
      assert.equal(f.marker().length, 1, mode + ': 이름표 폴더 보존');
    }
    // 오류가 사라지면 같은 장부 줄로 정리가 끝난다.
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 });
    assert.equal(f.marker().length, 0);
    assert.deepEqual(f.entries(), []);
  } finally { f.cleanup(); }
});

test('원래 이름 자리에 다른 폴더가 있어도 식별 번호가 맞는 이름표 폴더를 찾아 지우고 그 폴더는 건드리지 않는다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    const reused = f.make('.codex-Zz9Yy8Xx'); // 원래 npm 이름 자리에 다른 폴더가 새로 생김
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [{ ...entry, path: reused }] }));
    assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 1, kept: 0, orphans: 0 });
    assert.equal(f.marker().length, 0, '이름표 폴더는 식별 번호로 찾아 지움');
    assert.ok(fs.existsSync(path.join(reused, 'bin', 'x.txt')), '그 자리의 다른 폴더는 그대로');
    // 같은 상황에서 목록 조회가 실패하면 줄을 남긴다.
    const before2 = snapshotBackupParent(f.provider);
    f.retire('.codex-Aa1Bb2Cc');
    claimNpmBackups(f.provider, before2, f.state);
    const [second] = f.entries();
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: [{ ...second, path: reused }] }));
    const restore = injectFsFailure('readdirSync', args => String(args[0]) === f.modules);
    try { assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 1, orphans: 0 }); } finally { restore(); }
    assert.equal(f.entries().length, 1);
  } finally { f.cleanup(); }
});

test('장부의 식별 번호가 문자열이 아니면(배열 등) 문서 전체를 거부하고 아무것도 지우지 않는다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    claimNpmBackups(f.provider, before, f.state);
    const [entry] = f.entries();
    for (const bad of [{ path: entry.path, id: ['1:1'], parentId: entry.parentId }, { path: entry.path, id: entry.id, parentId: [entry.parentId] }, { path: entry.path, id: 11, parentId: 12 }, { path: entry.path, id: { toString: () => '1:1' }, parentId: '1:2' }]) {
      const text = JSON.stringify({ schemaVersion: 2, entries: [entry, bad] });
      fs.writeFileSync(f.journalFile, text);
      assert.deepEqual(sweepNpmBackups(f.provider, f.state), { removed: 0, kept: 0, orphans: 0 }, JSON.stringify(bad).slice(0, 40));
      assert.equal(fs.readFileSync(f.journalFile, 'utf8'), text, '장부 원문 보존');
      assert.equal(f.marker().length, 1, '올바른 줄의 폴더도 지우지 않았다');
    }
  } finally { f.cleanup(); }
});

test('장부가 가득 차면 새로 옮기지 않고 폴더를 그대로 두며, 쓴 문서는 항상 다시 읽힌다', () => {
  const f = backupFixture();
  try {
    const before = snapshotBackupParent(f.provider);
    f.retire('.codex-Zz9Yy8Xx');
    const filler = i => ({ path: 'C:/nowhere/.codex-filler' + i, id: '9:' + (i + 1), parentId: '9:0' });
    const rows = Array.from({ length: 1000 }, (_, i) => filler(i));
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: rows }));
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 0, renamed: 0 }, '가득 찬 장부에는 추가하지 않는다');
    assert.ok(f.names().includes('.codex-Zz9Yy8Xx'), '폴더는 건드리지 않았다');
    assert.equal(f.entries().length, 1000);
    // 한 줄 여유가 있으면 정상 동작하고, 쓴 장부는 다음 정리에서 그대로 읽힌다.
    fs.writeFileSync(f.journalFile, JSON.stringify({ schemaVersion: 2, entries: rows.slice(0, 999) }));
    assert.deepEqual(claimNpmBackups(f.provider, before, f.state), { claimed: 1, renamed: 1 });
    assert.equal(f.entries().length, 1000);
    assert.equal(sweepNpmBackups(f.provider, f.state).removed, 1, '1000줄 장부도 정리가 거부되지 않는다');
  } finally { f.cleanup(); }
});
