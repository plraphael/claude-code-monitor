// monitor: a band above the prompt and a /monitor pane with Claude's usage
// (model, effort, limits, context, cost) and this machine's (CPU, memory, swap,
// disks, network, and what is playing as a spectrum).
//
// Data flow, all off the drawing path:
// - every 3 s a timer reads $.session.usage(); every 30 s also the model and
//   the compaction window; every 5 min the per-model limits endpoint;
// - turn.step tells the model and effort of each request of the main loop;
// - a helper program (monitor-sys) prints a JSON line every 3 s;
// - another (monitor-audio) prints 16 digits per frame while sound plays,
//   repainted with $.ui.blit, no state write per frame.
// Which programs those are is the platform's (platforms.ts); their protocol
// is in helpers/README.md. They are held open with $.process.open, so a
// reload or the session's end takes them down.

import { atom, read, update } from 'claude-code'
import type { ElementConstructor, EngineInterface, Register, RenderElement, TextProps } from 'claude-code'

import type {
  MonitorAudio,
  MonitorChat,
  MonitorExtra,
  MonitorHistory,
  MonitorLimit,
  MonitorSys,
  MonitorUsage,
} from '../types'
import {
  CYAN,
  LABEL_CELLS,
  LABEL,
  RED,
  VIOLET,
  YELLOW,
  bars,
  bytes,
  diskLabel,
  diskRuns,
  dollars,
  gauge,
  gigabytes,
  isLimitOfModel,
  isSilent,
  isSpectrumLine,
  limitRuns,
  modelName,
  parseLimits,
  severity,
  shortKind,
  sparkline,
  spectrumCells,
  spectrumRows,
  tokens,
  width,
  windowOf,
} from './format'
import type { Run } from './format'
import { platformOf } from './platforms'
import type { HelperName, Platform, SupportedHelper } from './platforms'

type Engine = EngineInterface
type Child = Awaited<ReturnType<Engine['process']['open']>>['token']

// Change a tag when that value's fields change: a reload then reads what
// the older code stored as the initial value.
const sys = atom({ plugin: 'monitor', key: 'sys' } as const, { status: 'off', disks: [] } as MonitorSys, {
  shape: 'sys-1',
})
const history = atom({ plugin: 'monitor', key: 'history' } as const, { cpu: [], rx: [], tx: [] } as MonitorHistory, {
  shape: 'history-1',
})
const usage = atom({ plugin: 'monitor', key: 'usage' } as const, { limits: [] } as MonitorUsage, { shape: 'usage-1' })
const chat = atom({ plugin: 'monitor', key: 'chat' } as const, {} as MonitorChat, { shape: 'chat-1' })
const extra = atom({ plugin: 'monitor', key: 'extra' } as const, { limits: [] } as MonitorExtra, { shape: 'extra-1' })
const audio = atom(
  { plugin: 'monitor', key: 'audio' } as const,
  { isEnabled: false, status: 'off', isPlaying: false, frame: '0'.repeat(16) } as MonitorAudio,
  { shape: 'audio-1' },
)

const PANE = 'monitor'
const AUDIO_SWITCH = 'audio-enabled'
const LIMITS_URL = 'https://api.anthropic.com/api/oauth/usage'
const TICK_MS = 3000
const RETRY_MS = 30_000
const HISTORY = 8
const CPU_FLOOR = 25
const NET_FLOOR = 64 * 1024

// Module variables start over at a reload, as the timers and children do.
let ticks = 0
let isReading = false
let isFetchingLimits = false
let isStarted = false
/** Set at the start; until then, the one with no helpers. */
let platform: Platform = platformOf(undefined)
/** The model the last 30 s reading named, to notice a /model switch. */
let breakdownModel: string | undefined
const written = new Map<string, string>()
const toasted = new Set<string>()

type Run$ = {
  phase: 'idle' | 'starting' | 'running'
  token?: Child
  retryAt: number
  hasWarned: boolean
  isStopping: boolean
  stderr: string
}
const helpers: Record<HelperName, Run$> = {
  'monitor-sys': { phase: 'idle', retryAt: 0, hasWarned: false, isStopping: false, stderr: '' },
  'monitor-audio': { phase: 'idle', retryAt: 0, hasWarned: false, isStopping: false, stderr: '' },
}

