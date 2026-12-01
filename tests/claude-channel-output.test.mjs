import test from 'node:test';
import assert from 'node:assert/strict';
import { outcome } from '../runtime/core.mjs';

// Definition-derived from signed Claude 2.1.319 native update source, not a
// capture of historical stdout. The selected older version is an example.
const transcript = ({ channel = 'stable', tag = channel === 'slow' ? 'rc' : channel, target = '2.1.318', reported = '2.1.319', before = '2.1.319', after = before } = {}) => [
  `Current version: ${before}`,
  `Checking for updates to ${channel} version...`,
  `@${tag} is at ${target} (older than ${reported})...`,
  `Claude Code is up to date (${after})`,
  ''
].join('\n');
const command = output => ({ output, code: 0, timedOut: false, capped: false });
const classify = (output, before = '2.1.319', after = before, flags = {}) => outcome(before, after, { ...command(output), ...flags }, 'claude');

// Real `claude update` output captured 2026-11-19 from 2.1.327 (no-change path):
// progress lines end with U+2026 rather than three ASCII dots.
test('Claude 2.1.326 이후 말줄임표(…) 진행 줄을 변경 없음·업데이트됨으로 인정한다', () => {
  const same = ['Current version: 2.1.327', 'Checking for updates to latest version…', 'Claude Code is up to date (2.1.327)', ''].join('\n');
  assert.equal(Buffer.byteLength(same), 103);
  assert.equal(classify(same, '2.1.327').status, 'unchanged');
  const updated = ['Current version: 2.1.326', 'Checking for updates to latest version…', 'Updating to 2.1.327…', 'Successfully updated from 2.1.326 to version 2.1.327', ''].join('\n');
  assert.equal(Buffer.byteLength(updated), 143);
  assert.equal(classify(updated, '2.1.326', '2.1.327').status, 'updated');
  assert.equal(classify(updated.replaceAll('\n', '\r\n'), '2.1.326', '2.1.327').status, 'updated');
  const older = ['Current version: 2.1.319', 'Checking for updates to stable version…', '@stable is at 2.1.318 (older than 2.1.319)…', 'Claude Code is up to date (2.1.319)', ''].join('\n');
  assert.equal(classify(older).status, 'unchanged');
  // Ellipsis is only tolerated at line end; other deviations still fail.
  for (const bad of [
    same.replace('latest version…', 'latest… version'),
    same.replace('Claude Code is up to date (2.1.327)', 'Claude Code is up to date (2.1.327)…'),
    same.replace('…', '……'),
    same.replace('…', '..'),
    `${same}Error: Failed to install native update…\n`
  ]) assert.equal(classify(bad, '2.1.327').status, 'failed', JSON.stringify(bad));
  assert.equal(classify(updated.replace('Updating to 2.1.327…', 'Updating to 2.1.328…'), '2.1.326', '2.1.327').status, 'failed');
});

test('설치 버전보다 오래된 선택 채널과 정확한 최신 확인 문구는 변경 없음이다', () => {
  assert.equal(Buffer.byteLength(transcript()), 149);
  for (const channel of ['latest', 'stable', 'slow']) {
    const text = transcript({ channel });
    assert.equal(classify(text).status, 'unchanged');
    assert.equal(classify(`\x1b[32m${text.replaceAll('\n', '\r\n')}\x1b[0m`).status, 'unchanged');
  }
  assert.equal(classify(transcript({ target: '2.1.319-rc.1' })).status, 'unchanged');
});

test('선택 채널·보고 버전·이전 버전 관계가 모순되면 성공으로 인정하지 않는다', () => {
  for (const changes of [
    { tag: 'latest' }, { tag: 'slow' }, { channel: 'slow', tag: 'stable' },
    { channel: 'unknown' }, { target: '2.1.319' }, { target: '2.1.320' },
    { target: 'bad-version' }, { target: '2.01.318' },
    { reported: '2.1.318' }, { after: '2.1.318' }
  ]) assert.equal(classify(transcript(changes)).status, 'failed', JSON.stringify(changes));
  assert.equal(classify(transcript(), '2.1.318', '2.1.319').status, 'failed');
  assert.equal(classify(transcript(), '2.1.319', '2.1.318').status, 'failed');
  for (const flags of [{ code: 1 }, { timedOut: true }, { capped: true }, { launchError: true }])
    assert.equal(classify(transcript(), undefined, undefined, flags).status, 'failed');
});

test('오래된 채널 안내만으로는 완료가 아니며 경고·정책·잠금 거부는 계속 실패한다', () => {
  const text = transcript();
  const lines = text.trimEnd().split('\n');
  assert.equal(classify(lines.slice(0, -1).join('\n')).status, 'failed');
  assert.equal(classify([...lines, lines.at(-1)].join('\n')).status, 'failed');
  assert.equal(classify([...lines].reverse().join('\n')).status, 'failed');
  for (const extra of [
    'Warning: Configuration mismatch',
    'Another Claude process (PID 1234) is currently running. Please try again in a moment.',
    'The stable channel is at 2.1.318, which is restricted by policy. Staying on 2.1.319.',
    'Update target 2.1.318 (from @stable or a server-side override) predates release-signature enforcement; staying on 2.1.319.',
    'Error: Failed to install native update', 'Update staged; restart to apply', 'Unknown diagnostic'
  ]) {
    for (let i = 0; i <= lines.length; i++)
      assert.equal(classify([...lines.slice(0, i), extra, ...lines.slice(i)].join('\n')).status, 'failed');
  }
});
