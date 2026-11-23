# Build script for Windows and Linux portable single-binaries
$ErrorActionPreference = "Stop"

Write-Host "==> Compiling GitHub Push Manager (Go)..." -ForegroundColor Cyan

$origCGO  = $env:CGO_ENABLED
$origGOOS = $env:GOOS
$origARCH = $env:GOARCH

try {
    New-Item -ItemType Directory -Force -Path "bin" | Out-Null

    # Windows 64-bit portable binary
    $env:CGO_ENABLED = "0"
    $env:GOOS = "windows"
    $env:GOARCH = "amd64"
    Write-Host "Building Windows binary: bin/gpm.exe"
    go build -ldflags="-s -w" -o bin/gpm.exe ./cmd/gpm

    # Linux 64-bit portable binary
    $env:GOOS = "linux"
    $env:GOARCH = "amd64"
    Write-Host "Building Linux binary: bin/gpm-linux"
    go build -ldflags="-s -w" -o bin/gpm-linux ./cmd/gpm

    Write-Host "`nBuild complete! Output binaries:" -ForegroundColor Green
    Get-ChildItem -Path "bin" -File
}
finally {
    $env:CGO_ENABLED = $origCGO
    $env:GOOS = $origGOOS
    $env:GOARCH = $origARCH
}