// The latest values, kept here too so a check needs no state read.
let lastSys: MonitorSys = { status: 'off', disks: [] }
let lastUsage: MonitorUsage = { limits: [] }
let lastExtra: MonitorExtra = { limits: [] }
let lastChat: MonitorChat = {}
let lastAudio: MonitorAudio = { isEnabled: false, status: 'off', isPlaying: false, frame: '0'.repeat(16) }

/** Where each mounted spectrum Raster is, so a frame can be blitted to it. */
type Site = { requestId: string; key: string; rows: number; scale: number }
const sites = new Map<string, Site>()
let frame = '0'.repeat(16)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'monitor',
      description: 'Abre o painel do monitor: uso do Claude, máquina, áudio e rede',
    })
    await $.command.register({
      name: 'monitor-audio',
      description: 'Liga ou desliga o espectro de áudio do monitor em todos os chats',
      argumentHint: '[on|off]',
    })
    if (e.isInteractive) {
      await start($)
    }

    return started
  })

  on('command.run', { command: 'monitor' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'Monitor' })

    return {
      text: opened.isPlaced ? 'Painel do monitor aberto.' : `O painel não pôde abrir: ${opened.reason}`,
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: 'monitor-audio' }, async ($, e) => toggleAudio($, e.args))

  // The effort is only on each request: note it without holding the request.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      void noteStep($, e.model, e.effort)
    }

    return yield* next(e)
  })

  on('session.measure', ($, e, next) => {
    void readUsage($, false)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const [s, past, u, c, x, a, now] = await Promise.all([
      read($, sys),
      read($, history),
      read($, usage),
      read($, chat),
      read($, extra),
      read($, audio),
      $.clock.now(),
    ])

    const claude = claudeBand(u, c, x, now)
    const machine = machineBand(s, past)
    const hasSpectrum = a.isEnabled && a.isPlaying
    const machineWidth = width(machine) + (hasSpectrum ? 20 : 0)
    const isOneRow = width(claude) + 3 + machineWidth <= e.props.bodyColumns

    let spectrum = null
    if (hasSpectrum && e.surface === 'terminal') {
      const { Raster } = $.ui.resolve(e)
      sites.set('band', { requestId: e.requestId, key: 'band-spectrum', rows: 1, scale: 1 })
      spectrum = <Raster key="band-spectrum" columns={16} rows={1} cells={spectrumCells(frame, 1, 1)} />
    } else {
      sites.delete('band')
      if (hasSpectrum) spectrum = <Text>{paint(Text, [{ text: bars(frame), color: VIOLET }])}</Text>
    }

    return (
      <Box flexDirection={isOneRow ? 'row' : 'column'}>
        <Text wrap="truncate-end">{paint(Text, claude)}</Text>
        <Box flexDirection="row">
          {isOneRow && <Text dimColor> │ </Text>}
          <Text wrap="truncate-end">{paint(Text, machine)}</Text>
          {hasSpectrum && <Text color={VIOLET}>  ♪ </Text>}
          {spectrum}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const [s, past, u, c, x, a, now] = await Promise.all([
      read($, sys),
      read($, history),
      read($, usage),
      read($, chat),
      read($, extra),
      read($, audio),
      $.clock.now(),
    ])
    const row = (label: string, runs: Run[]) => (
      <Text wrap="truncate-end">
        <Text color={LABEL}>{label.padEnd(LABEL_CELLS + 1)}</Text>
        {paint(Text, runs)}
      </Text>
    )
    const heading = (title: string) => (
      <Text bold color="#c7d2fe">
        {title}
      </Text>
    )
    const note = (text: string, color?: string) => (
      <Text dimColor={color === undefined} color={color} wrap="wrap">
        {' '.repeat(LABEL_CELLS + 1)}
        {text}
      </Text>
    )

    const { base, models, others } = limitsOf(u, x)
    const contextPercent = contextPercentOf(u)
    const memPercent = percentOf(s.memUsed, s.memTotal)
    const swapPercent = percentOf(s.swapUsed, s.swapTotal)

    let spectrum = null
    if (a.isEnabled && a.isPlaying && e.surface === 'terminal') {
      const { Raster } = $.ui.resolve(e)
      sites.set('pane', { requestId: e.requestId, key: 'pane-spectrum', rows: 2, scale: 2 })
      spectrum = <Raster key="pane-spectrum" columns={32} rows={2} cells={spectrumCells(frame, 2, 2)} />
    } else {
      sites.delete('pane')
      if (a.isEnabled && a.isPlaying) {
        spectrum = (
          <Box flexDirection="column">
            {spectrumRows(frame, 2, 2).map(line => (
              <Text color={VIOLET}>{line}</Text>
            ))}
          </Box>
        )
      }
    }

    return (
      <Box flexDirection="column" gap={0}>
        {heading('Uso do Claude')}
        {row('Modelo', [
          { text: modelName(c.model) ?? '?', bold: true },
          { text: c.modelLabel !== undefined ? ` (${c.modelLabel})` : '', dim: true },
        ])}
        {row('Esforço', [{ text: c.effort ?? '— (aparece no primeiro pedido)', dim: c.effort === undefined }])}
        {[...base, ...models, ...others].map(limit => row(limit.label, limitRuns(limit, now, true).slice(1)))}
        {base.length === 0 && note('Os limites da sua conta aparecem após a primeira resposta do modelo.')}
        {x.error !== undefined &&
          note(
            `Limites por modelo: ${x.error}${x.okAt !== undefined ? ` (mostrando a leitura de ${ago(x.okAt, now)})` : ''}`,
            YELLOW,
          )}
        {row('Contexto', [
          ...(contextPercent !== undefined ? gauge(contextPercent) : []),
          { text: contextPercent !== undefined ? ` ${contextPercent}%` : '?', color: severity(contextPercent ?? 0) },
          { text: `  ${tokens(u.contextTokens)} / ${tokens(u.contextWindow)}`, dim: true },
          { text: '  (janela de compactação)', dim: true },
        ])}
        {row('Custo', [{ text: dollars(u.costUsd) }, { text: '  estimativa local, não é a fatura', dim: true }])}
        {note('▄ uso   ┃ tempo decorrido da janela   →N% projeção para o fim da janela   ↻ tempo até zerar')}
        <Text> </Text>
        {heading('Máquina')}
        {s.status !== 'running' && note(machineStatus(s), s.status === 'error' ? RED : undefined)}
        {row('CPU', [
          { text: sparkline(past.cpu, CPU_FLOOR), color: severity(s.cpu ?? 0) },
          { text: ` ${s.cpu !== undefined ? Math.round(s.cpu) : '?'}%`, color: severity(s.cpu ?? 0) },
        ])}
        {row('Memória', [
          ...gauge(memPercent ?? 0),
          { text: ` ${memPercent ?? '?'}%`, color: severity(memPercent ?? 0) },
          { text: `  ${gigabytes(s.memUsed)} / ${gigabytes(s.memTotal)}`, dim: true },
        ])}
        {row(platform.swapLabel, [
          ...gauge(swapPercent ?? 0),
          { text: ` ${swapPercent ?? 0}%`, color: severity(swapPercent ?? 0) },
          { text: `  ${gigabytes(s.swapUsed)} / ${gigabytes(s.swapTotal)}`, dim: true },
        ])}
        {s.disks.map(disk => row(diskLabel(disk.name), diskRuns(disk)))}
        {s.diskError !== undefined && note(`Discos: ${s.diskError}`, YELLOW)}
        <Text> </Text>
        {heading('Áudio')}
        {spectrum ?? note(audioStatus(a))}
        {a.isEnabled && a.status === 'running' && a.error !== undefined && note(a.error, YELLOW)}
        <Text> </Text>
        {heading('Rede')}
        {row('↓ Download', [
          { text: sparkline(past.rx, NET_FLOOR), color: CYAN },
          { text: `  ${bytes(s.rx)}/s`, color: CYAN },
        ])}
        {row('↑ Upload', [
          { text: sparkline(past.tx, NET_FLOOR), color: VIOLET },
          { text: `  ${bytes(s.tx)}/s`, color: VIOLET },
        ])}
      </Box>
    )
  })
}

