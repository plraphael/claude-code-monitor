// Pure helpers for the monitor mod: no `$`, no state, so a test can feed
// them known values. Everything here is cheap enough to run while drawing.

import type { MonitorDisk, MonitorLimit } from '../types'

/** One run of text in one color: a drawing is a list of these. */
export type Run = { text: string; color?: string; dim?: boolean; bold?: boolean }

export const TRACK = '#3a4070'
export const MARKER = '#e8ecff'
export const GREEN = '#4ade80'
export const LIME = '#a3e635'
export const YELLOW = '#facc15'
export const RED = '#f87171'
export const CYAN = '#22d3ee'
export const VIOLET = '#a78bfa'
export const LABEL = '#8b93c7'

/** Sixteen steps from blue to pink, lows to highs. */
export const SPECTRUM = [
  '#3b82f6', '#4a7cf6', '#5a76f5', '#6a70f4', '#7a6af3', '#8a64f2', '#9a5ef0', '#a958ee',
  '#b752ea', '#c44ce5', '#d047df', '#da44d7', '#e342cd', '#ea43c1', '#ef46b4', '#f24ca6',
]

const SPARKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']
const BARS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

export const FIVE_HOURS = 5 * 3600_000
export const SEVEN_DAYS = 7 * 86400_000

/** Green, lime, yellow, red as the level climbs. */
export function severity(percent: number): string {
  if (percent >= 90) return RED
  if (percent >= 70) return YELLOW
  if (percent >= 50) return LIME
  return GREEN
}

export function width(runs: readonly Run[]): number {
  let total = 0
  for (const run of runs) total += [...run.text].length
  return total
}

/**
 * Ten cells of "▄": the used part in the level's color over a dark track,
 * with a thin "┃" where the window's elapsed time stands (0 to 1), if known.
 */
export function gauge(percent: number, elapsed?: number, cells = 10): Run[] {
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)))
  const mark =
    elapsed === undefined || !Number.isFinite(elapsed)
      ? -1
      : Math.max(0, Math.min(cells - 1, Math.floor(elapsed * cells)))
  const color = severity(percent)
  const runs: Run[] = []
  for (let cell = 0; cell < cells; cell++) {
    const run: Run =
      cell === mark
        ? { text: '┃', color: MARKER }
        : { text: '▄', color: cell < filled ? color : TRACK }
    const last = runs[runs.length - 1]
    if (last !== undefined && last.color === run.color && last.text[0] === run.text) {
      last.text += run.text
    } else {
      runs.push(run)
    }
  }
  return runs
}

/** Eight samples as ▁..█, scaled to the largest sample but never below `floor`. */
export function sparkline(samples: readonly number[], floor: number, length = 8): string {
  const recent = samples.slice(-length)
  const top = Math.max(floor, ...recent)
  const line = recent.map(value => SPARKS[Math.max(0, Math.min(7, Math.round((value / top) * 7)))])
  return (SPARKS[0] ?? '▁').repeat(Math.max(0, length - line.length)) + line.join('')
}

/** One digit 0-8 per band as bars; anything else reads as an empty bar. */
export function bars(digits: string): string {
  return [...digits].map(digit => BARS[Number(digit)] ?? ' ').join('')
}

export function isSpectrumLine(line: string): boolean {
  return /^[0-8]{16}$/.test(line)
}

export function isSilent(digits: string): boolean {
  return /^0*$/.test(digits)
}

/**
 * The cells of a spectrum Raster: one column per band (`scale` columns each),
 * `rows` rows high, each band in its color of the blue-to-pink ramp. Packed as
 * RasterProps says: little-endian u32 triplets [codePoint, fg, bg], base64.
 */
export function spectrumCells(digits: string, rows: number, scale: number): string {
  const columns = 16 * scale
  const words = new Uint32Array(columns * rows * 3)
  const levels = [...digits.padEnd(16, '0')].slice(0, 16).map(digit => Number(digit) || 0)
  for (let row = 0; row < rows; row++) {
    // Row 0 is the top; each row holds 8 steps of the bar.
    const base = (rows - 1 - row) * 8
    for (let column = 0; column < columns; column++) {
      const band = Math.floor(column / scale)
      const step = Math.max(0, Math.min(8, (levels[band] ?? 0) * rows - base))
      const glyph = BARS[step] ?? ' '
      const at = (row * columns + column) * 3
      words[at] = glyph.codePointAt(0) ?? 0x20
      words[at + 1] = parseInt((SPECTRUM[band] ?? '#ffffff').slice(1), 16)
      words[at + 2] = 0x01000000
    }
  }
  const bytes = new Uint8Array(words.buffer)
  let binary = ''
  for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index] ?? 0)
  return btoa(binary)
}

