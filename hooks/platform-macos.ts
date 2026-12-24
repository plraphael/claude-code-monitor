// macOS: two Swift helpers, compiled on first use with the Xcode command line tools.

import type { Platform, SupportedHelper } from './platforms'

function swift(name: string): SupportedHelper {
  return {
    source: `macos/${name}.swift`,
    requires: [
      {
        probe: ['/usr/bin/xcode-select', '-p'],
        missing: 'faltam as ferramentas de linha de comando do Xcode (xcode-select --install)',
      },
    ],
    compile: (source, output) => ['/usr/bin/swiftc', '-O', '-o', output, source],
    run: program => [program],
  }
}

export const macos: Platform = {
  helpers: { 'monitor-sys': swift('monitor-sys'), 'monitor-audio': swift('monitor-audio') },
  swapLabel: 'Swap',
  audioNote: 'No macOS, o app do terminal precisa da permissão "Gravação de áudio do sistema".',
}
