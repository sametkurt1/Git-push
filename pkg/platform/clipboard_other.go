//go:build !windows

package platform

import "errors"

// ReadClipboardText is not used on non-Windows platforms where terminals handle paste natively.
func ReadClipboardText() (string, error) {
	return "", errors.New("clipboard read unsupported")
}
