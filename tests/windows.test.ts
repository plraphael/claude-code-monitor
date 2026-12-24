import { expect, test } from 'claude-code/testing'

import { platformOf } from '../hooks/platforms'

const POWERSHELL = [
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
]

// Lines as helpers/windows/monitor-sys.cs prints them.
const FIRST_LINE =
  '{"memUsed":8589934592,"memTotal":17179869184,"swapUsed":1073741824,"swapTotal":2147483648,' +
  '"disks":[{"name":"C:","mount":"C:\\\\","used":250000000000,"total":500000000000}]}\n'
const SECOND_LINE =
  '{"cpu":12.5,"memUsed":8589934592,"memTotal":17179869184,"swapUsed":1073741824,"swapTotal":2147483648,"rx":2048,"tx":512}\n'

test('both Windows readers run through one script, with nothing compiled by the mod', async () => {
  const { helpers, swapLabel } = platformOf('windows')
  for (const name of ['monitor-sys', 'monitor-audio'] as const) {
    const spec = helpers[name]
    if ('unsupported' in spec) throw new Error(`Windows has ${name}`)
    expect(spec.source).toBe('windows/run.ps1')
    expect(spec.compile).toBeUndefined()
    expect(spec.requires?.map(need => need.probe.slice(0, 7))).toEqual([[...POWERSHELL, '-Command']])
    // A path with spaces stays one argument.
    expect(spec.run('C:\\My mods/helpers/windows/run.ps1')).toEqual([
      ...POWERSHELL,
      '-File',
      'C:\\My mods/helpers/windows/run.ps1',
      name,
    ])
  }
  // The pane's labels are 10 columns, a space included.
  expect(swapLabel.length < 10).toBe(true)
})

test('on Windows the pane shows what the reader prints', async ($, on) => {
  const state = new Map<string, unknown>()
  const opened: (readonly string[])[] = []
  // The reader then ends: a drawing waits for what is still running, and the pane keeps the last reading.
  const pieces = [
    { stream: 'stdout', text: FIRST_LINE },
    { stream: 'stdout', text: SECOND_LINE },
    { exit: { code: 0, signal: null } },
  ]
  on('session.info', () => ({ value: { platform: 'windows' } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'monitor' } }))
  on('clock.now', () => ({ value: 0 }))
  on('clock.every', () => ({ value: undefined as never }))
  on('store.get', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined as never }))
  on('state.get', (_, e) => ({ value: { value: state.get(e.key), version: 1 } }))
  on('state.set', (_, e) => {
    state.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } as never }))
  on('process.open', (_, e) => {
    opened.push(e.argv)
    return { value: { token: 'reader' } as never }
  })
  // The toast is the last thing the mod does when a reader ends.
  const isOver = new Promise<void>(resolve => {
    on('ui.toast', () => {
      resolve()
      return { value: undefined as never }
    })
  })
  on('process.read', () => ({ value: pieces.shift() as never }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await isOver

  expect(opened.map(argv => argv.slice(-4))).toEqual([['monitor-sys', '3', '10', '--stdin-lifeline']])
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
})
