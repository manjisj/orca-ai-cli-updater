import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeBatch, runProcess } from './core.mjs';
import { cleanupNpmTrash, platform, scan, updateCommand, updateEnvironment, verify } from './inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function runNativeBatch(clock, lock) {
  const inventory = await scan();
  return executeBatch(inventory.providers, clock, {
    verify,
    runtime: () => platform('Runtime'),
    update: async provider => {
      const command = updateCommand(provider);
      if (provider.manager === 'npm') cleanupNpmTrash(provider);
      const result = await runProcess(command.executable, command.args, {
        timeoutMs: command.timeoutMs, maxBytes: 65536, cwd: HERE,
        onSpawn: lock.recordChild, env: updateEnvironment(provider)
      });
      if (provider.manager === 'npm' && result.code === 0 && !result.timedOut && !result.capped) result.cleanup = cleanupNpmTrash(provider);
      return result;
    },
    version: async provider => { const p = await verify(provider); return p.eligible ? p.version : null; },
    quarantine: lock.quarantine
  });
}
