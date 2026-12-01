import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Looks for a newer version of THIS plugin in its public repository and reports it. It never
// downloads or installs anything: the person runs `orca plugin update` themselves and Orca applies
// its own approval rules. The only network traffic is one small GET of the manifest below; no
// identifier, token or local data is sent. Whatever comes back is untrusted: it is size-limited,
// parsed as JSON and reduced to a strict version number, nothing else is read or shown.
export const SELF_UPDATE = Object.freeze({
  id: 'ai-cli-updater',
  url: 'https://raw.githubusercontent.com/manjisj/orca-ai-cli-updater/main/orca-plugin.json'
});

const MAX_BYTES = 64 * 1024;
const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const FAILED = Object.freeze({ state: 'failed', latest: null, available: false });

export function parseRemoteVersion(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
  let manifest;
  try { manifest = JSON.parse(text); } catch { return null; }
  if (!manifest || typeof manifest !== 'object' || manifest.id !== SELF_UPDATE.id) return null;
  return typeof manifest.version === 'string' && VERSION.test(manifest.version) ? manifest.version : null;
}

export function isNewer(latest, current) {
  const a = VERSION.exec(latest), b = VERSION.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const difference = Number(a[i]) - Number(b[i]);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

// The caller's cancellation and the time limit, on runtimes with and without AbortSignal.any.
function withTimeout(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  if (signal.aborted || timeout.aborted) controller.abort(signal.aborted ? signal.reason : timeout.reason);
  signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  timeout.addEventListener('abort', () => controller.abort(timeout.reason), { once: true });
  return controller.signal;
}

// Reads at most MAX_BYTES, so an oversized or endless body cannot exhaust memory.
async function readLimited(response) {
  // A bounded stream is required: a response without one is refused, never read whole.
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error('no stream');
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); throw new Error('too large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function checkSelfUpdate({ current, fetchImpl = globalThis.fetch, timeoutMs = 8000, url = SELF_UPDATE.url, signal } = {}) {
  if (typeof fetchImpl !== 'function' || !VERSION.test(current ?? '') || signal?.aborted) return { ...FAILED }; // an already cancelled request is never sent
  try {
    const response = await fetchImpl(url, {
      redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: withTimeout(signal, timeoutMs),
      headers: { accept: 'application/json' }
    });
    if (!response?.ok) throw new Error('status');
    if (Number(response.headers?.get?.('content-length') ?? 0) > MAX_BYTES) throw new Error('too large');
    const latest = parseRemoteVersion(await readLimited(response));
    if (!latest) throw new Error('shape');
    return { state: 'ok', latest, available: isNewer(latest, current) };
  } catch { return { ...FAILED }; }
}

// Production factory: the installed plugin's own version comes from its manifest next to src/.
export function createSelfUpdate({ fetchImpl, manifestUrl = new URL('../orca-plugin.json', import.meta.url) } = {}) {
  try {
    const manifest = JSON.parse(fs.readFileSync(fileURLToPath(manifestUrl), 'utf8'));
    if (manifest?.id !== SELF_UPDATE.id || !VERSION.test(manifest.version ?? '')) return null;
    const current = manifest.version;
    return { current, check: ({ signal } = {}) => checkSelfUpdate({ current, fetchImpl, signal }) };
  } catch { return null; }
}
