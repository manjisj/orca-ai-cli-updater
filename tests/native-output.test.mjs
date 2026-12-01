import test from 'node:test';
import assert from 'node:assert/strict';
import { outcome, executeBatch } from '../runtime/core.mjs';

// Definition-derived transcripts, NOT captured native command output.
// Sources: official Windows installer + installed Codex/Claude native definitions.
const command = output => ({ output, code: 0, timedOut: false, capped: false });
const codex = (before, after, wrapped = true) => [
  ...(wrapped ? ["Updating Codex via `powershell -ExecutionPolicy Bypass -c '$env:CODEX_NON_INTERACTIVE=1; irm https://chatgpt.com/codex/install.ps1 | iex'`..."] : []),
  before === after ? '==> Updating Codex CLI' : `==> Updating Codex CLI from ${before} to ${after}`,
  '==> Detected platform: Windows (x64)', `==> Resolved version: ${after}`,
  '==> Downloading Codex CLI', '==> PATH is already configured for future PowerShell sessions.',
  '==> Current PowerShell session: codex', '==> Future PowerShell windows: open a new PowerShell window and run: codex',
  `Codex CLI ${after} installed successfully.`,
  ...(wrapped ? ['Update ran successfully! Please restart Codex.'] : [])
].join('\n');
const claude = (before, after, progress = true) => [
  `Current version: ${before}`, 'Checking for updates to stable version...',
  ...(before !== after && progress ? [`Updating to ${after}...`] : []),
  before === after ? `Claude Code is up to date (${after})` : `Successfully updated from ${before} to version ${after}`
].join('\n');
const cases = [
  ['codex', '0.163.0', '0.166.0', codex('0.163.0', '0.166.0'), 'updated'],
  ['codex', '0.166.0', '0.166.0', codex('0.166.0', '0.166.0'), 'unchanged'],
  ['claude', '2.1.310', '2.1.314', claude('2.1.310', '2.1.314'), 'updated'],
  ['claude', '2.1.314', '2.1.314', claude('2.1.314', '2.1.314'), 'unchanged']
];

// Installed Codex 0.166.0 definition, SHA256:
// 9d563ee4e0441ff9d59d612013e0460ddf8e5709735c2d9f6b98b7ef8ca4eb42.
// UTF-8 literal starts at byte 288265230; this is not captured live stdout.
const codexNative = (before, after) => codex(before, after).replace(
  'Update ran successfully! Please restart Codex.',
  '🎉 Update ran successfully! Please restart Codex.'
);

test('설치된 Codex 정의의 축하 기호가 붙은 완료 문구를 정확히 인정한다', () => {
  for (const [before, after, status] of [
    ['0.163.0', '0.166.0', 'updated'],
    ['0.166.0', '0.166.0', 'unchanged']
  ]) {
    const text = codexNative(before, after);
    assert.equal(outcome(before, after, command(text), 'codex').status, status);
    assert.equal(outcome(before, after, command(text.replaceAll('\n', '\r\n')), 'codex').status, status);
    for (const flags of [{ code: 1 }, { capped: true }, { timedOut: true }, { launchError: true }])
      assert.equal(outcome(before, after, { ...command(text), ...flags }, 'codex').status, 'failed');
    assert.equal(outcome(before, '0.167.0', command(text), 'codex').status, 'failed');
    for (const prefix of ['✅ ', '🎉🎉 ', '🎉 Warning: ', 'Update staged; ', 'Error: '])
      assert.equal(outcome(before, after, command(text.replace('🎉 ', prefix)), 'codex').status, 'failed');
    const lines = text.split('\n');
    for (let i = 0; i <= lines.length; i++) {
      for (const diagnostic of ['Error: failed', 'Warning: update refused', 'Update staged; restart to apply'])
        assert.equal(outcome(before, after, command([...lines.slice(0, i), diagnostic, ...lines.slice(i)].join('\n')), 'codex').status, 'failed');
    }
    assert.equal(outcome(before, after, command(`${text}\n🎉 Update ran successfully! Please restart Codex.`), 'codex').status, 'failed');
    assert.equal(outcome(before, after, command(lines.slice(0, -1).join('\n')), 'codex').status, 'failed');
  }
});

