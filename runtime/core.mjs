import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export function signerOrganization(subject, organization) {
  if (typeof subject !== 'string' || subject.length > 8192) return false;
  // Split real RDNs only. Quoted/escaped commas inside CN or OU are not boundaries.
  const parts = []; let part = '', quoted = false, escaped = false;
  for (const c of subject) {
    if (escaped) { part += c; escaped = false; continue; }
    if (c === '\\') { part += c; escaped = true; continue; }
    if (c === '"') quoted = !quoted;
    if (c === ',' && !quoted) { parts.push(part.trim()); part = ''; } else part += c;
  }
  if (quoted || escaped) return false;
  parts.push(part.trim());
  const orgs = parts.filter(p => /^O=/.test(p));
  return orgs.length === 1 && (orgs[0] === `O="${organization}"` || orgs[0] === `O=${organization.replaceAll(',', '\\,')}`);
}

export const PROVIDERS = [
  { id: 'codex', label: 'OpenAI / Codex', commands: ['codex'], npm: '@openai/codex', signer: { test: s => signerOrganization(s, 'OpenAI OpCo, LLC') } },
  { id: 'claude', label: 'Anthropic / Claude Code', commands: ['claude'], npm: '@anthropic-ai/claude-code', signer: { test: s => signerOrganization(s, 'Anthropic, PBC') } },
  { id: 'gemini', label: 'Google / Gemini CLI', commands: ['gemini'], npm: '@google/gemini-cli' },
  { id: 'opencode', label: 'OpenCode', commands: ['opencode'], npm: 'opencode-ai' },
  { id: 'grok', label: 'Grok CLI', commands: ['grok'] },
  { id: 'cursor', label: 'Cursor CLI', commands: ['cursor-agent', 'agent', 'cursor'] },
  { id: 'amp', label: 'Amp', commands: ['amp'], npm: '@sourcegraph/amp' },
  { id: 'qwen', label: 'Qwen Code', commands: ['qwen'], npm: '@qwen-code/qwen-code' },
  { id: 'aider', label: 'Aider', commands: ['aider'] },
  { id: 'kimi', label: 'Kimi CLI', commands: ['kimi'] },
  { id: 'droid', label: 'Factory / Droid', commands: ['droid'] },
  { id: 'copilot', label: 'GitHub / Copilot CLI', commands: ['copilot'], npm: '@github/copilot' },
  { id: 'kiro', label: 'Kiro CLI', commands: ['kiro', 'kiro-cli'] }
];

