// Linux (and WSL): no helpers yet.

import type { Platform } from './platforms'

const MISSING = { unsupported: 'ainda não há leitor para Linux' }

export const linux: Platform = {
  helpers: { 'monitor-sys': MISSING, 'monitor-audio': MISSING },
  swapLabel: 'Swap',
  audioNote: '',
}