/** The same spectrum as text rows, for surfaces that draw no Raster. */
export function spectrumRows(digits: string, rows: number, scale: number): string[] {
  const levels = [...digits.padEnd(16, '0')].slice(0, 16).map(digit => Number(digit) || 0)
  const out: string[] = []
  for (let row = 0; row < rows; row++) {
    const base = (rows - 1 - row) * 8
    out.push(levels.map(level => (BARS[Math.max(0, Math.min(8, level * rows - base))] ?? ' ').repeat(scale)).join(''))
  }
  return out
}

/** How much of the window has passed, 0 to 1, assuming it began `windowMs` before it resets. */
export function elapsedFraction(resetsAt: string | undefined, windowMs: number | undefined, now: number): number | undefined {
  if (resetsAt === undefined || windowMs === undefined) return undefined
  const end = Date.parse(resetsAt)
  if (!Number.isFinite(end)) return undefined
  return Math.max(0, Math.min(1, 1 - (end - now) / windowMs))
}

/** Usage at the window's end if it keeps its pace: use ÷ elapsed share. */
export function projection(percent: number, elapsed: number | undefined): number | undefined {
  if (elapsed === undefined || elapsed < 0.05) return undefined
  return Math.round(percent / elapsed)
}

/** "↻" time: 45m, 1h20, 3d4h. */
export function untilReset(resetsAt: string | undefined, now: number): string | undefined {
  if (resetsAt === undefined) return undefined
  const end = Date.parse(resetsAt)
  if (!Number.isFinite(end)) return undefined
  const minutes = Math.max(0, Math.round((end - now) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}`
  return `${Math.floor(hours / 24)}d${hours % 24}h`
}

export function windowOf(kind: string): number | undefined {
  if (kind.startsWith('five_hour') || kind === '5h') return FIVE_HOURS
  if (kind.startsWith('seven_day') || kind === '7d') return SEVEN_DAYS
  return undefined
}

/** The runs of one limit: label, gauge, percent, projection and reset. */
export function limitRuns(limit: MonitorLimit, now: number, isWide = false): Run[] {
  const elapsed = elapsedFraction(limit.resetsAt, limit.windowMs, now)
  const projected = projection(limit.percent, elapsed)
  const reset = untilReset(limit.resetsAt, now)
  const runs: Run[] = [{ text: `${limit.label} `, color: LABEL }, ...gauge(limit.percent, elapsed)]
  runs.push({ text: ` ${Math.round(limit.percent)}%`, color: severity(limit.percent) })
  if (projected !== undefined) runs.push({ text: ` →${projected}%`, color: severity(projected), dim: projected < 100 })
  if (reset !== undefined) runs.push({ text: ` ↻${reset}`, dim: true })
  if (isWide && limit.resetsAt !== undefined) runs.push({ text: ` (${clock(limit.resetsAt)})`, dim: true })
  return runs
}

/** "21:40" or "seg 09:00" in the machine's local time zone when it has one. */
export function clock(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const days = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
  return Date.now() + 86400_000 < date.getTime() ? `${days[date.getDay()]} ${time}` : time
}

export function bytes(value: number | undefined, digits = 1): string {
  if (value === undefined || !Number.isFinite(value)) return '?'
  const units = ['B', 'K', 'M', 'G', 'T']
  let unit = 0
  let size = value
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : digits)}${units[unit]}`
}

export function gigabytes(value: number | undefined): string {
  return value === undefined ? '?' : `${(value / 1024 ** 3).toFixed(1)}G`
}

export function tokens(value: number | undefined): string {
  if (value === undefined) return '?'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${Math.round(value / 1000)}k`
  return String(value)
}

export function dollars(value: number | undefined): string {
  if (value === undefined) return '$?'
  return value >= 100 ? `$${value.toFixed(0)}` : `$${value.toFixed(2)}`
}

/** "claude-fable-5-2[1m]" or "claude-opus-4-1-20250805" as "fable-5-2", "opus-4-1". */
export function modelName(model: string | undefined): string | undefined {
  if (model === undefined || model === '') return undefined
  return model
    .replace(/\[.*\]$/, '')
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
}

/** Whether a per-model limit's display name ("Opus", "Fable 5") is the chat's model. */
export function isLimitOfModel(limit: MonitorLimit, model: string | undefined, label: string | undefined): boolean {
  if (limit.model === undefined) return false
  const name = limit.model.toLowerCase()
  if (label !== undefined && label.toLowerCase() === name) return true
  const family = name.split(/[\s-]+/)[0] ?? name
  return model !== undefined && family !== '' && model.toLowerCase().includes(family)
}

/** The limits the per-model endpoint answered, read defensively in either known shape. */
export function parseLimits(json: unknown): MonitorLimit[] {
  const limits: MonitorLimit[] = []
  if (typeof json !== 'object' || json === null) return limits
  const record = json as Record<string, unknown>
  if (Array.isArray(record.limits)) {
    for (const item of record.limits) {
      if (typeof item !== 'object' || item === null) continue
      const raw = item as Record<string, unknown>
      const kind = typeof raw.kind === 'string' ? raw.kind : 'limit'
      const percent = numberOf(raw.percent) ?? numberOf(raw.utilization)
      if (percent === undefined) continue
      const scope = raw.scope as { model?: { display_name?: unknown } } | undefined
      const model = typeof scope?.model?.display_name === 'string' ? scope.model.display_name : undefined
      limits.push({
        key: `api:${kind}:${model ?? ''}`,
        label: model !== undefined ? shortModel(model) : shortKind(kind),
        percent,
        resetsAt: typeof raw.resets_at === 'string' ? raw.resets_at : undefined,
        // A model's own limit is its weekly one, whatever the endpoint names its kind.
        windowMs: windowOf(kind) ?? (model !== undefined ? SEVEN_DAYS : undefined),
        model,
      })
    }
    return limits
  }
  // The older shape: { five_hour: { utilization, resets_at }, seven_day_opus: {...} }
  for (const [kind, value] of Object.entries(record)) {
    if (typeof value !== 'object' || value === null) continue
    const raw = value as Record<string, unknown>
    const percent = numberOf(raw.utilization) ?? numberOf(raw.percent)
    if (percent === undefined) continue
    const suffix = /^seven_day_(opus|sonnet|haiku|fable)$/.exec(kind)?.[1]
    const model = suffix === undefined ? undefined : suffix[0]?.toUpperCase() + suffix.slice(1)
    limits.push({
      key: `api:${kind}`,
      label: model !== undefined ? shortModel(model) : shortKind(kind),
      percent,
      resetsAt: typeof raw.resets_at === 'string' ? raw.resets_at : undefined,
      windowMs: windowOf(kind),
      model,
    })
  }
  return limits
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function shortKind(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  if (kind.startsWith('seven_day_')) return `7d ${kind.slice('seven_day_'.length)}`
  return kind
}

function shortModel(display: string): string {
  return (display.split(/\s+/)[0] ?? display).toLowerCase()
}

/** The cells of the pane's widest label, "↓ Download". */
export const LABEL_CELLS = 10

/** "Disco /", or the name alone where the two do not fit a label. */
export function diskLabel(name: string): string {
  const full = `Disco ${name}`
  if (full.length <= LABEL_CELLS) return full
  return name.length <= LABEL_CELLS ? name : `${name.slice(0, LABEL_CELLS - 1)}…`
}

/** A disk as gauge, percent and size. */
export function diskRuns(disk: MonitorDisk): Run[] {
  const percent = disk.total > 0 ? (disk.used / disk.total) * 100 : 0
  return [
    ...gauge(percent),
    { text: ` ${Math.round(percent)}%`, color: severity(percent) },
    { text: `  ${gigabytesOf(disk.used)} / ${gigabytesOf(disk.total)}`, dim: true },
  ]
}

function gigabytesOf(value: number): string {
  // Disks are sold in decimal units; Finder counts them that way too.
  return value >= 1e12 ? `${(value / 1e12).toFixed(2)} TB` : `${Math.round(value / 1e9)} GB`
}