export function isWithin(target, root) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export function samePath(a, b) {
  return !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

// Permit only explicitly verified vendor junctions, never arbitrary symlinks.
export function assertPlainPath(target, allowed = new Map()) {
  let current = path.resolve(target);
  while (true) {
    if (fs.existsSync(current)) {
      const s = fs.lstatSync(current);
      if (s.isSymbolicLink()) {
        const expected = [...allowed].find(([p]) => samePath(p, current))?.[1];
        if (!expected || !samePath(fs.realpathSync(current), expected)) throw new Error('허용되지 않은 reparse 경로');
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export function readJson(file, fallback) {
  assertPlainPath(file);
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('상태 파일 크기 초과');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export function atomicJson(file, value) {
  assertPlainPath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  try { fs.renameSync(temp, file); }
  catch (e) { fs.unlinkSync(temp); throw e; }
}

export async function locked(root, fn) {
  assertPlainPath(root);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'updater.lock');
  assertPlainPath(file);
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); }
  catch (e) { if (e.code === 'EEXIST') throw new Error('다른 실행 또는 미복구 잠금이 있어 건너뜀'); throw e; }
  const owner = { pid: process.pid, started: new Date().toISOString() };
  fs.writeFileSync(fd, JSON.stringify(owner));
  fs.closeSync(fd);
  let retain = false;
  const context = { root, quarantine() { retain = true; }, recordChild(pid) {
    owner.childPid = pid;
    try {
      // Keep child ownership in the lock itself as well as the diagnostic file.
      fs.writeFileSync(file, JSON.stringify(owner));
      atomicJson(path.join(root, 'child.json'), { pid, started: new Date().toISOString() });
    } catch (e) { retain = true; throw e; }
  } };
  try { return await fn(context); }
  finally {
    if (!retain) {
      assertPlainPath(file);
      fs.unlinkSync(file);
      const childFile = path.join(root, 'child.json');
      assertPlainPath(childFile);
      if (fs.existsSync(childFile)) fs.unlinkSync(childFile);
    }
  }
}

export function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

export function recoverLock(root) {
  assertPlainPath(root);
  const file = path.join(root, 'updater.lock');
  const owner = readJson(file, null);
  if (!owner) return '복구할 잠금 없음';
  const child = readJson(path.join(root, 'child.json'), null);
  if (processExists(owner.pid) || (owner.childPid && processExists(owner.childPid)) || (child && processExists(child.pid))) throw new Error('이전 실행 또는 자식 프로세스가 살아 있거나 확인 불가');
  fs.unlinkSync(file);
  if (child) fs.unlinkSync(path.join(root, 'child.json'));
  return '종료된 실행의 잠금 해제 완료; 실제 공급자 상태는 다음 실행에서 재검사';
}

export function childEnvironment(source = process.env) {
  const names = ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS'];
  const env = {};
  for (const name of names) {
    const actual = Object.keys(source).find(k => k.toLowerCase() === name.toLowerCase());
    if (actual) env[name] = source[actual];
  }
  const windows = env.SystemRoot || 'C:\\Windows';
  env.PATH = [path.join(windows, 'System32'), windows, path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0'), 'C:\\Program Files\\Git\\cmd', 'C:\\Program Files\\Git\\bin'].join(path.delimiter);
  env.ComSpec = path.join(windows, 'System32', 'cmd.exe');
  env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
  return env;
}

export function runProcess(executable, args, { timeoutMs = 15000, maxBytes = 65536, cwd, onSpawn, env = childEnvironment() } = {}) {
  if (!path.isAbsolute(executable) || !Array.isArray(args) || args.some(a => typeof a !== 'string')) throw new Error('고정 절대 경로와 인수 배열 필요');
  return new Promise(resolve => {
    let output = '', bytes = 0, timedOut = false, capped = false, launchError = false;
    const stdoutDecoder = new StringDecoder('utf8'), stderrDecoder = new StringDecoder('utf8');
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let recordFailed = false;
    if (child.pid && onSpawn) { try { onSpawn(child.pid); } catch { recordFailed = true; } }
    const stop = () => {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { env, shell: false, windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const hardTimer = setTimeout(() => { timedOut = true; finish(null); }, timeoutMs + 5000);
    let finished = false;
    const finish = code => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearTimeout(hardTimer);
      output += stdoutDecoder.end() + stderrDecoder.end();
      resolve({ code, timedOut, capped, launchError, output, bytes });
    };
    const collect = (chunk, decoder) => {
      if (finished) return;
      bytes += chunk.length;
      if (bytes <= maxBytes) output += decoder.write(chunk);
      else if (!capped) { capped = true; stop(); }
    };
    child.stdout.on('data', chunk => collect(chunk, stdoutDecoder));
    child.stderr.on('data', chunk => collect(chunk, stderrDecoder));
    child.on('error', () => { launchError = true; finish(null); });
    child.on('close', finish);
    if (recordFailed) { timedOut = true; launchError = true; stop(); }
  });
}

export function parseVersion(output, id) {
  const text = output.trim();
  const patterns = {
    codex: /^codex-cli\s+(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/,
    claude: /^(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\s+\(Claude Code\)$/
  };
  return patterns[id]?.exec(text)?.[1] ?? null;
}

const STATE_ERROR = '상태 파일 형식 불일치; 원본 보존 후 수동 확인 필요';
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,19) === v.slice(0,19);
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
const validKey = v => typeof v === 'string' && /^[^|\r\n]{1,100}\|\d{4}-\d{2}-\d{2}$/.test(v) && date(v.split('|')[1]);
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const fields = (v, names) => object(v) && Object.keys(v).every(k => names.includes(k));
export const emptyState = () => ({ schemaVersion: 2, days: {}, attempts: {} });

export function validateState(state) {
  const fail = () => { throw new Error(STATE_ERROR); };
  if (!fields(state, ['schemaVersion','days','attempts']) || state.schemaVersion !== 2 || !object(state.days) || !object(state.attempts)) fail();
  const tokens = new Set(), runs = new Set(); let reservedCount = 0;
  for (const [key, d] of Object.entries(state.days)) {
    if (!validKey(key) || !fields(d, ['claims','leases','attempts']) || !Number.isInteger(d.claims) || d.claims < 0 || d.claims > 3 || !Array.isArray(d.leases) || d.claims !== d.leases.length || !Array.isArray(d.attempts) || new Set(d.attempts).size !== d.attempts.length) fail();
    for (const [i,l] of d.leases.entries()) {
      if (!fields(l, ['token','number','reserved','expires','status','attemptId']) || !uuid(l.token) || tokens.has(l.token) || l.number !== i+1 || !iso(l.reserved) || !iso(l.expires) || Date.parse(l.expires)-Date.parse(l.reserved) !== 1800000 || !['reserved','superseded','consumed'].includes(l.status)) fail();
      tokens.add(l.token);
      if (l.status === 'reserved' && ++reservedCount > 1) fail();
      if (i && Date.parse(l.reserved) < Date.parse(d.leases[i-1].expires)) fail();
      if ((l.status === 'reserved' && (i !== d.leases.length-1 || l.attemptId !== undefined)) || (l.status === 'superseded' && l.attemptId !== undefined)) fail();
      if (l.status === 'consumed' && (!Array.isArray(state.attempts[l.attemptId]?.leaseTokens) || !state.attempts[l.attemptId].leaseTokens.includes(l.token) || !Array.isArray(state.attempts[l.attemptId].keys) || !state.attempts[l.attemptId].keys.includes(key) || Date.parse(state.attempts[l.attemptId].started) < Date.parse(l.reserved))) fail();
    }
    for (const id of d.attempts) if (typeof id !== 'string' || !Array.isArray(state.attempts[id]?.keys) || !state.attempts[id].keys.includes(key)) fail();
  }
  for (const [id,a] of Object.entries(state.attempts)) {
    if (!uuid(id) || !fields(a, ['mode','runId','started','finished','success','lastReport','keys','leaseTokens','automaticCoverage']) || !['manual','scheduled'].includes(a.mode) || !iso(a.started) || typeof a.automaticCoverage !== 'boolean' || !Array.isArray(a.keys) || !a.keys.length || new Set(a.keys).size !== a.keys.length || !Array.isArray(a.leaseTokens) || new Set(a.leaseTokens).size !== a.leaseTokens.length || (a.runId !== undefined && (typeof a.runId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(a.runId)))) fail();
    if (a.finished !== undefined && (!iso(a.finished) || Date.parse(a.finished) < Date.parse(a.started) || typeof a.success !== 'boolean' || typeof a.lastReport !== 'string' || !a.lastReport || a.lastReport.length > 4096)) fail();
    if (a.finished === undefined && (a.success !== undefined || a.lastReport !== undefined)) fail();
    if (a.runId !== undefined) { if (runs.has(a.runId)) fail(); runs.add(a.runId); }
    if (a.automaticCoverage !== (a.mode === 'scheduled' || a.leaseTokens.length > 0) || (a.mode === 'scheduled' && a.leaseTokens.length !== 1)) fail();
    for (const key of a.keys) if (!validKey(key) || !state.days[key]?.attempts.includes(id)) fail();
    for (const token of a.leaseTokens) if (![...Object.values(state.days)].some(d => d.leases.some(l => l.token === token && l.status === 'consumed' && l.attemptId === id))) fail();
  }
  return state;
}

export function dayKey(clock) {
  if (!date(clock.localDay) || typeof clock.timezone !== 'string' || !/^[^|\r\n]{1,100}$/.test(clock.timezone) || !Number.isInteger(clock.localHour) || clock.localHour < 0 || clock.localHour > 23 || !iso(clock.now) || (clock.orcaStartedDay != null && !date(clock.orcaStartedDay))) throw new Error('Windows 로컬 시각 확인 실패');
  return `${clock.timezone}|${clock.localDay}`;
}
const ensureDay = (s,k) => s.days[k] ??= { claims: 0, leases: [], attempts: [] };

export function scheduleDecision(state, clock) {
  validateState(state);
  const key = dayKey(clock), day = state.days[key];
  const attempts = (day?.attempts ?? []).map(id => state.attempts[id]);
  if (!clock.orcaStartedDay) return { due: false, reason: 'Orca 앱 실행 시점 미확인', key };
  if (attempts.some(a => a.success === true)) return { due: false, reason: '오늘 성공한 검사로 일일 실행 충족', key };
  if (attempts.some(a => a.automaticCoverage && a.finished)) return { due: false, reason: '오늘 예약 배치 종료; 실패·보류 재시도는 수동 실행 또는 다음 날', key };
  if (Object.values(state.attempts).some(a => !a.finished)) return { due: false, reason: '실행 시작 후 미완료; 잠금 복구와 수동 확인 필요', key };
  // Unconsumed previous-day leases also fence launches until they expire.
  if (Object.values(state.days).some(d => d.leases.some(l => l.status === 'reserved' && Date.parse(l.expires) > Date.parse(clock.now)))) return { due: false, reason: '예약 실행 시작 대기 중', key };
  if ((day?.claims ?? 0) >= 3) return { due: false, reason: '예약 시작 복구 3회 소진; 수동 실행 필요', key };
  if (clock.orcaStartedDay !== clock.localDay && clock.localHour < 8) return { due: false, reason: '계속 실행 중인 Orca: 로컬 08시 대기', key };
  return { due: true, reason: clock.orcaStartedDay === clock.localDay ? '오늘 첫 Orca 실행' : '계속 실행 중인 Orca: 로컬 08시 이후', key };
}

export function reserve(state, clock) {
  const decision = scheduleDecision(state, clock);
  if (decision.due) {
    for (const d of Object.values(state.days)) for (const l of d.leases) if (l.status === 'reserved') l.status = 'superseded';
    const day = ensureDay(state, decision.key);
    const token = randomUUID();
    day.leases.push({ token, number: ++day.claims, reserved: clock.now, expires: new Date(Date.parse(clock.now)+1800000).toISOString(), status: 'reserved' });
    decision.token = token;
  }
  return decision;
}

export function startAttempt(state, clock, invocation = { mode: 'manual' }) {
  validateState(state);
  const key = dayKey(clock), mode = invocation.mode;
  if (!['manual','scheduled'].includes(mode)) throw new Error('자동화 실행 식별 근거 없음');
  if (invocation.runId && Object.values(state.attempts).some(a => a.runId === invocation.runId)) return { skip: true, reason: '이미 처리한 동일 자동화 실행: 중복 업데이트 안 함' };
  const leases = [];
  for (const [k,d] of Object.entries(state.days)) for (const l of d.leases) {
    if (l.status === 'reserved' && (mode === 'manual' || l.token === invocation.token)) leases.push({ key: k, lease: l });
  }
  if (mode === 'scheduled' && (!uuid(invocation.token) || leases.length !== 1)) return { skip: true, reason: '소비·교체되었거나 식별되지 않은 예약: 중복 업데이트 안 함' };
  const id = randomUUID();
  const keys = [...new Set([key, ...leases.map(l => l.key)])];
  const a = { mode, started: clock.now, keys, leaseTokens: leases.map(l => l.lease.token), automaticCoverage: mode === 'scheduled' || leases.length > 0 };
  if (invocation.runId) a.runId = invocation.runId;
  state.attempts[id] = a;
  for (const k of keys) ensureDay(state,k).attempts.push(id);
  for (const {lease} of leases) { lease.status = 'consumed'; lease.attemptId = id; }
  return { state, id, day: a, claimed: leases.length > 0 };
}

export function finishAttempt(attempt, report, finishClock) {
  const a = attempt.day;
  if (!iso(report.finished) || Date.parse(report.finished) < Date.parse(a.started) || typeof report.success !== 'boolean' || typeof report.logPath !== 'string' || !report.logPath) throw new Error(STATE_ERROR);
  if (finishClock) {
    const k = dayKey(finishClock);
    if (!a.keys.includes(k)) { a.keys.push(k); ensureDay(attempt.state,k).attempts.push(attempt.id); }
  }
  a.finished = report.finished;
  a.success = report.success;
  a.lastReport = report.logPath;
  validateState(attempt.state);
}

// Counts this provider's running processes that live inside its npm package folder.
export function runningInPackage(provider, processes) {
  if (provider.manager !== 'npm' || !provider.packageDir) return 0;
  let count = 0;
  for (const p of processes) {
    if (p.name?.toLowerCase() !== `${provider.id}.exe` || !p.path) continue;
    let real = p.path;
    try { real = fs.realpathSync(p.path); } catch { /* Conservative lexical comparison follows. */ }
    if (isWithin(real, provider.packageDir) || isWithin(p.path, provider.packageDir)) count++;
  }
  return count;
}

export function busyReason(provider, processes) {
  // npm swaps the package folder by renaming it, which Windows allows for a running
  // executable; the old copy keeps running and only its backup cannot be deleted (checked
  // 2026-12-01 with npm 10.9.3 on a temporary prefix). So a running npm CLI is not a reason to
  // skip. Sessions already open keep the old version until they are restarted.
  if (provider.manager === 'npm') return null;
  for (const p of processes) {
    if (p.name?.toLowerCase() !== `${provider.id}.exe`) continue;
    if (!p.path) return '동일 이름 프로세스 경로 확인 불가: 사용 중으로 보류';
    let real = p.path;
    try { real = fs.realpathSync(p.path); } catch { /* Conservative lexical comparison follows. */ }
    if (samePath(real, provider.realPath) || samePath(p.path, provider.executable)) {
      // Only verified native vendor self-updaters own replacement/refusal. They
      // must not be replaced with package-manager commands or force flags.
      if (provider.nativeSelfUpdate === true) continue;
      return '동일 CLI 프로세스 실행 중: 대화 상태가 불명확하여 보류';
    }
  }
  return null;
}

export function compareSemver(before, after) {
  const parse = v => {
    const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(v ?? '');
    if (!m || m.slice(1,4).some(n => !Number.isSafeInteger(Number(n)))) return null;
    const pre = m[4]?.split('.') ?? [];
    if (pre.some(n => /^\d+$/.test(n) && (n.length > 1 && n[0] === '0' || !Number.isSafeInteger(Number(n))))) return null;
    return { nums: m.slice(1,4).map(Number), pre };
  };
  const a = parse(before), b = parse(after);
  if (!a || !b) return null;
  for (let i=0;i<3;i++) if (a.nums[i] !== b.nums[i]) return Math.sign(b.nums[i]-a.nums[i]);
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? 1 : -1;
  for (let i=0;i<Math.max(a.pre.length,b.pre.length);i++) {
    const x=a.pre[i], y=b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? 1 : -1;
    const nx=/^\d+$/.test(x), ny=/^\d+$/.test(y);
    if (nx && ny) return Math.sign(Number(y)-Number(x));
    if (nx !== ny) return nx ? 1 : -1;
    return y > x ? 1 : -1;
  }
  return 0;
}

// Positive whole-transcript grammar from official installer/native definitions.
// Definition-derived fixtures are not a captured post-fix native execution.
export function nativeResult(id, output, before, after) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > 65536) return null;
  const text = output.replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (compareSemver(after, after) === null) return null;
  const grammar = {
    // Keep previously supported single-sentence forms.
    codex: { unchanged: `Codex CLI ${after} installed successfully.`, updated: `Codex CLI ${after} installed successfully.` },
    // Anthropic's setup reference explicitly documents these native command results.
    claude: { unchanged: `Claude Code is up to date (${after})`, updated: `Successfully updated from ${before} to version ${after}` }
  };
  // Literal vendor-specific sentences only; additional error/refusal/staging text fails closed.
  const g = grammar[id];
  if (!g) return null;
  if (before === after && g.unchanged === text) return 'unchanged';
  if (before !== after && g.updated === text) return 'updated';
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const status = before === after ? 'unchanged' : 'updated';
  if (id === 'claude') {
    // Claude Code 2.1.326+ ends progress lines with U+2026 instead of three dots;
    // accept either spelling at line end only. All other grammar stays literal.
    for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace(/…$/, '...');
    // Installed native update branch: all progress versions must agree with probes.
    if (lines.shift() !== `Current version: ${before}`) return null;
    const channel = /^Checking for updates to (latest|stable|slow) version\.\.\.$/.exec(lines.shift() ?? '')?.[1];
    if (!channel) return null;
    // A newer installed version may already exceed its selected channel target.
    // This informational native line is distinct from policy/signature refusal.
    const older = /^@(latest|stable|rc) is at (\S+) \(older than (\S+)\)\.\.\.$/.exec(lines[0] ?? '');
    if (older) {
      const expectedChannel = channel === 'slow' ? 'rc' : channel;
      if (status !== 'unchanged' || older[1] !== expectedChannel || older[3] !== before || compareSemver(before, older[2]) !== -1) return null;
      lines.shift();
    }
    if (status === 'updated' && lines[0] === `Updating to ${after}...`) lines.shift();
    return lines.length === 1 && lines[0] === g[status] ? status : null;
  }
  if (id === 'codex') {
    // Exact native PowerShell command constants; npm/brew/other commands excluded.
    const wrapped = /^Updating Codex via `powershell(?:\.exe)? -ExecutionPolicy Bypass -c '\$env:CODEX_NON_INTERACTIVE=1; irm https:\/\/chatgpt\.com\/codex\/install\.ps1 \| iex'`\.\.\.$/.test(lines[0] ?? '');
    if (wrapped) lines.shift();
    if (lines.shift() !== (status === 'updated' ? `==> Updating Codex CLI from ${before} to ${after}` : '==> Updating Codex CLI')) return null;
    if (lines.shift() !== '==> Detected platform: Windows (x64)' || lines.shift() !== `==> Resolved version: ${after}`) return null;
    if (lines[0] === '==> Downloading Codex CLI') lines.shift();
    const pathLine = lines.shift() ?? '';
    if (![
      '==> PATH updated for future PowerShell sessions.',
      '==> PATH is already configured for future PowerShell sessions.'
    ].includes(pathLine) && !/^==> [A-Za-z]:\\[^\x00-\x1f<>"|?*]+\\Programs\\OpenAI\\Codex\\bin is already (?:first on|on) PATH\.$/.test(pathLine)) return null;
    if (lines.shift() !== '==> Current PowerShell session: codex' || lines.shift() !== '==> Future PowerShell windows: open a new PowerShell window and run: codex') return null;
    if (lines.shift() !== g[status]) return null;
    // The native binary includes this exact emoji; retain the earlier literal too.
    if (wrapped && !['Update ran successfully! Please restart Codex.', '🎉 Update ran successfully! Please restart Codex.'].includes(lines.shift())) return null;
    return lines.length === 0 ? status : null;
  }
  return null;
}

// npm has no vendor completion sentence to match. Success needs exit code 0 plus the
// package.json version read back from disk; a lower or rebuilt version is never success.
export function npmOutcome(before, after, command) {
  if (command.timedOut || command.capped) return { status: 'failed', reason: command.timedOut ? 'npm 설치 제한 시간 초과; 잠금 보존 후 복구 필요' : 'npm 출력 한도 초과; 잠금 보존 후 복구 필요' };
  if (command.code !== 0 || command.launchError) return { status: 'failed', reason: `npm 설치 명령 실패(종료 코드 ${command.code ?? '확인 불가'})` };
  const order = compareSemver(before, after);
  if (order === null) return { status: 'failed', reason: '실제 전후 패키지 버전 비교 불가; 성공으로 기록하지 않음' };
  if (order < 0 || (order === 0 && before !== after)) return { status: 'failed', reason: '패키지 버전 하락 또는 빌드 식별 변경; 강제 변경하지 않음' };
  return order > 0
    ? { status: 'updated', reason: 'npm 설치 성공 종료 코드와 패키지 버전 상승 확인' }
    : { status: 'unchanged', reason: 'npm @latest 설치 성공 종료 코드와 동일 전후 패키지 버전 확인' };
}

export function outcome(before, after, command, id) {
  if (command.timedOut || command.capped) return { status: 'failed', reason: command.timedOut ? '업데이트 제한 시간 초과; 잠금 보존 후 복구 필요' : '업데이트 출력 한도 초과; 잠금 보존 후 복구 필요' };
  if (command.code !== 0 || command.launchError) return { status: 'failed', reason: `업데이트 명령 실패(종료 코드 ${command.code ?? '확인 불가'})` };
  const order = compareSemver(before, after);
  if (order === null) return { status: 'failed', reason: '실제 전후 버전 비교 불가; 성공으로 기록하지 않음' };
  if (order < 0 || (order === 0 && before !== after)) return { status: 'failed', reason: '버전 하락 또는 빌드 식별 변경; 공급자 채널·핀 확인 필요, 강제 변경하지 않음' };
  const signal = nativeResult(id, command.output, before, after);
  if (!signal || (order > 0 && signal !== 'updated') || (order === 0 && signal !== 'unchanged')) return { status: 'failed', reason: '공급자 완료 문구 미확인 또는 버전 불일치; 거부·지연 적용·알 수 없는 출력은 성공 아님' };
  return { status: signal, reason: signal === 'unchanged' ? '알려진 공급자 최신 확인 문구와 동일 전후 버전 확인' : '알려진 공급자 적용 완료 문구와 버전 상승 확인' };
}

const STATUS = { updated: '업데이트됨', unchanged: '변경 없음', skipped: '건너뜀', failed: '실패' };
export function summary(report) {
  const lines = [`AI CLI 업데이트 결과 · ${report.localDay} · ${report.success ? '전체 검사 성공' : '미완료 항목 있음'}`, ''];
  for (const row of report.providers) lines.push(`- ${row.label}: ${row.before ?? '미확인'} → ${row.after ?? '미확인'} | ${STATUS[row.status]} | ${row.reason}`);
  lines.push('', `상세 로컬 로그: ${report.logPath}`, '변경 없음은 알려진 공급자 최신 확인 문구와 동일 전후 버전을 모두 확인한 경우입니다. 건너뜀은 최신 버전 확인 완료가 아닙니다.');
  return lines.join('\n');
}

export function persistReport({ report, attempt, finishedClock, stateFile, quarantine, write = atomicJson, print = console.log }) {
  const warnings = [];
  if (!finishedClock) { report.success = false; quarantine(); warnings.push('종료 로컬 시각 확인 실패; 시작 상태와 잠금을 보존합니다.'); }
  try { write(report.logPath, report); }
  catch { report.success = false; warnings.push('상세 로그 저장 실패; 아래 실제 공급자 결과를 보존하세요. 업데이트 명령이 이미 실행되었을 수 있습니다.'); }
  if (finishedClock) {
    try { finishAttempt(attempt, report, finishedClock); write(stateFile, attempt.state); }
    catch { report.success = false; quarantine(); warnings.push('종료 상태 저장 실패; 잠금을 보존합니다. 업데이트 명령이 이미 실행되었을 수 있습니다.'); }
  }
  print([summary(report), ...warnings, '일일 정책: 예약 발급일·실제 시작일·종료일을 함께 충족하며, 예약 배치 실패·부분 완료도 해당 날짜의 자동 반복을 막습니다. 수동 실행은 시각·성공·예약 횟수와 관계없이 안전 잠금 안에서 다시 검사합니다.'].join('\n'));
  return warnings.length ? 3 : report.success ? 0 : 2;
}

export async function executeBatch(providers, runtime, actions) {
  const rows = [];
  let quarantined = false;
  for (const provider of providers) {
    const row = { id: provider.id, label: provider.label, before: provider.version ?? null, after: provider.version ?? null, status: 'skipped', reason: provider.reason ?? '' };
    rows.push(row);
    if (!provider.eligible) continue;
    if (quarantined) { row.reason = '앞선 명령의 비정상 종료: 추가 업데이트 보류'; continue; }
    if (runtime.elevated !== false) { row.reason = '관리자 권한이거나 권한 확인 불가: 일반 사용자 실행 필요'; continue; }
    if (provider.environmentReason) { row.reason = provider.environmentReason; continue; }
    const busy = busyReason(provider, runtime.processes);
    if (busy) { row.reason = busy; continue; }
    try {
      const fresh = await actions.verify(provider);
      row.before = fresh.version; row.after = fresh.version;
      if (!fresh.eligible) { row.reason = fresh.reason; continue; }
      const again = await actions.runtime();
      const busyNow = busyReason(fresh, again.processes);
      if (busyNow) { row.reason = busyNow; continue; }
      const running = runningInPackage(fresh, again.processes);
      const command = await actions.update(fresh);
      if (command.timedOut || command.capped) { actions.quarantine(); quarantined = true; }
      const after = await actions.version(fresh);
      row.after = after;
      Object.assign(row, fresh.manager === 'npm' ? npmOutcome(row.before, after, command) : outcome(row.before, after, command, fresh.id));
      row.command = { executable: fresh.executable, args: fresh.manager === 'npm' ? ['npm', 'install', '-g'] : ['update'], code: command.code, timedOut: command.timedOut, capped: command.capped, outputBytes: command.bytes };
      if (row.status === 'updated' && running > 0) row.reason += `; 실행 중이던 ${running}개 프로세스는 재시작 후 새 버전 사용`;
      if (fresh.manager === 'npm' && command.cleanup && (command.cleanup.removed > 0 || command.cleanup.kept > 0 || command.cleanup.orphans > 0)) row.reason += `; npm 백업 폴더 ${command.cleanup.removed}개 정리${command.cleanup.kept > 0 ? `, ${command.cleanup.kept}개는 지우지 못해 다음 업데이트 때 다시 시도` : ''}${command.cleanup.orphans > 0 ? `; 장부에 없는 .acu-back 폴더 ${command.cleanup.orphans}개는 직접 확인 필요(자동 삭제 안 함)` : ''}`;
      // Raw vendor output is deliberately never stored, even in local detail logs.
    } catch { row.status = 'failed'; row.reason = '설치 경로·서명 또는 버전 재검사 실패'; }
  }
  const installed = rows.filter(row => providers.find(p => p.id === row.id)?.installed);
  return { providers: rows, success: installed.length > 0 && installed.every(r => r.status === 'updated' || r.status === 'unchanged') };
}
