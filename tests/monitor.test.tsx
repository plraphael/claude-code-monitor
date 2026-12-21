import { expect, test } from 'claude-code/testing'

import {
  FIVE_HOURS,
  GREEN,
  MARKER,
  RED,
  SEVEN_DAYS,
  TRACK,
  YELLOW,
  bars,
  elapsedFraction,
  gauge,
  isLimitOfModel,
  modelName,
  parseLimits,
  projection,
  sparkline,
  spectrumCells,
  untilReset,
  width,
} from '../hooks/format'

const NOW = Date.parse('2026-12-21T12:00:00Z')

test('a gauge fills by level, marks elapsed time and keeps ten cells', async () => {
  const runs = gauge(42, 0.5)
  expect(width(runs)).toBe(10)
  expect(runs.map(run => run.text).join('')).toBe('▄▄▄▄▄┃▄▄▄▄')
  expect(runs[0]?.color).toBe(GREEN)
  expect(runs.find(run => run.text === '┃')?.color).toBe(MARKER)
  expect(runs[runs.length - 1]?.color).toBe(TRACK)
  expect(gauge(95)[0]?.color).toBe(RED)
  expect(gauge(75)[0]?.color).toBe(YELLOW)
  expect(gauge(0).map(run => run.text).join('')).toBe('▄▄▄▄▄▄▄▄▄▄')
})

test('the sparkline scales to its largest sample, never below the floor', async () => {
  expect(sparkline([0, 25], 25)).toBe('▁▁▁▁▁▁▁█')
  expect(sparkline([10, 10, 10, 10, 10, 10, 10, 10], 25)).toBe('▄▄▄▄▄▄▄▄')
  expect(sparkline([50, 100], 25)).toBe('▁▁▁▁▁▁▅█')
  expect([...sparkline([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 25)].length).toBe(8)
})

test('projection and reset time come from the window ending at resetsAt', async () => {
  // A 5 h window resetting in 1h20: 3h40 of 5h have passed.
  const resetsAt = new Date(NOW + 80 * 60_000).toISOString()
  const elapsed = elapsedFraction(resetsAt, FIVE_HOURS, NOW)
  expect(Math.round((elapsed ?? 0) * 1000)).toBe(733)
  expect(projection(77, elapsed)).toBe(105)
  expect(untilReset(resetsAt, NOW)).toBe('1h20')
  expect(untilReset(new Date(NOW + 45 * 60_000).toISOString(), NOW)).toBe('45m')
  expect(untilReset(new Date(NOW + (3 * 24 + 4) * 3600_000).toISOString(), NOW)).toBe('3d4h')
  // Too early in the window to project.
  expect(projection(1, 0.01)).toBeUndefined()
})

test('the limits endpoint is read in its list shape and its older keyed shape', async () => {
  const listed = parseLimits({
    limits: [
      { kind: 'five_hour', percent: 12, resets_at: '2026-12-21T15:00:00Z' },
      { kind: 'seven_day', percent: 40, resets_at: '2026-12-25T00:00:00Z', scope: { model: { display_name: 'Opus' } } },
      { kind: 'nonsense' },
    ],
  })
  expect(listed.length).toBe(2)
  expect(listed[1]?.label).toBe('opus')
  expect(listed[1]?.model).toBe('Opus')
  expect(parseLimits({ limits: [{ kind: 'weekly_model', percent: 3, scope: { model: { display_name: 'Fable' } } }] })[0]?.windowMs).toBe(SEVEN_DAYS)
  const keyed = parseLimits({ five_hour: { utilization: 5, resets_at: null }, seven_day_opus: { utilization: 61 } })
  expect(keyed.map(limit => limit.label)).toEqual(['5h', 'opus'])
  expect(parseLimits('nope')).toEqual([])
})

test('a per-model limit matches the chat model by family or label', async () => {
  const opus = { key: 'k', label: 'opus', percent: 1, model: 'Opus' }
  expect(isLimitOfModel(opus, 'claude-opus-5-5', undefined)).toBe(true)
  expect(isLimitOfModel(opus, 'claude-fable-5-2', 'Fable 5.2')).toBe(false)
  expect(modelName('claude-fable-5-2[1m]')).toBe('fable-5-2')
  expect(modelName('claude-opus-4-1-20250805')).toBe('opus-4-1')
})

test('spectrum cells pack 16 bands as u32 triplets, and bars draw digits', async () => {
  const cells = spectrumCells('8000000000000004', 1, 1)
  const raw = atob(cells)
  expect(raw.length).toBe(16 * 3 * 4)
  const word = (index: number) =>
    raw.charCodeAt(index * 4) |
    (raw.charCodeAt(index * 4 + 1) << 8) |
    (raw.charCodeAt(index * 4 + 2) << 16) |
    (raw.charCodeAt(index * 4 + 3) << 24)
  expect(word(0)).toBe('█'.codePointAt(0) ?? 0)
  expect(word(2)).toBe(0x01000000)
  expect(word(3)).toBe(0x20)
  expect(word(15 * 3)).toBe('▄'.codePointAt(0) ?? 0)
  expect(atob(spectrumCells('8'.repeat(16), 2, 2)).length).toBe(32 * 2 * 3 * 4)
  expect(bars('0123456780000000')).toBe(' ▁▂▃▄▅▆▇█       ')
})

// Seeded state, as an earlier reading would have left it.
const SEED: Record<string, unknown> = {
  sys: {
    shape: 'sys-1',
    value: {
      status: 'running',
      cpu: 12,
      memUsed: 26e9,
      memTotal: 36e9,
      swapUsed: 2e9,
      swapTotal: 3e9,
      rx: 1_200_000,
      tx: 60_000,
      disks: [{ name: '/', mount: '/System/Volumes/Data', used: 830e9, total: 995e9 }],
    },
  },
  history: { shape: 'history-1', value: { cpu: [5, 10, 12], rx: [1000, 1_200_000], tx: [60_000] } },
  usage: {
    shape: 'usage-1',
    value: {
      limits: [
        { key: 'session:five_hour', label: '5h', percent: 77, resetsAt: new Date(NOW + 80 * 60_000).toISOString(), windowMs: FIVE_HOURS },
      ],
      contextTokens: 68_000,
      contextWindow: 200_000,
      costUsd: 1.23,
    },
  },
  chat: { shape: 'chat-1', value: { model: 'claude-fable-5-2', effort: 'medium' } },
  extra: { shape: 'extra-1', value: { limits: [], error: 'HTTP 404' } },
  audio: { shape: 'audio-1', value: { isEnabled: false, status: 'off', isPlaying: false, frame: '0000000000000000' } },
}

const BAND_PROPS = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 200,
  scroll: { offset: 0, bodyRows: 10 },
  view: {},
} as const

