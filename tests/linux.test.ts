import { expect, test } from 'claude-code/testing'

import { diskLabel } from '../hooks/format'
import { platformOf } from '../hooks/platforms'
import type { HelperName, SupportedHelper } from '../hooks/platforms'

function helper(name: HelperName): SupportedHelper {
  const spec = platformOf('linux').helpers[name]
  if ('unsupported' in spec) throw new Error(`Linux has a ${name}`)
  return spec
}

test('both Linux helpers run from their source, with no compiler', async () => {
  for (const name of ['monitor-sys', 'monitor-audio'] as const) {
    expect(helper(name).source).toBe(`linux/${name}.py`)
    expect(helper(name).compile).toBeUndefined()
    expect(helper(name).run('/plugin/helper.py')).toEqual(['python3', '-B', '/plugin/helper.py'])
  }
})

test('the machine reader needs only python3; the audio one also a capture tool', async () => {
  const probes = (name: HelperName) => (helper(name).requires ?? []).map(need => need.probe.join(' '))
  expect(probes('monitor-sys')).toEqual(['python3 --version'])
  expect(probes('monitor-audio')).toEqual(['python3 --version', 'sh -c command -v parec || command -v pw-record'])
})

test('a disk label keeps names apart in the cells a label has', async () => {
  expect(diskLabel('/')).toBe('Disco /')
  expect(diskLabel('home')).toBe('Disco home')
  expect(diskLabel('dados1')).toBe('dados1')
  expect(diskLabel('Backup do trabalho')).toBe('Backup do…')
})
