import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeBatch, runProcess } from './core.mjs';
import { platform, scan, updateEnvironment, verify } from './inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function runNativeBatch(clock, lock) {
  const inventory = await scan();
  return executeBatch(inventory.providers, clock, {
    verify,
    runtime: () => platform('Runtime'),
    update: provider => runProcess(provider.executable, ['update'], {
      timeoutMs: 180000, maxBytes: 65536, cwd: HERE,
      onSpawn: lock.recordChild, env: updateEnvironment(provider)
    }),
    version: async provider => { const p = await verify(provider); return p.eligible ? p.version : null; },
    quarantine: lock.quarantine
  });
}
