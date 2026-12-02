package platform

import (
	"path/filepath"
	"strings"
)

// BuildTerminalArgs constructs the command-line argument slice for launching exePath inside a Linux terminal emulator.
// This helper is OS-independent so it can be unit-tested on both Windows and Linux.
func BuildTerminalArgs(termBinary, workDir, exePath string, appArgs []string) []string {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(termBinary)))
	cmdWithArgs := make([]string, 0, 1+len(appArgs))
	cmdWithArgs = append(cmdWithArgs, exePath)
	cmdWithArgs = append(cmdWithArgs, appArgs...)

	const title = "GitHub Push Manager"

	switch base {
	case "konsole":
		// --separate ensures Konsole starts a fresh process that inherits our env/workdir cleanly.
		args := []string{"--separate"}
		if workDir != "" {
			args = append(args, "--workdir", workDir)
		}
		args = append(args, "-e")
		return append(args, cmdWithArgs...)

	case "alacritty":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory", workDir)
		}
		args = append(args, "-T", title, "-e")
		return append(args, cmdWithArgs...)

	case "kitty":
		var args []string
		if workDir != "" {
			args = append(args, "--directory", workDir)
		}
		args = append(args, "--title", title)
		return append(args, cmdWithArgs...)

	case "gnome-terminal":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title="+title, "--")
		return append(args, cmdWithArgs...)

	case "kgx":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title", title, "--")
		return append(args, cmdWithArgs...)

	case "ptyxis":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title="+title, "--")
		return append(args, cmdWithArgs...)

	case "xfce4-terminal", "mate-terminal":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title="+title, "-x")
		return append(args, cmdWithArgs...)

	case "terminator":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "-T", title, "-x")
		return append(args, cmdWithArgs...)

	case "wezterm":
		args := []string{"start"}
		if workDir != "" {
			args = append(args, "--cwd", workDir)
		}
		args = append(args, "--")
		return append(args, cmdWithArgs...)

	case "foot", "footclient":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title="+title)
		return append(args, cmdWithArgs...)

	case "ghostty":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "--title="+title, "-e")
		return append(args, cmdWithArgs...)

	case "tilix":
		var args []string
		if workDir != "" {
			args = append(args, "-w", workDir)
		}
		args = append(args, "-t", title, "-e", posixShellJoin(cmdWithArgs))
		return args

	case "lxterminal":
		var args []string
		if workDir != "" {
			args = append(args, "--working-directory="+workDir)
		}
		args = append(args, "-t", title, "-e")
		return append(args, cmdWithArgs...)

	case "qterminal":
		var args []string
		if workDir != "" {
			args = append(args, "-w", workDir)
		}
		args = append(args, "-e")
		return append(args, cmdWithArgs...)

	case "xterm", "uxterm", "urxvt", "rxvt":
		args := []string{"-T", title, "-e"}
		return append(args, cmdWithArgs...)

	default:
		// Generic fallback (including Debian/Ubuntu x-terminal-emulator).
		args := []string{"-e"}
		return append(args, cmdWithArgs...)
	}
}

// PreferredTerminals returns the ordered candidate terminal emulator list based on
// $TERMINAL, KDE config (if provided), and XDG_CURRENT_DESKTOP.
func PreferredTerminals(terminalEnv, kdeTerminal, xdgDesktop string) []string {
	var list []string
	seen := make(map[string]bool)
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		key := strings.ToLower(name)
		if !seen[key] {
			seen[key] = true
			list = append(list, name)
		}
	}

	// 1. User explicit $TERMINAL always wins.
	add(terminalEnv)

	// 2. Desktop-environment specific defaults.
	desktop := strings.ToUpper(xdgDesktop)
	switch {
	case strings.Contains(desktop, "KDE"):
		add(kdeTerminal)
		add("konsole")
	case strings.Contains(desktop, "GNOME"):
		add("ptyxis")
		add("kgx")
		add("gnome-terminal")
	case strings.Contains(desktop, "XFCE"):
		add("xfce4-terminal")
	case strings.Contains(desktop, "MATE"):
		add("mate-terminal")
	case strings.Contains(desktop, "LXQT"):
		add("qterminal")
	case strings.Contains(desktop, "LXDE"):
		add("lxterminal")
	case strings.Contains(desktop, "CINNAMON"):
		add("gnome-terminal")
		add("x-terminal-emulator")
	}

	// 3. Universal Linux terminal fallbacks.
	defaults := []string{
		"x-terminal-emulator",
		"konsole",
		"alacritty",
		"kitty",
		"ptyxis",
		"kgx",
		"gnome-terminal",
		"xfce4-terminal",
		"wezterm",
		"foot",
		"ghostty",
		"tilix",
		"terminator",
		"mate-terminal",
		"qterminal",
		"lxterminal",
		"urxvt",
		"xterm",
	}
	for _, t := range defaults {
		add(t)
	}
	return list
}

func posixShellJoin(args []string) string {
	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
	}
	return strings.Join(quoted, " ")
}