// MARK: drawing helpers (pure)

/** Runs as nested Texts, each in its color. */
function paint(Text: ElementConstructor<TextProps>, runs: readonly Run[]): RenderElement[] {
  return runs.map(run => (
    <Text color={run.color} dimColor={run.dim} bold={run.bold}>
      {run.text}
    </Text>
  ))
}

function claudeBand(u: MonitorUsage, c: MonitorChat, x: MonitorExtra, now: number): Run[] {
  const runs: Run[] = []
  const name = modelName(c.model)
  if (name !== undefined) runs.push({ text: name, bold: true })
  if (c.effort !== undefined) runs.push({ text: ` ${c.effort}`, dim: true })
  const { base, models } = limitsOf(u, x)
  const ofModel = models.find(limit => isLimitOfModel(limit, c.model, c.modelLabel))
  for (const limit of [...base, ...(ofModel !== undefined ? [ofModel] : [])]) {
    if (runs.length > 0) runs.push({ text: '  ' })
    runs.push(...limitRuns(limit, now))
  }
  const percent = contextPercentOf(u)
  if (percent !== undefined || u.contextTokens !== undefined) {
    runs.push({ text: '  ctx ', color: LABEL })
    runs.push({ text: `${percent ?? '?'}%`, color: severity(percent ?? 0) })
    runs.push({ text: ` ${tokens(u.contextTokens)}`, dim: true })
  }
  if (u.costUsd !== undefined) runs.push({ text: `  ${dollars(u.costUsd)}` })
  return runs
}

