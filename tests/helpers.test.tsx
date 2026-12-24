// How register.tsx starts the platform's helpers, with a stand-in for the
// engine: no program runs, each call on `$` is answered here.

import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { platformOf } from '../hooks/platforms'
import type { HelperName, SupportedHelper } from '../hooks/platforms'

const READING = '{"cpu":12.5,"memUsed":8,"memTotal":16}'
const PROTOCOL_ARGS: Record<HelperName, string[]> = {
  'monitor-sys': ['3', '10', '--stdin-lifeline'],
  'monitor-audio': ['--stdin-lifeline'],
}

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]
type Stored = { value: { value?: Record<string, unknown> } | undefined; version: number }
type Answers = {
  /** What `$.session.info()` names. */
  platform: string
  /** Whether the audio switch every chat shares is on. */
  isAudioOn?: boolean
  /** The exit code of every probe and compiler run. */
  exitCode?: number
  /** Whether a compiled binary is already in the data folder. */
  isBuilt?: boolean
  /** The line every helper prints, in place of READING. */
  reading?: string
}

/**
 * Answers every call the mod makes at its start. Each helper it opens prints
 * one machine reading and then stays open until `exit()`.
 */
function standIn(on: On, answers: Answers) {
  const state = new Map<string, Stored>()
  const opened: string[][] = []
  const ran: string[][] = []
  const hasPrinted = new Set<string>()
  const sysStatuses: unknown[] = []
  const clock = mock.clock(on, { now: 1_000_000 })
  let release = () => {}
  let untilExit = new Promise<void>(resolve => (release = resolve))

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.info', () => ({ value: { platform: answers.platform } }) as never)
  on('session.usage', () => ({ value: { context: {}, rateLimits: [] } }) as never)
  on('session.authorize', () => ({ value: null }))
  mock.store(on, { 'audio-enabled': answers.isAudioOn === true })
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  on('state.get', (_, e) => ({ value: state.get(e.key) ?? { value: undefined, version: 0 } }) as never)
  on('state.set', (_, e) => {
    const version = (state.get(e.key)?.version ?? 0) + 1
    state.set(e.key, { value: e.value as Stored['value'], version })
    if (e.key === 'sys') sysStatuses.push(valueOf('sys')?.status)
    return { value: { isSet: true, version } } as never
  })
  on('fs.read', () => ({ value: 'source' }) as never)
  on('fs.exists', () => ({ value: answers.isBuilt !== false }))
  on('fs.rename', () => ({ value: undefined }) as never)
  on('fs.remove', () => ({ value: undefined }) as never)
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: answers.exitCode ?? 0, stdout: '', stderr: 'compiler said no' } } as never
  })
  on('process.open', (_, e) => {
    opened.push([...e.argv])
    return { value: { token: `child-${opened.length}` } } as never
  })
  on('process.read', async (_, e) => {
    const token = String(e.token)
    if (!hasPrinted.has(token)) {
      hasPrinted.add(token)
      return { value: { stream: 'stdout', text: `${answers.reading ?? READING}\n` } } as never
    }
    await untilExit
    return { value: { exit: { code: 0, signal: null } } } as never
  })

  const valueOf = (key: string) => state.get(key)?.value?.value
  /** Every open helper exits; the ones opened after stay open until the next call. */
  const exit = async () => {
    release()
    untilExit = new Promise<void>(resolve => (release = resolve))
    await clock.settle()
  }
  /** Starts an interactive session and lets the first reading settle. */
  const start = async ($: Engine) => {
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await clock.settle()
  }
  return { opened, ran, sysStatuses, valueOf, start, exit, clock }
}

function supported(platform: string, name: HelperName): SupportedHelper | undefined {
  const spec = platformOf(platform).helpers[name]
  return 'unsupported' in spec ? undefined : spec
}

