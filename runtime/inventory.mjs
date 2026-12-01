import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { PROVIDERS, assertPlainPath, atomicJson, childEnvironment, isWithin, readJson, samePath, parseVersion, runProcess, signerOrganization } from './core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const HOME = process.env.USERPROFILE;
export const LOCAL = process.env.LOCALAPPDATA;
export const ROAMING = process.env.APPDATA;
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export async function platform(mode, target) {
  assertPlainPath(path.join(HERE, 'platform.ps1'));
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'platform.ps1'), '-Mode', mode];
  if (target) args.push('-Target', target);
  const result = await runProcess(PS, args, { timeoutMs: 20000, maxBytes: 256 * 1024, cwd: HERE });
  if (result.code !== 0 || result.timedOut || result.capped) throw new Error('Windows 설치·프로세스 정보 검사 실패');
  return JSON.parse(result.output.replace(/^\uFEFF/, ''));
}

export async function validateWindowsPath(target) {
  const info = await platform('ValidatePath', target);
  if (!Array.isArray(info.reparsePaths) || info.reparsePaths.length) throw new Error('상태·로그 경로에 reparse 지점이 있어 보류');
}

export function standardRoots(home = HOME, local = LOCAL, roaming = ROAMING, envPath = process.env.PATH ?? '') {
  return [...new Set([
    ...envPath.split(path.delimiter).filter(Boolean).map(p => p.replace(/^"|"$/g, '')),
    path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.cargo', 'bin'),
    path.join(home, '.opencode', 'bin'), path.join(home, '.cursor', 'bin'),
    path.join(home, 'scoop', 'shims'), path.join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links'),
    path.join(roaming, 'npm'), path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
    path.join(local, 'Programs', 'cursor', 'resources', 'app', 'bin'),
    path.join(home, '.codex', 'packages', 'standalone', 'current', 'bin')
  ].map(p => path.resolve(p)))];
}

export function packageEvidence(provider, roots) {
  if (!provider.npm) return [];
  const found = [];
  for (const root of roots) {
    for (const modules of [path.join(root, 'node_modules'), path.join(root, '..', 'lib', 'node_modules')]) {
      const metadata = path.join(modules, ...provider.npm.split('/'), 'package.json');
      try {
        assertPlainPath(metadata);
        if (!fs.existsSync(metadata) || fs.statSync(metadata).size > 128 * 1024) continue;
        const p = JSON.parse(fs.readFileSync(metadata, 'utf8'));
        if (p.name === provider.npm) found.push({ name: p.name, version: typeof p.version === 'string' && /^[\w.+-]{1,80}$/.test(p.version) ? p.version : null, metadata });
      } catch { /* Unsupported/reparse metadata is never executed. */ }
    }
  }
  return found.filter((p, i, all) => all.findIndex(q => samePath(q.metadata, p.metadata)) === i);
}

export function discover(provider, roots) {
  const candidates = [];
  for (const root of roots) for (const command of provider.commands) for (const ext of ['.exe', '.cmd', '.ps1', '.bat', '']) {
    const file = path.join(root, `${command}${ext}`);
    try { if (fs.statSync(file).isFile()) candidates.push(file); } catch { /* Absent is not installed. */ }
  }
  return candidates.filter((p, i) => candidates.findIndex(q => samePath(q, p)) === i);
}

