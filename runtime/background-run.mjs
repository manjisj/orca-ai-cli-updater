import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPlainPath, emptyState, isWithin, readJson, validateState } from './core.mjs';
import { LOCAL, platform, validateWindowsPath } from './inventory.mjs';
import { dailyDecision, projectDailyHistory, runDaily } from './daily-run.mjs';
import { runNativeBatch } from './native-batch.mjs';

export function backgroundOptions(args, local = LOCAL) {
  const modes = ['--daily', '--manual', '--history', '--preview'];
  let mode, root = path.join(local, 'OrcaPersonalTools', 'AiCliUpdater');
  for (let i = 0; i < args.length; i++) {
    if (modes.includes(args[i])) {
      if (mode) throw new Error('실행 모드는 하나만 지정하세요.');
      mode = args[i];
    } else if (args[i] === '--state-dir' && args[i + 1] && path.isAbsolute(args[i + 1])) {
      root = args[++i];
    } else throw new Error('실행 인수·상태 경로 오류');
  }
  if (!mode) throw new Error('실행 모드가 필요합니다.');
  assertPlainPath(root);
  return { mode, root: path.resolve(root) };
}

export function readDailyReport(root, reportPath) {
  const logs = path.join(root, 'logs');
  if (typeof reportPath !== 'string' || !path.isAbsolute(reportPath) || !isWithin(reportPath, logs) || path.dirname(reportPath) !== logs || !reportPath.endsWith('.json')) throw new Error('일일 결과의 로그 경로 오류');
  assertPlainPath(reportPath);
  return readJson(reportPath, null);
}

export async function backgroundMain(args = process.argv.slice(2)) {
  if (process.platform !== 'win32') throw new Error('Windows 전용 실행입니다.');
  const { mode, root } = backgroundOptions(args);
  await validateWindowsPath(root);
  if (mode === '--history' || mode === '--preview') {
    const state = validateState(readJson(path.join(root, 'state.json'), emptyState()));
    if (mode === '--history') {
      const days = await projectDailyHistory(state, file => readDailyReport(root, file));
      console.log(JSON.stringify({ schemaVersion: 1, days }, null, 2));
    } else console.log(JSON.stringify(dailyDecision(state, await platform('Runtime')), null, 2));
    return 0;
  }
  const result = await runDaily({ root, manual: mode === '--manual', clock: () => platform('Runtime'), execute: ({ clock, lock }) => runNativeBatch(clock, lock) });
  if (result.ran) console.log(result.text);
  else if (mode === '--manual') console.error(result.reason);
  // Due checks are deliberately silent and create no run/history entry.
  return result.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  backgroundMain().then(code => { process.exitCode = code; }).catch(() => {
    console.error('백그라운드 실행 실패: 경로·상태·잠금·실행 환경을 확인하세요.');
    process.exitCode = 3;
  });
}