function machineBand(s: MonitorSys, past: MonitorHistory): Run[] {
  if (s.status === 'error') return [{ text: 'máquina: erro (/monitor)', color: RED }]
  if (s.status === 'unsupported') return [{ text: 'máquina: sem leitor neste sistema', dim: true }]
  if (s.cpu === undefined) return [{ text: 'máquina: iniciando…', dim: true }]
  const memPercent = percentOf(s.memUsed, s.memTotal) ?? 0
  return [
    { text: 'cpu ', color: LABEL },
    { text: sparkline(past.cpu, CPU_FLOOR), color: severity(s.cpu ?? 0) },
    { text: ` ${Math.round(s.cpu ?? 0)}%`, color: severity(s.cpu ?? 0) },
    { text: '  mem ', color: LABEL },
    ...gauge(memPercent),
    { text: ` ${memPercent}% ${gigabytes(s.memUsed)}`, color: severity(memPercent) },
    { text: '  ↓', color: CYAN },
    { text: sparkline(past.rx, NET_FLOOR), color: CYAN },
    { text: ` ${bytes(s.rx)}`, color: CYAN },
  ]
}

/** 5h and 7d (the session's reading first, else the endpoint's), per-model weeks, the rest. */
function limitsOf(u: MonitorUsage, x: MonitorExtra) {
  const fromEndpoint = (kind: string) =>
    x.limits.find(limit => limit.model === undefined && limit.key.startsWith(`api:${kind}`))
  const base: MonitorLimit[] = []
  for (const kind of ['five_hour', 'seven_day']) {
    const limit = u.limits.find(one => one.key === `session:${kind}`) ?? fromEndpoint(kind)
    if (limit !== undefined) base.push(limit)
  }
  const models = x.limits.filter(limit => limit.model !== undefined)
  const others = [
    ...u.limits.filter(limit => !['session:five_hour', 'session:seven_day'].includes(limit.key)),
    ...x.limits.filter(
      limit => limit.model === undefined && !/^api:(five_hour|seven_day)(:|$)/.test(limit.key),
    ),
  ]
  return { base, models, others }
}

function contextPercentOf(u: MonitorUsage): number | undefined {
  return percentOf(u.contextTokens, u.contextWindow)
}

function percentOf(part: number | undefined, whole: number | undefined): number | undefined {
  if (part === undefined || whole === undefined || whole <= 0) return undefined
  return Math.round((part / whole) * 100)
}

function ago(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000)
  return minutes < 1 ? 'agora' : `${minutes} min atrás`
}

