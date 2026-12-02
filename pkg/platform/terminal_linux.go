//go:build linux

package platform

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// IsLaunchedByDoubleClick reports whether the application was launched from a Linux desktop entry or double-click.
func IsLaunchedByDoubleClick() bool {
	if launchedByDoubleClickFlag.Load() {
		return true
	}
	return os.Getenv(EnvDoubleClicked) == "1"
}

// EnsureTerminalForTUI checks whether the current Linux process has an interactive TTY.
// When launched via double-click from a file manager (no TTY) inside a graphical session,
// it automatically re-launches itself inside the user's preferred terminal emulator.
func EnsureTerminalForTUI(args []string) (bool, error) {
	if IsInteractiveTerminal() {
		return false, nil
	}

	if os.Getenv(EnvInTerminal) == "1" || launchedByDoubleClickFlag.Load() {
		return false, fmt.Errorf("%w: terminal öykünücüsü içinde TTY açılamadı", ErrNoTerminal)
	}

	if strings.TrimSpace(os.Getenv("DISPLAY")) == "" && strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) == "" {
		return false, fmt.Errorf("%w: grafik oturumu veya TTY yok. CLI modunu kullanın (--scan, --push, --clone-missing)", ErrNoTerminal)
	}

	termPath, err := detectLinuxTerminal()
	if err != nil {
		return false, err
	}

	exePath, err := os.Executable()
	if err != nil {
		return false, fmt.Errorf("uygulama yolu belirlenemedi: %w", err)
	}
	if resolved, evalErr := filepath.EvalSymlinks(exePath); evalErr == nil && resolved != "" {
		exePath = resolved
	}

	workDir, _ := os.Getwd()
	if IsSystemOrRootDir(workDir) {
		if home, homeErr := os.UserHomeDir(); homeErr == nil && home != "" {
			workDir = home
		}
	}

	// Pass --in-terminal explicitly so even D-Bus terminal servers (gnome-terminal-server, xfce4-terminal)
	// reliably prevent recursion and mark the session as double-click launched.
	relaunchArgs := append([]string{"--in-terminal"}, args...)
	termArgs := BuildTerminalArgs(termPath, workDir, exePath, relaunchArgs)

	cmd := exec.Command(termPath, termArgs...)
	if workDir != "" {
		cmd.Dir = workDir
	}
	cmd.Env = append(os.Environ(),
		EnvInTerminal+"=1",
		EnvDoubleClicked+"=1",
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setsid: true,
	}

	if err := cmd.Start(); err != nil {
		return false, fmt.Errorf("terminal başlatılamadı (%s): %w", termPath, err)
	}
	_ = cmd.Process.Release()
	return true, nil
}

func detectLinuxTerminal() (string, error) {
	kdeTerm := readKDETerminalPreference()
	candidates := PreferredTerminals(
		os.Getenv("TERMINAL"),
		kdeTerm,
		os.Getenv("XDG_CURRENT_DESKTOP"),
	)

	for _, cand := range candidates {
		// Handle $TERMINAL values that might include arguments by taking the executable token.
		fields := strings.Fields(cand)
		if len(fields) == 0 {
			continue
		}
		bin := fields[0]
		if resolved, err := exec.LookPath(bin); err == nil && resolved != "" {
			return resolved, nil
		}
	}

	return "", fmt.Errorf("%w: sistemde uygun bir Linux terminal öykünücüsü (konsole, gnome-terminal, alacritty, xterm vb.) bulunamadı", ErrNoTerminal)
}

func readKDETerminalPreference() string {
	for _, tool := range []string{"kreadconfig6", "kreadconfig5"} {
		path, err := exec.LookPath(tool)
		if err != nil {
			continue
		}
		out, err := exec.Command(path, "--file", "kdeglobals", "--group", "General", "--key", "TerminalApplication").Output()
		if err == nil {
			val := strings.TrimSpace(string(out))
			if val != "" {
				return val
			}
		}
	}
	return ""
}