export function nativeIdentity(id, executable, home = HOME, local = LOCAL) {
  if (id === 'claude') {
    const expected = path.join(home, '.local', 'bin', 'claude.exe');
    if (!samePath(executable, expected)) throw new Error('검토된 Claude 네이티브 설치 경로 아님');
    assertPlainPath(executable);
    return { realPath: fs.realpathSync(executable), allowed: new Map() };
  }
  if (id === 'codex') {
    const base = path.join(home, '.codex', 'packages', 'standalone');
    const current = path.join(base, 'current');
    const appBin = path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin');
    const expected = path.join(appBin, 'codex.exe');
    const currentExe = path.join(current, 'bin', 'codex.exe');
    if (!samePath(executable, expected) && !samePath(executable, currentExe)) throw new Error('검토된 Codex 네이티브 설치 경로 아님');
    assertPlainPath(base);
    const release = fs.realpathSync(current);
    const releaseRoot = path.join(base, 'releases');
    assertPlainPath(release);
    if (!isWithin(release, releaseRoot) || path.dirname(release) !== releaseRoot) throw new Error('Codex current 대상이 검토된 releases 범위 밖');
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?-x86_64-pc-windows-msvc$/.test(path.basename(release))) throw new Error('Codex 배포 디렉터리 형식 미확인');
    const allowed = new Map([[current, release], [appBin, path.join(release, 'bin')]]);
    assertPlainPath(executable, allowed);
    const metadata = path.join(release, 'codex-package.json');
    assertPlainPath(metadata);
    if (fs.statSync(metadata).size > 16384) throw new Error('Codex 설치 메타데이터 크기 초과');
    const p = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    if (p.layoutVersion !== 1 || p.variant !== 'codex' || p.target !== 'x86_64-pc-windows-msvc' || p.entrypoint !== 'bin/codex.exe' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(p.version) || !path.basename(release).startsWith(`${p.version}-`)) throw new Error('Codex 설치 메타데이터 불일치');
    return { realPath: fs.realpathSync(executable), allowed, packageVersion: p.version };
  }
  throw new Error('검토되지 않은 네이티브 어댑터');
}

// A supported npm install is exactly one global package whose launcher shims all sit in the
// npm prefix next to node_modules. Anything else (a second package, a native binary, shims in
// another PATH folder) stays "mixed" and is skipped.
export function npmInstall(provider, candidates, packages) {
  if (process.platform !== 'win32' || !provider.npm || packages.length !== 1 || !candidates.length) return null;
  const { metadata, version: packageVersion } = packages[0];
  if (!packageVersion) return null;
  const packageDir = path.dirname(metadata);
  const levels = provider.npm.split('/').length;
  const modules = path.resolve(packageDir, ...Array(levels).fill('..'));
  if (path.basename(modules).toLowerCase() !== 'node_modules') return null;
  const prefix = path.dirname(modules);
  const names = new Set(provider.commands.flatMap(command => [command, `${command}.cmd`, `${command}.ps1`]));
  if (!candidates.every(file => samePath(path.dirname(file), prefix) && names.has(path.basename(file).toLowerCase()))) return null;
  return { manager: 'npm', packageName: provider.npm, packageDir, prefix, packageVersion, executable: candidates[0] };
}

function readPackageVersion(packageDir, name) {
  const metadata = path.join(packageDir, 'package.json');
  assertPlainPath(metadata);
  if (fs.statSync(metadata).size > 128 * 1024) throw new Error('패키지 메타데이터 크기 초과');
  const p = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  if (p.name !== name || typeof p.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(p.version)) throw new Error('패키지 메타데이터 불일치');
  return p.version;
}

function findNode(roots) {
  for (const root of roots) {
    const file = path.join(root, 'node.exe');
    try { if (fs.statSync(file).isFile()) return file; } catch { /* Keep looking along PATH order. */ }
  }
  throw new Error('Node.js를 찾지 못함');
}

// npm renames the old package folder to a hidden sibling `.<name>-<8 chars>` and tries to delete
// it. A running executable blocks that, so the copy stays behind (up to several GB). A name alone
// cannot prove that a folder belongs to npm, so ownership is established by OBSERVATION: the folder
// list of the package's parent is taken before the npm run, and after a clean exit only directories
// that are NEW and have npm's exact name shape are claimed. A claimed folder is renamed to the
// marker `.acu-back-<name>-<8 chars>` and written to a journal. Only claimed folders are ever
// deleted; anything uncertain is left in place and retried on the next run.
const BACKUP_JOURNAL = 'npm-backups.json';
const BACKUP_MARK = '.acu-back-';

