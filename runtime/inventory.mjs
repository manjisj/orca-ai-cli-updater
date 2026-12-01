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
// it. A running executable blocks that, so the copy stays behind (up to several GB). A name proves
// nothing, so ownership is proven by FILE IDENTITY: right before the npm run the identity (volume
// serial + file index) of the installed package folder and of its parent is recorded. npm retires
// the old package by renaming it, and a rename keeps the identity, so the retired folder is the
// sibling that carries the recorded package identity. After a CLEAN exit that sibling is renamed
// to `.acu-back-<name>-<8 hex>` and journaled with its identity. Only journaled folders whose
// identity, parent identity and name shape still match are deleted; whatever cannot be verified
// is left in place (and counted), never guessed.
const BACKUP_JOURNAL = 'npm-backups.json';
const BACKUP_MARK = '.acu-back-';
const MAX_JOURNAL_ENTRIES = 1000;

function backupNames(provider) {
  const base = path.basename(provider.packageDir);
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    base,
    parent: path.dirname(provider.packageDir),
    npm: new RegExp(`^\\.${escaped}-[A-Za-z0-9]{8}$`),
    owned: new RegExp(`^\\.acu-back-${escaped}-[0-9a-f]{8}$`)
  };
}

// Volume serial + file index of a directory, read without following links. null for anything else.
function directoryIdentity(target) {
  try {
    const stat = fs.lstatSync(target, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n) return null;
    return `${stat.dev}:${stat.ino}`;
  } catch { return null; }
}

// Every ancestor must be a plain directory: a junction or symlink anywhere on the way could send a
// rename or a recursive delete outside the npm tree.
function plainChain(dir) {
  try {
    const resolved = path.resolve(dir);
    const { root } = path.parse(resolved);
    let current = root;
    for (const part of ['', ...resolved.slice(root.length).split(path.sep).filter(Boolean)]) {
      if (part) current = path.join(current, part);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    }
    return true;
  } catch { return false; }
}

// Direct child directories only; symbolic links and junctions are never listed as directories.
function childDirs(parent) {
  return fs.readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name);
}

// ok:false = the journal exists but cannot be trusted (unreadable, oversized, or malformed in ANY
// way, including a valid-JSON document of the wrong shape or one bad row): it is then neither used
// nor overwritten, so no retry evidence is lost. A missing file is an empty journal.
function readJournal(root) {
  const invalid = { ok: false, entries: [] };
  if (!root) return invalid;
  let text;
  try {
    const file = path.join(root, BACKUP_JOURNAL);
    assertPlainPath(file);
    if (fs.statSync(file).size > 1024 * 1024) return invalid;
    text = fs.readFileSync(file, 'utf8');
  } catch (error) { return error?.code === 'ENOENT' ? { ok: true, entries: [] } : invalid; }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || value.schemaVersion !== 2 || !Array.isArray(value.entries) || value.entries.length > MAX_JOURNAL_ENTRIES) return invalid;
    const identity = /^\d{1,20}:\d{1,20}$/;
    for (const entry of value.entries) {
      if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || entry.path.length > 520 || !/^[A-Za-z]:[\\/]/.test(entry.path) || typeof entry.id !== 'string' || typeof entry.parentId !== 'string' || !identity.test(entry.id) || !identity.test(entry.parentId)) return invalid;
    }
    return { ok: true, entries: value.entries.map(entry => ({ path: entry.path, id: entry.id, parentId: entry.parentId })) };
  } catch { return invalid; }
}

function writeJournal(root, entries) {
  if (entries.length > MAX_JOURNAL_ENTRIES) return false; // never write a document the reader would refuse
  try { atomicJson(path.join(root, BACKUP_JOURNAL), { schemaVersion: 2, entries }); return true; } catch { return false; }
}

// 'missing' | 'error' | { id } (id is null for anything that is not a plain directory), no links followed.
function readEntry(target) {
  try {
    const stat = fs.lstatSync(target, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n) return { id: null };
    return { id: `${stat.dev}:${stat.ino}` };
  } catch (error) { return error?.code === 'ENOENT' ? 'missing' : 'error'; }
}

// Taken right before the npm run. null = unknown: nothing is claimed afterwards.
export function snapshotBackupParent(provider) {
  try {
    if (provider.manager !== 'npm' || !provider.packageDir) return null;
    const { parent } = backupNames(provider);
    if (!plainChain(parent) || !plainChain(provider.packageDir)) return null;
    const parentId = directoryIdentity(parent), packageId = directoryIdentity(provider.packageDir);
    if (!parentId || !packageId) return null;
    return { parent, parentId, packageId };
  } catch { return null; }
}

// After a CLEAN npm exit: claim the sibling that carries the identity of the pre-run package folder.
// The identity is the proof, so a reused name changes nothing. The claim is journaled BEFORE the
// rename; if it cannot be recorded the folder is left untouched.
export function claimNpmBackups(provider, before, root, rename = fs.renameSync) {
  const result = { claimed: 0, renamed: 0 };
  try {
    if (!before?.packageId || provider.manager !== 'npm' || !provider.packageDir || !root) return result;
    const { base, parent, npm } = backupNames(provider);
    if (!samePath(parent, before.parent) || !plainChain(parent) || directoryIdentity(parent) !== before.parentId) return result;
    const journal = readJournal(root);
    if (!journal.ok) return result;
    const entries = [...journal.entries];
    for (const name of childDirs(parent)) {
      if (!npm.test(name)) continue;
      if (entries.length >= MAX_JOURNAL_ENTRIES) break; // the journal is full: leave the folder untouched
      const original = path.join(parent, name);
      if (!isWithin(original, parent) || samePath(original, provider.packageDir)) continue;
      if (directoryIdentity(original) !== before.packageId) continue; // not the folder npm retired
      const entry = { path: original, id: before.packageId, parentId: before.parentId };
      if (!writeJournal(root, [...entries, entry])) continue; // cannot record it: leave it alone
      entries.push(entry);
      result.claimed++;
      const marked = path.join(parent, `${BACKUP_MARK}${base}-${randomBytes(4).toString('hex')}`);
      try { rename(original, marked); entry.path = marked; result.renamed++; writeJournal(root, entries); }
      catch { /* Keep npm's name; a later sweep still finds it by the journaled path or its identity. */ }
    }
  } catch { /* Claiming never changes the update result. */ }
  return result;
}

