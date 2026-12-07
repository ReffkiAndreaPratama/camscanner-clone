$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$python = $null
foreach ($candidate in @('py', 'python')) {
    if (Get-Command $candidate -ErrorAction SilentlyContinue) { $python = $candidate; break }
}
if (-not $python) {
    $laragon = 'E:\laragon\bin\python\python-3.10\python.exe'
    if (Test-Path $laragon) { $python = $laragon }
}
if (-not $python) { throw "Python tidak ditemukan. Install Python 3 dulu." }

& $python server.py @args
