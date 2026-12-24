// Linux (and WSL): two Python helpers, run from their source with the
// distribution's own python3 and nothing beyond its standard library.

import type { Platform, Requirement, SupportedHelper } from './platforms'

const PYTHON: Requirement = {
  probe: ['python3', '--version'],
  missing: 'falta o python3 (instale o pacote python3 da sua distribuição)',
}

const CAPTURE: Requirement = {
  probe: ['sh', '-c', 'command -v parec || command -v pw-record'],
  missing: 'falta um capturador de som (instale o pacote pulseaudio-utils, ou o libpulse no Arch)',
}

function python(name: string, requires: Requirement[]): SupportedHelper {
  return {
    source: `linux/${name}.py`,
    requires,
    // -B: no __pycache__ in the plugin's folder.
    run: program => ['python3', '-B', program],
  }
}

export const linux: Platform = {
  helpers: {
    'monitor-sys': python('monitor-sys', [PYTHON]),
    'monitor-audio': python('monitor-audio', [PYTHON, CAPTURE]),
  },
  swapLabel: 'Swap',
  audioNote: 'Ele mostra o som da saída padrão do PulseAudio ou do PipeWire; no WSL, só o dos programas Linux.',
}
