# Compiles the readers beside this script with the .NET Framework's own C#
# compiler, leaving no program behind, and runs one, which then ends the
# process itself: run.ps1 <reader> [its arguments]
#
# For Windows PowerShell 5.1, which Windows 10 and 11 come with. That sets two
# rules for this folder: C# 5 at most, and plain ASCII in the .ps1 and .cs
# files, since 5.1 reads a file with no BOM in the system's code page.

$ErrorActionPreference = 'Stop'
# Started from PowerShell 7, 5.1 inherits its module path and would load modules it cannot run.
$env:PSModulePath = $PSHOME + '\Modules'
try {
    # 5.1 takes a compiler warning for an error unless told not to.
    Add-Type -IgnoreWarnings -LiteralPath (Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs').FullName
    [MonitorMod.Program]::Main([string[]]$args)
} catch {
    # One line, in UTF-8 whatever the console's code page.
    $why = "$($args[0]): $($_.Exception.Message -replace '\s+', ' ')`n"
    $bytes = [Text.Encoding]::UTF8.GetBytes($why)
    [Console]::OpenStandardError().Write($bytes, 0, $bytes.Length)
    exit 1
}
