//go:build !windows

package git

import (
	"os/exec"
	"syscall"
	"time"
)

func configureCmd(cmd *exec.Cmd) {
	// Place git in its own process group so timeout/cancel kills child helpers (ssh, git-remote-https) cleanly on Linux/Unix.
	cmd.WaitDelay = 3 * time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true,
	}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

func platformGitPrefixArgs() []string {
	return []string{"-c", "core.quotePath=false"}
}

func fallbackGitPaths() []string {
	return []string{
		"/usr/bin/git",
		"/usr/local/bin/git",
		"/opt/homebrew/bin/git",
		"/bin/git",
	}
}

func normalizeLockKey(absPath string) string {
	return absPath
}

func normalizeEnvKey(k string) string {
	return k
}
