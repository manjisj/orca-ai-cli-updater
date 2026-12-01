import { defineCheck } from 'orca/testing'
import type { Snapshot } from './protocol'

const base: Snapshot = { busy: false, automaticEnabled: true, message: '오늘 검사는 완료됐습니다.', days: [], nextCheckAt: null }
const success: Snapshot = { ...base, days: [{ key: 'Korea Standard Time|2026-11-07', localDay: '2026-11-07', timezone: 'Korea Standard Time', status: 'success', started: '2026-11-07T00:00:00Z', finished: '2026-11-07T00:00:10Z', mode: 'scheduled', providers: [
  { id: 'codex', label: 'OpenAI / Codex', before: '0.166.0', after: '0.167.0', status: 'updated', reason: '공식 완료 문구와 버전 상승을 확인했습니다.' },
  { id: 'claude', label: 'Anthropic / Claude Code', before: '2.1.319', after: '2.1.319', status: 'unchanged', reason: '선택한 채널의 최신 상태입니다.' }
] }] }
const failure: Snapshot = { ...success, message: 'Claude Code 결과를 확인해 주세요.', days: [{ ...success.days[0], status: 'failed', providers: [success.days[0].providers[0], { ...success.days[0].providers[1], status: 'failed', reason: '공급자의 완료 문구를 확인하지 못했습니다.' }] }] }
const busy: Snapshot = { ...base, busy: true, message: '두 CLI의 업데이트를 확인하고 있습니다.', days: [{ ...success.days[0], status: 'running', finished: null, providers: [] }] }
const scenario = (snapshot: Snapshot) => ({ requests: {
  'updater.snapshot': () => snapshot,
  'updater.refresh': () => snapshot,
  'updater.run': () => ({ accepted: false, snapshot }),
  'updater.configure': () => snapshot,
  'updater.checkUpdate': () => snapshot
} })

export default defineCheck({ empty: scenario({ ...base, message: '첫 검사를 기다리고 있습니다.' }), success: scenario(success), failure: scenario(failure), busy: scenario(busy) })