function machineStatus(s: MonitorSys): string {
  if (s.status === 'building') return 'Compilando o leitor da máquina (só na primeira vez)…'
  if (s.status === 'error') return `Leitor da máquina parado: ${s.error ?? 'motivo desconhecido'}. Nova tentativa a cada 30 s.`
  if (s.status === 'unsupported') return `Sem leitor da máquina neste sistema: ${s.error ?? 'motivo desconhecido'}.`
  return 'Iniciando o leitor da máquina…'
}

function audioStatus(a: MonitorAudio): string {
  if (!a.isEnabled) return 'Desligado. /monitor-audio liga o espectro em todos os chats.'
  if (a.status === 'building') return 'Compilando o leitor de áudio (só na primeira vez)…'
  if (a.status === 'error') return `Leitor de áudio parado: ${a.error ?? 'motivo desconhecido'}. Nova tentativa a cada 30 s.`
  if (a.status === 'unsupported') return `Sem espectro neste sistema: ${a.error ?? 'motivo desconhecido'}.`
  if (a.status === 'running') return 'Silêncio.'
  return 'Iniciando…'
}

// MARK: state writes

/** Whether a value differs from the last one written under `name`: an idle reading then redraws nothing. */
function isNew(name: string, value: unknown): boolean {
  const text = JSON.stringify(value)
  if (written.get(name) === text) return false
  written.set(name, text)
  return true
}

async function setSys($: Engine, value: MonitorSys): Promise<void> {
  lastSys = value
  if (isNew('sys', value)) await update($, sys, () => value)
}

async function setAudio($: Engine, change: Partial<MonitorAudio>): Promise<void> {
  const value = { ...lastAudio, ...change }
  lastAudio = value
  if (isNew('audio', value)) await update($, audio, () => value)
}

async function setChat($: Engine, change: Partial<MonitorChat>): Promise<void> {
  const value = { ...lastChat, ...change }
  lastChat = value
  if (isNew('chat', value)) await update($, chat, () => value)
}

// MARK: start and the 3 s reading

async function start($: Engine): Promise<void> {
  if (isStarted) return
  isStarted = true
  platform = platformOf((await $.session.info()).platform)
  lastChat = await read($, chat)
  lastAudio = { ...(await read($, audio)), isPlaying: false, status: 'off' }
  lastSys = { ...(await read($, sys)), status: 'off' }
  $.clock.every(TICK_MS, () => {
    void tick($)
  })
  void tick($)
}

async function tick($: Engine): Promise<void> {
  if (isReading) return
  isReading = true
  try {
    ticks += 1
    const isFirst = ticks === 1
    // Each source on its own: one failing leaves the others running.
    await readUsage($, isFirst || ticks % 10 === 0).catch(error => $.ui.log(`monitor: uso: ${message(error)}`, { to: 'debug' }))
    if (isFirst || ticks % 100 === 0) void readLimits($)
    await keepSys($).catch(error => $.ui.log(`monitor: máquina: ${message(error)}`, { to: 'debug' }))
    await keepAudio($).catch(error => $.ui.log(`monitor: áudio: ${message(error)}`, { to: 'debug' }))
    warnPast90($)
  } finally {
    isReading = false
  }
}

async function readUsage($: Engine, withModel: boolean): Promise<void> {
  const now = await $.session.usage(withModel ? { breakdown: 'summary' } : undefined)
  const breakdown = now.context.breakdown
  const limits: MonitorLimit[] = now.rateLimits.map(limit => ({
    key: `session:${limit.kind}`,
    label: shortKind(limit.kind),
    percent: limit.percentUsed,
    resetsAt: limit.resetsAt,
    windowMs: windowOf(limit.kind),
  }))
  lastUsage = {
    limits,
    contextTokens: now.context.tokens ?? breakdown?.totalTokens ?? lastUsage.contextTokens,
    contextWindow: breakdown?.rawMaxTokens ?? lastUsage.contextWindow,
    costUsd: now.cost?.usd,
  }
  const value = lastUsage
  if (isNew('usage', value)) await update($, usage, () => value)
  if (breakdown !== undefined) {
    // A request's own model (turn.step) stands until this 30 s reading sees
    // another one: then /model switched it, and the old effort no longer holds.
    const hasSwitched = breakdownModel !== undefined && breakdown.model !== breakdownModel
    breakdownModel = breakdown.model
    await setChat($, {
      model: hasSwitched ? breakdown.model : lastChat.model ?? breakdown.model,
      modelLabel: breakdown.modelLabel ?? lastChat.modelLabel,
      ...(hasSwitched ? { effort: undefined } : {}),
    })
  }
}