for (const platform of ['macos', 'linux', 'windows']) {
  test(`${platform}: each helper starts as its description says, with the protocol's arguments`, async ($, on) => {
    const engine = standIn(on, { platform, isAudioOn: true })
    await engine.start($)

    const names = (['monitor-sys', 'monitor-audio'] as const).filter(name => supported(platform, name) !== undefined)
    expect(engine.opened.length).toBe(names.length)
    for (const [index, name] of names.entries()) {
      const spec = supported(platform, name)
      const argv = engine.opened[index] ?? []
      const args = PROTOCOL_ARGS[name]
      expect(argv.slice(-args.length)).toEqual(args)
      // The program is the source itself, or the binary built from it.
      const program = spec?.compile === undefined ? `helpers/${spec?.source}` : `/data/bin/${name}-`
      expect(argv.slice(0, -args.length).some(part => part.includes(program))).toBe(true)
    }
    await engine.exit()
  })
}

test('a machine reading reaches the state the band draws', async ($, on) => {
  const engine = standIn(on, { platform: 'macos' })
  await engine.start($)

  expect(engine.opened.length).toBe(1)
  expect(engine.valueOf('sys')).toMatchObject({ status: 'running', cpu: 12.5, memUsed: 8, memTotal: 16 })
  expect(engine.valueOf('history')).toMatchObject({ cpu: [12.5] })
  await engine.exit()
})

test('the pane draws a Windows reading under Windows labels', async ($, on) => {
  // A line as helpers/windows/monitor-sys.cs prints it.
  const reading =
    '{"cpu":12.5,"memUsed":8589934592,"memTotal":17179869184,"swapUsed":1073741824,"swapTotal":2147483648,' +
    '"disks":[{"name":"C:","mount":"C:\\\\","used":250000000000,"total":500000000000}]}'
  const engine = standIn(on, { platform: 'windows', reading })
  await engine.start($)

  const ui = await $.ui.mount({
    plugin: 'monitor',
    surface: 'terminal',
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
  expect(await ui.find({ type: 'Text', text: /Paginação .* 50%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Disco C: .* 50%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /CPU .* 13%/ })).toBeDefined()
  await ui.unmount()
  await engine.exit()
})

test('an unknown platform starts nothing and says it has no reader', async ($, on) => {
  const engine = standIn(on, { platform: 'unknown', isAudioOn: true })
  await engine.start($)

  expect(engine.opened).toEqual([])
  expect(engine.valueOf('sys')).toMatchObject({ status: 'unsupported' })
  expect(engine.valueOf('audio')).toMatchObject({ status: 'unsupported' })
  await engine.exit()
})

for (const [platform, isCompiled] of [['macos', true], ['linux', false]] as const) {
  test(`${platform}: the pane says "building" only where a helper is compiled`, async ($, on) => {
    const engine = standIn(on, { platform, isBuilt: false })
    await engine.start($)

    expect(engine.sysStatuses.includes('building')).toBe(isCompiled)
    expect(engine.valueOf('sys')).toMatchObject({ status: 'running' })
    await engine.exit()
  })
}

test('a missing requirement is told in its own words, and nothing starts', async ($, on) => {
  const engine = standIn(on, { platform: 'macos', isBuilt: false, exitCode: 1 })
  await engine.start($)

  const need = supported('macos', 'monitor-sys')?.requires?.[0]
  const missing = need?.missing
  // The probe ran, and the compiler was never tried.
  expect(engine.ran).toEqual([need?.probe])
  expect(engine.opened).toEqual([])
  expect(engine.valueOf('sys')).toMatchObject({ status: 'error', error: missing })
  await engine.exit()
})

test('a helper that exits is told once and started again 30 s later', async ($, on) => {
  const engine = standIn(on, { platform: 'macos' })
  await engine.start($)
  await engine.exit()

  expect(engine.valueOf('sys')).toMatchObject({ status: 'error' })
  await engine.clock.advance(27_000)
  expect(engine.opened.length).toBe(1)
  await engine.clock.advance(6_000)
  expect(engine.opened.length).toBe(2)
  expect(engine.valueOf('sys')).toMatchObject({ status: 'running' })
  await engine.exit()
})