test('공식 정의 기반 전체 출력과 실제 조회 버전의 일치를 확인한다', () => {
  for (const [id, before, after, text, status] of cases) {
    assert.equal(outcome(before, after, command(text), id).status, status);
    assert.equal(outcome(before, after, command(`\x1b[32m${text.replaceAll('\n', '\r\n\r\n')}\x1b[0m\n`), id).status, status);
    for (const flags of [{ code: 1 }, { capped: true }, { timedOut: true }, { launchError: true }])
      assert.equal(outcome(before, after, { ...command(text), ...flags }, id).status, 'failed');
    assert.equal(outcome(before, '9.9.9', command(text), id).status, 'failed');
  }
  assert.equal(outcome('0.163.0', '0.166.0', command(codex('0.163.0', '0.166.0', false)), 'codex').status, 'updated');
  assert.equal(outcome('2.1.310', '2.1.314', command(claude('2.1.310', '2.1.314', false)), 'claude').status, 'updated');
  for (const pathLine of [
    '==> PATH updated for future PowerShell sessions.',
    '==> C:\\Users\\fixture\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin is already on PATH.',
    '==> C:\\Users\\fixture\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin is already first on PATH.'
  ]) {
    const text = codex('0.166.0', '0.166.0').replace('==> Downloading Codex CLI\n', '').replace('==> PATH is already configured for future PowerShell sessions.', pathLine);
    assert.equal(outcome('0.166.0', '0.166.0', command(text), 'codex').status, 'unchanged');
  }
});

test('완료 문구 앞뒤와 진행 줄 사이의 오류·거부·지연 적용·알 수 없는 줄을 거부한다', () => {
  for (const [id, before, after, text] of cases) {
    const lines = text.split('\n');
    for (let i = 0; i <= lines.length; i++) {
      for (const bad of ['Error: failed SECRET-NEVER-LOG', 'Another Claude process is currently running. Please try again in a moment.', 'Update staged; restart to apply', 'unsupported update', 'Unknown diagnostic']) {
        const injected = [...lines.slice(0, i), bad, ...lines.slice(i)].join('\n');
        const result = outcome(before, after, command(injected), id);
        assert.equal(result.status, 'failed', `${id}: ${i}`);
        assert.equal(JSON.stringify(result).includes('SECRET-NEVER-LOG'), false);
      }
    }
    assert.equal(outcome(before, after, command([...lines, lines.at(-1)].join('\n')), id).status, 'failed');
    assert.equal(outcome(before, after, command(lines.slice(0, -1).join('\n')), id).status, 'failed');
    assert.equal(outcome(before, after, command([...lines].reverse().join('\n')), id).status, 'failed');
    assert.equal(outcome(before, after, command(text.replace(before, '99.0.0')), id).status, 'failed');
  }
});

test('공식 진행 형식이어도 하락·핀 변경·패키지 관리자·버전 모순은 성공이 아니다', () => {
  for (const [before, after] of [['2.0.0', '1.0.0'], ['1.0.0', '1.0.0-rc.1'], ['1.0.0+a', '1.0.0+b']]) {
    for (const [id, make] of [['codex', codex], ['claude', claude]])
      assert.equal(outcome(before, after, command(make(before, after)), id).status, 'failed');
  }
  const text = codex('0.163.0', '0.166.0');
  for (const altered of [
    text.replace('powershell -ExecutionPolicy', 'npm -ExecutionPolicy'),
    text.replace('https://chatgpt.com', 'https://untrusted.invalid'),
    text.replace('==> Resolved version: 0.166.0', '==> Resolved version: 0.167.0'),
    text.replace('==> Downloading Codex CLI', '==> Installing Codex CLI'),
    text.replace('PATH is already configured', 'Update staged; PATH is already configured')
  ]) assert.equal(outcome('0.163.0', '0.166.0', command(altered), 'codex').status, 'failed');
  assert.equal(outcome('2.1.310', '2.1.314', command(claude('2.1.310', '2.1.314').replace('Updating to 2.1.314', 'Updating to 2.1.315')), 'claude').status, 'failed');
});

test('정의 기반 배치는 공급자별 전후 버전·성공을 반환하고 출력 원문을 보존하지 않는다', async () => {
  const providers = cases.filter(([, before, after]) => before !== after).map(([id, version]) => ({ id, label: id, version, installed: true, eligible: true, nativeSelfUpdate: true }));
  const results = await executeBatch(providers, { elevated: false, processes: [] }, {
    verify: async p => p, runtime: async () => ({ processes: [] }),
    update: async p => command(cases.find(([id]) => id === p.id)[3]),
    version: async p => cases.find(([id]) => id === p.id)[2], quarantine() {}
  });
  assert.equal(results.success, true);
  assert.deepEqual(results.providers.map(p => [p.id, p.before, p.after, p.status]), providers.map(p => [p.id, p.version, cases.find(([id]) => id === p.id)[2], 'updated']));
  assert.equal(JSON.stringify(results).includes('Checking for updates'), false);
});