async function noteStep($: Engine, model: string, effort: string | number | undefined): Promise<void> {
  await setChat($, { model, effort: effort === undefined ? undefined : String(effort) })
}

/** The per-model limits. Undocumented endpoint: on failure keep the last good reading and say why. */
async function readLimits($: Engine): Promise<void> {
  if (isFetchingLimits) return
  isFetchingLimits = true
  try {
    const authorization = await $.session.authorize()
    if (authorization === null) {
      lastExtra = { ...lastExtra, error: 'sem credencial da Anthropic nesta sessão' }
    } else {
      const response = await $.http.fetch(LIMITS_URL, {
        headers: { 'anthropic-beta': 'oauth-2025-04-20' },
        auth: authorization.handle,
        timeoutMs: 15_000,
      })
      if (!response.ok) {
        lastExtra = { ...lastExtra, error: `HTTP ${response.status}` }
      } else {
        const limits = parseLimits(JSON.parse(response.text))
        lastExtra = limits.length > 0
          ? { limits, okAt: await $.clock.now() }
          : { ...lastExtra, error: 'resposta sem limites reconhecíveis' }
      }
    }
  } catch (error) {
    lastExtra = { ...lastExtra, error: message(error) }
  } finally {
    isFetchingLimits = false
  }
  const value = lastExtra
  if (isNew('extra', value)) await update($, extra, () => value)
}

/** One toast per crossing of 90%, for the memory and each limit. */
function warnPast90($: Engine): void {
  const levels: { key: string; label: string; percent: number | undefined }[] = [
    { key: 'mem', label: 'Memória', percent: percentOf(lastSys.memUsed, lastSys.memTotal) },
    ...limitsOf(lastUsage, lastExtra).base.map(limit => ({ key: limit.key, label: `Limite ${limit.label}`, percent: limit.percent })),
    ...lastExtra.limits
      .filter(limit => limit.model !== undefined)
      .map(limit => ({ key: limit.key, label: `Limite semanal ${limit.model}`, percent: limit.percent })),
  ]
  for (const level of levels) {
    if (level.percent === undefined) continue
    if (level.percent >= 90 && !toasted.has(level.key)) {
      toasted.add(level.key)
      $.ui.toast(`${level.label} acima de 90% (${Math.round(level.percent)}%)`)
    } else if (level.percent < 90) {
      toasted.delete(level.key)
    }
  }
}

// MARK: helpers (the platform's readers)

/** Rejects with what to tell the person when something the helper needs is not there. */
async function checkRequirements($: Engine, spec: SupportedHelper): Promise<void> {
  for (const need of spec.requires ?? []) {
    // A probe that cannot start is as good as one that fails.
    const found = await $.process.run(need.probe).catch(() => undefined)
    if (found?.exitCode !== 0) throw new Error(need.missing)
  }
}

/**
 * The program that runs a helper: its source as it is or, where the platform
 * compiles it, a binary built into the plugin's data folder under the
 * source's hash. An edit to the source then builds anew, and no binary is
 * kept anywhere the mod could not rebuild it from. `onBuild` is called only
 * when a build is about to start.
 */
