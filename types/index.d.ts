// The monitor mod's state contract. Every value is Shaped: the tag in
// register.tsx changes whenever a value's fields change, so a hot reload
// reads an older value as its initial instead of misreading it.

/** One usage limit: the account's 5h and 7d windows, or a per-model week. */
export type MonitorLimit = {
  /** Stable id, for the toast that fires once past 90%. */
  key: string
  /** "5h", "7d", "opus". */
  label: string
  /** 0 to 100 (past 100 once exceeded). */
  percent: number
  /** ISO 8601. */
  resetsAt?: string
  /** The window's length in ms (5 h, 7 days); unknown kinds have none. */
  windowMs?: number
  /** A per-model limit's model, as the endpoint names it ("Opus"). */
  model?: string
}

export type MonitorDisk = { name: string; mount: string; used: number; total: number }

/** The machine's latest reading, from the monitor-sys helper. */
export type MonitorSys = {
  status: 'off' | 'building' | 'running' | 'error' | 'unsupported'
  /** Why the helper is not running or the platform has none, for the panel. */
  error?: string
  at?: number
  cpu?: number
  memUsed?: number
  memTotal?: number
  swapUsed?: number
  swapTotal?: number
  rx?: number
  tx?: number
  disks: MonitorDisk[]
  diskError?: string
}

/** The last 8 readings of what is drawn as a sparkline. */
export type MonitorHistory = { cpu: number[]; rx: number[]; tx: number[] }

/** Claude's own figures: the account's windows, the context and the cost. */
export type MonitorUsage = {
  limits: MonitorLimit[]
  /** Input tokens of the last response. */
  contextTokens?: number
  /** The compaction window those are measured against (rawMaxTokens). */
  contextWindow?: number
  costUsd?: number
}

/** What this chat runs on. */
export type MonitorChat = { model?: string; modelLabel?: string; effort?: string }

/** The per-model limits from the usage endpoint, kept through a failure. */
export type MonitorExtra = {
  limits: MonitorLimit[]
  /** When the last good answer came, ms. */
  okAt?: number
  /** Why the last try failed; cleared by the next good one. */
  error?: string
}

/** The spectrum's switch and state. The frames themselves are blitted, not stored. */
export type MonitorAudio = {
  isEnabled: boolean
  status: 'off' | 'building' | 'running' | 'error' | 'unsupported'
  isPlaying: boolean
  /** The frame to draw when a site mounts: 16 digits 0-8. */
  frame: string
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    monitor: {
      sys: Shaped<MonitorSys>
      history: Shaped<MonitorHistory>
      usage: Shaped<MonitorUsage>
      chat: Shaped<MonitorChat>
      extra: Shaped<MonitorExtra>
      audio: Shaped<MonitorAudio>
    }
  }
}
