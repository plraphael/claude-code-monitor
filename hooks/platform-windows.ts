// Windows: two C# readers, compiled by helpers/windows/run.ps1 at each start.
// They need only the Windows PowerShell 5.1 that Windows comes with.

import type { HelperName, Platform, SupportedHelper } from './platforms'

// By its full path: a bare name could be looked for in the project's folder first.
const POWERSHELL = [
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
]

// An organization's policy wins over the Bypass above, and may also forbid compiling (a constrained language).
// The module path is run.ps1's: see there.
const FAILS_IF_FORBIDDEN =
  "$env:PSModulePath = $PSHOME + '\\Modules'; " +
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage' -or (Get-ExecutionPolicy) -in 'AllSigned','Restricted') { exit 1 }"

function reader(name: HelperName): SupportedHelper {
  return {
    source: 'windows/run.ps1',
    requires: [
      {
        probe: [...POWERSHELL, '-Command', FAILS_IF_FORBIDDEN],
        missing:
          'o Windows PowerShell 5.1 não foi encontrado em C:\\Windows, ou a política deste computador o impede de rodar scripts (nesse caso, fale com quem o administra)',
      },
    ],
    run: program => [...POWERSHELL, '-File', program, name],
  }
}

export const windows: Platform = {
  helpers: { 'monitor-sys': reader('monitor-sys'), 'monitor-audio': reader('monitor-audio') },
  swapLabel: 'Paginação',
  audioNote: 'No Windows ele é experimental: ouve a saída de som padrão e ainda não foi testado num computador real.',
}
