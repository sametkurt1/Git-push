//go:build windows

package platform

import (
	"fmt"
	"syscall"
	"unsafe"
)

const cfUnicodeText = 13

var (
	user32DLL            = syscall.NewLazyDLL("user32.dll")
	procOpenClipboard    = user32DLL.NewProc("OpenClipboard")
	procCloseClipboard   = user32DLL.NewProc("CloseClipboard")
	procGetClipboardData = user32DLL.NewProc("GetClipboardData")
	procGlobalLock       = kernel32DLL.NewProc("GlobalLock")
	procGlobalUnlock     = kernel32DLL.NewProc("GlobalUnlock")
	procGlobalSize       = kernel32DLL.NewProc("GlobalSize")
	procRtlMoveMemory    = kernel32DLL.NewProc("RtlMoveMemory")
)

// ReadClipboardText reads UTF-16 text from the Windows clipboard.
func ReadClipboardText() (string, error) {
	r, _, err := procOpenClipboard.Call(0)
	if r == 0 {
		return "", fmt.Errorf("pano açılamadı: %w", err)
	}
	defer procCloseClipboard.Call()

	h, _, err := procGetClipboardData.Call(cfUnicodeText)
	if h == 0 {
		return "", fmt.Errorf("panoda metin bulunamadı: %w", err)
	}

	ptr, _, err := procGlobalLock.Call(h)
	if ptr == 0 {
		return "", fmt.Errorf("pano belleği okunamadı: %w", err)
	}
	defer procGlobalUnlock.Call(h)

	byteSize, _, _ := procGlobalSize.Call(h)
	if byteSize < 2 {
		return "", nil
	}

	const maxUnits = 32768
	units := int(byteSize / 2)
	if units > maxUnits {
		units = maxUnits
	}
	buf := make([]uint16, units)
	_, _, _ = procRtlMoveMemory.Call(
		uintptr(unsafe.Pointer(&buf[0])),
		ptr,
		uintptr(units*2),
	)
	return syscall.UTF16ToString(buf), nil
}
