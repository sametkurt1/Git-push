# Build script for Windows 64-bit portable single-binary
$ErrorActionPreference = "Stop"

Write-Host "==> Compiling GitHub Push Manager (Windows x64)..." -ForegroundColor Cyan

$origCGO  = $env:CGO_ENABLED
$origGOOS = $env:GOOS
$origARCH = $env:GOARCH

try {
    New-Item -ItemType Directory -Force -Path "bin" | Out-Null

    $env:CGO_ENABLED = "0"
    $env:GOOS = "windows"
    $env:GOARCH = "amd64"

    go build -trimpath -ldflags="-s -w -buildid=" -o bin/gpm.exe ./cmd/gpm

    $item = Get-Item "bin/gpm.exe"
    $mb = [math]::Round($item.Length / 1MB, 2)
    Write-Host "Build complete: bin/gpm.exe ($mb MB / $($item.Length) bytes)" -ForegroundColor Green
}
finally {
    $env:CGO_ENABLED = $origCGO
    $env:GOOS = $origGOOS
    $env:GOARCH = $origARCH
}
