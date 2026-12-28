param([string]$Compiler = 'gcc', [switch]$Debug, [string]$ResourceCompiler = 'windres', [switch]$SelfTest)
$ErrorActionPreference = 'Stop'
$outputDirectory = Join-Path $PSScriptRoot 'build'
$outputName = if ($SelfTest) { 'LurukaPS-selftest.exe' } else { 'LurukaPS.exe' }
New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
$watermarkSource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'watermark.lua'), [Text.Encoding]::UTF8)
$watermarkWords = foreach ($character in $watermarkSource.ToCharArray()) { '0x{0:x4}' -f [int]$character }
$watermarkHeader = 'static const uint16_t watermark_script[] = {' + ($watermarkWords -join ',') + ',0};'
[IO.File]::WriteAllText((Join-Path $outputDirectory 'watermark_script.h'), $watermarkHeader, [Text.Encoding]::ASCII)
$touchSource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'touch_mode.lua'), [Text.Encoding]::UTF8)
$touchWords = foreach ($character in $touchSource.ToCharArray()) { '0x{0:x4}' -f [int]$character }
$touchHeader = 'static const uint16_t touch_mode_script[] = {' + ($touchWords -join ',') + ',0};'
[IO.File]::WriteAllText((Join-Path $outputDirectory 'touch_mode_script.h'), $touchHeader, [Text.Encoding]::ASCII)
# Embed the application icon and original Unity host's DPI policy.
$manifestObject = Join-Path $outputDirectory 'shell.res.o'
& $ResourceCompiler '--include-dir' $PSScriptRoot '--input' (Join-Path $PSScriptRoot 'shell.rc') `
    '--output' $manifestObject '--output-format=coff' '--target=pe-x86-64'
if ($LASTEXITCODE -ne 0) { throw "Resource compiler failed with exit code $LASTEXITCODE" }
# Static MinGW runtimes also cover the POSIX toolchain's winpthread TLS helpers.
# Windows system DLLs remain normal PE imports; no compiler DLL is shipped.
$compilerArgs = @('-std=c11', '-Wall', '-Wextra', '-Werror', '-municode', '-mwindows', '-static',
    (Join-Path $PSScriptRoot 'shell.c'), $manifestObject, '-o', (Join-Path $outputDirectory $outputName),
    '-lshell32', '-luser32', '-lgdi32', '-lmsimg32', '-lcomctl32', '-luxtheme', '-lole32', '-lwindowscodecs', '-luuid')
if ($SelfTest) { $compilerArgs += @('-DSHELL_SELF_TEST', '-ladvapi32') }
if ($Debug) { $compilerArgs += @('-O0', '-g') } else { $compilerArgs += @('-O2', '-s') }
$specsFile = $null
# Newer MinGW GCC specs add a default manifest even though shell.rc supplies one.
# Preserve every other endfile setting and the shell's existing DPI/OS policy.
$compilerSpecs = @(& $Compiler '-dumpspecs')
if ($LASTEXITCODE -ne 0) { throw 'Cannot read compiler specs' }
$endfileIndex = [Array]::IndexOf($compilerSpecs, '*endfile:')
$defaultManifest = '%{!shared:%:if-exists(default-manifest.o%s)}'
if ($endfileIndex -ge 0 -and $compilerSpecs[$endfileIndex + 1].Contains($defaultManifest)) {
    $specsFile = Join-Path $outputDirectory 'shell-endfile.specs'
    $endfile = $compilerSpecs[$endfileIndex + 1].Replace($defaultManifest, '')
    [IO.File]::WriteAllText($specsFile, "*endfile:`n$endfile`n`n", [Text.Encoding]::ASCII)
    $compilerArgs += "-specs=$specsFile"
}
try {
    & $Compiler @compilerArgs
    if ($LASTEXITCODE -ne 0) { throw "C compiler failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item -LiteralPath $manifestObject -Force -ErrorAction SilentlyContinue
    if ($specsFile) { Remove-Item -LiteralPath $specsFile -Force -ErrorAction SilentlyContinue }
}
# Reject accidentally reintroduced dynamic compiler runtimes in either build.
$binaryInspector = & $Compiler '-print-prog-name=objdump'
if ($LASTEXITCODE -ne 0 -or !$binaryInspector) { throw 'Cannot locate the compiler PE import inspector' }
$binaryInfo = & $binaryInspector '-p' (Join-Path $outputDirectory $outputName)
if ($LASTEXITCODE -ne 0) { throw "Cannot inspect output PE imports (exit $LASTEXITCODE)" }
$importNames = @($binaryInfo | Select-String 'DLL Name:\s*(\S+)' | ForEach-Object { $_.Matches[0].Groups[1].Value })
if (!$importNames.Count) { throw 'PE import inspection did not return DLL names' }
$externalRuntimes = @($importNames | Where-Object { $_ -match '^(libwinpthread|libgcc_s_|libstdc\+\+|libssp-|libgomp-|libatomic-|libquadmath-).*\.dll$' })
if ($externalRuntimes.Count) { throw "Unexpected external compiler runtime DLLs: $($externalRuntimes -join ', ')" }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LurukaPS-client.ini') -Destination $outputDirectory
Write-Output (Join-Path $outputDirectory $outputName)