// Looks for a marker-named folder that carries `id`: 'match', definitive 'none', or 'incomplete'
// when a listing or a lookup failed (then nothing may be concluded).
function findOwnedByIdentity(parent, owned, id) {
  let names;
  try { names = childDirs(parent); } catch { return { state: 'incomplete' }; }
  let incomplete = false;
  for (const name of names) {
    if (!owned.test(name)) continue;
    const found = readEntry(path.join(parent, name));
    if (found === 'error') { incomplete = true; continue; }
    if (found !== 'missing' && found.id === id) return { state: 'match', name };
  }
  return { state: incomplete ? 'incomplete' : 'none' };
}

// Delete only journaled folders whose identity, parent and name shape still match. Paths are built
// from the verified parent and a single basename, never taken from the journal string. A folder that
// was renamed after the journal was written is found again by its identity. Anything else is left
// alone: a missing one is forgotten, a replaced one is not ours, an unreadable one is retried.
// The journal is a plain file the same account can write: these checks guard against accidents
// (stale entries, replaced folders, look-alike names), not against someone who forges an entry.
export function sweepNpmBackups(provider, root, remove = fs.rmSync) {
  const result = { removed: 0, kept: 0, orphans: 0 };
  try {
    if (provider.manager !== 'npm' || !provider.packageDir || !root) return result;
    const journal = readJournal(root);
    if (!journal.ok) return result;
    const { parent, npm, owned } = backupNames(provider);
    const parentOk = plainChain(parent);
    const parentId = parentOk ? directoryIdentity(parent) : null;
    const keep = [], known = new Set();
    let unresolved = false; // some row could not be settled this time (unverified way, unreadable, incomplete search)
    for (const entry of journal.entries) {
      if (!samePath(path.dirname(entry.path), parent)) { keep.push(entry); continue; } // another provider's folder
      const name = path.basename(entry.path);
      if (!npm.test(name) && !owned.test(name)) continue; // a shape this plugin never writes: forget it
      if (!parentId || parentId !== entry.parentId) { keep.push(entry); result.kept++; unresolved = true; known.add(name.toLowerCase()); continue; } // way to it unverified: do not even look
      let target = path.join(parent, name);
      let found = readEntry(target);
      if (found === 'error') { keep.push(entry); result.kept++; unresolved = true; known.add(name.toLowerCase()); continue; } // unreadable for now: retry later
      if (found === 'missing' || found.id !== entry.id) {
        // Gone, or something else sits there now. Renamed after the journal was written (an
        // interrupted claim)? Find it again by identity. An incomplete search proves nothing: the
        // entry is kept and retried, never forgotten.
        const search = findOwnedByIdentity(parent, owned, entry.id);
        if (search.state === 'incomplete') { keep.push(entry); result.kept++; unresolved = true; known.add(name.toLowerCase()); continue; }
        if (search.state === 'none') continue; // gone, or replaced by something that is not ours
        target = path.join(parent, search.name);
        found = readEntry(target);
        known.add(search.name.toLowerCase());
        if (found === 'error') { keep.push(entry); result.kept++; unresolved = true; continue; }
        if (found === 'missing' || found.id !== entry.id) continue;
      } else known.add(name.toLowerCase());
      if (samePath(target, provider.packageDir)) { keep.push(entry); result.kept++; continue; }
      try { remove(target, { recursive: true, force: true }); } catch { /* In use or protected: retry later. */ }
      if (readEntry(target) === 'missing') result.removed++;
      else { keep.push({ ...entry, path: target }); result.kept++; }
    }
    if (journal.entries.length) writeJournal(root, keep);
    // Marker-shaped folders without journal evidence are never deleted, only counted, and only
    // when every row was settled: while evidence is unresolved a folder may still belong to a row.
    if (!unresolved) try { for (const name of childDirs(parent)) if (owned.test(name) && !known.has(name.toLowerCase())) result.orphans++; } catch { /* Parent unreadable. */ }
  } catch { /* Cleanup never changes the update result. */ }
  return result;
}

// Everything that follows an npm run. Backups are claimed and swept only after a CLEAN exit: after a
// failure, a timeout or a launch error npm may still need its retired folder to roll back.
export function finishNpmBackups(provider, before, root, result, sweptBefore) {
  const clean = result?.code === 0 && !result.timedOut && !result.capped && !result.launchError;
  if (!clean) return { removed: sweptBefore.removed, kept: sweptBefore.kept, orphans: sweptBefore.orphans };
  claimNpmBackups(provider, before, root);
  const after = sweepNpmBackups(provider, root);
  return { removed: sweptBefore.removed + after.removed, kept: after.kept, orphans: after.orphans };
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
