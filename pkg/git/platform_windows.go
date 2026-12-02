//go:build windows

package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const createNoWindow = 0x08000000

func configureCmd(cmd *exec.Cmd) {
	cmd.WaitDelay = 3 * time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
}

func platformGitPrefixArgs() []string {
	// Windows-optimized: unescaped UTF-8 paths + NTFS fscache.
	return []string{"-c", "core.quotePath=false", "-c", "core.fscache=true"}
}

func fallbackGitPaths() []string {
	var paths []string
	if pf := os.Getenv("ProgramFiles"); pf != "" {
		paths = append(paths,
			filepath.Join(pf, "Git", "cmd", "git.exe"),
			filepath.Join(pf, "Git", "bin", "git.exe"),
		)
	}
	if pf86 := os.Getenv("ProgramFiles(x86)"); pf86 != "" {
		paths = append(paths,
			filepath.Join(pf86, "Git", "cmd", "git.exe"),
			filepath.Join(pf86, "Git", "bin", "git.exe"),
		)
	}
	if localApp := os.Getenv("LOCALAPPDATA"); localApp != "" {
		paths = append(paths, filepath.Join(localApp, "Programs", "Git", "cmd", "git.exe"))
	}
	return paths
}

func normalizeLockKey(absPath string) string {
	return strings.ToLower(absPath)
}

func normalizeEnvKey(k string) string {
	return strings.ToUpper(k)
}
