// What differs between operating systems: the helper programs that read the
// machine and the audio, how each is built and started, and two wordings.
// Pure data: register.tsx does the running. One file per platform, beside
// this one; every helper speaks the protocol in helpers/README.md.

import { linux } from './platform-linux'
import { macos } from './platform-macos'
import { windows } from './platform-windows'

export type HelperName = 'monitor-sys' | 'monitor-audio'

/** A command that exits 0 when something a helper needs is there, and what to tell the person when it is not. */
export type Requirement = { probe: string[]; missing: string }

export type SupportedHelper = {
  /** Its source, a path under helpers/. */
  source: string
  requires?: Requirement[]
  /** The compiler's argv, where the source is compiled once into the plugin's data folder. */
  compile?: (source: string, output: string) => string[]
  /** The argv that starts it: `program` is the compiled binary, or the source where nothing is compiled. */
  run: (program: string) => string[]
}

/** How a platform provides one helper, or why it has none. */
export type HelperSpec = SupportedHelper | { unsupported: string }

export type Platform = {
  helpers: Record<HelperName, HelperSpec>
  /** What the pane calls swap here. */
  swapLabel: string
  /** What turning the spectrum on tells the person here: a permission to grant, a package to have. */
  audioNote: string
}

const UNKNOWN = { unsupported: 'sistema operacional não reconhecido' }

const PLATFORMS: Record<string, Platform> = { macos, linux, wsl: linux, windows }

/** The platform `$.session.info()` names; one with no helpers for a name not known here. */
export function platformOf(name: string | undefined): Platform {
  return (
    PLATFORMS[name ?? ''] ?? {
      helpers: { 'monitor-sys': UNKNOWN, 'monitor-audio': UNKNOWN },
      swapLabel: 'Swap',
      audioNote: '',
    }
  )
}
