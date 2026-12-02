//go:build windows

package platform

import (
	"os"
	"syscall"
	"unsafe"
)

var (
	kernel32DLL               = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleProcessList = kernel32DLL.NewProc("GetConsoleProcessList")
)

// IsLaunchedByDoubleClick detects whether gpm.exe was started by double-clicking in Windows Explorer
// (where gpm.exe is the sole process attached to the console window) or via a launcher wrapper.
func IsLaunchedByDoubleClick() bool {
	if launchedByDoubleClickFlag.Load() || os.Getenv(EnvDoubleClicked) == "1" {
		return true
	}

	var pids [2]uint32
	r1, _, _ := procGetConsoleProcessList.Call(
		uintptr(unsafe.Pointer(&pids[0])),
		uintptr(len(pids)),
	)
	return r1 == 1
}

// EnsureTerminalForTUI is a no-op on Windows because console-subsystem .exe binaries
// automatically receive a terminal window when double-clicked from File Explorer.
func EnsureTerminalForTUI(_ []string) (bool, error) {
	return false, nil
}
