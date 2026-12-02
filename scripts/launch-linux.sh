#!/usr/bin/env sh
# Portable Linux double-click & desktop entry launcher for GitHub Push Manager (gpm)

set -u

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PROJECT_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) ARCH="$ARCH_RAW" ;;
esac

find_binary() {
  for cand in \
    "$PROJECT_DIR/bin/gpm-linux-$ARCH" \
    "$PROJECT_DIR/bin/gpm-linux" \
    "$PROJECT_DIR/bin/gpm"
  do
    if [ -f "$cand" ]; then
      # If extracted from a Windows zip, restore executable permission automatically.
      if [ ! -x "$cand" ]; then
        chmod +x "$cand" 2>/dev/null || true
      fi
      if [ -x "$cand" ]; then
        printf '%s\n' "$cand"
        return 0
      fi
    fi
  done

  if command -v gpm >/dev/null 2>&1; then
    command -v gpm
    return 0
  fi
  return 1
}

pause_on_tty() {
  if [ -t 0 ] && [ -t 1 ]; then
    printf '\nKapatmak için Enter tuşuna basın... '
    read -r _dummy
  fi
}

BIN="$(find_binary || true)"

# Auto-build if Go is available and no prebuilt binary exists yet.
if [ -z "$BIN" ] && command -v go >/dev/null 2>&1 && [ -f "$PROJECT_DIR/go.mod" ]; then
  printf 'GitHub Push Manager derleniyor (linux/%s)...\n' "$ARCH"
  mkdir -p "$PROJECT_DIR/bin"
  if (cd "$PROJECT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" go build -trimpath -ldflags="-s -w" -o "$PROJECT_DIR/bin/gpm-linux" ./cmd/gpm); then
    chmod +x "$PROJECT_DIR/bin/gpm-linux"
    BIN="$PROJECT_DIR/bin/gpm-linux"
  fi
fi

if [ -z "$BIN" ]; then
  printf 'Hata: Linux çalıştırılabilir dosyası bulunamadı (%s/bin/gpm-linux).\n' "$PROJECT_DIR" >&2
  printf 'Derlemek için Go kurup şu komutu çalıştırın: ./build.sh\n' >&2
  pause_on_tty
  exit 1
fi

# If launched directly without a TTY (e.g. double-clicked in a file manager),
# let gpm itself detect and open the user's preferred terminal emulator.
if [ ! -t 0 ] || [ ! -t 1 ]; then
  exec "$BIN" "$@"
fi

export GPM_DOUBLE_CLICKED=1
export GPM_IN_TERMINAL=1

"$BIN" "$@"
STATUS=$?

if [ "$STATUS" -ne 0 ]; then
  printf '\nUygulama hata koduyla sonlandı (%d).\n' "$STATUS" >&2
  pause_on_tty
fi

exit "$STATUS"
