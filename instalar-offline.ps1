# SHELL PROMOCIONES V2
# Agrega offline-tv.js a pantalla.html sin cambiar la versión de pantalla-tv.js.

$ErrorActionPreference = "Stop"

$archivo = Join-Path $PSScriptRoot "pantalla.html"

if (-not (Test-Path $archivo)) {
    Write-Host "ERROR: No se encontró pantalla.html en esta carpeta." -ForegroundColor Red
    exit 1
}

$contenido = Get-Content $archivo -Raw -Encoding UTF8

if ($contenido -match 'offline-tv\.js') {
    Write-Host "offline-tv.js ya está incluido en pantalla.html. No se realizaron cambios." -ForegroundColor Yellow
    exit 0
}

$backup = "$archivo.backup-antes-offline"
Copy-Item $archivo $backup -Force

$linea = '  <script src="/offline-tv.js?v=1"></script>'

if ($contenido -match '<script\s+src="/heartbeat-tv\.js[^"]*"></script>') {
    $contenido = $contenido -replace '(\s*<script\s+src="/heartbeat-tv\.js[^"]*"></script>)', "`r`n$linea`r`n`$1"
}
elseif ($contenido -match '</body>') {
    $contenido = $contenido -replace '</body>', "$linea`r`n`r`n</body>"
}
else {
    Write-Host "ERROR: No se encontró un punto seguro para insertar offline-tv.js." -ForegroundColor Red
    exit 1
}

Set-Content $archivo $contenido -Encoding UTF8

Write-Host ""
Write-Host "LISTO." -ForegroundColor Green
Write-Host "Se agregó offline-tv.js sin modificar la línea actual de pantalla-tv.js."
Write-Host "Backup creado en:"
Write-Host $backup
Write-Host ""
