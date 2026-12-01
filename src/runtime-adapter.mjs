import path from 'node:path';
import { ensureWindowsEnvironment } from './windows-environment.mjs';

export async function createAdapter({ root } = {}) {
  // Orca workers intentionally omit the shell's environment. Initialize only
  // Windows known folders before modules capture their default path constants.
  await ensureWindowsEnvironment();
  const { emptyState, readJson, validateState } = await import('../runtime/core.mjs');
  const { LOCAL, platform, validateWindowsPath } = await import('../runtime/inventory.mjs');
  const { dailyDecision, projectDailyHistory, runDaily } = await import('../runtime/daily-run.mjs');
  const { runNativeBatch } = await import('../runtime/native-batch.mjs');
  const { readDailyReport } = await import('../runtime/background-run.mjs');
  root ??= path.join(LOCAL, 'OrcaPersonalTools', 'AiCliUpdater');
  const state = () => validateState(readJson(path.join(root, 'state.json'), emptyState()));
  return {
    async preview() {
      await validateWindowsPath(root);
      const runtime = await platform('Runtime');
      return { ...dailyDecision(state(), runtime), localDay: runtime.localDay, localHour: runtime.localHour, timezone: runtime.timezone, orcaStartedDay: runtime.orcaStartedDay };
    },
    async history() {
      await validateWindowsPath(root);
      return projectDailyHistory(state(), file => readDailyReport(root, file));
    },
    async run({ manual }) {
      await validateWindowsPath(root);
      return runDaily({ root, manual, clock: () => platform('Runtime'), execute: ({ clock, lock }) => runNativeBatch(clock, lock) });
    }
  };
}
