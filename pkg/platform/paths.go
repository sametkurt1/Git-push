package platform

import (
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ExpandPath normalizes user-provided paths across Windows and Linux.
// It trims whitespace, strips surrounding quotes (e.g. drag-and-drop),
// decodes file:// URIs, and expands leading ~ to the user's home directory.
func ExpandPath(raw string) (string, error) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "", nil
	}

	// Strip matching outer single or double quotes.
	if len(p) >= 2 {
		if (p[0] == '"' && p[len(p)-1] == '"') || (p[0] == '\'' && p[len(p)-1] == '\'') {
			p = strings.TrimSpace(p[1 : len(p)-1])
		}
	}
	if p == "" {
		return "", nil
	}

	// Handle file:// URIs (common when dragging folders in Linux file managers like Dolphin/Nautilus).
	if strings.HasPrefix(strings.ToLower(p), "file://") {
		if u, err := url.Parse(p); err == nil && u.Path != "" {
			decoded := u.Path
			if unescaped, unescErr := url.PathUnescape(decoded); unescErr == nil {
				decoded = unescaped
			}
			// On Windows file:///C:/Users/... has a leading slash before drive letter.
			if runtime.GOOS == "windows" && len(decoded) >= 3 && decoded[0] == '/' && isASCIIAlpha(decoded[1]) && decoded[2] == ':' {
				decoded = decoded[1:]
			}
			p = filepath.FromSlash(decoded)
		}
	}

	// Expand leading ~ or ~/... or ~\...
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~\\") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		if p == "~" {
			return filepath.Clean(home), nil
		}
		rest := filepath.FromSlash(strings.ReplaceAll(p[2:], "\\", "/"))
		return filepath.Clean(filepath.Join(home, rest)), nil
	}

	return filepath.Clean(p), nil
}

// IsForeignAbsolutePath reports whether a path string clearly belongs to a different OS family
// (e.g. a Windows drive path on Linux, or a Unix root path on Windows).
func IsForeignAbsolutePath(p string) bool {
	return isForeignAbsolutePathForOS(p, runtime.GOOS)
}

func isForeignAbsolutePathForOS(p, goos string) bool {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return false
	}

	if goos != "windows" {
		// Windows drive letter path: C:\... or C:/...
		if len(trimmed) >= 3 && isASCIIAlpha(trimmed[0]) && trimmed[1] == ':' && (trimmed[2] == '\\' || trimmed[2] == '/') {
			return true
		}
		// Windows UNC path: \\server\share
		if strings.HasPrefix(trimmed, `\\`) {
			return true
		}
		return false
	}

	// On Windows, a single leading forward slash like /home/user or /usr/bin is a Unix path.
	if strings.HasPrefix(trimmed, "/") && !strings.HasPrefix(trimmed, "//") {
		return true
	}
	return false
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// IsSystemOrRootDir returns true if dir is a filesystem root or common binary/system install path
// that should not be used as a default project scan directory when double-clicked from a menu.
func IsSystemOrRootDir(dir string) bool {
	return isSystemOrRootDirForOS(dir, runtime.GOOS)
}

func isSystemOrRootDirForOS(dir, goos string) bool {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return true
	}

	if goos == "windows" {
		cleaned := strings.ToLower(strings.ReplaceAll(trimmed, "/", `\`))
		cleaned = strings.TrimRight(cleaned, `\`)
		// Drive root like C:
		if len(cleaned) == 2 && isASCIIAlpha(cleaned[0]) && cleaned[1] == ':' {
			return true
		}
		if cleaned == `c:\windows` || cleaned == `c:\windows\system32` {
			return true
		}
		return false
	}

	cleaned := filepath.Clean(trimmed)
	switch cleaned {
	case "/", "/bin", "/sbin", "/usr", "/usr/bin", "/usr/sbin", "/usr/local/bin", "/opt":
		return true
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		localBin := filepath.Clean(filepath.Join(home, ".local", "bin"))
		if cleaned == localBin {
			return true
		}
	}
	return false
}

// ResolveInitialScanDir determines the best starting directory for interactive TUI mode.
// It gracefully handles cross-OS portable configs (e.g. a saved Windows path opened on Linux)
// and double-click launches whose working directory may be / or ~/.local/bin.
func ResolveInitialScanDir(flagDir, lastScannedDir string) string {
	if strings.TrimSpace(flagDir) != "" {
		if expanded, err := ExpandPath(flagDir); err == nil && expanded != "" {
			return expanded
		}
	}

	if strings.TrimSpace(lastScannedDir) != "" && !IsForeignAbsolutePath(lastScannedDir) {
		if expanded, err := ExpandPath(lastScannedDir); err == nil && expanded != "" {
			if info, err := os.Stat(expanded); err == nil && info.IsDir() {
				return expanded
			}
		}
	}

	if wd, err := os.Getwd(); err == nil && wd != "" {
		cleanWD := filepath.Clean(wd)
		if !IsSystemOrRootDir(cleanWD) {
			return cleanWD
		}
	}

	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Clean(home)
	}

	if absDir, err := filepath.Abs("."); err == nil {
		return filepath.Clean(absDir)
	}
	return "."
}
