export type ProviderResult = {
  id: string
  label: string
  before: string | null
  after: string | null
  status: string
  reason: string
}

export type DailyResult = {
  key: string
  localDay: string
  timezone: string
  status: 'running' | 'success' | 'failed'
  started: string
  finished: string | null
  mode: string
  providers: ProviderResult[]
  recordIssue?: string | null
  logPath?: string | null
}

export type Snapshot = {
  busy: boolean
  automaticEnabled: boolean
  message: string
  days: DailyResult[]
  nextCheckAt: number | null
}

declare module 'orca' {
  interface PluginRequests {
    'updater.snapshot': { output: Snapshot }
    'updater.run': { output: { accepted: boolean; snapshot: Snapshot } }
    'updater.refresh': { output: Snapshot }
    'updater.configure': { input: { automaticEnabled: boolean }; output: Snapshot }
  }
  interface PluginPanelEvents {
    'updater.changed': Snapshot
  }
}