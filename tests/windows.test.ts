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