function backupNames(provider) {
  const base = path.basename(provider.packageDir);
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    base,
    parent: path.dirname(provider.packageDir),
    npm: new RegExp(`^\\.${escaped}-[A-Za-z0-9]{8}$`),
    owned: new RegExp(`^\\.acu-back-${escaped}-[a-z0-9]{8}$`)
  };
}

// Direct child directories only; symbolic links and junctions are never listed as directories.
function childDirs(parent) {
  return fs.readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name);
}

function readJournal(root) {
  if (!root) return [];
  try {
    const value = readJson(path.join(root, BACKUP_JOURNAL), null);
    return Array.isArray(value?.entries) ? value.entries.filter(entry => typeof entry === 'string' && path.isAbsolute(entry)) : [];
  } catch { return []; }
}

function writeJournal(root, entries) {
  if (!root) return;
  try { atomicJson(path.join(root, BACKUP_JOURNAL), { schemaVersion: 1, entries: [...new Set(entries)] }); } catch { /* A lost journal only leaves folders in place. */ }
}

// Folder names of the package's parent, taken right before the npm run. null = unknown.
export function snapshotBackupParent(provider) {
  try {
    if (provider.manager !== 'npm' || !provider.packageDir) return null;
    return new Set(childDirs(backupNames(provider).parent));
  } catch { return null; }
}

// After a clean npm exit: claim the directories that appeared during the run and look like npm's backup.
export function claimNpmBackups(provider, before, root, rename = fs.renameSync) {
  const result = { claimed: 0, renamed: 0 };
  try {
    if (!(before instanceof Set) || provider.manager !== 'npm' || !provider.packageDir) return result;
    const { base, parent, npm } = backupNames(provider);
    const added = [];
    for (const name of childDirs(parent)) {
      if (before.has(name) || !npm.test(name)) continue;
      const original = path.join(parent, name);
      if (!isWithin(original, parent) || samePath(original, provider.packageDir)) continue;
      const marked = path.join(parent, `${BACKUP_MARK}${base}-${randomBytes(4).toString('hex')}`);
      try { rename(original, marked); added.push(marked); result.renamed++; }
      catch { added.push(original); /* Keep npm's name; the journal still owns it. */ }
      result.claimed++;
    }
    if (added.length) writeJournal(root, [...readJournal(root), ...added]);
  } catch { /* Claiming never changes the update result. */ }
  return result;
}

// Delete only what this plugin has claimed: journal entries, plus folders that carry our marker.
// Whatever cannot be deleted (in use, protected) stays in the journal and is retried next run.
export function sweepNpmBackups(provider, root, remove = fs.rmSync) {
  const result = { removed: 0, kept: 0 };
  try {
    if (provider.manager !== 'npm' || !provider.packageDir) return result;
    const { parent, npm, owned } = backupNames(provider);
    const journal = readJournal(root);
    const keep = journal.filter(entry => !samePath(path.dirname(entry), parent));
    const targets = new Set(journal.filter(entry => samePath(path.dirname(entry), parent) && (npm.test(path.basename(entry)) || owned.test(path.basename(entry)))));
    try { for (const name of childDirs(parent)) if (owned.test(name)) targets.add(path.join(parent, name)); } catch { /* Parent unreadable: nothing to sweep. */ }
    for (const target of targets) {
      let stat;
      try { stat = fs.lstatSync(target); } catch { continue; }
      if (!stat.isDirectory() || stat.isSymbolicLink() || !isWithin(target, parent) || samePath(target, provider.packageDir)) continue;
      try { remove(target, { recursive: true, force: true }); } catch { /* In use or protected: keep and retry. */ }
      if (fs.existsSync(target)) { result.kept++; keep.push(target); } else result.removed++;
    }
    writeJournal(root, keep);
  } catch { /* Cleanup never changes the update result. */ }
  return result;
}

