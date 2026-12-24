import { expect, test } from 'claude-code/testing'

import { platformOf } from '../hooks/platforms'

test('a platform names how its helpers run, and an unknown one has none', async () => {
  const sys = platformOf('macos').helpers['monitor-sys']
  if ('unsupported' in sys) throw new Error('macOS has a machine reader')
  expect(sys.source).toBe('macos/monitor-sys.swift')
  expect(sys.compile?.('in.swift', 'out')).toEqual(['/usr/bin/swiftc', '-O', '-o', 'out', 'in.swift'])
  expect(sys.run('/data/bin/monitor-sys-abc')).toEqual(['/data/bin/monitor-sys-abc'])

  expect(platformOf('wsl')).toBe(platformOf('linux'))
  expect('unsupported' in platformOf('plan9').helpers['monitor-audio']).toBe(true)
  expect('unsupported' in platformOf(undefined).helpers['monitor-sys']).toBe(true)
})
