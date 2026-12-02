# Cross-platform build script for Windows and Linux portable single-binaries
param(
    [switch]$All,
    [switch]$Test,
    [switch]$WindowsOnly,
    [switch]$LinuxOnly
)

$ErrorActionPreference = "Stop"

$prevCgo = $env:CGO_ENABLED
$prevGoos = $env:GOOS
$prevGoarch = $env:GOARCH

try {
    if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
        throw "Go derleyicisi bulunamadi. Lutfen Go 1.22+ kurun: https://go.dev/dl/"
    }

    if ($Test) {
        Write-Host "==> Running Go unit tests..." -ForegroundColor Cyan
        go test -v ./...
    }

    Write-Host "==> Compiling GitHub Push Manager (Go)..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path "bin" | Out-Null

    $buildWindows = -not $LinuxOnly
    $buildLinux = -not $WindowsOnly
    $env:CGO_ENABLED = "0"

    function Build-Target([string]$goos, [string]$goarch, [string]$outFile) {
        $env:GOOS = $goos
        $env:GOARCH = $goarch
        Write-Host "Building $goos/$goarch -> $outFile"
        go build -trimpath -ldflags="-s -w -buildid=" -o $outFile ./cmd/gpm
    }

    if ($buildWindows) {
        Build-Target "windows" "amd64" "bin/gpm.exe"
        if ($All) {
            Build-Target "windows" "arm64" "bin/gpm-windows-arm64.exe"
        }
    }

    if ($buildLinux) {
        Build-Target "linux" "amd64" "bin/gpm-linux"
        if ($All) {
            Build-Target "linux" "arm64" "bin/gpm-linux-arm64"
        }
    }

    Write-Host "`nBuild complete! Output binaries:" -ForegroundColor Green
    Get-ChildItem -Path "bin" | Format-Table Name, Length, LastWriteTime -AutoSize
}
finally {
    $env:CGO_ENABLED = $prevCgo
    $env:GOOS = $prevGoos
    $env:GOARCH = $prevGoarch
}
