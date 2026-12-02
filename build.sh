#!/usr/bin/env bash
# Cross-platform build script for GitHub Push Manager (Linux & Windows single-binaries)

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BUILD_LINUX=1
BUILD_WINDOWS=1
BUILD_ALL_ARCH=0
RUN_TESTS=0

for arg in "$@"; do
  case "$arg" in
    --all) BUILD_ALL_ARCH=1 ;;
    --linux) BUILD_LINUX=1; BUILD_WINDOWS=0 ;;
    --windows) BUILD_LINUX=0; BUILD_WINDOWS=1 ;;
    --test) RUN_TESTS=1 ;;
    -h|--help)
      echo "Kullanım: ./build.sh [--all] [--linux] [--windows] [--test]"
      echo "  (varsayılan)  linux/amd64 (bin/gpm-linux) ve windows/amd64 (bin/gpm.exe) derler"
      echo "  --all         linux ve windows için hem amd64 hem arm64 ikililerini derler"
      echo "  --linux       yalnızca Linux ikilisini derler"
      echo "  --windows     yalnızca Windows ikilisini derler"
      echo "  --test        derlemeden önce tüm Go birim testlerini çalıştırır"
      exit 0
      ;;
    *)
      echo "Bilinmeyen parametre: $arg" >&2
      exit 1
      ;;
  esac
done

if ! command -v go >/dev/null 2>&1; then
  echo "Hata: 'go' komutu bulunamadı. Lütfen Go 1.22+ kurun (örn. Arch/CachyOS: sudo pacman -S go)." >&2
  exit 1
fi

if [[ "$RUN_TESTS" -eq 1 ]]; then
  echo "==> Go birim testleri çalıştırılıyor..."
  go test -v ./...
fi

mkdir -p bin
LDFLAGS="-s -w -buildid="

build_target() {
  local goos="$1"
  local goarch="$2"
  local out="$3"
  echo "==> Derleniyor ($goos/$goarch): $out"
  CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build -trimpath -ldflags="$LDFLAGS" -o "$out" ./cmd/gpm
  if [[ "$goos" == "linux" ]]; then
    chmod 0755 "$out"
  fi
}

HOST_ARCH="$(uname -m)"
if [[ "$BUILD_LINUX" -eq 1 ]]; then
  build_target linux amd64 bin/gpm-linux
  if [[ "$BUILD_ALL_ARCH" -eq 1 || "$HOST_ARCH" == "aarch64" || "$HOST_ARCH" == "arm64" ]]; then
    build_target linux arm64 bin/gpm-linux-arm64
  fi
fi

if [[ "$BUILD_WINDOWS" -eq 1 ]]; then
  build_target windows amd64 bin/gpm.exe
  if [[ "$BUILD_ALL_ARCH" -eq 1 ]]; then
    build_target windows arm64 bin/gpm-windows-arm64.exe
  fi
fi

# Ensure Linux double-click launchers keep executable permissions
chmod 0755 GitHub-Push-Manager.desktop scripts/launch-linux.sh scripts/install-linux.sh scripts/uninstall-linux.sh 2>/dev/null || true

echo ""
echo "✔ Derleme tamamlandı! Çıktı dosyaları:"
ls -lh bin/