export async function verifyNpm(provider) {
  try {
    const item = PROVIDERS.find(p => p.id === provider.id);
    const roots = standardRoots();
    const found = npmInstall(item, discover(item, roots), packageEvidence(item, roots));
    if (!found || !samePath(found.packageDir, provider.packageDir)) throw new Error('npm 설치 구성 변경 또는 불일치');
    assertPlainPath(found.packageDir);
    assertPlainPath(found.prefix);
    await validateWindowsPath(found.packageDir);
    const nodeExecutable = findNode(roots);
    const node = await platform('Inspect', nodeExecutable);
    if (!node.signatureValid || !signerOrganization(node.signer, 'OpenJS Foundation') || !Array.isArray(node.reparsePaths) || node.reparsePaths.length) throw new Error('Node.js 서명 또는 경로 불일치');
    const npmCli = path.join(path.dirname(nodeExecutable), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    assertPlainPath(npmCli);
    if (!fs.statSync(npmCli).isFile()) throw new Error('npm 실행 파일 없음');
    const value = readPackageVersion(found.packageDir, item.npm);
    // Reread after the Node.js inspection; do not trust a stale physical target.
    if (readPackageVersion(found.packageDir, item.npm) !== value) throw new Error('검사 중 패키지 변경');
    return { ...provider, ...found, nodeExecutable, npmCli, realPath: found.packageDir, version: value, eligible: true, nativeSelfUpdate: false, reason: '검토된 npm 전역 설치 및 Node.js 서명 확인', signer: 'OpenJS Foundation (Node.js)' };
  } catch {
    return { ...provider, eligible: false, reason: 'npm 전역 설치 경로·패키지 메타데이터·Node.js 서명 검증 실패' };
  }
}

export async function version(provider) {
  const result = await runProcess(provider.executable, ['--version'], { timeoutMs: 15000, maxBytes: 4096, cwd: HERE });
  return result.code === 0 && !result.timedOut && !result.capped ? parseVersion(result.output, provider.id) : null;
}

// The exact process an update runs. Native CLIs update themselves; npm installs run the
// signed Node.js with npm's own entry script against the install's own prefix.
export function updateCommand(provider) {
  if (provider.manager === 'npm') {
    if (provider.eligible !== true || !path.isAbsolute(provider.nodeExecutable ?? '') || !path.isAbsolute(provider.npmCli ?? '') || !path.isAbsolute(provider.prefix ?? '') || !provider.packageName) throw new Error('검증된 npm 설치 필요');
    return { executable: provider.nodeExecutable, timeoutMs: 420000, args: [provider.npmCli, 'install', '-g', '--prefix', provider.prefix, `${provider.packageName}@latest`, '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error'] };
  }
  return { executable: provider.executable, timeoutMs: 180000, args: ['update'] };
}

export function updateEnvironment(provider, source = process.env) {
  const env = childEnvironment(source);
  if (provider.manager === 'npm') {
    if (provider.eligible !== true || !path.isAbsolute(provider.nodeExecutable ?? '')) throw new Error('검증된 npm 설치 필요');
    // Lifecycle scripts may call `node`; give them only the verified Node.js folder.
    env.PATH += `${path.delimiter}${path.dirname(provider.nodeExecutable)}`;
    env.NO_UPDATE_NOTIFIER = '1';
    return env;
  }
  if (provider.id === 'claude') {
    // Native Claude diagnoses its own bin directory in PATH. Keep system tools
    // first and never inherit the parent's PATH or managed account variables.
    if (!env.USERPROFILE || provider.eligible !== true || provider.nativeSelfUpdate !== true) throw new Error('검증된 Claude 네이티브 설치 필요');
    const bin = path.join(env.USERPROFILE, '.local', 'bin');
    if (!samePath(provider.executable, path.join(bin, 'claude.exe'))) throw new Error('검토된 Claude 네이티브 설치 경로 아님');
    assertPlainPath(bin);
    env.PATH += `${path.delimiter}${bin}`;
  }
  return env;
}

export async function verify(provider) {
  return provider.manager === 'npm' ? verifyNpm(provider) : verifyNative(provider);
}

async function verifyNative(provider) {
  try {
    const identity = nativeIdentity(provider.id, provider.executable);
    const signature = await platform('Inspect', provider.executable);
    if (!signature.signatureValid || !PROVIDERS.find(p => p.id === provider.id).signer.test(signature.signer)) throw new Error('공급자 서명 불일치');
    if (!Array.isArray(signature.reparsePaths) || signature.reparsePaths.some(p => ![...identity.allowed.keys()].some(a => samePath(a, p)))) throw new Error('허용되지 않은 Windows reparse 지점');
    const value = await version(provider);
    if (!value || (identity.packageVersion && value !== identity.packageVersion)) throw new Error('버전 또는 메타데이터 불일치');
    // Recheck redirects after the subprocess; do not trust a stale physical target.
    const rechecked = nativeIdentity(provider.id, provider.executable);
    if (!samePath(identity.realPath, rechecked.realPath)) throw new Error('검사 중 설치 경로 변경');
    return { ...provider, realPath: identity.realPath, packageVersion: identity.packageVersion, version: value, eligible: true, nativeSelfUpdate: true, reason: '검토된 사용자 네이티브 설치 및 공급자 서명 확인', signer: provider.id === 'codex' ? 'OpenAI OpCo, LLC' : 'Anthropic, PBC' };
  } catch {
    return { ...provider, eligible: false, reason: '네이티브 설치 경로·junction·메타데이터·공급자 서명·버전 검증 실패' };
  }
}

export async function scan() {
  const roots = standardRoots();
  const providers = [];
  // Only the two user-selected CLIs (native or single npm global install) are inventory/update targets.
  for (const item of PROVIDERS.filter(p => p.id === 'codex' || p.id === 'claude')) {
    const candidates = discover(item, roots);
    const packages = packageEvidence(item, roots);
    let provider = { id: item.id, label: item.label, installed: !!(candidates.length || packages.length), candidates, packages, eligible: false, version: null, reason: '미설치: 새로 설치하지 않음' };
    if (provider.installed) {
      const preferred = item.id === 'codex' ? path.join(LOCAL, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe') : path.join(HOME, '.local', 'bin', 'claude.exe');
      const executable = candidates.find(p => samePath(p, preferred)) ?? candidates[0];
      provider = { ...provider, executable, reason: '검토된 업데이트 어댑터 없음; npm·별칭·앱 번들·다른 설치 방식은 보류' };
      if (['codex', 'claude'].includes(item.id) && executable) {
        let identities = [];
        try { identities = [...new Set(candidates.map(p => fs.realpathSync(p).toLowerCase()))]; } catch { /* Fail closed. */ }
        const npm = npmInstall(item, candidates, packages);
        if (identities.length === 1 && !packages.length) provider = await verify(provider);
        else if (npm) provider = await verify({ ...provider, ...npm });
        else provider.reason = '중복·혼합 또는 불명확한 설치: 단일 네이티브 또는 단일 npm 전역 설치 확인 필요';
      }
    }
    providers.push(provider);
  }
  const runtime = await platform('Runtime');
  const processEvidence = runtime.processes.map(p => {
    const matching = providers.find(item => item.eligible && (samePath(p.path, item.executable) || samePath(p.path, item.realPath)));
    return { ...p, classification: matching ? '검토된 사용자 CLI' : '앱 번들·다른 설치 또는 미확인 경로: 업데이트 제외', providerId: matching?.id ?? null, directOrcaChild: p.parentPid === runtime.orcaPid };
  });
  return { schemaVersion: 1, scannedAt: new Date().toISOString(), roots, providers,
    runtimeEvidence: { orcaPid: runtime.orcaPid, orcaStartedDay: runtime.orcaStartedDay, localDay: runtime.localDay, timezone: runtime.timezone, processes: processEvidence },
    exclusions: ['Orca·Codex·Claude 데스크톱 앱 번들 및 버전 고정 엔진은 업데이트 대상 아님', '인증·설정·대화 파일 읽지 않음', 'WSL·원격·비표준 설치 경로는 자동 탐지 보장 범위 밖'] };
}
