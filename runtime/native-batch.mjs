import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeBatch, runProcess } from './core.mjs';
import { claimNpmBackups, platform, scan, snapshotBackupParent, sweepNpmBackups, updateCommand, updateEnvironment, verify } from './inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function runNativeBatch(clock, lock) {
  const inventory = await scan();
  return executeBatch(inventory.providers, clock, {
    verify,
    runtime: () => platform('Runtime'),
    update: async provider => {
      const command = updateCommand(provider);
      const npm = provider.manager === 'npm';
      // Backups this plugin claimed on an earlier run are retried first; the folder list is taken
      // only after that, so just what npm creates during THIS run can be claimed.
      const swept = npm ? sweepNpmBackups(provider, lock.root) : null;
      const before = npm ? snapshotBackupParent(provider) : null;
      const result = await runProcess(command.executable, command.args, {
        timeoutMs: command.timeoutMs, maxBytes: 65536, cwd: HERE,
        onSpawn: lock.recordChild, env: updateEnvironment(provider)
      });
      if (npm) {
        // Claim only after a clean exit: after a failure npm may still need its retired folder to roll back.
        if (result.code === 0 && !result.timedOut && !result.capped) claimNpmBackups(provider, before, lock.root);
        const after = sweepNpmBackups(provider, lock.root);
        result.cleanup = { removed: swept.removed + after.removed, kept: after.kept };
      }
      return result;
    },
    version: async provider => { const p = await verify(provider); return p.eligible ? p.version : null; },
    quarantine: lock.quarantine
  });
}
