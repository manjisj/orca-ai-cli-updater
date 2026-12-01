import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, assertPlainPath, childEnvironment, isWithin, samePath, parseVersion, runProcess } from './core.mjs';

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

function packageEvidence(provider, roots) {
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

export async function version(provider) {
  const result = await runProcess(provider.executable, ['--version'], { timeoutMs: 15000, maxBytes: 4096, cwd: HERE });
  return result.code === 0 && !result.timedOut && !result.capped ? parseVersion(result.output, provider.id) : null;
}

export function updateEnvironment(provider, source = process.env) {
  const env = childEnvironment(source);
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
  // Only the two user-selected native CLIs are inventory/update targets.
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
        if (identities.length === 1 && !packages.length) provider = await verify(provider);
        else provider.reason = '중복·혼합 또는 불명확한 설치: 단일 네이티브 대상 확인 필요';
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
