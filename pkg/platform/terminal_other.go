//go:build !linux && !windows

package platform

import "os"

// IsLaunchedByDoubleClick reports whether the app was launched via a launcher wrapper.
func IsLaunchedByDoubleClick() bool {
	if launchedByDoubleClickFlag.Load() {
		return true
	}
	return os.Getenv(EnvDoubleClicked) == "1"
}

// EnsureTerminalForTUI is a no-op on non-Linux platforms.
func EnsureTerminalForTUI(_ []string) (bool, error) {
	return false, nil
}
