// Windows: no helpers yet.

import type { Platform } from './platforms'

const MISSING = { unsupported: 'ainda não há leitor para Windows' }

export const windows: Platform = {
  helpers: { 'monitor-sys': MISSING, 'monitor-audio': MISSING },
  swapLabel: 'Swap',
  audioNote: '',
}
