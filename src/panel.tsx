import {
  atom, Badge, Button, Callout, Card, EmptyState, Heading, plugin, read,
  Row, set, Stack, Text, type PanelContext
} from 'orca'
import type { DailyResult, ProviderResult, Snapshot } from './protocol'

const snapshot = atom<Snapshot | null>(null)
const pending = atom(false)
const error = atom<string | null>(null)
let mountGeneration = 0
let activeMount = 0
let eventVersion = 0

const dayLabels = { running: '실행 중', success: '검사 완료', failed: '확인 필요' } as const
const providerLabels: Record<string, string> = { updated: '업데이트됨', unchanged: '변경 없음', failed: '실패', skipped: '건너뜀' }

function isCurrent(mount: number): boolean {
  return activeMount === mount && mount !== 0
}

function accept(value: Snapshot, mount: number, version: number): void {
  // A worker post received while a request was pending is more recent.
  if (isCurrent(mount) && eventVersion === version) set(snapshot, value)
}

async function refresh(): Promise<void> {
  if (read(pending)) return
  const mount = activeMount
  if (!isCurrent(mount)) return
  const version = eventVersion
  set(pending, true)
  set(error, null)
  try { accept(await plugin.request('updater.refresh'), mount, version) }
  catch { if (isCurrent(mount)) set(error, '결과를 불러오지 못했습니다. 새로고침으로 다시 확인하세요.') }
  finally { if (isCurrent(mount)) set(pending, false) }
}

async function run(): Promise<void> {
  if (read(pending) || read(snapshot)?.busy || !read(snapshot)) return
  const mount = activeMount
  if (!isCurrent(mount)) return
  const version = eventVersion
  set(pending, true)
  set(error, null)
  try {
    const answer = await plugin.request('updater.run')
    accept(answer.snapshot, mount, version)
  } catch {
    if (isCurrent(mount)) set(error, '실행 요청을 전달하지 못했습니다. 결과를 새로고침해 확인하세요.')
  } finally { if (isCurrent(mount)) set(pending, false) }
}

async function setAutomatic(enabled: boolean): Promise<void> {
  if (read(pending) || !read(snapshot)) return
  const mount = activeMount
  if (!isCurrent(mount)) return
  const version = eventVersion
  set(pending, true)
  set(error, null)
  try { accept(await plugin.request('updater.configure', { automaticEnabled: enabled }), mount, version) }
  catch { if (isCurrent(mount)) set(error, '자동 업데이트 설정을 바꾸지 못했습니다. 새로고침으로 현재 상태를 확인하세요.') }
  finally { if (isCurrent(mount)) set(pending, false) }
}

export function setup(ctx: PanelContext): () => void {
  const mount = ++mountGeneration
  activeMount = mount
  eventVersion = 0
  set(snapshot, null)
  set(pending, false)
  set(error, null)
  ctx.subscriptions.push(plugin.on('updater.changed', value => {
    if (!isCurrent(mount)) return
    eventVersion++
    set(snapshot, value)
    set(error, null)
  }))
  const version = eventVersion
  void plugin.request('updater.snapshot').then(value => accept(value, mount, version)).catch(() => {
    if (isCurrent(mount)) set(error, '결과를 불러오지 못했습니다. 새로고침으로 다시 확인하세요.')
  })
  return () => { if (isCurrent(mount)) activeMount = 0 }
}

function Provider({ result }: { result: ProviderResult }) {
  const name = result.id === 'codex' ? 'Codex' : 'Claude Code'
  const tone = result.status === 'failed' ? 'danger' : result.status === 'updated' || result.status === 'unchanged' ? 'success' : 'warning'
  return <Stack gap="xs">
    <Row justify="between" gap="xs" wrap>
      <Text weight="semibold">{name}</Text>
      <Badge tone={tone}>{providerLabels[result.status] ?? '확인 필요'}</Badge>
    </Row>
    <Text size="sm">{result.before ?? '미확인'} → {result.after ?? '미확인'}</Text>
    <Text muted size="xs">{result.reason}</Text>
  </Stack>
}

function Day({ day }: { day: DailyResult }) {
  return <Card>
    <Stack gap="sm">
      <Row justify="between" gap="xs" wrap>
        <Text weight="semibold">{day.localDay}</Text>
        <Badge tone={day.status === 'failed' ? 'warning' : day.status === 'success' ? 'success' : 'accent'}>{dayLabels[day.status]}</Badge>
      </Row>
      {day.providers.filter(result => result.id === 'codex' || result.id === 'claude').map(result => <Provider result={result} />)}
      {day.status === 'running' && day.providers.length === 0 ? <Text muted size="sm">업데이트를 확인하고 있습니다.</Text> : null}
      {day.recordIssue ? <Callout tone="warning">{day.recordIssue}</Callout> : null}
    </Stack>
  </Card>
}

export default function Panel() {
  const value = read(snapshot)
  const waiting = read(pending)
  const issue = read(error)
  const latest = value?.days[0]
  const status = value?.busy ? '실행 중' : issue ? '연결 확인' : !value ? '불러오는 중' : latest?.status === 'failed' ? '확인 필요' : latest?.status === 'success' ? '검사 완료' : '대기 중'
  return <Stack gap="md">
    <Row justify="between" gap="xs" wrap>
      <Heading>AI CLI 업데이트</Heading>
      <Badge tone={value?.busy ? 'accent' : issue || latest?.status === 'failed' ? 'warning' : latest?.status === 'success' ? 'success' : 'neutral'}>{status}</Badge>
    </Row>
    <Text muted size="sm">Codex · Claude Code · 하루 한 번</Text>
    <Row gap="sm" wrap>
      <Button icon="play" disabled={!value || value.busy || waiting} onPress={run}>지금 실행</Button>
      <Button variant="outline" icon="refresh" disabled={waiting} onPress={refresh}>새로고침</Button>
      <Button variant="outline" tone={!value ? 'neutral' : value.automaticEnabled ? 'success' : 'neutral'} icon={!value ? 'settings' : value.automaticEnabled ? 'check' : 'pause'} tooltip={!value ? '설정을 불러오는 중입니다' : value.automaticEnabled ? '눌러서 자동 실행 끄기' : '눌러서 자동 실행 켜기'} disabled={!value || waiting} onPress={() => setAutomatic(!value?.automaticEnabled)}>{!value ? '자동 실행' : value.automaticEnabled ? '자동 실행 켜짐' : '자동 실행 꺼짐'}</Button>
    </Row>
    {issue ? <Callout tone="danger" title="연결 확인">{issue}</Callout> : null}
    {value?.message ? <Text size="sm">{value.message}</Text> : null}
    {value && !value.automaticEnabled ? <Callout tone="warning">자동 업데이트가 꺼져 있습니다. 수동 검사는 실행할 수 있습니다.</Callout> : null}
    {value?.nextCheckAt ? <Text muted size="xs">다음 자동 확인: {new Date(value.nextCheckAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</Text> : null}
    <Heading level={2}>실행 기록</Heading>
    <Text muted size="xs">날짜마다 최신 결과 한 건을 표시합니다. 수동 검사 결과도 같은 날짜에 반영됩니다.</Text>
    {value && value.days.length === 0 ? <EmptyState icon="calendar" title="아직 실행 기록이 없습니다" description="첫 검사가 끝나면 두 CLI의 결과가 여기에 표시됩니다." /> : null}
    {value?.days.map(day => <Day day={day} />)}
  </Stack>
}