test('the band shows the chat, a limit with projection, the context and the machine', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: SEED[e.key], version: 1 } }))
  on('clock.now', () => ({ value: NOW }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'monitor', surface, component: 'AbovePrompt', props: BAND_PROPS })
    const text = (await ui.find({ type: 'Text', text: /fable-5-2/ }))?.text ?? ''
    expect(text).toContain('fable-5-2 medium')
    expect(text).toContain('5h ▄▄▄▄▄▄▄┃▄▄ 77% →105% ↻1h20')
    expect(text).toContain('ctx 34% 68k')
    expect(text).toContain('$1.23')
    const machine = (await ui.find({ type: 'Text', text: /cpu/ }))?.text ?? ''
    expect(machine).toContain('mem')
    expect(machine).toContain('↓')
    await ui.unmount()
  }
})

test('the pane has its four blocks and says why the per-model limits are missing', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: SEED[e.key], version: 1 } }))
  on('clock.now', () => ({ value: NOW }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'monitor',
      surface,
      component: 'Pane',
      requestId: 'monitor',
      props: {
        title: 'Monitor',
        isFocused: false,
        bodyColumns: 80,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 40 },
        view: {},
      },
    })
    for (const title of ['Uso do Claude', 'Máquina', 'Áudio', 'Rede']) {
      expect(await ui.find({ type: 'Text', text: title })).toBeDefined()
    }
    expect(await ui.find({ type: 'Text', text: /HTTP 404/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Disco \// })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\/monitor-audio liga/ })).toBeDefined()
    await ui.unmount()
  }
})