async function programOf(
  $: Engine,
  name: HelperName,
  spec: SupportedHelper,
  onBuild: () => Promise<void>,
): Promise<string> {
  const source = `${$.plugin.root}/helpers/${spec.source}`
  if (spec.compile === undefined) {
    await checkRequirements($, spec)
    return source
  }
  const text = await $.fs.read(source)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const hash = [...digest.slice(0, 6)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  const env = await $.process.hookEnv()
  const folder = `${env.CLAUDE_PLUGIN_DATA ?? `${$.plugin.root}/.build`}/bin`
  const binary = `${folder}/${name}-${hash}`
  if (await $.fs.exists(binary)) return binary

  await checkRequirements($, spec)
  await onBuild()
  await $.process.run(['/bin/mkdir', '-p', folder])
  const partial = `${binary}.${crypto.randomUUID()}.partial`
  const built = await $.process.run(spec.compile(source, partial), { timeoutMs: 300_000 })
  if (built.exitCode !== 0) {
    await $.fs.remove(partial).catch(() => undefined)
    throw new Error(`a compilação falhou: ${lastLine(built.stderr)}`)
  }
  // Two chats building at once each rename their own copy: the last one wins, whole.
  await $.fs.rename(partial, binary)
  return binary
}

/** Starts the machine reader if it is not running and its retry time has come. */
async function keepSys($: Engine): Promise<void> {
  const spec = platform.helpers['monitor-sys']
  if ('unsupported' in spec) return setSys($, { ...lastSys, status: 'unsupported', error: spec.unsupported })
  const run = helpers['monitor-sys']
  // Check and claim with no await between: a tick and a command cannot both start it.
  const now = await $.clock.now()
  if (run.phase !== 'idle' || now < run.retryAt) return
  run.phase = 'starting'
  void runHelper($, 'monitor-sys', spec, ['3', '10', '--stdin-lifeline'])
}

/** Applies the switch every chat shares: starts or stops the audio reader. */
async function keepAudio($: Engine): Promise<void> {
  const isEnabled = (await $.store.get(AUDIO_SWITCH)) === true
  if (isEnabled !== lastAudio.isEnabled) {
    await setAudio($, { isEnabled, isPlaying: false, status: 'off', error: undefined })
  }
  const run = helpers['monitor-audio']
  if (!isEnabled) {
    if (run.token !== undefined) await stopHelper($, 'monitor-audio')
    return
  }
  const spec = platform.helpers['monitor-audio']
  if ('unsupported' in spec) return setAudio($, { status: 'unsupported', error: spec.unsupported })
  // Check and claim with no await between: a tick and a command cannot both start it.
  const now = await $.clock.now()
  if (run.phase !== 'idle' || now < run.retryAt) return
  run.phase = 'starting'
  void runHelper($, 'monitor-audio', spec, ['--stdin-lifeline'])
}

async function stopHelper($: Engine, name: HelperName): Promise<void> {
  const run = helpers[name]
  run.isStopping = true
  if (run.token !== undefined) await $.process.close({ token: run.token }).catch(() => undefined)
}

/** Runs one helper until it ends, feeding its lines; on its own end, says why once and retries in 30 s. */
async function runHelper($: Engine, name: HelperName, spec: SupportedHelper, args: string[]): Promise<void> {
  const run = helpers[name]
  run.phase = 'starting'
  run.isStopping = false
  run.stderr = ''
  const isSys = name === 'monitor-sys'
  let reason = ''
  // An earlier failure stays told until the helper runs or fails anew.
  const tell = (status: 'building' | 'running') =>
    isSys ? setSys($, { ...lastSys, status, error: undefined }) : setAudio($, { status, error: undefined })
  try {
    const program = await programOf($, name, spec, () => tell('building'))
    const { token } = await $.process.open({ argv: [...spec.run(program), ...args] })
    run.token = token
    run.phase = 'running'
    await tell('running')

    let pending = ''
    for (;;) {
      const piece = await $.process.read({ token })
      if ('exit' in piece) {
        const { code, signal } = piece.exit
        reason = signal !== null ? `encerrado por ${signal}` : `saiu com código ${code}`
        break
      }
      if (!('text' in piece)) continue
      if (piece.stream === 'stderr') {
        run.stderr = (run.stderr + piece.text).slice(-2000)
        if (!isSys) await setAudio($, { error: lastLine(run.stderr).replace(/^monitor-audio: /, '') })
        continue
      }
      pending += piece.text
      let end = pending.indexOf('\n')
      while (end >= 0) {
        const line = pending.slice(0, end).trim()
        pending = pending.slice(end + 1)
        if (isSys) await takeSysLine($, line)
        else await takeAudioLine($, line)
        end = pending.indexOf('\n')
      }
      if (pending.length > 65_536) pending = ''
    }
  } catch (error) {
    reason = message(error)
  }
  run.token = undefined
  run.phase = 'idle'
  if (!isSys) sites.clear()
  if (run.isStopping) {
    if (!isSys) await setAudio($, { status: 'off', isPlaying: false, error: undefined })
    return
  }
  const why = [reason, lastLine(run.stderr).replace(/^monitor-(sys|audio): /, '')].filter(Boolean).join(': ')
  run.retryAt = (await $.clock.now()) + RETRY_MS
  if (isSys) await setSys($, { ...lastSys, status: 'error', error: why })
  else await setAudio($, { status: 'error', isPlaying: false, error: why })
  if (!run.hasWarned) {
    run.hasWarned = true
    $.ui.toast(`monitor: o leitor ${isSys ? 'da máquina' : 'de áudio'} parou (${why}); nova tentativa a cada 30 s`)
  }
}

async function takeSysLine($: Engine, line: string): Promise<void> {
  let reading: Partial<MonitorSys> & { disks?: MonitorSys['disks'] }
  try {
    reading = JSON.parse(line) as typeof reading
  } catch {
    return
  }
  if (typeof reading !== 'object' || reading === null) return
  helpers['monitor-sys'].hasWarned = false
  const next: MonitorSys = {
    status: 'running',
    at: await $.clock.now(),
    cpu: reading.cpu,
    memUsed: reading.memUsed,
    memTotal: reading.memTotal,
    swapUsed: reading.swapUsed,
    swapTotal: reading.swapTotal,
    rx: reading.rx,
    tx: reading.tx,
    // Disks come every tenth reading: keep the last ones in between.
    disks: Array.isArray(reading.disks) ? reading.disks : lastSys.disks,
    diskError: Array.isArray(reading.disks) ? reading.diskError : reading.diskError ?? lastSys.diskError,
  }
  await update($, history, old => ({
    cpu: next.cpu !== undefined ? [...old.cpu, next.cpu].slice(-HISTORY) : old.cpu,
    rx: next.rx !== undefined ? [...old.rx, next.rx].slice(-HISTORY) : old.rx,
    tx: next.tx !== undefined ? [...old.tx, next.tx].slice(-HISTORY) : old.tx,
  }))
  await setSys($, next)
}

async function takeAudioLine($: Engine, line: string): Promise<void> {
  if (!isSpectrumLine(line)) return
  helpers['monitor-audio'].hasWarned = false
  const isPlaying = !isSilent(line)
  frame = line
  if (isPlaying !== lastAudio.isPlaying) {
    // A state write only when sound starts or stops: it mounts or unmounts the Raster.
    await setAudio($, { isPlaying, frame: line })
    return
  }
  if (!isPlaying) return
  for (const [name, site] of sites) {
    const cells = spectrumCells(line, site.rows, site.scale)
    void $.ui
      .blit({ requestId: site.requestId, key: site.key, cells, columns: 16 * site.scale, rows: site.rows })
      .then(result => {
        if (result.deny !== undefined) sites.delete(name)
      })
      .catch(() => sites.delete(name))
  }
}

async function toggleAudio($: Engine, args: string) {
  const word = args.trim().toLowerCase()
  const current = (await $.store.get(AUDIO_SWITCH)) === true
  const isEnabled = ['on', 'ligar', 'liga', '1'].includes(word)
    ? true
    : ['off', 'desligar', 'desliga', '0'].includes(word)
      ? false
      : !current
  await $.store.set(AUDIO_SWITCH, isEnabled)
  if (isStarted) await keepAudio($)
  const spec = platform.helpers['monitor-audio']
  const note = 'unsupported' in spec ? `Neste sistema ele não aparece: ${spec.unsupported}.` : platform.audioNote
  return {
    text: isEnabled
      ? `Espectro de áudio ligado em todos os chats. ${note}`.trim()
      : 'Espectro de áudio desligado em todos os chats.',
    isTextDisplayOnly: true as const,
  }
}

function lastLine(text: string): string {
  return text.trim().split('\n').pop()?.trim().slice(0, 300) ?? ''
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

