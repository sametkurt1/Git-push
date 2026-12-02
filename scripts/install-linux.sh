#!/usr/bin/env bash
# Installs GitHub Push Manager (gpm) for double-click & application menu launch on Linux.
# Installs:
#   - Binary:  ~/.local/bin/gpm
#   - Icon:    ~/.local/share/icons/hicolor/scalable/apps/github-push-manager.svg
#   - Menu:    ~/.local/share/applications/github-push-manager.desktop
#   - Desktop: $(xdg-user-dir DESKTOP)/GitHub-Push-Manager.desktop (unless --no-desktop)

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

CREATE_DESKTOP=1
for arg in "$@"; do
  case "$arg" in
    --no-desktop) CREATE_DESKTOP=0 ;;
    -h|--help)
      echo "Kullanım: $0 [--no-desktop]"
      echo "  --no-desktop  Masaüstü kısayolu oluşturma (yalnızca Uygulama Menüsü ve ~/.local/bin/gpm kur)"
      exit 0
      ;;
    *)
      echo "Bilinmeyen seçenek: $arg" >&2
      exit 1
      ;;
  esac
done

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "Desteklenmeyen mimari: $ARCH_RAW" >&2
    exit 1
    ;;
esac

SRC_BIN=""
for cand in \
  "$PROJECT_DIR/bin/gpm-linux-$ARCH" \
  "$PROJECT_DIR/bin/gpm-linux" \
  "$PROJECT_DIR/bin/gpm"
do
  if [[ -f "$cand" ]]; then
    SRC_BIN="$cand"
    break
  fi
done

if [[ -z "$SRC_BIN" ]]; then
  if command -v go >/dev/null 2>&1; then
    echo "==> Linux ikilisi bulunamadı, derleniyor (linux/$ARCH)..."
    mkdir -p "$PROJECT_DIR/bin"
    (cd "$PROJECT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" go build -trimpath -ldflags="-s -w" -o "$PROJECT_DIR/bin/gpm-linux" ./cmd/gpm)
    SRC_BIN="$PROJECT_DIR/bin/gpm-linux"
  else
    echo "Hata: Hazır Linux ikilisi bulunamadı ($PROJECT_DIR/bin/gpm-linux) ve Go kurulu değil." >&2
    echo "Önce Go kurup ./build.sh çalıştırın." >&2
    exit 1
  fi
fi

INSTALL_BIN_DIR="${HOME}/.local/bin"
INSTALL_BIN="${INSTALL_BIN_DIR}/gpm"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
ICON_DEST="${ICON_DIR}/github-push-manager.svg"
APPS_DIR="${HOME}/.local/share/applications"
APP_DESKTOP="${APPS_DIR}/github-push-manager.desktop"

mkdir -p "$INSTALL_BIN_DIR" "$ICON_DIR" "$APPS_DIR"

echo "==> İkili kopyalanıyor: $INSTALL_BIN"
install -m 0755 "$SRC_BIN" "$INSTALL_BIN"

ICON_NAME="utilities-terminal"
if [[ -f "$PROJECT_DIR/assets/github-push-manager.svg" ]]; then
  echo "==> Simge yükleniyor: $ICON_DEST"
  install -m 0644 "$PROJECT_DIR/assets/github-push-manager.svg" "$ICON_DEST"
  ICON_NAME="github-push-manager"
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
  fi
fi

write_desktop_entry() {
  local dest="$1"
  cat > "$dest" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=GitHub Push Manager
GenericName=Git & GitHub Yöneticisi
Comment=Projelerinizi tarayın, yönetin ve GitHub'a tek tuşla gönderin
Exec="${INSTALL_BIN}"
Icon=${ICON_NAME}
Terminal=true
Categories=Development;RevisionControl;
Keywords=git;github;push;pull;repo;gpm;
StartupNotify=false
EOF
  chmod 0755 "$dest"
  if command -v desktop-file-validate >/dev/null 2>&1; then
    desktop-file-validate "$dest" || true
  fi
}

echo "==> Uygulama menüsü girdisi oluşturuluyor: $APP_DESKTOP"
write_desktop_entry "$APP_DESKTOP"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

if [[ "$CREATE_DESKTOP" -eq 1 ]]; then
  DESKTOP_DIR=""
  if command -v xdg-user-dir >/dev/null 2>&1; then
    DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  fi
  if [[ -z "$DESKTOP_DIR" || ! -d "$DESKTOP_DIR" ]]; then
    for d in "${HOME}/Masaüstü" "${HOME}/Desktop"; do
      if [[ -d "$d" ]]; then
        DESKTOP_DIR="$d"
        break
      fi
    done
  fi

  if [[ -n "$DESKTOP_DIR" && -d "$DESKTOP_DIR" ]]; then
    DESKTOP_SHORTCUT="${DESKTOP_DIR}/GitHub-Push-Manager.desktop"
    echo "==> Masaüstü çift tık kısayolu oluşturuluyor: $DESKTOP_SHORTCUT"
    write_desktop_entry "$DESKTOP_SHORTCUT"
    if command -v gio >/dev/null 2>&1; then
      gio set "$DESKTOP_SHORTCUT" metadata::trusted true >/dev/null 2>&1 || true
    fi
  else
    echo "Uyarı: Masaüstü klasörü tespit edilemedi; yalnızca uygulama menüsü kısayolu oluşturuldu."
  fi
fi

echo ""
echo "✔ Kurulum tamamlandı!"
echo "  • Uygulama Menüsünden veya Masaüstü kısayolundan çift tıklayarak açabilirsiniz."
echo "  • Terminalden çalıştırmak için: gpm"

case ":${PATH}:" in
  *":${INSTALL_BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "Not: '${INSTALL_BIN_DIR}' PATH içinde değil. Terminalden 'gpm' yazabilmek için shell profilinize ekleyin:"
    echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
    ;;
esac
