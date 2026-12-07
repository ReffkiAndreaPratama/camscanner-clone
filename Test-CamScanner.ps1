$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$python = $null
foreach ($candidate in @('py', 'python')) {
    $command = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($command) { $python = $command.Source; break }
}
if (-not $python) { throw "Python tidak ditemukan." }

Write-Host "Cek sintaks server.py ..."
& $python -m py_compile server.py
if ($LASTEXITCODE -ne 0) { throw "server.py gagal dikompilasi." }

$port = 8799
$process = Start-Process -FilePath $python -ArgumentList @('server.py', '--port', $port, '--no-browser') -PassThru -WindowStyle Hidden
try {
    $response = $null
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $response = Invoke-WebRequest "http://127.0.0.1:$port/" -UseBasicParsing -TimeoutSec 2
            break
        } catch { }
    }
    if (-not $response) { throw "Server tidak merespons di port $port." }
    if ($response.StatusCode -ne 200) { throw "Status tidak wajar: $($response.StatusCode)" }
    if ($response.Content -notmatch 'CamScan') { throw "index.html tidak berisi 'CamScan'." }

    foreach ($asset in @('app.js', 'styles.css')) {
        $r = Invoke-WebRequest "http://127.0.0.1:$port/$asset" -UseBasicParsing -TimeoutSec 5
        if ($r.StatusCode -ne 200) { throw "$asset tidak tersedia." }
    }
    Write-Host "OK: server dan aset web berjalan dengan baik."
} finally {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
}
