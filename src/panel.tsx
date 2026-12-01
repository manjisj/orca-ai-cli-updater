import {
  atom, Badge, Button, Callout, Card, EmptyState, Heading, plugin, read,
  Row, set, Stack, Text, type PanelContext
} from 'orca'
import type { DailyResult, ProviderResult, SelfUpdate, Snapshot } from './protocol'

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

async function checkUpdate(): Promise<void> {
  if (read(pending) || !read(snapshot)) return
  const mount = activeMount
  if (!isCurrent(mount)) return
  const version = eventVersion
  set(pending, true)
  set(error, null)
  try { accept(await plugin.request('updater.checkUpdate'), mount, version) }
  catch { if (isCurrent(mount)) set(error, '새 버전 확인 요청을 전달하지 못했습니다. 잠시 뒤 다시 시도하세요.') }
  finally { if (isCurrent(mount)) set(pending, false) }
}

function selfUpdateText(info: SelfUpdate): string {
  const head = `플러그인 ${info.current}`
  if (info.state === 'checking') return `${head} · 새 버전 확인 중`
  if (info.state === 'disabled') return `${head} · 새 버전 확인 꺼짐(플러그인 설정에서 켤 수 있습니다)`
  if (info.state === 'failed') return `${head} · 새 버전 확인 실패(네트워크 또는 응답 형식을 확인하세요)`
  if (info.state === 'ok') return info.available ? `${head} · 새 버전 ${info.latest}` : info.latest === info.current ? `${head} · 최신 버전입니다` : `${head} · 저장소 main(${info.latest})보다 새 버전입니다`
  return `${head} · 새 버전 확인 대기(설정을 읽는 중)`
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
      {value?.selfUpdate ? <Button variant="outline" icon="download" tooltip="공개 저장소에서 이 플러그인의 새 버전이 있는지 확인합니다(설치하지 않습니다)" disabled={waiting || value.selfUpdate.state === 'checking' || value.selfUpdate.state === 'unchecked'} onPress={checkUpdate}>업데이트 확인</Button> : null}
    </Row>
    {value?.selfUpdate ? <Text muted size="xs">{selfUpdateText(value.selfUpdate)}</Text> : null}
    {value?.selfUpdate?.available ? <Callout tone="accent" icon="download" title="플러그인 새 버전">새 버전 {value.selfUpdate.latest}이(가) 있습니다(현재 {value.selfUpdate.current}). 자동으로 설치하지 않습니다. 터미널에서 orca plugin list 로 이 플러그인의 키를 확인한 뒤 orca plugin update 키 를 실행하세요. 이 알림은 저장소 main 기준이고, 실제 업데이트는 설치 방법을 따릅니다: 태그로 설치했다면 최신 태그로, 브랜치면 최신 커밋으로 옮기고, 커밋을 지정했다면 그대로 고정되며, 폴더에서 설치했다면 그 폴더를 다시 복사합니다. 같은 저장소의 업데이트가 권한을 늘리지 않으면 Orca는 추가 승인 없이 설치하고 새 코드는 이 플러그인과 같은 계정 권한으로 실행되므로, 저장소의 변경 내용을 확인한 뒤 업데이트하세요.</Callout> : null}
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
