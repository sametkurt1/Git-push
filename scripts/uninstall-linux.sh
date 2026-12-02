#!/usr/bin/env bash
# Uninstalls GitHub Push Manager (gpm) desktop entries, icon, and user binary on Linux.

set -euo pipefail

PURGE_CONFIG=0
for arg in "$@"; do
  case "$arg" in
    --purge) PURGE_CONFIG=1 ;;
    -h|--help)
      echo "Kullanım: $0 [--purge]"
      echo "  --purge  ~/.config/github-push-manager ayar klasörünü de siler"
      exit 0
      ;;
    *)
      echo "Bilinmeyen seçenek: $arg" >&2
      exit 1
      ;;
  esac
done

rm -f "${HOME}/.local/bin/gpm"
rm -f "${HOME}/.local/share/applications/github-push-manager.desktop"
rm -f "${HOME}/.local/share/icons/hicolor/scalable/apps/github-push-manager.svg"

if command -v xdg-user-dir >/dev/null 2>&1; then
  DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  if [[ -n "$DESKTOP_DIR" ]]; then
    rm -f "${DESKTOP_DIR}/GitHub-Push-Manager.desktop"
  fi
fi
rm -f "${HOME}/Masaüstü/GitHub-Push-Manager.desktop" "${HOME}/Desktop/GitHub-Push-Manager.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${HOME}/.local/share/applications" >/dev/null 2>&1 || true
fi

if [[ "$PURGE_CONFIG" -eq 1 ]]; then
  rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/github-push-manager"
  echo "✔ Yapılandırma klasörü de silindi."
fi

echo "✔ GitHub Push Manager Linux kurulumu kaldırıldı."
